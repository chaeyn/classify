import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { materialize, parseExport } from "@chaeyn/classify-memory-import";
import { createBot } from "../../bots/bots.js";
import { migrate, openDatabase } from "../../db/database.js";
import { DATABASE_FILENAME } from "../../daemon/paths.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { text, type Row } from "../../db/rows.js";
import { runAgentImport } from "./run.js";
import { agentSource, chooseRoot } from "./registry.js";

const NOW = "2026-01-02T03:04:05.000Z";
const NEWS = "00000000-0000-4000-8000-000000000001";
const NOTES = "00000000-0000-4000-8000-000000000002";
const OLD = "00000000-0000-4000-8000-000000000003";
const SETTINGS = "SETTINGS-SENTINEL";
const STORE = "STORE-SENTINEL";
const SOURCE_MAP = "SOURCEMAP-SENTINEL";
const ACTIVE = "ACTIVE-SENTINEL";
const AUDIT = "AUDIT-SENTINEL";
const MANAGED = "MANAGED-SENTINEL";
const PLUGIN = "PLUGIN-SENTINEL";
const NOT_EXPORT = "NOT-EXPORT-SENTINEL";
const BRIEF = "Send the morning brief. Include the calendar.";
const MAIL = "Watch the inbox.";
const VAGUE = "Ping me sometime.";
const SKILL = `---
name: weekly-digest
description: A weekly note.
---

Summarise the week.
`;

afterEach(() => {
  removeTempHomes();
});

describe("grok bot folder", () => {
  it("imports two app bots, skips the deleted one, and never stages private files", async () => {
    const { home, dataDir, db } = openHome();
    const root = join(home, "app");
    const exportDir = join(home, "export");
    writeApp(root);
    writeExport(exportDir, exportDocument());
    const rendered = materialize([parseExport("grok-bot-export-news.json", exportDocument())]).files;
    const staged = new Set<string>();
    try {
      const dry = await importGrok(dataDir, db, true, root, exportDir, staged);
      expect(dry.report).toContain("| bots | 4 | 3 |");
      expect(dry.report).toContain("| memories | 3 | 3 |");
      expect(dry.report).toContain("| facts | 2 | 2 |");
      expect(dry.report).toContain("| episodic days | 1 | 1 |");
      expect(dry.report).toContain("| routines | 3 | 1 |");
      expect(dry.report).toContain("| skills | 1 | 1 |");
      expect(dry.report).toContain("- bot Old: deleted");
      expect(dry.report).toContain(
        "- routine news/Mail alert: a mail event trigger; wire a connector and write the routine by hand (spec 0028)",
      );
      expect(dry.report).toContain(
        "- routine news/Vague reminder: the Grok schedule text names no time Classify can store; set the time by hand",
      );
      expect(dry.report).toContain("- skill summarize: Summarize a thread.");
      expect([...staged].sort()).toEqual([
        `agents/${NEWS}/profile.json`,
        `agents/${NOTES}/profile.json`,
        `agents/${OLD}/profile.json`,
        "deleted-agents.json",
        "export/grok-bot-export-news.json",
        "workflows/weekly-digest/SKILL.md",
      ]);
      expect(existsSync(join(dataDir, "bots"))).toBe(false);
      expect(db.prepare("SELECT COUNT(*) AS n FROM bots").get()).toEqual({ n: 0 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM routines").get()).toEqual({ n: 0 });

      const real = await importGrok(dataDir, db, false, root, exportDir, staged);
      expect(real.report).toBe(dry.report);
      expect(real.folder).toBe("import/grok-bot-2026-01-02");
      expect(text(required(db.prepare("SELECT name FROM bots WHERE id = ?").get("news")), "name")).toBe("News");
      expect(text(required(db.prepare("SELECT name FROM bots WHERE id = ?").get("notes")), "name")).toBe("Notes");
      expect(text(required(db.prepare("SELECT name FROM bots WHERE id = ?").get("planner")), "name")).toBe("Planner");
      expect(db.prepare("SELECT id FROM bots WHERE name = ?").get("Old")).toBeUndefined();
      expect(JSON.parse(text(required(db.prepare("SELECT appearance FROM bots WHERE id = ?").get("news")), "appearance"))).toEqual({
        color: "#336699",
        role: "Digest",
      });
      expect(JSON.parse(text(required(db.prepare("SELECT appearance FROM bots WHERE id = ?").get("notes")), "appearance"))).toEqual(
        {},
      );
      expect(readFileSync(join(dataDir, "bots", "news", "instructions.md"), "utf8")).toBe(
        "# News\n\n## Role\n\nTracks the morning news.\n",
      );
      expect(readFileSync(join(dataDir, "bots", "notes", "instructions.md"), "utf8")).toBe("# Notes\n");
      expect(readFileSync(join(dataDir, "bots", "news", "memory", "facts.md"), "utf8")).toBe(renderedText(rendered, "bots/news/memory/facts.md"));
      expect(readFileSync(join(dataDir, "bots", "planner", "memory", "facts.md"), "utf8")).toBe(
        renderedText(rendered, "bots/planner/memory/facts.md"),
      );
      expect(readFileSync(join(dataDir, "bots", "news", "memory", "episodic", "2030-01-03.md"), "utf8")).toBe(
        renderedText(rendered, "bots/news/memory/episodic/2030-01-03.md"),
      );
      expect(readFileSync(join(dataDir, "profile.md"), "utf8")).toBe(renderedText(rendered, "profile.md"));
      expect(readFileSync(join(dataDir, "skills", "weekly-digest", "SKILL.md"), "utf8")).toBe(SKILL);
      for (const relative of [
        "bots/news/instructions.md",
        "bots/news/memory/facts.md",
        "bots/news/memory/episodic/2030-01-03.md",
        "profile.md",
      ]) {
        expect(statSync(join(dataDir, relative)).mode & 0o777).toBe(0o600);
      }
      const hash = createHash("sha256").update("Morning brief", "utf8").update("\0").update(BRIEF, "utf8").digest("hex").slice(0, 12);
      expect(db.prepare("SELECT bot_id, name, prompt, schedule, enabled, next_run_at FROM routines").all()).toEqual([
        {
          bot_id: "news",
          name: "Morning brief",
          prompt: BRIEF,
          schedule: JSON.stringify({
            kind: "weekly",
            days: [1, 2, 3, 4, 5],
            times: [{ hour: 8, minute: 0 }],
            tz: "Asia/Seoul",
          }),
          enabled: 0,
          next_run_at: null,
        },
      ]);
      expect(db.prepare("SELECT source_id, row_id FROM import_sources WHERE kind = 'routine'").all()).toEqual([
        { source_id: `grok-bot:${NEWS}:routine:0:${hash}`, row_id: `news-${hash}` },
      ]);
      expect(db.prepare("SELECT source_id FROM import_sources WHERE kind = 'bot' ORDER BY source_id").all()).toEqual([
        { source_id: `grok-bot:${NEWS}` },
        { source_id: `grok-bot:${NOTES}` },
        { source_id: "grok-bot:name:planner" },
      ]);
      for (const secret of [SETTINGS, STORE, SOURCE_MAP, ACTIVE, AUDIT, MANAGED, PLUGIN, NOT_EXPORT, MAIL, VAGUE]) {
        expect(treeHas(dataDir, secret)).toBe(false);
        expect(real.report).not.toContain(secret);
      }
      expect(treeHas(dataDir, "The desk uses EUR for reports.")).toBe(true);
      expect(treeHas(dataDir, "Ran the nightly sync.")).toBe(true);

      const stamped = [
        join(dataDir, "bots", "news", "instructions.md"),
        join(dataDir, "bots", "notes", "instructions.md"),
        join(dataDir, "bots", "news", "memory", "facts.md"),
        join(dataDir, "bots", "planner", "memory", "facts.md"),
        join(dataDir, "bots", "news", "memory", "episodic", "2030-01-03.md"),
        join(dataDir, "profile.md"),
        join(dataDir, "skills", "weekly-digest", "SKILL.md"),
      ];
      const stamps = stamped.map((file) => readFileSync(file));
      const again = await importGrok(dataDir, db, false, root, exportDir, staged);
      expect(again.report).toBe(real.report);
      expect(db.prepare("SELECT COUNT(*) AS n FROM bots").get()).toEqual({ n: 3 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM routines").get()).toEqual({ n: 1 });
      stamps.forEach((bytes, index) => {
        expect(readFileSync(stamped[index] ?? "")).toEqual(bytes);
      });
    } finally {
      db.close();
    }
  });

  it("leaves a changed facts file in place and writes the new copy under the import folder", async () => {
    const { home, dataDir, db } = openHome();
    const root = join(home, "app");
    const exportDir = join(home, "export");
    writeApp(root);
    writeExport(exportDir, exportDocument());
    const rendered = renderedText(materialize([parseExport("grok-bot-export-news.json", exportDocument())]).files, "bots/news/memory/facts.md");
    try {
      await importGrok(dataDir, db, false, root, exportDir, new Set());
      const facts = join(dataDir, "bots", "news", "memory", "facts.md");
      writeFileSync(facts, "OTHER-BYTES\n");
      const again = await importGrok(dataDir, db, false, root, exportDir, new Set());
      expect(readFileSync(facts, "utf8")).toBe("OTHER-BYTES\n");
      expect(readFileSync(join(dataDir, again.folder, "files", "bots", "news", "memory", "facts.md"), "utf8")).toBe(rendered);
      expect(again.report).toContain("- file bots/news/memory/facts.md: left in place");
      expect(db.prepare("SELECT COUNT(*) AS n FROM bots").get()).toEqual({ n: 3 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM routines").get()).toEqual({ n: 1 });
    } finally {
      db.close();
    }
  });

  it("uses the next free slug when an unrelated bot already has it", async () => {
    const { home, dataDir, db } = openHome();
    const root = join(home, "app");
    writeProfile(root, NEWS, { name: "News", description: "Tracks the morning news.", title: "Digest", avatarColor: "#336699" });
    createBot(db, { id: "news", name: "Taken" }, NOW);
    mkdirSync(join(dataDir, "bots", "news"), { recursive: true });
    writeFileSync(join(dataDir, "bots", "news", "instructions.md"), "KEEP-TAKEN\n");
    try {
      const real = await importGrok(dataDir, db, false, root, null, new Set());
      expect(text(required(db.prepare("SELECT name FROM bots WHERE id = ?").get("news-2")), "name")).toBe("News");
      expect(text(required(db.prepare("SELECT name FROM bots WHERE id = ?").get("news")), "name")).toBe("Taken");
      expect(readFileSync(join(dataDir, "bots", "news", "instructions.md"), "utf8")).toBe("KEEP-TAKEN\n");
      expect(readFileSync(join(dataDir, "bots", "news-2", "instructions.md"), "utf8")).toBe(
        "# News\n\n## Role\n\nTracks the morning news.\n",
      );
      const kept = readFileSync(join(dataDir, "bots", "news", "instructions.md"));
      const created = readFileSync(join(dataDir, "bots", "news-2", "instructions.md"));
      const again = await importGrok(dataDir, db, false, root, null, new Set());
      expect(again.report).toBe(real.report);
      expect(db.prepare("SELECT COUNT(*) AS n FROM bots").get()).toEqual({ n: 2 });
      expect(readFileSync(join(dataDir, "bots", "news", "instructions.md"))).toEqual(kept);
      expect(readFileSync(join(dataDir, "bots", "news-2", "instructions.md"))).toEqual(created);
    } finally {
      db.close();
    }
  });

  it("reuses a bundle bot of the same name and does not add a second source id", async () => {
    const { home, dataDir, db } = openHome();
    const root = join(home, "app");
    const uuid = "00000000-0000-4000-8000-000000000004";
    writeProfile(root, uuid, {
      name: "Research",
      description: "This must not replace the instructions.",
      title: "Other",
      avatarColor: "#abcdef",
    });
    createBot(db, { id: "research", name: "Research", appearance: { color: "#112233", role: "Keep" } }, NOW);
    mkdirSync(join(dataDir, "bots", "research"), { recursive: true });
    writeFileSync(join(dataDir, "bots", "research", "instructions.md"), "KEEP-RESEARCH\n");
    db.prepare("INSERT INTO import_sources (kind, source_id, row_id) VALUES ('bot', 'grok-bot:bundle:research', 'research')").run();
    try {
      await importGrok(dataDir, db, false, root, null, new Set());
      expect(db.prepare("SELECT id, name FROM bots").all()).toEqual([{ id: "research", name: "Research" }]);
      expect(JSON.parse(text(required(db.prepare("SELECT appearance FROM bots WHERE id = ?").get("research")), "appearance"))).toEqual({
        color: "#112233",
        role: "Keep",
      });
      expect(readFileSync(join(dataDir, "bots", "research", "instructions.md"), "utf8")).toBe("KEEP-RESEARCH\n");
      expect(db.prepare("SELECT source_id FROM import_sources WHERE kind = 'bot'").all()).toEqual([
        { source_id: "grok-bot:bundle:research" },
      ]);
      const again = await importGrok(dataDir, db, false, root, null, new Set());
      expect(again.report).not.toContain("research-2");
      expect(db.prepare("SELECT COUNT(*) AS n FROM bots").get()).toEqual({ n: 1 });
      expect(readFileSync(join(dataDir, "bots", "research", "instructions.md"), "utf8")).toBe("KEEP-RESEARCH\n");
    } finally {
      db.close();
    }
  });

  it("stores a cron routine with the server zone when the export names none", async () => {
    const { home, dataDir, db } = openHome();
    const exportDir = join(home, "export");
    writeExport(exportDir, {
      format: "grok-bot-export",
      version: 1,
      bots: [
        {
          name: "Clock",
          routines: [
            routine({
              name: "Weekday ping",
              schedule_cron: "0 8 * * 1",
              timezone: "",
              instruction: "Ping on Monday.",
            }),
          ],
        },
      ],
    });
    try {
      await importGrok(dataDir, db, false, null, exportDir, new Set());
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      expect(db.prepare("SELECT bot_id, name, prompt, schedule, enabled FROM routines").all()).toEqual([
        {
          bot_id: "clock",
          name: "Weekday ping",
          prompt: "Ping on Monday.",
          schedule: JSON.stringify({
            kind: "weekly",
            days: [1],
            times: [{ hour: 8, minute: 0 }],
            tz: zone.length > 0 ? zone : "UTC",
          }),
          enabled: 0,
        },
      ]);
      expect(db.prepare("SELECT source_id FROM import_sources WHERE kind = 'bot'").all()).toEqual([
        { source_id: "grok-bot:name:clock" },
      ]);
    } finally {
      db.close();
    }
  });

  it("uses the only qualifying folder and asks for --from when two qualify", async () => {
    const { home } = tempHome();
    const one = join(home, ".config", "DemoApp");
    qualify(one);
    await expect(chooseRoot(agentSource("grok-bot"), undefined, {}, home, "linux")).resolves.toBe(one);
    qualify(join(home, ".config", "OtherApp"));
    await expect(chooseRoot(agentSource("grok-bot"), undefined, {}, home, "linux")).resolves.toBeNull();
  });
});

function exportDocument(): Record<string, unknown> {
  return {
    format: "grok-bot-export",
    version: 1,
    bots: [
      {
        name: "news",
        memories: ["(2030-01-03) [journal] Ran the nightly sync.", "The desk uses EUR for reports."],
        user_facts: ["(2030-01-01) The user prefers short replies."],
        skills: [{ name: "summarize", description: "Summarize a thread.", instructions: "..." }],
        routines: [
          routine({
            name: "Morning brief",
            schedule_cron: "0 8 * * 1-5",
            timezone: "Asia/Seoul",
            instruction: BRIEF,
          }),
          routine({ name: "Mail alert", trigger: "email", instruction: MAIL }),
          routine({ name: "Vague reminder", schedule_cron: "", schedule_text: "tomorrow morning", instruction: VAGUE }),
        ],
      },
      { name: "Planner", memories: ["The plan uses a checklist."] },
    ],
  };
}

function routine(over: Record<string, unknown>): Record<string, unknown> {
  return {
    name: "Routine",
    instruction: "Do the thing.",
    trigger: "schedule",
    schedule_cron: "",
    schedule_text: "",
    timezone: "Etc/UTC",
    paused: false,
    skills: [],
    ...over,
  };
}

function writeApp(root: string): void {
  writeProfile(root, NEWS, { name: "News", description: "Tracks the morning news.", title: "Digest", avatarColor: "#336699" });
  writeProfile(root, NOTES, { name: "Notes", description: "", title: "", avatarColor: "" });
  writeProfile(root, OLD, { name: "Old", description: "Retired.", title: "", avatarColor: "" });
  writeFileSync(
    join(root, "deleted-agents.json"),
    `${JSON.stringify({ version: 1, agents: { [OLD]: { serverId: "box", upstream: "old" } } })}\n`,
  );
  writeFileSync(join(root, "settings.json"), `${SETTINGS}\n`);
  writeFileSync(join(root, "source-map.json"), `${SOURCE_MAP}\n`);
  writeFileSync(join(root, "agents", "active-agent.json"), `${ACTIVE}\n`);
  writeFileSync(join(root, "agents", "audit-outbox.json"), `${AUDIT}\n`);
  writeFileSync(join(root, "agents", NEWS, "settings.json"), `${SETTINGS}\n`);
  writeFileSync(join(root, "agents", NEWS, "store.db"), STORE);
  mkdirSync(join(root, "managed-skills", "vendor"), { recursive: true });
  mkdirSync(join(root, "plugin-skills", "vendor"), { recursive: true });
  writeFileSync(join(root, "managed-skills", "vendor", "SKILL.md"), `${MANAGED}\n`);
  writeFileSync(join(root, "plugin-skills", "vendor", "SKILL.md"), `${PLUGIN}\n`);
  mkdirSync(join(root, "workflows", "weekly-digest"), { recursive: true });
  writeFileSync(join(root, "workflows", "weekly-digest", "SKILL.md"), SKILL);
}

function writeProfile(
  root: string,
  uuid: string,
  profile: { readonly name: string; readonly description: string; readonly title: string; readonly avatarColor: string },
): void {
  mkdirSync(join(root, "agents", uuid), { recursive: true });
  writeFileSync(join(root, "agents", uuid, "profile.json"), `${JSON.stringify(profile)}\n`);
}

function writeExport(dir: string, body: Record<string, unknown>): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "grok-bot-export-news.json"), `${JSON.stringify(body)}\n`);
  writeFileSync(join(dir, "notes.json"), `${NOT_EXPORT}\n`);
}

function qualify(dir: string): void {
  mkdirSync(join(dir, "agents", NEWS), { recursive: true });
  writeFileSync(join(dir, "agents", NEWS, "profile.json"), "{}\n");
  writeFileSync(join(dir, "deleted-agents.json"), "{}\n");
}

function importGrok(
  dataDir: string,
  db: DatabaseSync,
  dryRun: boolean,
  root: string | null,
  exportDir: string | null,
  staged: Set<string>,
): Promise<{ report: string; folder: string }> {
  return runAgentImport({
    db,
    dataDir,
    now: NOW,
    actor: "local",
    source: agentSource("grok-bot"),
    deviceId: "dev-1",
    root,
    exportDir,
    dryRun,
    botId: null,
    emit(stage, done) {
      if (stage === "reading" && done === 0) rememberStaging(dataDir, staged);
    },
  });
}

function rememberStaging(dataDir: string, staged: Set<string>): void {
  const root = join(dataDir, "import", "grok-bot-2026-01-02", "staging", "dev-1");
  if (!existsSync(root)) return;
  const visit = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const relative = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(absolute, relative);
        continue;
      }
      if (entry.isFile()) staged.add(relative);
    }
  };
  visit(root, "");
}

function openHome(): { home: string; dataDir: string; db: DatabaseSync } {
  const { home, dataDir } = tempHome();
  mkdirSync(dataDir, { recursive: true });
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  migrate(db);
  return { home, dataDir, db };
}

function renderedText(files: ReadonlyMap<string, string>, path: string): string {
  const body = files.get(path);
  if (body === undefined) throw new Error(`missing rendered file ${path}`);
  return body;
}

function required(value: Row | undefined): Row {
  if (value === undefined) throw new Error("missing row");
  return value;
}

function treeHas(root: string, needle: string): boolean {
  if (!existsSync(root)) return false;
  const encoded = Buffer.from(needle, "utf8");
  const visit = (dir: string): boolean => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (visit(absolute)) return true;
        continue;
      }
      if (!entry.isFile()) continue;
      if (readFileSync(absolute).includes(encoded)) return true;
    }
    return false;
  };
  return visit(root);
}
