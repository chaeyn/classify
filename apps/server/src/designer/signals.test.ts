import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createBot } from "../bots/bots.js";
import { migrate, openDatabase } from "../db/database.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import {
  BOT_ID,
  SECRETS,
  writeClaudeFixture,
  writeCodexFixture,
  writeGrokFixture,
} from "../import/agents/fixtures.test-util.js";
import { agentSource } from "../import/agents/registry.js";
import { runAgentImport } from "../import/agents/run.js";
import { forgetSignalPacks, listSignalPacks, readSignalPayloads } from "./signals.js";

const NOW = "2026-01-02T03:04:05.000Z";
const LATER = "2026-02-03T04:05:06.000Z";

afterEach(() => {
  removeTempHomes();
});

describe("import signal packs", () => {
  it("writes the same Claude Code pack twice, without secrets, paths, messages, or step summaries", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const root = join(home, "claude");
    writeClaudeFixture(root, dataDir);
    writeFileSync(join(root, "CLAUDE.md"), "Standing notes.\n");
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    migrate(db);
    createBot(db, { id: BOT_ID, name: "Test Bot" }, NOW);
    try {
      await importClaude(db, dataDir, root, NOW);
      const first = signal(db, "claude-code");
      await importClaude(db, dataDir, root, LATER);
      const second = signal(db, "claude-code");
      expect(second).toBe(first);
      for (const secret of SECRETS) expect(first).not.toContain(secret);
      expect(first).not.toContain("/home/test");
      expect(first).not.toContain("Add a test for the parser");
      expect(first).not.toContain("file contents");
      expect(first).not.toContain("parse.ts");
      const payload = readSignalPayloads(db, [{ source: "claude-code", device: "dev-1" }])[0];
      expect(payload?.projects.map((project) => project.key)).toEqual(["claude-code:demo"]);
      const project = payload?.projects[0];
      expect(project?.sessions).toBe(1);
      expect(project?.taskKinds).toEqual({ bugfix: 0, ui: 0, docs: 0, deploy: 0, research: 0 });
      expect(project?.tools).toEqual([{ name: "Read", sessions: 1 }]);
      expect(project?.files.agentFiles).toEqual(["CLAUDE.md"]);
      expect(project?.files.memoryFiles).toBe(1);
      expect(project?.attach.sessions).toEqual(["claude-code:00000000-0000-4000-8000-000000000001"]);
      expect(project?.attach.memory).toEqual(["memory/imported/claude-code/demo/topic.md"]);
      expect(listSignalPacks(db)[0]?.projects[0]).not.toHaveProperty("attach");
      expect(forgetSignalPacks(db, { source: "claude-code" })).toBe(1);
      expect(listSignalPacks(db)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("writes the same Codex pack twice", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const root = join(home, "codex");
    writeCodexFixture(root, dataDir);
    writeFileSync(join(root, "AGENTS.md"), "Codex instructions.\n");
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    migrate(db);
    createBot(db, { id: BOT_ID, name: "Test Bot" }, NOW);
    try {
      await importCodex(db, dataDir, root, NOW);
      const first = signal(db, "codex");
      await importCodex(db, dataDir, root, LATER);
      expect(signal(db, "codex")).toBe(first);
      for (const secret of SECRETS) expect(first).not.toContain(secret);
      expect(first).not.toContain("/home/test");
      const project = readSignalPayloads(db, [{ source: "codex", device: "dev-1" }])[0]?.projects[0];
      expect(project?.key).toBe("codex:demo");
      expect(project?.sessions).toBe(1);
      expect(project?.taskKinds.bugfix).toBe(1);
      expect(project?.tools.map((tool) => tool.name)).toContain("exec_command");
      expect(project?.files.agentFiles).toEqual(["AGENTS.md"]);
    } finally {
      db.close();
    }
  });

  it("writes the same Grok Bot pack twice, including routines and memory paths", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const fixture = writeGrokFixture(home, dataDir);
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    migrate(db);
    try {
      await importGrok(db, dataDir, fixture, NOW);
      const first = signal(db, "grok-bot");
      await importGrok(db, dataDir, fixture, LATER);
      expect(signal(db, "grok-bot")).toBe(first);
      for (const secret of SECRETS) expect(first).not.toContain(secret);
      expect(first).not.toContain(home);
      const payload = readSignalPayloads(db, [{ source: "grok-bot", device: "dev-1" }])[0];
      expect(payload?.projects.length).toBeGreaterThan(0);
      const desk = payload?.projects.find((project) => project.name === "desk");
      expect(desk).toBeDefined();
      expect(desk?.key).toBe("grok-bot:desk");
      const scheduled = payload?.projects.find((project) => project.schedule !== null);
      expect(scheduled).toBeDefined();
      expect(scheduled?.attach.routines.length).toBeGreaterThan(0);
      expect(
        payload?.projects.some((project) =>
          project.attach.memory.some((path) => path === "memory/facts.md" || path.startsWith("memory/episodic/")),
        ),
      ).toBe(true);
    } finally {
      db.close();
    }
  });

  it("writes no row for a dry run or an empty plan", async () => {
    const { home, dataDir } = tempHome();
    mkdirSync(dataDir, { recursive: true });
    const root = join(home, "claude");
    writeClaudeFixture(root, dataDir);
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    migrate(db);
    createBot(db, { id: BOT_ID, name: "Test Bot" }, NOW);
    try {
      await importClaude(db, dataDir, root, NOW, true);
      expect(listSignalPacks(db)).toEqual([]);
      const empty = join(home, "empty");
      mkdirSync(empty, { recursive: true });
      await importClaude(db, dataDir, empty, NOW);
      expect(listSignalPacks(db)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

function signal(db: DatabaseSync, source: string): string {
  const row = db.prepare("SELECT payload FROM import_signals WHERE source = ? AND device = 'dev-1'").get(source);
  if (row === undefined || typeof row.payload !== "string") throw new Error("missing signal pack");
  return row.payload;
}

async function importClaude(
  db: DatabaseSync,
  dataDir: string,
  root: string,
  now: string,
  dryRun = false,
): Promise<void> {
  await runAgentImport({
    db,
    dataDir,
    now,
    actor: "local",
    source: agentSource("claude-code"),
    deviceId: "dev-1",
    root,
    exportDir: null,
    dryRun,
    botId: BOT_ID,
    emit() {},
  });
}

async function importCodex(
  db: DatabaseSync,
  dataDir: string,
  root: string,
  now: string,
): Promise<void> {
  await runAgentImport({
    db,
    dataDir,
    now,
    actor: "local",
    source: agentSource("codex"),
    deviceId: "dev-1",
    root,
    exportDir: null,
    dryRun: false,
    botId: BOT_ID,
    emit() {},
  });
}

async function importGrok(
  db: DatabaseSync,
  dataDir: string,
  fixture: { readonly root: string; readonly exportDir: string; readonly bundle: string },
  now: string,
): Promise<void> {
  await runAgentImport({
    db,
    dataDir,
    now,
    actor: "local",
    source: agentSource("grok-bot"),
    deviceId: "dev-1",
    root: fixture.root,
    exportDir: fixture.exportDir,
    bundle: fixture.bundle,
    dryRun: false,
    botId: null,
    emit() {},
  });
}