import { afterEach, describe, expect, it } from "vitest";
import { beginTurnToken, endTurnToken, TURN_TOKEN_ENV } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

async function start(home: string, dataDir: string, now: Date): Promise<RunningDaemon> {
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    now: () => now,
  });
  running.push(daemon);
  return daemon;
}

async function stop(daemon: RunningDaemon): Promise<void> {
  const index = running.indexOf(daemon);
  if (index >= 0) running.splice(index, 1);
  await daemon.close();
}

describe("todo methods", () => {
  it("adds, lists, sets, and removes todos over the protocol and keeps them across a restart", async () => {
    const { home, dataDir } = tempHome();
    const now = new Date(2026, 11, 25, 9, 0);
    const later = new Date(2026, 11, 25, 10, 0);
    let daemon = await start(home, dataDir, now);
    expect(await callMethod(daemon.socketPath, "todo.list", {})).toEqual({ date: "2026-12-25", todos: [] });

    const added = await callMethod(daemon.socketPath, "todo.add", { text: "  Buy milk  " });
    expect(added).toMatchObject({
      date: "2026-12-25",
      text: "Buy milk",
      done: false,
      source: "home",
      doneAt: null,
    });
    expect(await callMethod(daemon.socketPath, "todo.add", { text: "Buy milk" })).toEqual(added);
    const brief = await callMethod(daemon.socketPath, "todo.add", { text: "Send invoice", source: "brief" });
    expect(brief.source).toBe("brief");
    const chat = await callMethod(daemon.socketPath, "todo.add", { text: "Call the plumber", source: "chat" });
    expect(chat.source).toBe("chat");
    expect((await callMethod(daemon.socketPath, "todo.list", {})).todos.map((item) => item.id)).toEqual([
      added.id,
      brief.id,
      chat.id,
    ]);
    expect(await callMethod(daemon.socketPath, "todo.list", { date: "2026-12-24" })).toEqual({
      date: "2026-12-24",
      todos: [],
    });

    await expect(callMethod(daemon.socketPath, "todo.add", { text: "x".repeat(201) })).rejects.toMatchObject({
      code: "invalid_params",
    });
    await expect(callMethod(daemon.socketPath, "todo.add", { text: "   " })).rejects.toMatchObject({
      code: "invalid_params",
      message: "a todo needs text",
    });
    await expect(callMethod(daemon.socketPath, "todo.set", { id: "missing", done: true })).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(callMethod(daemon.socketPath, "todo.remove", { id: "missing" })).rejects.toMatchObject({
      code: "not_found",
    });

    const done = await callMethod(daemon.socketPath, "todo.set", { id: added.id, done: true, text: "Buy oat milk" });
    expect(done).toMatchObject({ id: added.id, text: "Buy oat milk", done: true });
    expect(done.doneAt).not.toBeNull();
    expect(await callMethod(daemon.socketPath, "todo.remove", { id: brief.id })).toEqual({});

    await stop(daemon);
    daemon = await start(home, dataDir, later);
    expect(await callMethod(daemon.socketPath, "todo.list", {})).toEqual({
      date: "2026-12-25",
      todos: [chat, done],
    });
    const reopened = await callMethod(daemon.socketPath, "todo.set", { id: added.id, done: false });
    expect(reopened).toMatchObject({ id: added.id, done: false, doneAt: null });
  });

  it("lets a bot list and add todos without approval", async () => {
    const { home, dataDir } = tempHome();
    const now = new Date(2026, 11, 25, 9, 0);
    const daemon = await start(home, dataDir, now);
    await callMethod(daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot" });
    const listed = await callMethod(daemon.socketPath, "bot.list", {});
    const conversation = listed.conversations.find((item) => item.bot === "bot-1" && item.kind === "main")?.id;
    if (conversation === undefined) throw new Error("no conversation for bot-1");
    const token = beginTurnToken({ turnId: "turn-bot-1", botId: "bot-1", conversationId: conversation });
    const env = { [TURN_TOKEN_ENV]: token };
    try {
      expect(await callMethod(daemon.socketPath, "todo.list", {}, undefined, env)).toEqual({
        date: "2026-12-25",
        todos: [],
      });
      const added = await callMethod(
        daemon.socketPath,
        "todo.add",
        { text: "Send invoice", source: "brief" },
        undefined,
        env,
      );
      expect(added).toMatchObject({ text: "Send invoice", source: "brief" });
      expect((await callMethod(daemon.socketPath, "todo.list", {}, undefined, env)).todos).toEqual([added]);
    } finally {
      endTurnToken("turn-bot-1");
    }
  });
});
