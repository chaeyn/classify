import { afterEach, describe, expect, it } from "vitest";
import { readMemoryText } from "../bots/files.js";
import { botMemoryFolder } from "../permissions/paths.js";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import { storeMemories } from "./capture.js";
import { BOT, openWorld, writeFacts } from "./world.test-util.js";

afterEach(removeTempDirs);

describe("storeMemories at the facts.md cap", () => {
  it("stores nothing when the new item would cross the cap, and reports it", async () => {
    const world = await openWorld();
    const before = `${"a".repeat(11_950)} (as of 2026-11-01)\n`;
    writeFacts(world, before);
    const result = storeMemories(world.dataDir, BOT, [{ text: "b".repeat(200), replaces: null }], [], new Date("2026-12-01T00:00:00Z"));
    expect(result).toMatchObject({ added: 0, retired: 0 });
    expect(result.capped).toBeGreaterThan(12_000);
    expect(readMemoryText(botMemoryFolder(world.dataDir, BOT), "facts.md")).toBe(before);
  });

  it("still stores an item that fits", async () => {
    const world = await openWorld();
    writeFacts(world, "Uses tea (as of 2026-11-01)\n");
    const result = storeMemories(world.dataDir, BOT, [{ text: "Likes hiking", replaces: null }], [], new Date("2026-12-01T00:00:00Z"));
    expect(result).toEqual({ added: 1, retired: 0 });
    expect(readMemoryText(botMemoryFolder(world.dataDir, BOT), "facts.md")).toContain("Likes hiking");
  });
});
