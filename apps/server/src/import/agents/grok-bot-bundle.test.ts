import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { crc32 } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { createBot } from "../../bots/bots.js";
import { migrate, openDatabase } from "../../db/database.js";
import { DATABASE_FILENAME } from "../../daemon/paths.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { text, type Row } from "../../db/rows.js";
import { MethodError } from "../../protocol/errors.js";
import { runAgentImport } from "./run.js";
import { agentSource } from "./registry.js";
import { grokBotExportSkillText, writeGrokExportSkill } from "./grok-bot-bundle.js";

const NOW = "2026-01-02T03:04:05.000Z";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const TOKEN = "token=fixture-token-value";
const PASSWORD = "password: fixture-secret-value";
const OUTSIDE = "OUTSIDE-SENTINEL";
const LINKED = "LINK-SENTINEL";
const FACT = "Reports are in EUR.";
const PROFILE = "Prefers short answers.";
const EPISODE = "Agreed to drop the weekly call.";
const ROUTINE = "Morning digest";
const TRIGGER = "Sort the mail.";
const GROUP_FACT = "Launch date is in March.";
const SKILL = `---
name: weekly-digest
description: A weekly note.
---

Summarise the week.
`;
const CLEAN_SKILL = `---
name: clean
description: A clean note.
---

Keep this.
`;

afterEach(() => {
  removeTempHomes();
});

describe("grok bot bundle", () => {
  it("imports two bots, one skill, files, and a team, then changes nothing on rerun", async () => {
    const { home, dataDir, db } = openHome();
    writeFileSync(join(home, "bundle.zip"), zip(happyParts()));
    try {
      const dry = await importBundle(home, dataDir, db, true);
      expect(dry.report).toContain("| bots | 2 | 2 |");
      expect(dry.report).toContain("| skills | 1 | 1 |");
      expect(dry.report).toContain("| facts | 2 | 2 |");
      expect(dry.report).toContain("| episodic days | 1 | 1 |");
      expect(dry.report).toContain("| routines | 1 | 1 |");
      expect(dry.report).toContain("- trigger research/New mail: no equivalent");
      expect(dry.report).toContain("- routine research/Morning digest: on");
      expect(existsSync(join(dataDir, "bots"))).toBe(false);
      expect(existsSync(join(dataDir, "skills"))).toBe(false);
      expect(existsSync(join(dataDir, "media"))).toBe(false);
      expect(existsSync(join(dataDir, "profile.md"))).toBe(false);
      expect(existsSync(join(dataDir, "import"))).toBe(false);
      expect(db.prepare("SELECT COUNT(*) AS n FROM bots").get()).toEqual({ n: 0 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM routines").get()).toEqual({ n: 0 });

      const real = await importBundle(home, dataDir, db, false);
      expect(real.report).toBe(dry.report);
      expect(real.folder).toBe("import/grok-bot-2026-01-02");
      const hash = createHash("sha256").update(PNG).digest("hex");
      const research = db.prepare("SELECT name, appearance FROM bots WHERE id = ?").get("research");
      const notes = db.prepare("SELECT name, appearance FROM bots WHERE id = ?").get("notes");
      expect(text(required(research), "name")).toBe("Research");
      expect(text(required(notes), "name")).toBe("Notes");
      expect(JSON.parse(text(required(research), "appearance"))).toEqual({
        color: "#3b82f6",
        role: "Market research",
        avatar: hash,
      });
      expect(JSON.parse(text(required(notes), "appearance"))).toEqual({});
      expect(readFileSync(join(dataDir, "media", hash.slice(0, 2), hash)).equals(PNG)).toBe(true);
      expect(readFileSync(join(dataDir, "bots", "research", "instructions.md"), "utf8")).toBe(
        "# Research\n\n## Role\n\nYou track competitors and summarise news every morning.\n",
      );
      expect(readFileSync(join(dataDir, "bots", "notes", "instructions.md"), "utf8")).toBe(
        "# Notes\n\n## Role\n\nKeep a running brief.\n",
      );
      expect(readFileSync(join(dataDir, "skills", "weekly-digest", "SKILL.md"), "utf8")).toBe(SKILL);
      expect(readFileSync(join(dataDir, "bots", "notes", "work", "imported", "grok-bot", "brief.md"), "utf8")).toBe(
        "Bring the notes.\n",
      );
      expect(readFileSync(join(dataDir, "bots", "research", "memory", "facts.md"), "utf8")).toBe(
        "- Reports are in EUR.\n- Competitors to watch: Acme, Globex.\n",
      );
      expect(readFileSync(join(dataDir, "bots", "research", "memory", "episodic", "2025-12-30.md"), "utf8")).toBe(
        `- ${EPISODE}\n`,
      );
      expect(readFileSync(join(dataDir, "profile.md"), "utf8")).toBe("- Prefers short answers.\n- Works in UTC+1.\n");
      expect(readFileSync(join(dataDir, "bots", "research", "memory", "imported", "grok-bot", "launch-room.md"), "utf8")).toBe(
        "# Launch room\n\n## Instructions\n\nPlan the launch.\n\n## Facts\n\n- Launch date is in March.\n",
      );
      expect(db.prepare("SELECT name, prompt, schedule, enabled, next_run_at FROM routines").all()).toEqual([
        {
          name: ROUTINE,
          prompt: "Send the news digest.",
          schedule: JSON.stringify({
            kind: "weekly",
            days: [1, 2, 3, 4, 5],
            times: [{ hour: 8, minute: 0 }],
            tz: "Europe/Berlin",
          }),
          enabled: 0,
          next_run_at: null,
        },
      ]);
      expect(db.prepare("SELECT id, title, bot_id FROM conversations WHERE kind = 'team'").all()).toEqual([
        { id: "launch-room", title: "Launch room", bot_id: "research" },
      ]);
      expect(
        db.prepare("SELECT bot_id, role FROM team_members WHERE conversation_id = ? ORDER BY bot_id").all("launch-room"),
      ).toEqual([
        { bot_id: "notes", role: "member" },
        { bot_id: "research", role: "leader" },
      ]);
      const sources = db.prepare("SELECT kind, source_id FROM import_sources ORDER BY source_id").all();
      expect(sources).toEqual(
        expect.arrayContaining([
          { kind: "bot", source_id: "grok-bot:bundle:research" },
          { kind: "bot", source_id: "grok-bot:bundle:notes" },
          { kind: "conversation", source_id: "grok-bot:bundle:group:launch room" },
          { kind: "media", source_id: `grok-bot:bundle:avatar:${hash}` },
        ]),
      );
      expect(treeHas(dataDir, FACT)).toBe(true);
      expect(treeHas(dataDir, PROFILE)).toBe(true);
      expect(treeHas(dataDir, EPISODE)).toBe(true);
      expect(treeHas(dataDir, ROUTINE)).toBe(true);
      expect(treeHas(dataDir, TRIGGER)).toBe(false);
      expect(treeHas(dataDir, GROUP_FACT)).toBe(true);

      const stamped = [
        join(dataDir, "bots", "research", "instructions.md"),
        join(dataDir, "bots", "research", "memory", "facts.md"),
        join(dataDir, "bots", "research", "memory", "episodic", "2025-12-30.md"),
        join(dataDir, "bots", "research", "memory", "imported", "grok-bot", "launch-room.md"),
        join(dataDir, "bots", "notes", "work", "imported", "grok-bot", "brief.md"),
        join(dataDir, "profile.md"),
        join(dataDir, "skills", "weekly-digest", "SKILL.md"),
        join(dataDir, real.folder, "report.md"),
      ];
      const stamps = stamped.map((file) => readFileSync(file));
      const again = await importBundle(home, dataDir, db, false);
      expect(again.report).toBe(real.report);
      expect(again.folder).toBe(real.folder);
      expect(db.prepare("SELECT COUNT(*) AS n FROM bots").get()).toEqual({ n: 2 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM routines").get()).toEqual({ n: 1 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM conversations WHERE kind = 'team'").get()).toEqual({ n: 1 });
      expect(readdirSync(join(dataDir, "skills")).sort()).toEqual(["weekly-digest"]);
      stamps.forEach((bytes, index) => {
        expect(readFileSync(stamped[index] ?? "")).toEqual(bytes);
      });
    } finally {
      db.close();
    }
  });

  it("gives the next free id when the slug is already a bot", async () => {
    const { home, dataDir, db } = openHome();
    createBot(db, { id: "research", name: "Taken" }, NOW);
    writeFileSync(
      join(home, "bundle.zip"),
      zip([
        {
          name: "classify-export.json",
          data: Buffer.from(
            JSON.stringify({
              kind: "classify-export",
              version: 1,
              bots: [{ key: "research", name: "Research", instructions: "Track the market." }],
              groups: [],
            }),
          ),
        },
      ]),
    );
    try {
      await importBundle(home, dataDir, db, false);
      expect(text(required(db.prepare("SELECT name FROM bots WHERE id = ?").get("research")), "name")).toBe("Taken");
      expect(text(required(db.prepare("SELECT name FROM bots WHERE id = ?").get("research-2")), "name")).toBe("Research");
      expect(readFileSync(join(dataDir, "bots", "research-2", "instructions.md"), "utf8")).toContain("## Role");
    } finally {
      db.close();
    }
  });

  it("refuses a bad kind, a newer version, or broken JSON and writes nothing", async () => {
    const cases = [
      { manifest: '{', message: "classify-export.json is not valid JSON" },
      {
        manifest: JSON.stringify({ kind: "other", version: 1, bots: [] }),
        message: 'kind must be "classify-export"',
      },
      {
        manifest: JSON.stringify({ kind: "classify-export", version: 2, bots: [] }),
        message: "version must be 1",
      },
    ];
    for (const item of cases) {
      const { home, dataDir, db } = openHome();
      writeFileSync(join(home, "bundle.zip"), zip([{ name: "classify-export.json", data: Buffer.from(item.manifest) }]));
      try {
        await expect(importBundle(home, dataDir, db, false)).rejects.toBeInstanceOf(MethodError);
        await expect(importBundle(home, dataDir, db, false)).rejects.toMatchObject({
          code: "invalid_params",
          message: item.message,
        });
        expect(db.prepare("SELECT COUNT(*) AS n FROM bots").get()).toEqual({ n: 0 });
        expect(existsSync(join(dataDir, "bots"))).toBe(false);
        expect(existsSync(join(dataDir, "import"))).toBe(false);
      } finally {
        db.close();
      }
    }
  });

  it("imports an older maru-export.json bundle", async () => {
    const { home, dataDir, db } = openHome();
    writeFileSync(
      join(home, "bundle.zip"),
      zip([
        {
          name: "maru-export.json",
          data: Buffer.from(
            JSON.stringify({
              kind: "maru-export",
              version: 1,
              bots: [{ key: "legacy", name: "Legacy", instructions: "Keep the old format." }],
              groups: [],
            }),
          ),
        },
      ]),
    );
    try {
      const result = await importBundle(home, dataDir, db, false);
      expect(result.report).toContain("| bots | 1 | 1 |");
      expect(text(required(db.prepare("SELECT name FROM bots WHERE id = ?").get("legacy")), "name")).toBe("Legacy");
    } finally {
      db.close();
    }
  });

  it("skips a nameless bot, an escaping path, a link, and an oversized file", async () => {
    const { home, dataDir, db } = openHome();
    writeFileSync(join(home, "bundle.zip"), zip(skipParts()));
    try {
      const result = await importBundle(home, dataDir, db, false);
      expect(result.report).toContain("- bot ghost: name");
      expect(result.report).toContain("- file bots/keeper/../../outside.txt: escapes");
      expect(result.report).toContain("- file bots/keeper/link.txt: link");
      expect(result.report).toContain("- file bots/keeper/big.bin: too large");
      expect(result.report).toContain("| bots | 2 | 1 |");
      expect(readFileSync(join(dataDir, "bots", "keeper", "work", "imported", "grok-bot", "note.txt"), "utf8")).toBe(
        "KEEPER-NOTE\n",
      );
      expect(readFileSync(join(dataDir, "skills", "clean", "SKILL.md"), "utf8")).toBe(CLEAN_SKILL);
      expect(treeHas(dataDir, OUTSIDE)).toBe(false);
      expect(treeHas(dataDir, LINKED)).toBe(false);
      expect(existsSync(join(dataDir, "bots", "keeper", "big.bin"))).toBe(false);
    } finally {
      db.close();
    }
  });

  it("withholds a secret in instructions or a skill and still imports the rest", async () => {
    const { home, dataDir, db } = openHome();
    writeFileSync(join(home, "bundle.zip"), zip(secretParts()));
    try {
      const result = await importBundle(home, dataDir, db, false);
      expect(result.report).toContain("- secret bots/quiet/instructions: withheld");
      expect(result.report).toContain("- secret bots/quiet/skills/leaky/SKILL.md: withheld");
      expect(readFileSync(join(dataDir, "bots", "quiet", "instructions.md"), "utf8")).toBe("# Quiet\n");
      expect(readFileSync(join(dataDir, "bots", "clear", "instructions.md"), "utf8")).toContain("Stay clear.");
      expect(existsSync(join(dataDir, "skills", "clean"))).toBe(true);
      expect(existsSync(join(dataDir, "skills", "leaky"))).toBe(false);
      expect(treeHas(dataDir, "fixture-token-value")).toBe(false);
      expect(treeHas(dataDir, "fixture-secret-value")).toBe(false);
      expect(existsSync(join(dataDir, "import", "grok-bot-2026-01-02", "staging"))).toBe(false);
    } finally {
      db.close();
    }
  });

  it("writes the same export skill text the repository ships", async () => {
    const { home } = tempHome();
    const dir = join(home, "skill-out");
    const file = await writeGrokExportSkill(dir);
    const written = readFileSync(file, "utf8");
    expect(written).toBe(grokBotExportSkillText());
    expect(written).toContain("classify-export.json");
    expect(written).toContain("Ask one question");
  });
});

function happyParts(): ZipPart[] {
  return [
    { name: "classify-export.json", data: Buffer.from(JSON.stringify(happyManifest())) },
    { name: "bots/research/avatar.png", data: PNG },
    { name: "bots/research/skills/weekly-digest/SKILL.md", data: Buffer.from(SKILL) },
    { name: "bots/notes/files/brief.md", data: Buffer.from("Bring the notes.\n") },
  ];
}

function happyManifest(): Record<string, unknown> {
  return {
    kind: "classify-export",
    version: 1,
    from: "grok-bot",
    createdAt: "2026-01-02T03:04:05Z",
    timezone: "Europe/Berlin",
    profile: [PROFILE, "Works in UTC+1."],
    bots: [
      {
        key: "research",
        name: "Research",
        title: "Market research",
        color: "#3b82f6",
        avatar: "bots/research/avatar.png",
        instructions: "You track competitors and summarise news every morning.",
        skills: ["weekly-digest"],
        routines: [
          {
            name: ROUTINE,
            prompt: "Send the news digest.",
            schedule: { cron: "0 8 * * 1-5" },
            timezone: "Europe/Berlin",
            on: true,
          },
        ],
        triggers: [{ name: "New mail", prompt: TRIGGER, when: "a new email arrives" }],
        facts: [FACT, "Competitors to watch: Acme, Globex."],
        episodes: [{ date: "2025-12-30", text: EPISODE }],
        files: false,
      },
      {
        key: "notes",
        name: "Notes",
        instructions: "Keep a running brief.",
        skills: [],
        files: true,
      },
    ],
    groups: [
      {
        name: "Launch room",
        topic: "Product launch",
        instructions: "Plan the launch.",
        lead: "research",
        members: ["research", "notes"],
        facts: [GROUP_FACT],
      },
    ],
  };
}

function skipParts(): ZipPart[] {
  return [
    {
      name: "classify-export.json",
      data: Buffer.from(
        JSON.stringify({
          kind: "classify-export",
          version: 1,
          bots: [
            { key: "ghost" },
            { key: "keeper", name: "Keeper", skills: ["clean"], files: true },
          ],
        }),
      ),
    },
    { name: "bots/keeper/../../outside.txt", data: Buffer.from(OUTSIDE) },
    { name: "bots/keeper/link.txt", data: Buffer.from(LINKED), mode: 0o120777 },
    { name: "bots/keeper/big.bin", data: Buffer.from("too-big"), uncompressed: 20 * 1024 * 1024 + 1 },
    { name: "bots/keeper/skills/clean/SKILL.md", data: Buffer.from(CLEAN_SKILL) },
    { name: "bots/keeper/files/note.txt", data: Buffer.from("KEEPER-NOTE\n") },
  ];
}

function secretParts(): ZipPart[] {
  const leaky = `---
name: leaky
description: A leaky note.
---

${PASSWORD}
`;
  return [
    {
      name: "classify-export.json",
      data: Buffer.from(
        JSON.stringify({
          kind: "classify-export",
          version: 1,
          bots: [
            { key: "quiet", name: "Quiet", instructions: `Stay quiet.\n${TOKEN}\n`, skills: ["leaky"] },
            { key: "clear", name: "Clear", instructions: "Stay clear.", skills: ["clean"] },
          ],
        }),
      ),
    },
    { name: "bots/quiet/skills/leaky/SKILL.md", data: Buffer.from(leaky) },
    { name: "bots/clear/skills/clean/SKILL.md", data: Buffer.from(CLEAN_SKILL) },
  ];
}

interface ZipPart {
  readonly name: string;
  readonly data: Buffer;
  readonly mode?: number;
  readonly uncompressed?: number;
}

function zip(parts: readonly ZipPart[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const name = Buffer.from(part.name, "utf8");
    const crc = crc32(part.data) >>> 0;
    const size = part.uncompressed ?? part.data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(part.data.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    const chunk = Buffer.concat([local, name, part.data]);
    locals.push(chunk);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(part.data.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    const mode = ((part.mode ?? 0o100644) & 0xffff) << 16;
    central.writeUInt32LE(mode >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name]));
    offset += chunk.length;
  }
  const directory = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(parts.length, 8);
  eocd.writeUInt16LE(parts.length, 10);
  eocd.writeUInt32LE(directory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, eocd]);
}

function openHome(): { home: string; dataDir: string; db: DatabaseSync } {
  const { home, dataDir } = tempHome();
  mkdirSync(dataDir, { recursive: true });
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  migrate(db);
  return { home, dataDir, db };
}

function importBundle(
  home: string,
  dataDir: string,
  db: DatabaseSync,
  dryRun: boolean,
): Promise<{ report: string; folder: string }> {
  return runAgentImport({
    db,
    dataDir,
    now: NOW,
    actor: "local",
    source: agentSource("grok-bot"),
    deviceId: "dev-1",
    root: null,
    exportDir: null,
    bundle: join(home, "bundle.zip"),
    dryRun,
    botId: null,
    emit() {
      return undefined;
    },
  });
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
