import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBot } from "../bots/bots.js";
import { writeMemoryText } from "../bots/files.js";
import { callMethod } from "../cli/client.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { botMemoryFolder } from "../permissions/paths.js";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

async function start(dataDir: string, home: string): Promise<RunningDaemon> {
  const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
  running.push(daemon);
  return daemon;
}

describe("memory legacy import at daemon startup", () => {
  it("imports facts once and stays idempotent across restarts", async () => {
    const { home, dataDir } = tempHome();
    const first = await start(dataDir, home);
    await first.close();

    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    createBot(db, { id: "bot-1", name: "Bot" }, "2026-12-01T00:00:00.000Z");
    db.close();
    const folder = botMemoryFolder(dataDir, "bot-1");
    const source = [
      "- Legacy fact stays. (as of 2026-11-01)",
      "- Old rule left. (as of 2026-10-01) (superseded 2026-11-01: Legacy fact stays.)",
      "",
    ].join("\n");
    if (!writeMemoryText(folder, "facts.md", source)) throw new Error("facts not written");

    const second = await start(dataDir, home);
    const listed = await callMethod(second.socketPath, "memory.list", { scopeKind: "bot", scopeRef: "bot-1" });
    expect(listed.records.map((record) => `${record.status}:${record.admission}:${record.summary}`).sort()).toEqual([
      "active:imported:Legacy fact stays.",
      "superseded:imported:Old rule left.",
    ]);
    await second.close();

    const third = await start(dataDir, home);
    const again = await callMethod(third.socketPath, "memory.list", { scopeKind: "bot", scopeRef: "bot-1" });
    expect(again.records).toHaveLength(2);
  });
});
