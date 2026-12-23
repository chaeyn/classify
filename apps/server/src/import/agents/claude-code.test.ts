import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parse, worker as workerSchema, type ImportStage, type Worker } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { createBot } from "../../bots/bots.js";
import { readTurnSources } from "../../bots/files.js";
import { insertMessage, listStoredMessages, type StoredMessage } from "../../conversations/messages.js";
import { cleanBotFolder } from "../../daily/memory.js";
import { migrate, openDatabase } from "../../db/database.js";
import { int, json, jsonOrNull, text, textOrNull } from "../../db/rows.js";
import { DATABASE_FILENAME } from "../../daemon/paths.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { composeSystem } from "../../loop/context.js";
import { readClaudeCode } from "./claude-code.js";
import { agentSource } from "./registry.js";
import { runAgentImport, type RunAgentImportInput } from "./run.js";

const PARSER = "00000000-0000-4000-8000-000000000001";
const BUILD = "00000000-0000-4000-8000-000000000002";
const WORKER = "00000000-0000-4000-8000-000000000003";
const STORED = "00000000-0000-4000-8000-000000000004";
const PROJECT = "-home-test-demo";
const SECRET = "fixture-secret-value";
const SUBAGENT = "subagent-only-line";
const SPILL = "spill-only-line";
const USER_AT = "2026-01-02T03:04:05.000Z";
const TOOL_AT = "2026-01-02T03:04:09.000Z";
const RESULT_AT = "2026-01-02T03:04:10.000Z";
const REPLY_AT = "2026-01-02T03:04:20.000Z";
const BUILD_USER_AT = "2026-01-03T00:00:00.000Z";
const BUILD_REPLY_AT = "2026-01-03T00:00:08.000Z";
const NOW = "2026-06-01T00:00:00.000Z";
const SECOND = "2026-06-02T00:00:00.000Z";
const THIRD = "2026-06-03T00:00:00.000Z";
const PULL_2 = "https://example.com/org/demo/pull/2";
const PULL_9 = "https://example.com/org/demo/pull/9";
const STEP_SUMMARY = JSON.stringify({ file_path: "/home/test/demo/parse.ts" });
const BUILD_PROMPT = `Fix the failing build\n[redacted]`;

afterEach(() => {
  removeTempHomes();
});

describe("readClaudeCode", () => {
  it("reads an empty root as zeros", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const root = join(home, "claude");
    mkdirSync(root);
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    migrate(db);
    try {
      const plan = await readClaudeCode({
        root,
        exportDir: null,
        botId: null,
        dataDir,
        deviceId: "dev-1",
        folder: "import/claude-code-2026-06-01",
        db,
        now: NOW,
      });
      expect(plan.sessions).toEqual([]);
      expect(plan.skipped).toEqual([]);
      expect(plan.records).toEqual([]);
      expect(plan.counts).toEqual([
        { kind: "sessions", source: 0, imported: 0 },
        { kind: "messages", source: 0, imported: 0 },
        { kind: "steps", source: 0, imported: 0 },
        { kind: "memory files", source: 0, imported: 0 },
        { kind: "skills", source: 0, imported: 0 },
      ]);
    } finally {
      db.close();
    }
  });
});

const MEMORY_NOW = "2026-01-02T03:04:05.000Z";
const TOKEN = "token=fixture-token-value";
const SENTINEL = "IMPORTED-SENTINEL";
const FOLDER = "import/claude-code-2026-01-02";

const CLAUDE = `global instructions\n${SENTINEL}\n`;
const ALPHA = `alpha memory\n${SENTINEL}\n`;
const LOCAL_SOURCE = "from source\n";
const LOCAL_KEPT = "kept local\n";
const BETA = "beta note\n";
const SOLO = "solo notes\n";
const DEMO_SOURCE = "---\nname: Demo Skill\ndescription: A demo skill.\n---\nDo the demo.\n";
const DEMO_WRITTEN = "---\nname: demo\ndescription: A demo skill.\n---\nDo the demo.\n";
const TAKEN_SOURCE = "---\nname: taken\ndescription: From the source.\n---\nSource body.\n";
const TAKEN_KEPT = "---\nname: taken\ndescription: Already here.\n---\nKept body.\n";
const SAME = "---\nname: same\ndescription: Already imported.\n---\nSame body.\n";
const COMMAND_SOURCE = [
  "---",
  "description: Commit the index",
  'argument-hint: "[message]"',
  "allowed-tools: Bash(git)",
  "model: opus-fixture",
  "---",
  "Use $ARGUMENTS then $1.",
  "",
].join("\n");
const COMMAND_WRITTEN = ["---", "name: git-commit", "description: Commit the index", "---", "Use $ARGUMENTS then $1.", ""].join("\n");

const REPORT = `| Kind | Source | Imported |
| --- | --- | --- |
| sessions | 3 | 3 |
| messages | 0 | 0 |
| steps | 0 | 0 |
| memory files | 6 | 4 |
| skills | 4 | 3 |

Skipped:
- file projects/proj-alpha/memory/LOCAL.md: left in place
- secret projects/-work-solo/memory/secret.md: withheld
- skill taken: exists
`;

const ZERO = `| Kind | Source | Imported |
| --- | --- | --- |
| sessions | 0 | 0 |
| messages | 0 | 0 |
| steps | 0 | 0 |
| memory files | 0 | 0 |
| skills | 0 | 0 |

Skipped:

`;

describe("readClaudeCode", () => {
  it("prints zeros for an empty root", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const root = join(home, "empty");
    mkdirSync(root);
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    migrate(db);
    createBot(db, { id: "bot-1", name: "Bot" }, MEMORY_NOW);
    try {
      const dry = await runAgentImport(input(db, dataDir, root, true));
      expect(dry.report).toBe(ZERO);
      expect(dry.folder).toBe(FOLDER);
      expect(existsSync(join(dataDir, "import"))).toBe(false);
      expect(sourceRows(db)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("copies memory and skills, and withholds a secret", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const root = join(home, "claude");
    writeFixture(root, home);
    const sourceBefore = readFileSync(join(root, "CLAUDE.md"));
    const imported = join(dataDir, "bots", "bot-1", "memory", "imported", "claude-code");
    writeText(join(imported, "demo", "MEMORY.md"), ALPHA);
    writeText(join(imported, "demo", "LOCAL.md"), LOCAL_KEPT);
    writeText(join(dataDir, "skills", "taken", "SKILL.md"), TAKEN_KEPT);
    writeText(join(dataDir, "skills", "taken", "extra.txt"), "keep extra\n");
    writeText(join(dataDir, "skills", "same", "SKILL.md"), SAME);
    const memoryMtime = lstatSync(join(imported, "demo", "MEMORY.md")).mtimeMs;
    const localMtime = lstatSync(join(imported, "demo", "LOCAL.md")).mtimeMs;
    const takenMtime = lstatSync(join(dataDir, "skills", "taken", "SKILL.md")).mtimeMs;
    const sameMtime = lstatSync(join(dataDir, "skills", "same", "SKILL.md")).mtimeMs;

    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    migrate(db);
    createBot(db, { id: "bot-1", name: "Bot" }, MEMORY_NOW);
    try {
      const dry = await runAgentImport(input(db, dataDir, root, true));
      expect(dry.report).toBe(REPORT);
      expect(dry.folder).toBe(FOLDER);
      expect(existsSync(join(dataDir, "import"))).toBe(false);
      expect(existsSync(join(dataDir, "skills", "demo"))).toBe(false);
      expect(existsSync(join(dataDir, "skills", "git-commit"))).toBe(false);
      expect(sourceRows(db)).toEqual([]);
      expect(readFileSync(join(imported, "demo", "LOCAL.md"), "utf8")).toBe(LOCAL_KEPT);

      const real = await runAgentImport(input(db, dataDir, root, false));
      expect(real.report).toBe(dry.report);
      expect(real.folder).toBe(FOLDER);
      expect(readFileSync(join(dataDir, FOLDER, "report.md"), "utf8")).toBe(REPORT);
      expect(mode(join(dataDir, FOLDER, "report.md"))).toBe(0o600);
      expect(existsSync(join(dataDir, FOLDER, "staging"))).toBe(false);
      expect(real.report).not.toContain(TOKEN);
      expect(real.report).not.toContain("fixture-token-value");
      expect(real.report).not.toContain(SENTINEL);

      expect(relativeFiles(imported)).toEqual(
        ["-work-solo/notes.md", "CLAUDE.md", "demo-2/NOTE.md", "demo/LOCAL.md", "demo/MEMORY.md"].sort(),
      );
      expect(readFileSync(join(imported, "CLAUDE.md"))).toEqual(Buffer.from(CLAUDE));
      expect(mode(join(imported, "CLAUDE.md"))).toBe(0o600);
      expect(readFileSync(join(imported, "demo", "MEMORY.md"))).toEqual(Buffer.from(ALPHA));
      expect(lstatSync(join(imported, "demo", "MEMORY.md")).mtimeMs).toBe(memoryMtime);
      expect(readFileSync(join(imported, "demo", "LOCAL.md"))).toEqual(Buffer.from(LOCAL_KEPT));
      expect(lstatSync(join(imported, "demo", "LOCAL.md")).mtimeMs).toBe(localMtime);
      const conflict = join(dataDir, FOLDER, "files", "projects", "proj-alpha", "memory", "LOCAL.md");
      expect(readFileSync(conflict)).toEqual(Buffer.from(LOCAL_SOURCE));
      expect(mode(conflict)).toBe(0o600);
      expect(readFileSync(join(imported, "demo-2", "NOTE.md"), "utf8")).toBe(BETA);
      expect(mode(join(imported, "demo-2", "NOTE.md"))).toBe(0o600);
      expect(readFileSync(join(imported, "-work-solo", "notes.md"), "utf8")).toBe(SOLO);
      expect(mode(join(imported, "-work-solo", "notes.md"))).toBe(0o600);
      expect(existsSync(join(imported, "wrong"))).toBe(false);
      expect(existsSync(join(imported, "-work-solo", "secret.md"))).toBe(false);

      expect(readFileSync(join(dataDir, "skills", "demo", "SKILL.md"), "utf8")).toBe(DEMO_WRITTEN);
      expect(readFileSync(join(dataDir, "skills", "demo", "extra.txt"), "utf8")).toBe("helper\n");
      expect(mode(join(dataDir, "skills", "demo", "SKILL.md"))).toBe(0o600);
      expect(mode(join(dataDir, "skills", "demo", "extra.txt"))).toBe(0o600);
      expect(existsSync(join(dataDir, "skills", "demo", "hook"))).toBe(false);
      expect(readFileSync(join(dataDir, "skills", "git-commit", "SKILL.md"), "utf8")).toBe(COMMAND_WRITTEN);
      expect(readFileSync(join(dataDir, "skills", "taken", "SKILL.md"), "utf8")).toBe(TAKEN_KEPT);
      expect(readFileSync(join(dataDir, "skills", "taken", "extra.txt"), "utf8")).toBe("keep extra\n");
      expect(lstatSync(join(dataDir, "skills", "taken", "SKILL.md")).mtimeMs).toBe(takenMtime);
      expect(readFileSync(join(dataDir, "skills", "same", "SKILL.md"), "utf8")).toBe(SAME);
      expect(lstatSync(join(dataDir, "skills", "same", "SKILL.md")).mtimeMs).toBe(sameMtime);
      expect(existsSync(join(dataDir, "skill-versions", "taken"))).toBe(false);
      expect(existsSync(join(dataDir, "skill-versions", "same"))).toBe(false);
      expect(readFileSync(join(dataDir, "skill-versions", "demo", "1.md"), "utf8")).toBe(DEMO_WRITTEN);
      expect(existsSync(join(dataDir, "skills", "copy"))).toBe(false);

      expect(sourceRows(db).filter((row) => row.kind === "file")).toEqual([
        { kind: "file", sourceId: "claude-code:dev-1:CLAUDE.md", rowId: "bots/bot-1/memory/imported/claude-code/CLAUDE.md" },
        {
          kind: "file",
          sourceId: "claude-code:dev-1:commands/git/commit.md",
          rowId: "skills/git-commit/SKILL.md",
        },
        {
          kind: "file",
          sourceId: "claude-code:dev-1:projects/-work-solo/memory/notes.md",
          rowId: "bots/bot-1/memory/imported/claude-code/-work-solo/notes.md",
        },
        {
          kind: "file",
          sourceId: "claude-code:dev-1:projects/proj-alpha/memory/LOCAL.md",
          rowId: `${FOLDER}/files/projects/proj-alpha/memory/LOCAL.md`,
        },
        {
          kind: "file",
          sourceId: "claude-code:dev-1:projects/proj-alpha/memory/MEMORY.md",
          rowId: "bots/bot-1/memory/imported/claude-code/demo/MEMORY.md",
        },
        {
          kind: "file",
          sourceId: "claude-code:dev-1:projects/proj-beta/memory/NOTE.md",
          rowId: "bots/bot-1/memory/imported/claude-code/demo-2/NOTE.md",
        },
        { kind: "file", sourceId: "claude-code:dev-1:skills/demo", rowId: "skills/demo/SKILL.md" },
        { kind: "file", sourceId: "claude-code:dev-1:skills/same", rowId: "skills/same/SKILL.md" },
        { kind: "file", sourceId: "claude-code:report", rowId: `${FOLDER}/report.md` },
      ]);
      expect(sourceRows(db).filter((row) => row.kind === "conversation").map((row) => row.sourceId)).toEqual([
        "claude-code:aaa",
        "claude-code:session",
        "claude-code:zzz",
      ]);
      expect(sourceRows(db).filter((row) => row.kind === "worker").map((row) => row.sourceId)).toEqual([
        "claude-code:aaa",
        "claude-code:session",
        "claude-code:zzz",
      ]);
      expect(auditRows(db)).toEqual([
        "claude-code dev-1 sessions=3/3 messages=0/0 steps=0/0 memory files=4/6 skills=3/4",
      ]);
      expect(auditRows(db)[0]).not.toContain(home);
      expect(auditRows(db)[0]).not.toContain(TOKEN);
      expect(auditRows(db)[0]).not.toContain(SENTINEL);

      const sources = readTurnSources(dataDir, "bot-1");
      expect(sources.instructions).not.toContain(SENTINEL);
      expect(sources.facts).not.toContain(SENTINEL);
      expect(composeSystem(sources)).not.toContain(SENTINEL);
      expect(treeContains(dataDir, TOKEN)).toBe(false);
      expect(treeContains(dataDir, "fixture-token-value")).toBe(false);
      expect(treeContains(dataDir, "SYNCED-SENTINEL")).toBe(false);
      expect(treeContains(dataDir, "NESTED-SKIP")).toBe(false);
      expect(treeContains(imported, "/home/test/wrong")).toBe(false);
      expect(treeContains(join(dataDir, "skills"), "/home/test/wrong")).toBe(false);
      expect(treeContains(join(dataDir, FOLDER), "/home/test/wrong")).toBe(false);
      expect(workerFolders(db)).toEqual([
        { sourceId: "claude-code:aaa", folder: "/home/test/wrong" },
        { sourceId: "claude-code:session", folder: "/tmp/demo" },
        { sourceId: "claude-code:zzz", folder: "/home/test/demo" },
      ]);
      expect(readFileSync(join(root, "CLAUDE.md"))).toEqual(sourceBefore);
      expect(lstatSync(join(root, "skills", "demo", "hook")).isSymbolicLink()).toBe(true);

      const claudeMtime = lstatSync(join(imported, "CLAUDE.md")).mtimeMs;
      const conflictMtime = lstatSync(conflict).mtimeMs;
      const demoMtime = lstatSync(join(dataDir, "skills", "demo", "SKILL.md")).mtimeMs;
      const reportMtime = lstatSync(join(dataDir, FOLDER, "report.md")).mtimeMs;
      const versionMtime = lstatSync(join(dataDir, "skill-versions", "demo", "1.md")).mtimeMs;
      const rows = sourceRows(db);
      const again = await runAgentImport(input(db, dataDir, root, false));
      expect(again.report).toBe(REPORT);
      expect(again.folder).toBe(FOLDER);
      expect(sourceRows(db)).toEqual(rows);
      expect(lstatSync(join(imported, "CLAUDE.md")).mtimeMs).toBe(claudeMtime);
      expect(lstatSync(join(imported, "demo", "MEMORY.md")).mtimeMs).toBe(memoryMtime);
      expect(lstatSync(join(imported, "demo", "LOCAL.md")).mtimeMs).toBe(localMtime);
      expect(lstatSync(conflict).mtimeMs).toBe(conflictMtime);
      expect(lstatSync(join(dataDir, "skills", "demo", "SKILL.md")).mtimeMs).toBe(demoMtime);
      expect(lstatSync(join(dataDir, FOLDER, "report.md")).mtimeMs).toBe(reportMtime);
      expect(lstatSync(join(dataDir, "skill-versions", "demo", "1.md")).mtimeMs).toBe(versionMtime);
      expect(auditRows(db)).toHaveLength(2);

      const botRoot = join(dataDir, "bots", "bot-1");
      const cache = join(botRoot, "artifacts", "cache", "old.bin");
      writeText(cache, "stale\n");
      const old = new Date("2020-01-01T00:00:00.000Z");
      utimesSync(cache, old, old);
      cleanBotFolder(botRoot, new Date(MEMORY_NOW));
      expect(existsSync(cache)).toBe(false);
      expect(readFileSync(join(imported, "CLAUDE.md"), "utf8")).toBe(CLAUDE);
    } finally {
      db.close();
    }
  });
});

function writeFixture(root: string, home: string): void {
  writeText(join(root, "CLAUDE.md"), CLAUDE);
  writeText(join(root, "projects", "proj-alpha", "aaa.jsonl"), session("2025-01-01T00:00:00.000Z", "/home/test/wrong"));
  writeText(
    join(root, "projects", "proj-alpha", "zzz.jsonl"),
    `${session("2026-01-02T00:00:00.000Z", "/home/test/demo")}${session("2026-01-03T00:00:00.000Z", null)}`,
  );
  writeText(join(root, "projects", "proj-alpha", "memory", "MEMORY.md"), ALPHA);
  writeText(join(root, "projects", "proj-alpha", "memory", "LOCAL.md"), LOCAL_SOURCE);
  writeText(join(root, "projects", "proj-alpha", "memory", "nested", "skip.md"), "NESTED-SKIP\n");
  writeText(join(root, "projects", "proj-beta", "session.jsonl"), session("2026-06-01T00:00:00.000Z", "/tmp/demo"));
  writeText(join(root, "projects", "proj-beta", "memory", "NOTE.md"), BETA);
  writeText(join(root, "projects", "-work-solo", "memory", "notes.md"), SOLO);
  writeText(join(root, "projects", "-work-solo", "memory", "secret.md"), `${TOKEN}\n`);
  writeText(join(root, "skills", "demo", "SKILL.md"), DEMO_SOURCE);
  writeText(join(root, "skills", "demo", "extra.txt"), "helper\n");
  writeText(join(home, "hook-target.txt"), `${TOKEN}\n`);
  symlinkSync(join(home, "hook-target.txt"), join(root, "skills", "demo", "hook"));
  writeText(join(root, "skills", "taken", "SKILL.md"), TAKEN_SOURCE);
  writeText(join(root, "skills", "same", "SKILL.md"), SAME);
  writeText(join(root, "skills", "synced", "copy", "SKILL.md"), "SYNCED-SENTINEL\n");
  writeText(join(root, "commands", "git", "commit.md"), COMMAND_SOURCE);
}

function session(time: string, cwd: string | null): string {
  const record = cwd === null ? { timestamp: time } : { timestamp: time, cwd };
  return `${JSON.stringify(record)}\n`;
}

function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function input(db: DatabaseSync, dataDir: string, root: string, dryRun: boolean): RunAgentImportInput {
  return {
    db,
    dataDir,
    now: MEMORY_NOW,
    actor: "local",
    source: agentSource("claude-code"),
    deviceId: "dev-1",
    root,
    exportDir: null,
    dryRun,
    botId: "bot-1",
    emit() {
      return undefined;
    },
  };
}

function mode(path: string): number {
  return lstatSync(path).mode & 0o777;
}

function sourceRows(db: DatabaseSync): { kind: string; sourceId: string; rowId: string }[] {
  return db
    .prepare("SELECT kind, source_id, row_id FROM import_sources ORDER BY kind, source_id")
    .all()
    .map((row) => ({
      kind: String(row.kind),
      sourceId: String(row.source_id),
      rowId: String(row.row_id),
    }));
}


function workerFolders(db: DatabaseSync): { sourceId: string; folder: string | null }[] {
  return db
    .prepare(
      `SELECT s.source_id AS source_id, w.folder AS folder
       FROM import_sources s
       JOIN workers w ON w.id = s.row_id
       WHERE s.kind = 'worker'
       ORDER BY s.source_id`,
    )
    .all()
    .map((row) => {
      const folder = row.folder;
      return { sourceId: String(row.source_id), folder: folder === null ? null : String(folder) };
    });
}

function auditRows(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT target FROM audit WHERE action = 'import.run' ORDER BY id")
    .all()
    .map((row) => String(row.target));
}

function relativeFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = join(dir, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        walk(absolute);
        continue;
      }
      found.push(relative(root, absolute).split(sep).join("/"));
    }
  };
  walk(root);
  found.sort();
  return found;
}

function treeContains(dir: string, needle: string): boolean {
  const bytes = Buffer.from(needle);
  const walk = (current: string): boolean => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) {
        if (walk(absolute)) return true;
        continue;
      }
      if (entry.isFile() && readFileSync(absolute).includes(bytes)) return true;
    }
    return false;
  };
  return walk(dir);
}

describe("Claude Code session import", () => {
  it("imports two finished Workers, then settles one step and appends one row", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const root = join(home, "claude");
    writeFiles(root, dataDir);
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    migrate(db);
    createBot(db, { id: "bot-test", name: "Test Bot" }, NOW);
    seedStoredRun(db);
    const main = mainId(db);

    try {
      const dryEvents: Progress[] = [];
      const dry = await importClaude(db, dataDir, root, NOW, true, dryEvents);
      expect(dry.report).toBe(expectedReport(3));
      expect(dry.folder).toBe("import/claude-code-2026-06-01");
      expect(existsSync(join(dataDir, "import"))).toBe(false);
      expect(count(db, "SELECT count(*) AS n FROM workers")).toBe(0);
      expect(dryEvents.some((event) => event.stage === "writing")).toBe(false);

      const firstEvents: Progress[] = [];
      const first = await importClaude(db, dataDir, root, NOW, false, firstEvents);
      expect(first.report).toBe(dry.report);
      expect(first.folder).toBe(dry.folder);
      expect(readFileSync(join(dataDir, first.folder, "report.md"), "utf8")).toBe(first.report);
      expect(writingClosed(firstEvents)).toBe(true);
      expect(sourceIds(db)).toEqual(firstSources());
      expect(count(db, "SELECT count(*) AS n FROM workers")).toBe(2);
      expect(count(db, "SELECT count(*) AS n FROM workers WHERE seen != 1")).toBe(0);
      expect(count(db, "SELECT count(*) AS n FROM workers WHERE capabilities != '[\"transcript\"]'")).toBe(0);
      expect(count(db, "SELECT count(*) AS n FROM workers WHERE status != 'done' OR kind != 'local-agent' OR engine != 'claude'")).toBe(0);
      expect(count(db, "SELECT count(*) AS n FROM workers WHERE turn_id IS NOT NULL")).toBe(0);
      expect(count(db, "SELECT count(*) AS n FROM turns")).toBe(0);
      expect(count(db, "SELECT count(*) AS n FROM messages WHERE raw IS NOT NULL")).toBe(0);
      expect(count(db, "SELECT count(*) AS n FROM conversations WHERE unread_count != 0")).toBe(0);
      expect(count(db, "SELECT count(*) AS n FROM messages WHERE conversation_id = ?", main)).toBe(0);
      expect(count(db, "SELECT count(*) AS n FROM messages WHERE json_extract(data, '$.extra.run') IS NOT NULL")).toBe(1);
      expect(secretHits(db)).toBe(0);
      expect(treeHas(dataDir, SECRET)).toBe(false);
      expect(treeHas(dataDir, SUBAGENT)).toBe(false);
      expect(treeHas(dataDir, SPILL)).toBe(false);
      expect(first.report).not.toContain(SECRET);
      expect(first.report).not.toContain("Add a test");
      expect(first.report).not.toContain(SUBAGENT);
      for (const target of auditTargets(db)) {
        expect(target).not.toContain(SECRET);
        expect(target).not.toContain(home);
      }
      expect(eventTypes(db)).not.toContain("notice");
      expect(eventTypes(db)).not.toContain("worker-notice");
      expect(eventTypes(db)).not.toContain("turn");

      const parser = workerBySource(db, PARSER);
      const build = workerBySource(db, BUILD);
      expect(parser).toMatchObject({
        bot: "bot-test",
        conversation: main,
        turn: null,
        kind: "local-agent",
        engine: "claude",
        prompt: "Add a test for the parser",
        status: "done",
        title: "Parser test",
        seen: true,
        device: "dev-1",
        folder: "/home/test/demo",
        capabilities: ["transcript"],
        links: { prUrl: PULL_9 },
        startedAt: USER_AT,
        updatedAt: TOOL_AT,
      });
      expect(parser.links).not.toEqual({ prUrl: PULL_2 });
      expect(build).toMatchObject({
        bot: "bot-test",
        conversation: main,
        turn: null,
        kind: "local-agent",
        engine: "claude",
        prompt: BUILD_PROMPT,
        status: "done",
        title: "Build fix",
        seen: true,
        device: "dev-1",
        folder: "/home/test/other",
        capabilities: ["transcript"],
        links: null,
        startedAt: BUILD_USER_AT,
        updatedAt: BUILD_REPLY_AT,
      });
      expect(titles(db)).not.toContain("Should not import");
      expect(titles(db)).not.toContain("Old title");
      expect(prompts(db).some((prompt) => prompt.includes("20260102-0304-other"))).toBe(false);
      expect(prompts(db).some((prompt) => prompt.includes("20260102-0304-parser"))).toBe(false);

      const parserRows = rowsOf(db, parser.transcript);
      expect(messageSources(db, parser.transcript)).toEqual([
        `claude-code:${PARSER}:u-1:0`,
        `claude-code:${PARSER}:a-1:0`,
      ]);
      const parserUser = userMessage(parserRows[0]);
      const parserStep = stepMessage(parserRows[1]);
      expect(parserUser).toMatchObject({ text: "Add a test for the parser", createdAt: USER_AT, seq: 1 });
      expect(parserStep).toMatchObject({
        tool: "Read",
        status: "running",
        summary: STEP_SUMMARY,
        createdAt: TOOL_AT,
        seq: 2,
      });
      expect(parserRows[1]?.step).toMatchObject({ callId: "tu_1", status: "running", summary: STEP_SUMMARY });
      expect(readThrough(db, parser.transcript)).toEqual({ read: 2, last: 2 });

      const buildRows = rowsOf(db, build.transcript);
      expect(messageSources(db, build.transcript)).toEqual([
        `claude-code:${BUILD}:u-9:0`,
        `claude-code:${BUILD}:a-9:0`,
      ]);
      expect(userMessage(buildRows[0])).toMatchObject({ text: BUILD_PROMPT, createdAt: BUILD_USER_AT, seq: 1 });
      expect(assistantMessage(buildRows[1])).toMatchObject({ text: "The build passes.", createdAt: BUILD_REPLY_AT, seq: 2 });
      expect(count(db, "SELECT count(*) AS n FROM messages WHERE text LIKE '%compacted away%' OR text LIKE '%system-reminder%'")).toBe(0);

      const buildWorker = snapshot(db, "SELECT title, prompt, folder, links, started_at, updated_at, seen, status, capabilities, transcript_conversation_id FROM workers WHERE id = ?", build.id);
      const buildMessages = snapshot(db, "SELECT id, seq, kind, text, data, created_at, raw FROM messages WHERE conversation_id = ? ORDER BY seq", build.transcript);
      const keptUser = snapshot(db, "SELECT id, seq, kind, text, data, created_at, raw FROM messages WHERE id = ?", parserUser.id);
      const keptStep = snapshot(db, "SELECT id, seq, text, created_at, raw FROM messages WHERE id = ?", parserStep.id);

      appendFileSync(join(root, "projects", PROJECT, `${PARSER}.jsonl`), parserAppend());
      const secondEvents: Progress[] = [];
      const second = await importClaude(db, dataDir, root, SECOND, false, secondEvents);
      expect(second.report).toBe(expectedReport(4));
      expect(second.folder).toBe(first.folder);
      expect(writingClosed(secondEvents)).toBe(true);
      expect(sourceIds(db)).toEqual(secondSources());
      expect(count(db, "SELECT count(*) AS n FROM import_sources WHERE source_id LIKE '%:u-2:%'")).toBe(0);
      expect(secretHits(db)).toBe(0);
      expect(treeHas(dataDir, SECRET)).toBe(false);
      expect(readFileSync(join(root, "projects", PROJECT, `${BUILD}.jsonl`), "utf8")).toContain(`token=${SECRET}`);
      expect(readFileSync(join(root, "projects", PROJECT, PARSER, "subagents", "agent-1.jsonl"), "utf8")).toContain(SUBAGENT);

      const grown = workerBySource(db, PARSER);
      expect(grown.id).toBe(parser.id);
      expect(grown).toMatchObject({
        title: "Parser test",
        prompt: "Add a test for the parser",
        folder: "/home/test/demo",
        links: { prUrl: PULL_9 },
        startedAt: USER_AT,
        updatedAt: REPLY_AT,
        seen: true,
        capabilities: ["transcript"],
        status: "done",
      });
      expect(grown.updatedAt).not.toBe(SECOND);
      const grownRows = rowsOf(db, grown.transcript);
      expect(grownRows).toHaveLength(3);
      expect(userMessage(grownRows[0]).id).toBe(parserUser.id);
      expect(snapshot(db, "SELECT id, seq, kind, text, data, created_at, raw FROM messages WHERE id = ?", parserUser.id)).toBe(keptUser);
      const settled = stepMessage(grownRows[1]);
      expect(settled.id).toBe(parserStep.id);
      expect(settled.status).toBe("done");
      expect(settled.summary).toBe(STEP_SUMMARY);
      expect(settled.createdAt).toBe(TOOL_AT);
      expect(snapshot(db, "SELECT id, seq, text, created_at, raw FROM messages WHERE id = ?", parserStep.id)).toBe(keptStep);
      expect(grownRows[1]?.step?.status).toBe("done");
      const reply = assistantMessage(grownRows[2]);
      expect(reply).toMatchObject({ text: "Added parse.test.ts.", createdAt: REPLY_AT, seq: 3 });
      expect(messageSources(db, grown.transcript)).toEqual([
        `claude-code:${PARSER}:u-1:0`,
        `claude-code:${PARSER}:a-1:0`,
        `claude-code:${PARSER}:a-2:0`,
      ]);
      expect(grownRows.every((row) => row.message.createdAt !== RESULT_AT)).toBe(true);
      expect(readThrough(db, grown.transcript)).toEqual({ read: 3, last: 3 });
      expect(snapshot(db, "SELECT title, prompt, folder, links, started_at, updated_at, seen, status, capabilities, transcript_conversation_id FROM workers WHERE id = ?", build.id)).toBe(buildWorker);
      expect(snapshot(db, "SELECT id, seq, kind, text, data, created_at, raw FROM messages WHERE conversation_id = ? ORDER BY seq", build.transcript)).toBe(buildMessages);
      expect(count(db, "SELECT count(*) AS n FROM turns")).toBe(0);
      expect(count(db, "SELECT count(*) AS n FROM conversations WHERE unread_count != 0")).toBe(0);
      expect(count(db, "SELECT count(*) AS n FROM messages WHERE conversation_id = ?", main)).toBe(0);
      expect(eventTypes(db)).not.toContain("notice");
      expect(eventTypes(db)).not.toContain("worker-notice");

      const settledWorker = snapshot(db, "SELECT title, prompt, folder, links, started_at, updated_at, seen, status, capabilities, transcript_conversation_id FROM workers WHERE id = ?", grown.id);
      const settledMessages = snapshot(db, "SELECT id, seq, kind, text, data, created_at, raw FROM messages WHERE conversation_id = ? ORDER BY seq", grown.transcript);
      const sourcesBefore = snapshot(db, "SELECT kind, source_id, row_id FROM import_sources ORDER BY kind, source_id");
      const seqBefore = newestEvent(db);
      const third = await importClaude(db, dataDir, root, THIRD, false, []);
      expect(third.report).toBe(second.report);
      expect(third.folder).toBe(second.folder);
      expect(snapshot(db, "SELECT title, prompt, folder, links, started_at, updated_at, seen, status, capabilities, transcript_conversation_id FROM workers WHERE id = ?", grown.id)).toBe(settledWorker);
      expect(snapshot(db, "SELECT id, seq, kind, text, data, created_at, raw FROM messages WHERE conversation_id = ? ORDER BY seq", grown.transcript)).toBe(settledMessages);
      expect(snapshot(db, "SELECT kind, source_id, row_id FROM import_sources ORDER BY kind, source_id")).toBe(sourcesBefore);
      expect(newestEvent(db)).toBe(seqBefore);
      expect(count(db, "SELECT count(*) AS n FROM turns")).toBe(0);

      db.prepare("DELETE FROM workers WHERE id = ?").run(parser.id);
      const fourth = await importClaude(db, dataDir, root, THIRD, false, []);
      expect(fourth.report).toBe(second.report);
      expect(readStoredWorker(db, parser.id)).toBeNull();
      expect(count(db, "SELECT count(*) AS n FROM workers")).toBe(1);
      expect(workerBySource(db, BUILD).id).toBe(build.id);
      const mapped = db.prepare("SELECT row_id FROM import_sources WHERE kind = 'worker' AND source_id = ?").get(`claude-code:${PARSER}`);
      if (mapped === undefined) throw new Error("deleted worker source is missing");
      expect(text(mapped, "row_id")).toBe(parser.id);
    } finally {
      db.close();
    }
  });
});

interface Progress {
  readonly stage: ImportStage;
  readonly done: number;
  readonly total: number;
}

async function importClaude(
  db: DatabaseSync,
  dataDir: string,
  root: string,
  now: string,
  dryRun: boolean,
  events: Progress[],
): Promise<{ report: string; folder: string }> {
  return runAgentImport({
    db,
    dataDir,
    now,
    actor: "local",
    source: agentSource("claude-code"),
    deviceId: "dev-1",
    root,
    exportDir: null,
    dryRun,
    botId: "bot-test",
    emit(stage, done, total) {
      events.push({ stage, done, total });
    },
  });
}

function writingClosed(events: readonly Progress[]): boolean {
  const writing = events.filter((event) => event.stage === "writing");
  const last = writing.at(-1);
  return last !== undefined && last.done === last.total && writing[0]?.done === 0;
}

const WORKER_COLUMNS = `id, bot_id, conversation_id, turn_id, kind, engine, prompt, status, title, progress, activity,
  stop_requested, seen, device_id, folder, placement_reason, tmux_target, transcript_conversation_id,
  capabilities, links, started_at, updated_at, model`;

function readStoredWorker(db: DatabaseSync, id: string): Worker | null {
  const row = db.prepare(`SELECT ${WORKER_COLUMNS} FROM workers WHERE id = ?`).get(id);
  if (row === undefined) return null;
  const model = textOrNull(row, "model");
  const parsed = parse(workerSchema, {
    id: text(row, "id"),
    bot: text(row, "bot_id"),
    conversation: text(row, "conversation_id"),
    turn: textOrNull(row, "turn_id"),
    kind: text(row, "kind"),
    engine: textOrNull(row, "engine"),
    prompt: text(row, "prompt"),
    status: text(row, "status"),
    title: text(row, "title"),
    progress: textOrNull(row, "progress"),
    activity: textOrNull(row, "activity"),
    stopRequested: int(row, "stop_requested") === 1,
    seen: int(row, "seen") === 1,
    device: textOrNull(row, "device_id"),
    folder: textOrNull(row, "folder"),
    placement: textOrNull(row, "placement_reason"),
    tmux: textOrNull(row, "tmux_target"),
    transcript: textOrNull(row, "transcript_conversation_id"),
    capabilities: json(row, "capabilities"),
    links: jsonOrNull(row, "links"),
    startedAt: text(row, "started_at"),
    updatedAt: text(row, "updated_at"),
    ...(model === null ? {} : { model }),
  });
  if (!parsed.ok) throw new Error("stored worker does not match the protocol");
  return parsed.value;
}

function workerBySource(db: DatabaseSync, sessionId: string): Worker {
  const row = db.prepare("SELECT row_id FROM import_sources WHERE kind = 'worker' AND source_id = ?").get(`claude-code:${sessionId}`);
  if (row === undefined) throw new Error(`missing worker ${sessionId}`);
  const worker = readStoredWorker(db, text(row, "row_id"));
  if (worker === null) throw new Error(`worker ${sessionId} is not stored`);
  return worker;
}

function mainId(db: DatabaseSync): string {
  const row = db.prepare("SELECT id FROM conversations WHERE bot_id = 'bot-test' AND kind = 'main'").get();
  if (row === undefined) throw new Error("missing main conversation");
  return text(row, "id");
}

function rowsOf(db: DatabaseSync, conversationId: string | null): StoredMessage[] {
  if (conversationId === null) throw new Error("missing transcript");
  return listStoredMessages(db, conversationId);
}

function userMessage(row: StoredMessage | undefined): Extract<StoredMessage["message"], { kind: "user" }> {
  if (row === undefined || row.message.kind !== "user") throw new Error("expected a user row");
  return row.message;
}

function assistantMessage(row: StoredMessage | undefined): Extract<StoredMessage["message"], { kind: "assistant" }> {
  if (row === undefined || row.message.kind !== "assistant") throw new Error("expected an assistant row");
  return row.message;
}

function stepMessage(row: StoredMessage | undefined): Extract<StoredMessage["message"], { kind: "step" }> {
  if (row === undefined || row.message.kind !== "step") throw new Error("expected a step");
  return row.message;
}

function messageSources(db: DatabaseSync, conversationId: string | null): string[] {
  if (conversationId === null) throw new Error("missing transcript");
  return db
    .prepare(
      `SELECT s.source_id AS source_id
       FROM messages m
       JOIN import_sources s ON s.kind = 'message' AND s.row_id = m.id
       WHERE m.conversation_id = ?
       ORDER BY m.seq`,
    )
    .all(conversationId)
    .map((row) => text(row, "source_id"));
}

function sourceIds(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT kind || ' ' || source_id AS id FROM import_sources ORDER BY kind, source_id")
    .all()
    .map((row) => text(row, "id"));
}

function firstSources(): string[] {
  return [
    `conversation claude-code:${PARSER}`,
    `conversation claude-code:${BUILD}`,
    "file claude-code:report",
    `message claude-code:${PARSER}:a-1:0`,
    `message claude-code:${PARSER}:u-1:0`,
    `message claude-code:${BUILD}:a-9:0`,
    `message claude-code:${BUILD}:u-9:0`,
    `worker claude-code:${PARSER}`,
    `worker claude-code:${BUILD}`,
  ];
}

function secondSources(): string[] {
  return [
    `conversation claude-code:${PARSER}`,
    `conversation claude-code:${BUILD}`,
    "file claude-code:report",
    `message claude-code:${PARSER}:a-1:0`,
    `message claude-code:${PARSER}:a-2:0`,
    `message claude-code:${PARSER}:u-1:0`,
    `message claude-code:${BUILD}:a-9:0`,
    `message claude-code:${BUILD}:u-9:0`,
    `worker claude-code:${PARSER}`,
    `worker claude-code:${BUILD}`,
  ];
}

function readThrough(db: DatabaseSync, conversationId: string | null): { read: number; last: number } {
  if (conversationId === null) throw new Error("missing transcript");
  const row = db
    .prepare(
      `SELECT read_through_seq AS read_seq,
              (SELECT coalesce(max(seq), 0) FROM messages WHERE conversation_id = conversations.id) AS last_seq
       FROM conversations WHERE id = ?`,
    )
    .get(conversationId);
  if (row === undefined) throw new Error("missing conversation");
  return { read: int(row, "read_seq"), last: int(row, "last_seq") };
}

function count(db: DatabaseSync, sql: string, ...args: string[]): number {
  const row = db.prepare(sql).get(...args);
  if (row === undefined) throw new Error("count missing");
  return int(row, "n");
}

function snapshot(db: DatabaseSync, sql: string, ...args: readonly (string | null)[]): string {
  return JSON.stringify(db.prepare(sql).all(...args));
}

function newestEvent(db: DatabaseSync): number {
  const row = db.prepare("SELECT coalesce(max(seq), 0) AS n FROM events").get();
  if (row === undefined) throw new Error("events missing");
  return int(row, "n");
}

function titles(db: DatabaseSync): string[] {
  return db.prepare("SELECT title FROM workers").all().map((row) => text(row, "title"));
}

function prompts(db: DatabaseSync): string[] {
  return db.prepare("SELECT prompt FROM workers").all().map((row) => text(row, "prompt"));
}

function eventTypes(db: DatabaseSync): string[] {
  return db.prepare("SELECT DISTINCT type FROM events").all().map((row) => text(row, "type"));
}

function auditTargets(db: DatabaseSync): string[] {
  return db.prepare("SELECT target FROM audit").all().map((row) => text(row, "target"));
}

function secretHits(db: DatabaseSync): number {
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM (
         SELECT text AS body FROM messages
         UNION ALL SELECT data FROM messages
         UNION ALL SELECT prompt FROM workers
         UNION ALL SELECT title FROM workers
         UNION ALL SELECT coalesce(target, '') FROM audit
       ) WHERE body LIKE ?`,
    )
    .get(`%${SECRET}%`);
  if (row === undefined) throw new Error("secret query failed");
  return int(row, "n");
}

function treeHas(dir: string, needle: string): boolean {
  if (!existsSync(dir)) return false;
  const bytes = Buffer.from(needle);
  const walk = (current: string): boolean => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) {
        if (walk(absolute)) return true;
        continue;
      }
      if (!entry.isFile()) continue;
      if (readFileSync(absolute).includes(bytes)) return true;
    }
    return false;
  };
  return walk(dir);
}

function expectedReport(messages: number): string {
  const countText = String(messages);
  return [
    "| Kind | Source | Imported |",
    "| --- | --- | --- |",
    "| sessions | 4 | 2 |",
    `| messages | ${countText} | ${countText} |`,
    "| steps | 1 | 1 |",
    "| memory files | 0 | 0 |",
    "| skills | 0 | 0 |",
    "",
    "Skipped:",
    `- compaction ${BUILD}:4: compacted`,
    `- session ${WORKER}: a Classify Worker`,
    `- session ${STORED}: a Classify Worker`,
    `- subagent ${PARSER}/agent-1: subagents are not imported`,
    `- transcript projects/${PROJECT}/${BUILD}.jsonl:5: did not parse`,
  ].join("\n").concat("\n");
}

function seedStoredRun(db: DatabaseSync): void {
  db.prepare(
    "INSERT INTO conversations (id, bot_id, kind, title, created_at) VALUES ('conv-live', 'bot-test', 'worker', 'Live', ?)",
  ).run(NOW);
  insertMessage(db, {
    id: "msg-live",
    conversationId: "conv-live",
    kind: "user",
    authorBotId: null,
    turnId: null,
    text: "stored run",
    data: { extra: { run: "20260102-0304-other" } },
    createdAt: NOW,
    unread: false,
  });
}

function writeFiles(root: string, dataDir: string): void {
  const project = join(root, "projects", PROJECT);
  mkdirSync(join(project, PARSER, "subagents"), { recursive: true });
  mkdirSync(join(project, PARSER, "tool-results"), { recursive: true });
  writeFileSync(join(project, `${PARSER}.jsonl`), parserPartial());
  writeFileSync(join(project, `${BUILD}.jsonl`), buildFile());
  writeFileSync(join(project, `${WORKER}.jsonl`), workerFile(dataDir));
  writeFileSync(join(project, `${STORED}.jsonl`), storedFile());
  writeFileSync(join(project, PARSER, "subagents", "agent-1.jsonl"), `${SUBAGENT}\n`);
  writeFileSync(join(project, PARSER, "tool-results", "spill.jsonl"), `${SPILL}\n`);
  writeFileSync(join(root, "settings.json"), `token=${SECRET}\n`);
  writeFileSync(join(root, "history.jsonl"), `token=${SECRET}\n`);
}

function parserPartial(): string {
  return [
    record({ type: "ai-title", sessionId: PARSER, aiTitle: "Old title" }),
    userLine(PARSER, "u-1", USER_AT, "/home/test/demo", "Add a test for the parser"),
    record({
      type: "assistant",
      uuid: "a-1",
      sessionId: PARSER,
      timestamp: TOOL_AT,
      message: {
        id: "msg_1",
        role: "assistant",
        content: [{ type: "tool_use", id: "tu_1", name: "Read", input: { file_path: "/home/test/demo/parse.ts" } }],
        stop_reason: "tool_use",
      },
    }),
    record({ type: "pr-link", sessionId: PARSER, prUrl: PULL_2 }),
    record({ type: "pr-link", sessionId: PARSER, prUrl: PULL_9 }),
    record({ type: "ai-title", sessionId: PARSER, aiTitle: "Parser test" }),
  ].join("");
}

function parserAppend(): string {
  return [
    record({
      type: "user",
      uuid: "u-2",
      sessionId: PARSER,
      timestamp: RESULT_AT,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_1", content: "file contents" }] },
    }),
    record({
      type: "assistant",
      uuid: "a-2",
      sessionId: PARSER,
      timestamp: REPLY_AT,
      message: {
        id: "msg_2",
        role: "assistant",
        content: [{ type: "text", text: "Added parse.test.ts." }],
        stop_reason: "end_turn",
      },
    }),
  ].join("");
}

function buildFile(): string {
  return [
    record({ type: "summary", summary: "Build fix", leafUuid: "u-9" }),
    userLine(BUILD, "u-9", BUILD_USER_AT, "/home/test/other", `Fix the failing build\ntoken=${SECRET}`),
    record({ type: "user", uuid: "u-skip", sessionId: BUILD, message: { role: "user", content: "<system-reminder>note" } }),
    record({
      type: "user",
      uuid: "u-compact",
      sessionId: BUILD,
      isCompactSummary: true,
      message: { role: "user", content: "compacted away" },
    }),
    "not json\n",
    record({ type: "mode", mode: "plan" }),
    record({
      type: "assistant",
      uuid: "a-9",
      sessionId: BUILD,
      timestamp: BUILD_REPLY_AT,
      message: {
        id: "msg_9",
        role: "assistant",
        content: [{ type: "text", text: "The build passes." }],
        stop_reason: "end_turn",
      },
    }),
  ].join("");
}

function workerFile(dataDir: string): string {
  const named = join(dataDir, "runs", "20260102-0304-parser", "result.md");
  return [
    userLine(WORKER, "u-m", USER_AT, "/home/test/demo", `See ${named}`),
    record({ type: "ai-title", sessionId: WORKER, aiTitle: "Should not import" }),
  ].join("");
}

function storedFile(): string {
  return userLine(STORED, "u-s", USER_AT, "/home/test/demo", "Look at /20260102-0304-other/result.md");
}

function userLine(sessionId: string, uuid: string, timestamp: string, cwd: string, content: unknown): string {
  return record({ type: "user", uuid, sessionId, timestamp, cwd, message: { role: "user", content } });
}

function record(value: Record<string, unknown>): string {
  return `${JSON.stringify(value)}\n`;
}
