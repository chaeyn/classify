import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { crc32 } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../../db/database.js";
import { DATABASE_FILENAME } from "../../daemon/paths.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { int, json, text, textOrNull, type Row } from "../../db/rows.js";
import { runAgentImport } from "./run.js";
import { agentSource } from "./registry.js";

const NOW = "2026-01-02T03:04:05.000Z";
const FOLDER = "import/grok-bot-2026-01-02";
const TOKEN = "token=fixture-token-value";
const PASSWORD = "password: fixture-secret-value";
const KEPT = "Kept by the person.\n";
const DIARY_FACTS = "- Notes are in EUR.\n- Call the vendor on Monday.\n";
const FIRST_DAY = "- Dropped the Friday review.\n- Kept the notes.\n";
const SECOND_DAY = "- Picked a Tuesday stand-up.\n";
const PROFILE = "- Prefers short answers.\n- Works in UTC+1.\n";
const GROUP = "# Launch room\n\n## Instructions\n\nPlan the launch.\n\n## Facts\n\n- Launch date is in March.\n";
const KEEPER_FACT = "Bundle fact for the keeper.";

afterEach(() => {
  removeTempHomes();
});

describe("grok bot memory", () => {
  it("lands facts, two episode days, and a profile, and leaves an existing facts file", async () => {
    const { home, dataDir, db } = openHome();
    const kept = join(dataDir, "bots", "keeper", "memory", "facts.md");
    mkdirSync(join(dataDir, "bots", "keeper", "memory"), { recursive: true });
    writeFileSync(kept, KEPT, { mode: 0o600 });
    writeFileSync(join(home, "bundle.zip"), zip(manifest(memoryManifest())));
    try {
      const dry = await importBundle(home, dataDir, db, true);
      expect(dry.report).toContain("| facts | 3 | 2 |");
      expect(dry.report).toContain("| episodic days | 3 | 2 |");
      expect(dry.report).toContain("- file bots/keeper/memory/facts.md: left in place");
      expect(existsSync(join(dataDir, "bots", "diary"))).toBe(false);
      expect(existsSync(join(dataDir, "profile.md"))).toBe(false);
      expect(existsSync(join(dataDir, "import"))).toBe(false);
      expect(readFileSync(kept, "utf8")).toBe(KEPT);

      const real = await importBundle(home, dataDir, db, false);
      expect(real.report).toBe(dry.report);
      expect(real.folder).toBe(FOLDER);
      const facts = join(dataDir, "bots", "diary", "memory", "facts.md");
      const firstDay = join(dataDir, "bots", "diary", "memory", "episodic", "2025-12-30.md");
      const secondDay = join(dataDir, "bots", "diary", "memory", "episodic", "2026-01-02.md");
      const profile = join(dataDir, "profile.md");
      const group = join(dataDir, "bots", "diary", "memory", "imported", "grok-bot", "launch-room.md");
      const aside = join(dataDir, FOLDER, "files", "bots", "keeper", "memory", "facts.md");
      expect(readFileSync(facts, "utf8")).toBe(DIARY_FACTS);
      expect(readFileSync(firstDay, "utf8")).toBe(FIRST_DAY);
      expect(readFileSync(secondDay, "utf8")).toBe(SECOND_DAY);
      expect(readFileSync(profile, "utf8")).toBe(PROFILE);
      expect(readFileSync(group, "utf8")).toBe(GROUP);
      expect(readFileSync(kept, "utf8")).toBe(KEPT);
      expect(readFileSync(aside, "utf8")).toBe(`- ${KEEPER_FACT}\n`);
      for (const file of [facts, firstDay, secondDay, profile, group, aside]) {
        expect(lstatSync(file).mode & 0o777).toBe(0o600);
      }
      expect(text(required(sourceRow(db, "file", "grok-bot:dev-1:profile.md")), "row_id")).toBe("profile.md");
      expect(text(required(sourceRow(db, "file", "grok-bot:dev-1:bots/keeper/memory/facts.md")), "row_id")).toBe(
        `${FOLDER}/files/bots/keeper/memory/facts.md`,
      );
      const report = readFileSync(join(dataDir, real.folder, "report.md"), "utf8");
      expect(report).not.toContain("Notes are in EUR.");
      expect(report).not.toContain("Dropped the Friday review.");
      expect(report).not.toContain("Plan the launch.");

      const stamped = [facts, firstDay, secondDay, profile, group, kept, aside];
      const before = stamped.map(stampOf);
      const again = await importBundle(home, dataDir, db, false);
      expect(again.report).toBe(real.report);
      stamped.forEach((file, index) => {
        expect(stampOf(file)).toEqual(before[index]);
      });
    } finally {
      db.close();
    }
  });

  it("turns each schedule kind into a disabled routine and reports a trigger", async () => {
    const { home, dataDir, db } = openHome();
    writeFileSync(join(home, "bundle.zip"), zip(manifest(scheduleManifest())));
    try {
      const dry = await importBundle(home, dataDir, db, true);
      expect(dry.report).toContain("| routines | 7 | 4 |");
      expect(dry.report).toContain("- routine planner/Weekday note: on");
      expect(dry.report).toContain("- routine planner/Chicago check: off");
      expect(dry.report).toContain("- routine planner/Month rule: a day-of-month or month rule has no Classify form");
      expect(dry.report).toContain("- routine planner/Both clocks: two schedules");
      expect(dry.report).toContain("- routine planner/Bad zone: the export's time zone is not an IANA name");
      expect(dry.report).toContain("- trigger planner/Inbox: no equivalent");
      expect(dry.report).not.toContain("Send the weekday note.");
      expect(dry.report).not.toContain("Sort the inbox.");
      expect(existsSync(join(dataDir, "import"))).toBe(false);
      expect(db.prepare("SELECT COUNT(*) AS n FROM routines").get()).toEqual({ n: 0 });

      const real = await importBundle(home, dataDir, db, false);
      expect(real.report).toBe(dry.report);
      expect(routineRows(db)).toEqual([
        {
          name: "Chicago check",
          prompt: "Check the Chicago queue.",
          schedule: {
            kind: "weekly",
            days: [1],
            times: [{ hour: 9, minute: 0 }],
            tz: "America/Chicago",
          },
          enabled: 0,
          next_run_at: null,
        },
        {
          name: "One shot",
          prompt: "Send the one-shot note.",
          schedule: { kind: "once", at: "2030-06-01T09:00:00.000Z" },
          enabled: 0,
          next_run_at: null,
        },
        {
          name: "Weekday note",
          prompt: "Send the weekday note.",
          schedule: {
            kind: "weekly",
            days: [1, 2, 3, 4, 5],
            times: [{ hour: 8, minute: 0 }],
            tz: "Europe/Berlin",
          },
          enabled: 0,
          next_run_at: null,
        },
        {
          name: "Weekly sweep",
          prompt: "Sweep the queue.",
          schedule: { kind: "every", minutes: 10080 },
          enabled: 0,
          next_run_at: null,
        },
      ]);
      expect(db.prepare("SELECT COUNT(*) AS n FROM routines").get()).toEqual({ n: 4 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE text LIKE '%Routine created%'").get()).toEqual({ n: 0 });
      for (const item of [
        ["Weekday note", "Send the weekday note."],
        ["Chicago check", "Check the Chicago queue."],
        ["Weekly sweep", "Sweep the queue."],
        ["One shot", "Send the one-shot note."],
      ] as const) {
        const hash = routineHash(item[0], item[1]);
        const sourceId = `grok-bot:bundle:planner:routine:${hash}`;
        expect(text(required(sourceRow(db, "routine", sourceId)), "row_id")).toBe(`planner-${hash}`);
      }
      expect(db.prepare("SELECT COUNT(*) AS n FROM import_sources WHERE kind = 'routine'").get()).toEqual({ n: 4 });
      expect(treeHas(dataDir, "Sort the inbox.")).toBe(false);
      expect(treeHas(dataDir, "This one stays out.")).toBe(false);
      expect(treeHas(dataDir, "This one has two.")).toBe(false);
      expect(treeHas(dataDir, "Use a real zone.")).toBe(false);

      const events = db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'routine'").get();
      const again = await importBundle(home, dataDir, db, false);
      expect(again.report).toBe(real.report);
      expect(db.prepare("SELECT COUNT(*) AS n FROM routines").get()).toEqual({ n: 4 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM import_sources WHERE kind = 'routine'").get()).toEqual({ n: 4 });
      expect(db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'routine'").get()).toEqual(events);
    } finally {
      db.close();
    }
  });

  it("lands a profile of 4096 bytes and sets aside one byte more", async () => {
    const exactLine = "E".repeat(4093);
    const overLine = "O".repeat(4094);
    expect(Buffer.byteLength(`- ${exactLine}\n`, "utf8")).toBe(4096);
    expect(Buffer.byteLength(`- ${overLine}\n`, "utf8")).toBe(4097);

    const exact = openHome();
    writeFileSync(join(exact.home, "bundle.zip"), zip(manifest(profileManifest("Margins", exactLine))));
    try {
      const real = await importBundle(exact.home, exact.dataDir, exact.db, false);
      const profile = join(exact.dataDir, "profile.md");
      expect(readFileSync(profile, "utf8")).toBe(`- ${exactLine}\n`);
      expect(lstatSync(profile).mode & 0o777).toBe(0o600);
      expect(existsSync(join(exact.dataDir, real.folder, "files", "profile.md"))).toBe(false);
      expect(real.report).not.toContain("over 4 KB");
      const before = stampOf(profile);
      const again = await importBundle(exact.home, exact.dataDir, exact.db, false);
      expect(again.report).toBe(real.report);
      expect(stampOf(profile)).toEqual(before);
    } finally {
      exact.db.close();
    }

    const over = openHome();
    writeFileSync(join(over.home, "bundle.zip"), zip(manifest(profileManifest("Scribe", overLine))));
    try {
      const dry = await importBundle(over.home, over.dataDir, over.db, true);
      expect(dry.report).toContain("- file profile.md: over 4 KB");
      expect(existsSync(join(over.dataDir, "profile.md"))).toBe(false);
      expect(existsSync(join(over.dataDir, "import"))).toBe(false);
      const real = await importBundle(over.home, over.dataDir, over.db, false);
      expect(real.report).toBe(dry.report);
      const aside = join(over.dataDir, FOLDER, "files", "profile.md");
      expect(existsSync(join(over.dataDir, "profile.md"))).toBe(false);
      expect(readFileSync(aside, "utf8")).toBe(`- ${overLine}\n`);
      expect(lstatSync(aside).mode & 0o777).toBe(0o600);
      expect(text(required(sourceRow(over.db, "file", "grok-bot:dev-1:profile.md")), "row_id")).toBe(
        `${FOLDER}/files/profile.md`,
      );
      const report = readFileSync(join(over.dataDir, real.folder, "report.md"), "utf8");
      expect(report).not.toContain(overLine);
      const before = stampOf(aside);
      const again = await importBundle(over.home, over.dataDir, over.db, false);
      expect(again.report).toBe(real.report);
      expect(existsSync(join(over.dataDir, "profile.md"))).toBe(false);
      expect(stampOf(aside)).toEqual(before);
    } finally {
      over.db.close();
    }
  });

  it("withholds a secret and still lands the clean text", async () => {
    const { home, dataDir, db } = openHome();
    writeFileSync(join(home, "bundle.zip"), zip(manifest(secretManifest())));
    try {
      const result = await importBundle(home, dataDir, db, false);
      expect(result.report).toContain("| facts | 2 | 1 |");
      expect(result.report).toContain("| episodic days | 2 | 1 |");
      expect(result.report).toContain("| routines | 2 | 1 |");
      expect(result.report).toContain("- secret bots/quiet/facts/2: withheld");
      expect(result.report).toContain("- secret bots/quiet/episodes/2026-01-02: withheld");
      expect(result.report).toContain("- secret profile/2: withheld");
      expect(result.report).toContain("- secret bots/quiet/routines/2: withheld");
      expect(result.report).toContain("- secret bots/quiet/triggers/1: withheld");
      expect(result.report).toContain("- trigger quiet/Mail: no equivalent");
      expect(readFileSync(join(dataDir, "bots", "quiet", "memory", "facts.md"), "utf8")).toBe("- Reports stay short.\n");
      expect(readFileSync(join(dataDir, "bots", "quiet", "memory", "episodic", "2025-12-30.md"), "utf8")).toBe(
        "- Agreed the agenda.\n",
      );
      expect(existsSync(join(dataDir, "bots", "quiet", "memory", "episodic", "2026-01-02.md"))).toBe(false);
      expect(readFileSync(join(dataDir, "profile.md"), "utf8")).toBe("- Prefers short answers.\n");
      expect(routineRows(db)).toEqual([
        {
          name: "Morning note",
          prompt: "Send the morning note.",
          schedule: { kind: "every", minutes: 60 },
          enabled: 0,
          next_run_at: null,
        },
      ]);
      expect(treeHas(dataDir, "fixture-token-value")).toBe(false);
      expect(treeHas(dataDir, "fixture-secret-value")).toBe(false);
      const prompts = db.prepare("SELECT prompt FROM routines").all();
      expect(JSON.stringify(prompts)).not.toContain("fixture-token-value");
    } finally {
      db.close();
    }
  });
});

function memoryManifest(): Record<string, unknown> {
  return {
    kind: "classify-export",
    version: 1,
    timezone: "Europe/Berlin",
    profile: ["Prefers short answers.", "Works in UTC+1."],
    bots: [
      {
        key: "diary",
        name: "Diary",
        instructions: "Keep the daily note.",
        facts: ["Notes are in EUR.", "Call the vendor on Monday."],
        episodes: [
          { date: "2025-12-30", text: "Dropped the Friday review." },
          { date: "2025-12-30", text: "Kept the notes." },
          { date: "2026-01-02", text: "Picked a Tuesday stand-up." },
        ],
      },
      {
        key: "keeper",
        name: "Keeper",
        instructions: "Keep the standing note.",
        facts: [KEEPER_FACT],
      },
    ],
    groups: [
      {
        name: "Launch room",
        instructions: "Plan the launch.",
        lead: "diary",
        members: ["diary", "keeper"],
        facts: ["Launch date is in March."],
      },
    ],
  };
}

function scheduleManifest(): Record<string, unknown> {
  return {
    kind: "classify-export",
    version: 1,
    timezone: "Europe/Berlin",
    bots: [
      {
        key: "planner",
        name: "Planner",
        instructions: "Keep the schedule.",
        routines: [
          {
            name: "Weekday note",
            prompt: "Send the weekday note.",
            schedule: { cron: "0 8 * * 1-5" },
            on: true,
          },
          {
            name: "Chicago check",
            prompt: "Check the Chicago queue.",
            schedule: { cron: "0 9 * * 1" },
            timezone: "America/Chicago",
            on: false,
          },
          {
            name: "Weekly sweep",
            prompt: "Sweep the queue.",
            schedule: { everyMinutes: 10080 },
          },
          {
            name: "One shot",
            prompt: "Send the one-shot note.",
            schedule: { at: "2030-06-01T09:00:00Z" },
          },
          {
            name: "Month rule",
            prompt: "This one stays out.",
            schedule: { cron: "0 9 1 * *" },
          },
          {
            name: "Both clocks",
            prompt: "This one has two.",
            schedule: { cron: "0 8 * * 1", everyMinutes: 10080 },
          },
          {
            name: "Bad zone",
            prompt: "Use a real zone.",
            schedule: { cron: "0 10 * * 1" },
            timezone: "Not/AZone",
          },
        ],
        triggers: [{ name: "Inbox", prompt: "Sort the inbox.", when: "a new email arrives" }],
      },
    ],
  };
}

function profileManifest(name: string, line: string): Record<string, unknown> {
  const key = name.toLowerCase();
  return {
    kind: "classify-export",
    version: 1,
    profile: [line],
    bots: [{ key, name, instructions: "Hold the profile." }],
  };
}

function secretManifest(): Record<string, unknown> {
  return {
    kind: "classify-export",
    version: 1,
    profile: ["Prefers short answers.", PASSWORD],
    bots: [
      {
        key: "quiet",
        name: "Quiet",
        instructions: "Stay quiet.",
        facts: ["Reports stay short.", TOKEN],
        episodes: [
          { date: "2025-12-30", text: "Agreed the agenda." },
          { date: "2026-01-02", text: TOKEN },
        ],
        routines: [
          {
            name: "Morning note",
            prompt: "Send the morning note.",
            schedule: { everyMinutes: 60 },
          },
          {
            name: "Quiet sweep",
            prompt: `Send ${TOKEN}`,
            schedule: { everyMinutes: 60 },
          },
        ],
        triggers: [{ name: "Mail", prompt: `Sort ${TOKEN}`, when: "mail" }],
      },
    ],
  };
}

function manifest(body: Record<string, unknown>): ZipPart[] {
  return [{ name: "classify-export.json", data: Buffer.from(JSON.stringify(body)) }];
}

interface ZipPart {
  readonly name: string;
  readonly data: Buffer;
}

function zip(parts: readonly ZipPart[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const name = Buffer.from(part.name, "utf8");
    const crc = crc32(part.data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(part.data.length, 18);
    local.writeUInt32LE(part.data.length, 22);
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
    central.writeUInt32LE(part.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    const mode = (0o100644 & 0xffff) << 16;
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

function sourceRow(db: DatabaseSync, kind: string, sourceId: string): Row | undefined {
  return db.prepare("SELECT row_id FROM import_sources WHERE kind = ? AND source_id = ?").get(kind, sourceId);
}

function required(value: Row | undefined): Row {
  if (value === undefined) throw new Error("missing row");
  return value;
}

interface StoredRoutine {
  readonly name: string;
  readonly prompt: string;
  readonly schedule: unknown;
  readonly enabled: number;
  readonly next_run_at: string | null;
}

function routineRows(db: DatabaseSync): StoredRoutine[] {
  return db
    .prepare("SELECT name, prompt, schedule, enabled, next_run_at FROM routines ORDER BY name")
    .all()
    .map((row) => ({
      name: text(row, "name"),
      prompt: text(row, "prompt"),
      schedule: json(row, "schedule"),
      enabled: int(row, "enabled"),
      next_run_at: textOrNull(row, "next_run_at"),
    }));
}

function routineHash(name: string, prompt: string): string {
  return createHash("sha256").update(name, "utf8").update("\0").update(prompt, "utf8").digest("hex").slice(0, 12);
}

function stampOf(file: string): { ino: bigint; mtimeNs: bigint; bytes: Buffer } {
  const info = lstatSync(file, { bigint: true });
  return { ino: info.ino, mtimeNs: info.mtimeNs, bytes: readFileSync(file) };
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
