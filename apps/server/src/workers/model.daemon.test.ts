import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("a Worker's model", () => {
  it("is kept on a Worker that is only recorded, and refused for an engine that takes none", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
    running.push(daemon);
    await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot" });

    const recorded = await callMethod(daemon.socketPath, "worker.start", {
      id: "wrk-1",
      bot: "bot-1",
      title: "Review",
      kind: "cloud-agent",
      prompt: "Review the change",
      engine: "codex",
      model: "model-a",
    });
    expect(recorded.model).toBe("model-a");
    const listed = await callMethod(daemon.socketPath, "worker.list", { bot: "bot-1" });
    expect(listed.workers.find((worker) => worker.id === "wrk-1")?.model).toBe("model-a");

    const plain = await callMethod(daemon.socketPath, "worker.start", {
      id: "wrk-2",
      bot: "bot-1",
      title: "Review",
      kind: "cloud-agent",
      prompt: "Review the change",
    });
    expect(plain).not.toHaveProperty("model");

    await expect(
      callMethod(daemon.socketPath, "worker.start", {
        id: "wrk-3",
        bot: "bot-1",
        title: "Review",
        kind: "cloud-agent",
        prompt: "Review the change",
        engine: "grok",
        model: "model-a",
      }),
    ).rejects.toMatchObject({ code: "invalid_params", message: "Grok Build takes no model from Classify; choose it in Grok Build's own settings" });
    await expect(
      callMethod(daemon.socketPath, "worker.start", {
        id: "wrk-4",
        bot: "bot-1",
        title: "Review",
        kind: "cloud-agent",
        prompt: "Review the change",
        model: "model-a",
      }),
    ).rejects.toMatchObject({ code: "invalid_params", message: "a model needs an engine" });

    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    try {
      expect(db.prepare("SELECT id FROM workers ORDER BY id").all().map((row) => row["id"])).toEqual(["wrk-1", "wrk-2"]);
    } finally {
      db.close();
    }
  });
});
