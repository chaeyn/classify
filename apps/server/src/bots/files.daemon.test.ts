import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { DaemonError } from "../daemon/errors.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount } from "../providers/index.js";
import { botFolder } from "../permissions/paths.js";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("bot files through the daemon", () => {
  it("puts a fact written with bot.files.write on the next turn", async () => {
    const { home, dataDir } = tempHome();
    const prepared = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
    await prepared.close();
    const setup = openDatabase(join(dataDir, DATABASE_FILENAME));
    setup
      .prepare(
        `INSERT INTO accounts (
          id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
        ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
      )
      .run();
    setup.close();

    const captured: ModelRequest[] = [];
    const daemon = await startDaemon({
      dataDir,
      home,
      port: 0,
      platform: "linux",
      stderr: () => undefined,
      loadProvider: () => Promise.resolve({ provider: provider(captured), account: account() }),
    });
    running.push(daemon);

    await callMethod(daemon.socketPath, "bot.create", {
      id: "bot-1",
      name: "Bot",
      chain: [{ account: "acct-1", model: "model-a" }],
    });
    await callMethod(daemon.socketPath, "bot.files.write", {
      bot: "bot-1",
      path: "memory/facts.md",
      text: "FACT-TOKEN the sky is green",
      key: "k-fact",
    });
    const listed = await callMethod(daemon.socketPath, "bot.list", {});
    const conversation = listed.conversations[0];
    if (conversation === undefined) throw new Error("no conversation");
    const sent = await callMethod(daemon.socketPath, "conversation.send", {
      conversation: conversation.id,
      id: "msg-1",
      text: "hello",
    });
    await until(() => captured.length > 0 && turnStatus(dataDir, sent.turn) === "done");
    const system = captured[0]?.system ?? "";
    expect(system).toContain("FACT-TOKEN the sky is green");
    expect(system).toContain("# Skills\n");
    expect(system.split("# Skills\n")[1]?.split("\n")[0]).toContain("classify");
    expect(system).not.toContain("external adapter");

    const skills = await callMethod(daemon.socketPath, "skill.list", {});
    const maru = skills.skills.find((skill) => skill.name === "classify");
    expect(maru?.description).toBe("Commands a bot can run with the classify CLI.");
    expect(maru?.description).not.toContain("external adapter");
  });

  it("refuses a path outside the folder and deletes the bot once", async () => {
    const { home, dataDir } = tempHome();
    const daemon = await startDaemon({ dataDir, home, port: 0, platform: "linux", stderr: () => undefined });
    running.push(daemon);
    await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot" });
    expect(existsSync(join(botFolder(dataDir, "bot-1"), "instructions.md"))).toBe(true);
    await callMethod(daemon.socketPath, "bot.files.write", {
      bot: "bot-1",
      path: "memory/facts.md",
      text: "one fact",
      key: "k-fact",
    });
    const files = await callMethod(daemon.socketPath, "bot.files.list", { bot: "bot-1" });
    expect(files.files.map((file) => file.path)).toContain("memory/facts.md");

    await expect(callMethod(daemon.socketPath, "bot.files.read", { bot: "bot-1", path: "../profile.md" })).rejects.toMatchObject({
      code: "forbidden",
      message: "that path is outside the bot folder",
    });
    await expect(
      callMethod(daemon.socketPath, "bot.files.write", {
        bot: "bot-1",
        path: "../outside.txt",
        text: "nope",
        key: "k-out",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(existsSync(join(dataDir, "outside.txt"))).toBe(false);
    expect(existsSync(join(dataDir, "profile.md"))).toBe(false);

    await callMethod(daemon.socketPath, "bot.delete", { id: "bot-1", key: "k-del" });
    expect(existsSync(botFolder(dataDir, "bot-1"))).toBe(false);
    const after = await callMethod(daemon.socketPath, "bot.list", {});
    expect(after.bots).toEqual([]);
    expect(after.conversations).toEqual([]);
    const db = openDatabase(join(dataDir, DATABASE_FILENAME));
    try {
      const stored = db.prepare("SELECT archived_at FROM bots WHERE id = ?").get("bot-1");
      if (stored === undefined) throw new Error("the bots row was removed");
      expect(text(stored, "archived_at")).not.toHaveLength(0);
      expect(db.prepare("SELECT id FROM conversations WHERE bot_id = ?").get("bot-1")).toBeUndefined();
    } finally {
      db.close();
    }
    await expect(callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot" })).rejects.toMatchObject({
      code: "conflict",
    });
    const listed = await callMethod(daemon.socketPath, "bot.list", {});
    expect(listed.bots).toEqual([]);
    expect(listed.conversations).toEqual([]);
    await expect(callMethod(daemon.socketPath, "bot.delete", { id: "bot-1", key: "k-del-2" })).rejects.toBeInstanceOf(DaemonError);
    try {
      await callMethod(daemon.socketPath, "bot.delete", { id: "bot-1", key: "k-del-3" });
    } catch (error) {
      expect(error).toBeInstanceOf(DaemonError);
      expect(error).toMatchObject({ code: "not_found" });
    }
  });
});

function provider(captured: ModelRequest[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      captured.push(request);
      return answer();
    },
    classify: () => ({ failure: "network", action: "retry", retryAfterSeconds: null, message: "failed" }),
  };
}

function account(): ProviderAccount {
  return {
    id: "acct-1",
    provider: "anthropic",
    wire: "messages",
    baseUrl: "https://example.test/v1",
    apiKey: "test-not-a-key",
  };
}

function answer(): AsyncIterable<ModelEvent> {
  const list: ModelEvent[] = [
    { type: "text", text: "ok" },
    { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined },
  ];
  return {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next(): Promise<IteratorResult<ModelEvent>> {
          const value = list[index];
          if (value === undefined) return Promise.resolve({ done: true, value: undefined });
          index += 1;
          return Promise.resolve({ done: false, value });
        },
      };
    },
  };
}

function turnStatus(dataDir: string, turnId: string): string | null {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(turnId);
    if (row === undefined) return null;
    const status = row.status;
    return typeof status === "string" ? status : null;
  } finally {
    db.close();
  }
}

async function until(ready: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (ready()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  throw new Error("timed out");
}
