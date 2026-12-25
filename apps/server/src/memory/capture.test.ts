import { afterEach, describe, expect, it } from "vitest";
import { readMemoryText } from "../bots/files.js";
import { botMemoryFolder } from "../permissions/paths.js";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import { relatedItems, storeMemories } from "./capture.js";
import { importLegacyBotMemory, mirrorBotMemoryFiles } from "./legacy-sync.js";
import { insertMemoryRecord, listMemoryRecords } from "./records.js";
import { BOT, openWorld, writeFacts, WORLD_NOW } from "./world.test-util.js";

afterEach(removeTempDirs);

describe("storeMemories into structured memory records", () => {
  it("stores nothing when the new item would cross the facts.md cap, and reports it", async () => {
    const world = await openWorld();
    for (let index = 0; index < 37; index += 1) {
      insertMemoryRecord(world.db, {
        scopeKind: "bot",
        scopeRef: BOT,
        botId: BOT,
        kind: "fact",
        summary: `${String(index).padStart(2, "0")} ${"a".repeat(297)}`,
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T00:00:00.000Z",
      });
    }
    const mirrored = mirrorBotMemoryFiles(world.db, world.dataDir, BOT);
    expect(mirrored.activeCount).toBe(37);
    const before = readMemoryText(botMemoryFolder(world.dataDir, BOT), "facts.md");
    const result = storeMemories(
      world.db,
      world.dataDir,
      BOT,
      [{ text: "b".repeat(200), replaces: null }],
      [],
      new Date("2026-12-01T00:00:00Z"),
    );
    expect(result).toMatchObject({ added: 0, retired: 0 });
    expect(result.capped).toBeGreaterThan(12_000);
    expect(readMemoryText(botMemoryFolder(world.dataDir, BOT), "facts.md")).toBe(before);
    expect(listMemoryRecords(world.db, { scopeKind: "bot", scopeRef: BOT })).toHaveLength(37);
  });

  it("stores an item that fits as a compaction record and keeps the legacy mirror coherent", async () => {
    const world = await openWorld();
    writeFacts(world, "Uses tea (as of 2026-11-01)\n");
    importLegacyBotMemory(world.db, world.dataDir, BOT, { now: WORLD_NOW });
    const result = storeMemories(
      world.db,
      world.dataDir,
      BOT,
      [{ text: "Likes hiking", replaces: null }],
      [],
      new Date("2026-12-01T00:00:00Z"),
      { conversationId: world.main, turnId: "turn-1" },
    );
    expect(result).toEqual({ added: 1, retired: 0 });
    const records = listMemoryRecords(world.db, { scopeKind: "bot", scopeRef: BOT, status: "active" });
    const created = records.find((record) => record.summary === "Likes hiking");
    expect(created).toMatchObject({
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "fact",
      retention: "durable",
      admission: "compaction",
      status: "active",
      sourceConversationId: world.main,
      sourceTurnId: "turn-1",
    });
    expect(readMemoryText(botMemoryFolder(world.dataDir, BOT), "facts.md")).toContain("Likes hiking (as of 2026-12-01)");
    expect(readMemoryText(botMemoryFolder(world.dataDir, BOT), "facts.md")).toContain("Uses tea (as of 2026-11-01)");
  });

  it("supersedes a replaced record atomically, mirrors lineage, and re-imports without duplicates", async () => {
    const world = await openWorld();
    const previous = insertMemoryRecord(world.db, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "fact",
      summary: "The invoice currency is euros.",
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
    });
    const shown = relatedItems(world.db, BOT, "the invoice currency is now Swiss francs");
    expect(shown[0]?.text).toBe("The invoice currency is euros.");
    const result = storeMemories(
      world.db,
      world.dataDir,
      BOT,
      [
        { text: "The invoice currency is Swiss francs.", replaces: 1 },
        { text: "Invoices go out on the 25th.", replaces: null },
      ],
      shown,
      new Date("2026-12-01T00:00:00Z"),
      { conversationId: world.main, turnId: "turn-2" },
    );
    expect(result).toEqual({ added: 2, retired: 1 });
    const successor = listMemoryRecords(world.db, { scopeKind: "bot", scopeRef: BOT, status: "active" }).find(
      (record) => record.summary === "The invoice currency is Swiss francs.",
    );
    if (successor === undefined) throw new Error("missing successor");
    const old = listMemoryRecords(world.db, { scopeKind: "bot", scopeRef: BOT }).find((record) => record.id === previous.id);
    expect(old).toMatchObject({
      status: "superseded",
      supersededBy: successor.id,
      retireReason: "superseded",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(successor).toMatchObject({ admission: "compaction", sourceTurnId: "turn-2" });
    expect(mirrorFacts(world)).toContain("The invoice currency is Swiss francs.");
    expect(mirrorFacts(world)).toContain("Invoices go out on the 25th.");
    expect(readMemoryText(botMemoryFolder(world.dataDir, BOT), "superseded.md")).toBe(
      "- The invoice currency is euros. (as of 2026-06-01) (superseded 2026-12-01: The invoice currency is Swiss francs.)\n",
    );

    const reimported = importLegacyBotMemory(world.db, world.dataDir, BOT, { now: WORLD_NOW });
    expect(reimported).toEqual({ botId: BOT, importedActive: 0, importedSuperseded: 0, skipped: 3 });
    expect(listMemoryRecords(world.db, { scopeKind: "bot", scopeRef: BOT })).toHaveLength(3);
  });
});

function mirrorFacts(world: Awaited<ReturnType<typeof openWorld>>): string {
  return readMemoryText(botMemoryFolder(world.dataDir, BOT), "facts.md");
}
