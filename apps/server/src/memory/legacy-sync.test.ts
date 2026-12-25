import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readMemoryText, writeMemoryText } from "../bots/files.js";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import { botMemoryFolder } from "../permissions/paths.js";
import {
  importAllLegacyBotMemories,
  importLegacyBotMemory,
  mirrorBotMemoryFiles,
} from "./legacy-sync.js";
import { insertMemoryRecord, listMemoryRecords } from "./records.js";
import { BOT, openWorld, WORLD_NOW, writeFacts, type World } from "./world.test-util.js";

const worlds: World[] = [];

afterEach(() => {
  for (const world of worlds.splice(0)) world.db.close();
  removeTempDirs();
});

async function makeWorld(): Promise<World> {
  const world = await openWorld();
  worlds.push(world);
  return world;
}

describe("legacy memory import and one-way markdown mirror", () => {
  it("imports facts.md and superseded.md idempotently without modifying legacy files", async () => {
    const world = await makeWorld();
    const folder = botMemoryFolder(world.dataDir, BOT);
    const originalFacts = [
      "# Workspace",
      "- Staging server is heron-box (as of 2026-10-01)",
      "- Team meets on Tuesdays (as of 2026-08-01) (superseded 2026-10-01)",
      "- ~~Old coffee vendor~~",
      "- API token: ghp_1234567890abcdefghij1234567890",
      "",
    ].join("\n");
    const originalSuperseded =
      "- Invoice currency is euros (as of 2026-06-01) (superseded 2026-10-10: Invoice currency is Swiss francs.)\n";

    writeFacts(world, originalFacts);
    writeMemoryText(folder, "superseded.md", originalSuperseded);

    const first = importLegacyBotMemory(world.db, world.dataDir, BOT, { now: WORLD_NOW });
    expect(first).toEqual({
      botId: BOT,
      importedActive: 1,
      importedSuperseded: 3,
      skipped: 0,
    });

    expect(readMemoryText(folder, "facts.md")).toBe(originalFacts);
    expect(readMemoryText(folder, "superseded.md")).toBe(originalSuperseded);

    const active = listMemoryRecords(world.db, { scopeKind: "bot", scopeRef: BOT, status: "active" });
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "fact",
      retention: "durable",
      admission: "imported",
      summary: "Staging server is heron-box",
      createdAt: "2026-10-01T00:00:00.000Z",
    });

    const superseded = listMemoryRecords(world.db, { scopeKind: "bot", scopeRef: BOT, status: "superseded" });
    expect(superseded.map((record) => record.summary).sort()).toEqual([
      "Invoice currency is euros",
      "Old coffee vendor",
      "Team meets on Tuesdays",
    ]);

    const second = importLegacyBotMemory(world.db, world.dataDir, BOT, { now: WORLD_NOW });
    expect(second).toEqual({
      botId: BOT,
      importedActive: 0,
      importedSuperseded: 0,
      skipped: 4,
    });
    expect(listMemoryRecords(world.db, { scopeKind: "bot", scopeRef: BOT })).toHaveLength(4);
  });

  it("imports external edits to facts.md without overriding existing active records", async () => {
    const world = await makeWorld();
    const canonical = insertMemoryRecord(world.db, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "decision",
      subject: "staging-host",
      summary: "Staging server is heron-box.",
      tags: ["staging"],
      pinned: true,
      admission: "auto_safe",
      createdAt: "2026-11-15T00:00:00.000Z",
    });

    writeFacts(
      world,
      [
        "- STAGING SERVER IS HERON-BOX (as of 2025-01-01)",
        "- Nightly backup runs at 03:00 UTC (as of 2026-11-20)",
      ].join("\n"),
    );

    const result = importLegacyBotMemory(world.db, world.dataDir, BOT, { now: WORLD_NOW });
    expect(result).toEqual({
      botId: BOT,
      importedActive: 1,
      importedSuperseded: 0,
      skipped: 1,
    });

    const active = listMemoryRecords(world.db, { scopeKind: "bot", scopeRef: BOT, status: "active" });
    expect(active).toHaveLength(2);
    const preserved = active.find((record) => record.id === canonical.id);
    expect(preserved).toEqual(canonical);
    expect(active.some((record) => record.summary === "Nightly backup runs at 03:00 UTC")).toBe(true);
  });

  it("mirrors active bot records to facts.md and superseded lineage to superseded.md without touching unrelated files", async () => {
    const world = await makeWorld();
    const folder = botMemoryFolder(world.dataDir, BOT);
    const unrelatedPath = join(folder, "episodic", "keep.md");
    writeFileSync(unrelatedPath, "untouched episodic note\n", "utf8");
    writeMemoryText(folder, "routing.md", "- keep routing\n");

    const successor = insertMemoryRecord(world.db, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "decision",
      summary: "Invoice currency is Swiss francs.",
      pinned: true,
      createdAt: "2026-11-20T00:00:00.000Z",
    });
    insertMemoryRecord(world.db, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "fact",
      summary: "Invoice currency is euros.",
      status: "superseded",
      supersededBy: successor.id,
      retireReason: "superseded",
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
    });
    insertMemoryRecord(world.db, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "fact",
      summary: "Pending worker suggestion should not appear in facts mirror.",
      status: "pending_review",
      createdAt: "2026-11-21T00:00:00.000Z",
    });
    insertMemoryRecord(world.db, {
      scopeKind: "project",
      scopeRef: "repo:0123456789abcdef0123456789abcdef",
      botId: BOT,
      kind: "decision",
      summary: "Project-scoped record should not appear in bot facts mirror.",
      createdAt: "2026-11-21T00:00:00.000Z",
    });

    const mirrored = mirrorBotMemoryFiles(world.db, world.dataDir, BOT);
    expect(mirrored).toEqual({
      botId: BOT,
      activeCount: 1,
      supersededCount: 1,
      factsWritten: true,
      supersededWritten: true,
    });

    expect(readMemoryText(folder, "facts.md")).toBe(
      "- Invoice currency is Swiss francs. (as of 2026-11-20)\n",
    );
    expect(readMemoryText(folder, "superseded.md")).toBe(
      "- Invoice currency is euros. (as of 2026-06-01) (superseded 2026-11-20: Invoice currency is Swiss francs.)\n",
    );
    expect(readMemoryText(folder, "routing.md")).toBe("- keep routing\n");
    expect(existsSync(unrelatedPath)).toBe(true);
    expect(readFileSync(unrelatedPath, "utf8")).toBe("untouched episodic note\n");

    const reimported = importLegacyBotMemory(world.db, world.dataDir, BOT, { now: WORLD_NOW });
    expect(reimported).toEqual({
      botId: BOT,
      importedActive: 0,
      importedSuperseded: 0,
      skipped: 2,
    });
  });

  it("imports across all unarchived bots via importAllLegacyBotMemories", async () => {
    const world = await makeWorld();
    writeFacts(world, "- Scout checks staging before deploy (as of 2026-11-01)\n");
    writeMemoryText(
      botMemoryFolder(world.dataDir, "lead"),
      "facts.md",
      "- Lead assigns release owners on Mondays (as of 2026-11-02)\n",
    );

    const summary = importAllLegacyBotMemories(world.db, world.dataDir, { now: WORLD_NOW });
    expect(summary.importedActive).toBe(2);
    expect(summary.importedSuperseded).toBe(0);
    expect(summary.skipped).toBe(0);
    expect(summary.bots.map((entry) => entry.botId)).toEqual(["lead", "other", "scout"]);
  });
});
