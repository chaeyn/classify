import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ImportStage } from "@chaeyn/classify-protocol";
import { createBot } from "../../bots/bots.js";
import { migrate, openDatabase } from "../../db/database.js";
import { DATABASE_FILENAME } from "../../daemon/paths.js";
import { text } from "../../db/rows.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { agentSource } from "./registry.js";
import { runAgentImport, type RunAgentImportInput } from "./run.js";
import {
  BOT_ID,
  DEVICE_ID,
  SECRETS,
  claudeCounts,
  codexCounts,
  grokCounts,
  writeClaudeFixture,
  writeCodexFixture,
  writeGrokFixture,
  type CountExpectation,
  type GrokFixture,
} from "./fixtures.test-util.js";

const NOW = "2026-01-02T03:04:05.000Z";
const COUNT_ROW = /^\| (.+) \| (\d+) \| (\d+) \|$/;
const SKIPPED_LINE = /^- (\S+) (.+): (\S.*)$/;

const REQUIRED_KINDS: Readonly<Record<string, readonly string[]>> = {
  "claude-code": ["session", "subagent", "compaction", "transcript", "skill", "file", "secret"],
  codex: ["session", "transcript", "skill", "file", "secret"],
  "grok-bot": ["bot", "routine", "skill", "file", "secret", "trigger", "group"],
};

const EXPLAINED_BY: Readonly<Record<string, readonly string[]>> = {
  sessions: ["session"],
  "memory files": ["file", "secret"],
  skills: ["skill", "secret", "file"],
  bots: ["bot", "file"],
  memories: ["secret"],
  facts: ["secret", "file"],
  "episodic days": ["file", "secret"],
  routines: ["routine", "secret"],
};

afterEach(() => {
  removeTempHomes();
});

describe("agent import rehearsal", () => {
  it("rehearses claude-code", async () => {
    const { home, dataDir } = tempHome();
    const root = join(home, "claude");
    const db = openDb(dataDir);
    createBot(db, { id: BOT_ID, name: "Test Bot" }, NOW);
    writeClaudeFixture(root, dataDir);
    try {
      await rehearse(db, dataDir, "claude-code", claudeCounts, { root, exportDir: null, bundle: null });
    } finally {
      db.close();
    }
  });

  it("rehearses codex", async () => {
    const { home, dataDir } = tempHome();
    const root = join(home, "codex");
    const db = openDb(dataDir);
    createBot(db, { id: BOT_ID, name: "Test Bot" }, NOW);
    writeCodexFixture(root, dataDir);
    try {
      await rehearse(db, dataDir, "codex", codexCounts, { root, exportDir: null, bundle: null });
    } finally {
      db.close();
    }
  });

  it("rehearses grok-bot, including the bundle and the fallbacks", async () => {
    const { home, dataDir } = tempHome();
    const db = openDb(dataDir);
    const fixture = writeGrokFixture(home, dataDir);
    try {
      await rehearse(db, dataDir, "grok-bot", grokCounts, fixture);
    } finally {
      db.close();
    }
  });
});

async function rehearse(
  db: DatabaseSync,
  dataDir: string,
  source: "claude-code" | "codex" | "grok-bot",
  expected: readonly CountExpectation[],
  place: GrokFixture | { readonly root: string; readonly exportDir: null; readonly bundle: null },
): Promise<void> {
  const before = digestInputs(place);
  const events: Progress[] = [];
  const dry = await runAgentImport(input(db, dataDir, source, place, true, events));
  expect(existsSync(join(dataDir, "import")), "a dry run leaves no import folder").toBe(false);
  expect(events.some((event) => event.stage === "writing")).toBe(false);
  events.length = 0;
  const real = await runAgentImport(input(db, dataDir, source, place, false, events));
  expect(real.report).toBe(dry.report);
  expect(real.folder).toBe(dry.folder);
  expect(existsSync(join(dataDir, real.folder, "staging"))).toBe(false);
  const againEvents: Progress[] = [];
  const counts = tableCounts(db);
  const again = await runAgentImport(input(db, dataDir, source, place, false, againEvents));
  expect(again.report).toBe(dry.report);
  expect(again.folder).toBe(real.folder);
  expect(tableCounts(db)).toEqual(counts);
  expect(digestInputs(place)).toBe(before);
  expect(countRows(dry.report)).toEqual(expected);
  const skipped = skippedLines(dry.report);
  const kinds = new Set(skipped.map((line) => line.kind));
  for (const kind of REQUIRED_KINDS[source] ?? []) {
    expect(kinds.has(kind), `${source} report is missing a ${kind} skip`).toBe(true);
  }
  for (const line of sectionLines(dry.report)) expect(skippedLine(line), line).not.toBeNull();
  for (const row of countRows(dry.report)) {
    if (row.source === row.imported) continue;
    const kinds = EXPLAINED_BY[row.kind];
    const explained = kinds !== undefined && skipped.some((line) => kinds.includes(line.kind));
    expect(explained, `${row.kind} differs with no skipped line that explains it`).toBe(true);
  }
  const log = auditTargets(db).join("\n");
  for (const secret of SECRETS) {
    expect(dry.report, secret).not.toContain(secret);
    expect(log, secret).not.toContain(secret);
    expect(JSON.stringify(events), secret).not.toContain(secret);
    expect(JSON.stringify(againEvents), secret).not.toContain(secret);
    expect(treeHas(dataDir, secret), secret).toBe(false);
  }
}

interface Progress {
  readonly stage: ImportStage;
  readonly done: number;
  readonly total: number;
}

function input(
  db: DatabaseSync,
  dataDir: string,
  source: "claude-code" | "codex" | "grok-bot",
  place: { readonly root: string | null; readonly exportDir: string | null; readonly bundle: string | null },
  dryRun: boolean,
  events: Progress[],
): RunAgentImportInput {
  return {
    db,
    dataDir,
    now: NOW,
    actor: "local",
    source: agentSource(source),
    deviceId: DEVICE_ID,
    root: place.root,
    exportDir: place.exportDir,
    bundle: place.bundle,
    dryRun,
    botId: source === "grok-bot" ? null : BOT_ID,
    emit(stage, done, total) {
      events.push({ stage, done, total });
    },
  };
}

function openDb(dataDir: string): DatabaseSync {
  mkdirSync(dataDir, { recursive: true });
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  migrate(db);
  return db;
}

interface CountRow {
  readonly kind: string;
  readonly source: number;
  readonly imported: number;
}

function countRows(report: string): CountRow[] {
  const rows: CountRow[] = [];
  for (const line of report.split("\n")) {
    const match = COUNT_ROW.exec(line);
    if (match === null) continue;
    const [, kind, source, imported] = match;
    if (kind === undefined || source === undefined || imported === undefined) continue;
    rows.push({ kind, source: Number(source), imported: Number(imported) });
  }
  return rows;
}

interface SkippedLine {
  readonly kind: string;
  readonly item: string;
  readonly reason: string;
}

function skippedLines(report: string): SkippedLine[] {
  const lines: SkippedLine[] = [];
  for (const line of sectionLines(report)) {
    const parsed = skippedLine(line);
    if (parsed !== null) lines.push(parsed);
  }
  return lines;
}

function skippedLine(line: string): SkippedLine | null {
  const match = SKIPPED_LINE.exec(line);
  if (match === null) return null;
  const [, kind, item, reason] = match;
  if (kind === undefined || item === undefined || reason === undefined) return null;
  const trimmedItem = item.trim();
  const trimmedReason = reason.trim();
  if (trimmedItem.length === 0 || trimmedReason.length === 0) return null;
  return { kind, item: trimmedItem, reason: trimmedReason };
}

function sectionLines(report: string): string[] {
  const out: string[] = [];
  let inside = false;
  for (const line of report.split("\n")) {
    if (line === "Skipped:") {
      inside = true;
      continue;
    }
    if (inside && line.startsWith("- ")) out.push(line);
  }
  return out;
}

function auditTargets(db: DatabaseSync): string[] {
  return db.prepare("SELECT target FROM audit").all().map((row) => text(row, "target"));
}

function tableCounts(db: DatabaseSync): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const name of ["bots", "messages", "conversations", "routines", "workers", "import_sources"]) {
    const row = db.prepare(`SELECT count(*) AS n FROM ${name}`).get();
    counts[name] = typeof row?.n === "number" ? row.n : 0;
  }
  return counts;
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

function digestInputs(place: {
  readonly root: string | null;
  readonly exportDir: string | null;
  readonly bundle: string | null;
}): string {
  const hash = createHash("sha256");
  if (place.root !== null) hash.update(digestTree(place.root));
  if (place.exportDir !== null) hash.update(digestTree(place.exportDir));
  if (place.bundle !== null && existsSync(place.bundle)) {
    hash.update("bundle\n");
    hash.update(readFileSync(place.bundle));
  }
  return hash.digest("hex");
}

function digestTree(dir: string): string {
  const hash = createHash("sha256");
  const walk = (current: string, prefix: string): void => {
    const entries = readdirSync(current, { withFileTypes: true }).slice();
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const relative = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
      const absolute = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        hash.update(`link ${relative}\n`);
        continue;
      }
      if (entry.isDirectory()) {
        walk(absolute, relative);
        continue;
      }
      if (!entry.isFile()) continue;
      hash.update(`file ${relative}\n`);
      hash.update(readFileSync(absolute));
    }
  };
  walk(dir, "");
  return hash.digest("hex");
}
