import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { EventFrame, MethodName, QueuedItem, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { TURN_TOKEN_ENV, tokenForTurn } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { createBot, listBots } from "../bots/bots.js";
import { insertMessage } from "../conversations/messages.js";
import { clearTurnRead, editQueued, noteTurnRead, removeQueued } from "../conversations/queue.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { migrate, openDatabase } from "../db/database.js";
import { int, text } from "../db/rows.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount } from "../providers/index.js";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: DatabaseSync[] = [];
const models: FakeModel[] = [];

afterEach(async () => {
  for (const model of models.splice(0)) model.releaseAll();
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
  removeTempDirs();
});

describe("conversation queue", () => {
  it("shows one list to every device and gives the model the edited text", async () => {
    const world = await boot();
    const hold = world.model.hold(0);
    const first = await send(world.a, world.conversation, "msg-1", "alpha");
    await world.model.called(1);
    const second = await send(world.a, world.conversation, "msg-2", "bravo");
    const third = await send(world.b, world.conversation, "msg-3", "charlie");

    const fromA = await list(world.a, world.conversation);
    const fromB = await list(world.b, world.conversation);
    expect(fromB).toEqual(fromA);
    expect(fromA.map((item) => [item.turn, item.message, item.text, item.position, item.editedAt])).toEqual([
      [second.turn, "msg-2", "bravo", 0, null],
      [third.turn, "msg-3", "charlie", 1, null],
    ]);
    expect(await lastQueue(world.b, world.conversation, 2)).toEqual(fromA);

    const blank = await world.a.call("conversation.queue.edit", {
      conversation: world.conversation,
      turn: second.turn,
      text: "  \n",
      key: "edit-blank",
    });
    expect(errorOf(blank).code).toBe("invalid_params");

    const edited = ok<"conversation.queue.edit">(
      await world.a.call("conversation.queue.edit", {
        conversation: world.conversation,
        turn: second.turn,
        text: "delta",
        key: "edit-1",
      }),
    );
    expect(edited).toMatchObject({ turn: second.turn, message: "msg-2", text: "delta", position: 0 });
    expect(edited.editedAt).not.toBeNull();
    const seen = await world.b.waitFor(
      (event) => event.event === "message" && event.data.id === "msg-2" && event.data.kind === "user" && event.data.text === "delta",
    );
    expect(seen.event === "message" ? seen.data.replaced : null).toBe(false);
    expect((await lastQueue(world.b, world.conversation, 3)).map((item) => item.text)).toEqual(["delta", "charlie"]);
    expect(turnCount(world.db)).toBe(3);

    const repeated = ok<"conversation.queue.edit">(
      await world.b.call("conversation.queue.edit", {
        conversation: world.conversation,
        turn: second.turn,
        text: "echo",
        key: "edit-1",
      }),
    );
    expect(repeated).toEqual(edited);
    expect((await list(world.b, world.conversation)).map((item) => item.text)).toEqual(["delta", "charlie"]);
    expect(queueEvents(world.db)).toBe(3);

    const started = await world.a.call("conversation.queue.edit", {
      conversation: world.conversation,
      turn: first.turn,
      text: "late",
      key: "edit-running",
    });
    expect(errorOf(started)).toEqual({ code: "conflict", message: `turn ${first.turn} is running` });
    const unknown = await world.a.call("conversation.queue.edit", {
      conversation: world.conversation,
      turn: "turn-none",
      text: "late",
      key: "edit-unknown",
    });
    expect(errorOf(unknown).code).toBe("not_found");
    const elsewhere = await world.a.call("conversation.queue.edit", {
      conversation: world.other,
      turn: second.turn,
      text: "late",
      key: "edit-elsewhere",
    });
    expect(errorOf(elsewhere).code).toBe("not_found");

    const token = tokenForTurn(first.turn);
    if (token === null) throw new Error("no turn token");
    const botEnv = { MARU_HOME: world.dataDir, [TURN_TOKEN_ENV]: token };
    await expect(
      callMethod(world.daemon.socketPath, "conversation.queue.list", { conversation: world.conversation }, undefined, botEnv),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      callMethod(
        world.daemon.socketPath,
        "conversation.queue.remove",
        { conversation: world.conversation, turn: second.turn, key: "bot-remove" },
        undefined,
        botEnv,
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect((await list(world.a, world.conversation)).map((item) => item.text)).toEqual(["delta", "charlie"]);

    hold.release();
    await untilState(world.db, third.turn, "done");
    expect(await list(world.a, world.conversation)).toEqual([]);
    expect(await lastQueue(world.b, world.conversation, 5)).toEqual([]);
    const sent = world.model.requests.map((request) => JSON.stringify(request.messages));
    expect(sent).toHaveLength(3);
    expect(sent[1]).toContain("delta");
    expect(sent[1]).not.toContain("charlie");
    expect(sent.some((body) => body.includes("bravo"))).toBe(false);
    expect(sent[2]).toContain("charlie");
    expect(queuedFlag(world.db, third.turn)).toBe(0);

    const finished = await world.a.call("conversation.queue.edit", {
      conversation: world.conversation,
      turn: second.turn,
      text: "late",
      key: "edit-done",
    });
    expect(errorOf(finished)).toEqual({ code: "conflict", message: `turn ${second.turn} is done` });
  });

  it("removes a waiting turn, hides its message, and never sends it to the model", async () => {
    const world = await boot();
    const hold = world.model.hold(0);
    await send(world.a, world.conversation, "msg-1", "alpha");
    await world.model.called(1);
    const second = await send(world.a, world.conversation, "msg-2", "bravo");
    const third = await send(world.a, world.conversation, "msg-3", "charlie");
    expect(await preview(world.a, world.conversation)).toBe("charlie");

    const removed = ok<"conversation.queue.remove">(
      await world.b.call("conversation.queue.remove", { conversation: world.conversation, turn: third.turn, key: "rm-1" }),
    );
    expect(removed).toEqual({});
    const stopped = await world.a.waitFor((event) => event.event === "turn" && event.data.id === third.turn && event.data.state === "stopped");
    expect(stopped.event).toBe("turn");
    const hidden = await world.a.waitFor((event) => event.event === "message" && event.data.id === "msg-3" && event.data.replaced);
    expect(hidden.event).toBe("message");
    expect((await lastQueue(world.a, world.conversation, 3)).map((item) => item.turn)).toEqual([second.turn]);
    expect(await preview(world.a, world.conversation)).toBe("bravo");

    const page = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversation }));
    expect(page.messages.filter((message) => !message.replaced).map((message) => message.id)).toEqual(["msg-1"]);
    expect(page.messages.filter((message) => message.turn === third.turn)).toEqual([
      expect.objectContaining({ id: "msg-3", kind: "user", replaced: true }),
    ]);
    expect(page.turns.find((turn) => turn.id === third.turn)?.state).toBe("stopped");

    const repeated = await world.a.call("conversation.queue.remove", {
      conversation: world.conversation,
      turn: third.turn,
      key: "rm-1",
    });
    expect(ok<"conversation.queue.remove">(repeated)).toEqual({});
    expect(queueEvents(world.db)).toBe(3);
    const again = await world.a.call("conversation.queue.remove", {
      conversation: world.conversation,
      turn: third.turn,
      key: "rm-2",
    });
    expect(errorOf(again)).toEqual({ code: "conflict", message: `turn ${third.turn} is stopped` });
    const rewrite = await world.a.call("conversation.edit", {
      conversation: world.conversation,
      message: "msg-3",
      text: "again",
      key: "edit-hidden",
    });
    expect(errorOf(rewrite).code).toBe("conflict");

    hold.release();
    await untilState(world.db, second.turn, "done");
    await pause(50);
    expect(world.model.requests).toHaveLength(2);
    expect(world.model.requests.some((request) => JSON.stringify(request.messages).includes("charlie"))).toBe(false);
    expect(stateOf(world.db, third.turn)).toBe("stopped");
    const after = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversation }));
    expect(after.messages.filter((message) => message.turn === third.turn)).toHaveLength(1);
    expect(after.messages.some((message) => message.kind === "event" && message.text === "Stopped.")).toBe(false);
  });

  it("places a queued message below the running turn's reply once its turn starts", async () => {
    const world = await boot();
    const hold = world.model.hold(0);
    const holdSecond = world.model.hold(1);
    const first = await send(world.a, world.conversation, "msg-1", "alpha");
    await world.model.called(1);
    const second = await send(world.a, world.conversation, "msg-2", "bravo");

    expect(transcript(await readPage(world.b, world.conversation))).toEqual(["msg-1"]);

    hold.release();
    await world.model.called(2);
    await untilState(world.db, first.turn, "done");
    expect(stateOf(world.db, second.turn)).toBe("running");
    const third = await send(world.b, world.conversation, "msg-3", "charlie");
    expect(queuedFlag(world.db, third.turn)).toBe(1);
    holdSecond.release();
    await untilState(world.db, third.turn, "done");
    const page = await readPage(world.b, world.conversation);
    const rows = page.messages.filter((message) => !message.replaced);
    expect(rows.map((message) => (message.kind === "user" ? message.id : `${message.kind}:${message.turn ?? ""}`))).toEqual([
      "msg-1",
      `assistant:${first.turn}`,
      "msg-2",
      `assistant:${second.turn}`,
      "msg-3",
      `assistant:${third.turn}`,
    ]);
    expect(rows.map((message) => message.seq)).toEqual([...rows.map((message) => message.seq)].sort((x, y) => x - y));
    const sentAt = text(world.db.prepare("SELECT json_extract(data, '$.sentAt') AS sent FROM messages WHERE id = 'msg-2'").get() ?? {}, "sent");
    expect(sentAt <= (rows[2]?.createdAt ?? "")).toBe(true);
    expect(transcript(await readPage(world.a, world.conversation))).toEqual(transcript(page));
  });

  it("places a message sent now below the interrupted turn", async () => {
    const world = await boot();
    world.model.hold(0);
    const first = await send(world.a, world.conversation, "msg-1", "alpha");
    await world.model.called(1);
    const second = await send(world.a, world.conversation, "msg-2", "bravo");
    ok<"conversation.queue.sendNow">(
      await world.a.call("conversation.queue.sendNow", { conversation: world.conversation, turn: second.turn, key: "now-1" }),
    );
    await untilState(world.db, second.turn, "done");
    await pause(50);
    const page = await readPage(world.b, world.conversation);
    const ids = page.messages.filter((message) => !message.replaced).map((message) => message.id);
    expect(ids[0]).toBe("msg-1");
    const mine = page.messages.findIndex((message) => message.id === "msg-2");
    for (const [index, message] of page.messages.entries()) {
      if (message.turn === first.turn) expect(index).toBeLessThan(mine);
    }
    expect(page.messages.slice(mine + 1).every((message) => message.turn === second.turn)).toBe(true);
  });

  it("moves waiting turns and starts one now ahead of the others", async () => {
    const world = await boot();
    const holdFirst = world.model.hold(0);
    const holdSecond = world.model.hold(1);
    const first = await send(world.a, world.conversation, "msg-1", "alpha");
    await world.model.called(1);
    const bravo = await send(world.a, world.conversation, "msg-2", "bravo");
    const charlie = await send(world.a, world.conversation, "msg-3", "charlie");
    const delta = await send(world.a, world.conversation, "msg-4", "delta");

    const front = await move(world.b, world.conversation, delta.turn, 0, "move-1");
    expect(front.map((item) => [item.text, item.position])).toEqual([
      ["delta", 0],
      ["bravo", 1],
      ["charlie", 2],
    ]);
    expect(await lastQueue(world.a, world.conversation, 4)).toEqual(front);
    expect(await move(world.b, world.conversation, bravo.turn, 0, "move-1")).toEqual(front);
    expect((await list(world.a, world.conversation)).map((item) => item.text)).toEqual(["delta", "bravo", "charlie"]);

    const back = await move(world.a, world.conversation, delta.turn, 99, "move-2");
    expect(back.map((item) => item.text)).toEqual(["bravo", "charlie", "delta"]);
    const same = await move(world.a, world.conversation, delta.turn, 2, "move-3");
    expect(same).toEqual(back);
    expect(queueEvents(world.db)).toBe(5);
    const swapped = await move(world.a, world.conversation, charlie.turn, 0, "move-4");
    expect(swapped.map((item) => item.text)).toEqual(["charlie", "bravo", "delta"]);

    const echo = await send(world.b, world.conversation, "msg-5", "echo");
    expect((await list(world.b, world.conversation)).map((item) => item.text)).toEqual(["charlie", "bravo", "delta", "echo"]);
    const moveRunning = await world.a.call("conversation.queue.move", {
      conversation: world.conversation,
      turn: first.turn,
      index: 0,
      key: "move-running",
    });
    expect(errorOf(moveRunning)).toEqual({ code: "conflict", message: `turn ${first.turn} is running` });

    const now = ok<"conversation.queue.sendNow">(
      await world.b.call("conversation.queue.sendNow", { conversation: world.conversation, turn: delta.turn, key: "now-1" }),
    );
    expect(now).toEqual({ turn: delta.turn });
    await world.model.called(2);
    expect(stateOf(world.db, first.turn)).toBe("interrupted");
    expect(queuedFlag(world.db, delta.turn)).toBe(0);
    expect(stateOf(world.db, delta.turn)).toBe("running");
    expect((await lastQueue(world.a, world.conversation, 8)).map((item) => item.text)).toEqual(["charlie", "bravo", "echo"]);
    const page = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversation }));
    expect(page.messages.filter((message) => message.kind === "event").map((message) => message.text)).toEqual([
      "Interrupted by a new message.",
    ]);

    const repeated = await world.a.call("conversation.queue.sendNow", {
      conversation: world.conversation,
      turn: delta.turn,
      key: "now-1",
    });
    expect(ok<"conversation.queue.sendNow">(repeated)).toEqual({ turn: delta.turn });
    const late = await world.a.call("conversation.queue.sendNow", {
      conversation: world.conversation,
      turn: delta.turn,
      key: "now-2",
    });
    expect(errorOf(late)).toEqual({ code: "conflict", message: `turn ${delta.turn} is running` });
    expect(stateOf(world.db, delta.turn)).toBe("running");

    holdFirst.release();
    holdSecond.release();
    await untilState(world.db, echo.turn, "done");
    await until(() => startOrder(world.a.events).includes(echo.turn), "the reordered turn did not start");
    expect(world.model.requests).toHaveLength(5);
    expect(startOrder(world.a.events)).toEqual([first.turn, delta.turn, charlie.turn, bravo.turn, echo.turn]);
    expect([bravo, charlie, delta, echo].map((sent) => stateOf(world.db, sent.turn))).toEqual(["done", "done", "done", "done"]);
    expect([bravo, charlie, delta, echo].map((sent) => queuedFlag(world.db, sent.turn))).toEqual([0, 0, 0, 0]);
  });

  it("does not interrupt a routine run when a waiting turn is sent now", async () => {
    const world = await boot();
    const holdRoutine = world.model.hold(0);
    const holdFirst = world.model.hold(1);
    ok<"routine.create">(
      await world.a.call("routine.create", {
        id: "routine-1",
        bot: "bot-1",
        name: "Morning",
        prompt: "Check the inbox",
        schedule: { kind: "weekly", days: [1], times: [{ hour: 9, minute: 0 }], tz: "UTC" },
        enabled: false,
      }),
    );
    ok<"routine.run">(await world.a.call("routine.run", { id: "routine-1", key: "run-1" }));
    await world.model.called(1);
    const routineTurn = onlyTurn(world.db, "routine");
    const first = await send(world.a, world.conversation, "msg-1", "alpha");
    await world.model.called(2);
    const second = await send(world.a, world.conversation, "msg-2", "bravo");
    expect((await list(world.a, world.conversation)).map((item) => item.turn)).toEqual([second.turn]);

    ok<"conversation.queue.sendNow">(
      await world.a.call("conversation.queue.sendNow", { conversation: world.conversation, turn: second.turn, key: "now-1" }),
    );
    await untilState(world.db, second.turn, "done");
    expect(stateOf(world.db, first.turn)).toBe("interrupted");
    expect(stateOf(world.db, routineTurn)).toBe("running");
    expect(queuedFlag(world.db, routineTurn)).toBe(0);

    holdRoutine.release();
    holdFirst.release();
    await untilState(world.db, routineTurn, "done");
  });

  it("interrupts a turn another bot started when a waiting message is sent now", async () => {
    const world = await boot();
    const holdSender = world.model.hold(0);
    const holdBotTurn = world.model.hold(1);
    const sender = await send(world.a, world.other, "msg-other", "ask bot one");
    await world.model.called(1);
    const token = tokenForTurn(sender.turn);
    if (token === null) throw new Error("no turn token");
    const started = await callMethod(
      world.daemon.socketPath,
      "bot.message",
      { bot: "bot-1", text: "please check this", key: "bot-msg-1" },
      undefined,
      { MARU_HOME: world.dataDir, [TURN_TOKEN_ENV]: token },
    );
    expect(started.state).toBe("started");
    await world.model.called(2);
    const botTurn = onlyTurn(world.db, "bot");
    const waiting = await send(world.a, world.conversation, "msg-1", "stop and do this");
    expect((await list(world.b, world.conversation)).map((item) => item.turn)).toEqual([waiting.turn]);

    ok<"conversation.queue.sendNow">(
      await world.b.call("conversation.queue.sendNow", { conversation: world.conversation, turn: waiting.turn, key: "now-1" }),
    );
    await untilState(world.db, waiting.turn, "done");
    expect(stateOf(world.db, botTurn)).toBe("interrupted");
    expect(await list(world.a, world.conversation)).toEqual([]);

    holdSender.release();
    holdBotTurn.release();
    await untilState(world.db, sender.turn, "done");
  });

  it("replays the queue event by seq with the list as it is at replay time", async () => {
    const world = await boot();
    world.model.hold(0);
    await send(world.a, world.conversation, "msg-1", "alpha");
    await world.model.called(1);
    const second = await send(world.a, world.conversation, "msg-2", "bravo");
    await lastQueue(world.b, world.conversation, 1);
    const lastSeq = world.b.lastSeq();
    world.b.cut();

    const third = await send(world.a, world.conversation, "msg-3", "charlie");
    ok<"conversation.queue.edit">(
      await world.a.call("conversation.queue.edit", {
        conversation: world.conversation,
        turn: second.turn,
        text: "delta",
        key: "edit-1",
      }),
    );
    await move(world.a, world.conversation, third.turn, 0, "move-1");
    const current = await list(world.a, world.conversation);
    expect(current.map((item) => item.text)).toEqual(["charlie", "delta"]);

    const resumed = await connect(world.daemon.port);
    expect((await resumed.hello(world.second.id, world.second.key, lastSeq)).ok).toBe(true);
    const replayed = await queueFrames(resumed, world.conversation, 3);
    expect(replayed.every((frame) => frame.seq > lastSeq)).toBe(true);
    expect(replayed.map((frame) => frame.seq)).toEqual([...replayed.map((frame) => frame.seq)].sort((left, right) => left - right));
    for (const frame of replayed) expect(frame.items).toEqual(current);
    const live = (await queueFrames(world.a, world.conversation, 4)).map((frame) => frame.seq);
    expect(replayed.map((frame) => frame.seq)).toEqual(live.slice(1));

    ok<"conversation.stop">(await world.a.call("conversation.stop", { conversation: world.conversation, key: "stop-1" }));
    expect(await lastQueue(resumed, world.conversation, 4)).toEqual([]);
    expect(await list(resumed, world.conversation)).toEqual([]);
    expect(stateOf(world.db, second.turn)).toBe("stopped");
  });

  it("keeps a queued message editable and removable after the running turn's next model call", async () => {
    const world = await boot();
    world.model.callTool(0);
    const holdFirst = world.model.hold(0);
    const holdSecond = world.model.hold(1);
    const first = await send(world.a, world.conversation, "msg-1", "alpha");
    await world.model.called(1);
    const second = await send(world.a, world.conversation, "msg-2", "bravo");
    const third = await send(world.a, world.conversation, "msg-3", "charlie");

    const early = ok<"conversation.queue.edit">(
      await world.a.call("conversation.queue.edit", {
        conversation: world.conversation,
        turn: second.turn,
        text: "delta",
        key: "edit-early",
      }),
    );
    expect(early).toMatchObject({ turn: second.turn, text: "delta" });

    holdFirst.release();
    await world.model.called(2);
    expect(stateOf(world.db, first.turn)).toBe("running");
    expect(JSON.stringify(world.model.requests[1]?.messages)).not.toContain("delta");
    expect(JSON.stringify(world.model.requests[1]?.messages)).not.toContain("charlie");

    const late = ok<"conversation.queue.edit">(
      await world.a.call("conversation.queue.edit", {
        conversation: world.conversation,
        turn: second.turn,
        text: "echo",
        key: "edit-late",
      }),
    );
    expect(late).toMatchObject({ turn: second.turn, text: "echo" });
    const removed = ok<"conversation.queue.remove">(
      await world.b.call("conversation.queue.remove", { conversation: world.conversation, turn: third.turn, key: "rm-late" }),
    );
    expect(removed).toEqual({});
    expect(stateOf(world.db, third.turn)).toBe("stopped");
    expect((await list(world.a, world.conversation)).map((item) => [item.turn, item.text])).toEqual([[second.turn, "echo"]]);

    const fourth = await send(world.a, world.conversation, "msg-4", "foxtrot");
    const unread = ok<"conversation.queue.edit">(
      await world.a.call("conversation.queue.edit", {
        conversation: world.conversation,
        turn: fourth.turn,
        text: "golf",
        key: "edit-unread",
      }),
    );
    expect(unread).toMatchObject({ turn: fourth.turn, text: "golf" });
    expect((await move(world.a, world.conversation, fourth.turn, 0, "move-read")).map((item) => item.turn)).toEqual([
      fourth.turn,
      second.turn,
    ]);

    holdSecond.release();
    await untilState(world.db, fourth.turn, "done");
    await untilState(world.db, second.turn, "done");
    const built = world.model.requests.map((request) => JSON.stringify(request.messages));
    expect(built.filter((body) => body.includes("echo"))).toHaveLength(1);
    expect(built.some((body) => body.includes("golf"))).toBe(true);
    expect(built.some((body) => body.includes("charlie"))).toBe(false);
  });

  it("sends the queue event when conversation.edit replaces waiting messages", async () => {
    const world = await boot();
    world.model.hold(0);
    const first = await send(world.a, world.conversation, "msg-1", "alpha");
    await world.model.called(1);
    const second = await send(world.a, world.conversation, "msg-2", "bravo");
    expect((await lastQueue(world.b, world.conversation, 1)).map((item) => item.message)).toEqual(["msg-2"]);

    const edited = ok<"conversation.edit">(
      await world.a.call("conversation.edit", {
        conversation: world.conversation,
        message: "msg-1",
        text: "delta",
        key: "edit-first",
      }),
    );
    const frames = await queueFrames(world.b, world.conversation, 2);
    expect(frames).toHaveLength(2);
    expect(frames[1]?.items.some((item) => item.message === "msg-2" || item.turn === second.turn)).toBe(false);
    expect((await list(world.a, world.conversation)).some((item) => item.message === "msg-2")).toBe(false);
    expect(edited.turn).not.toBe(first.turn);
  });

  it("keeps a waiting turn across a restart, runs it, then resumes the cut-off turn", async () => {
    const world = await boot();
    world.model.hold(0);
    const first = await send(world.a, world.conversation, "msg-1", "alpha");
    await world.model.called(1);
    const second = await send(world.a, world.conversation, "msg-2", "bravo");
    expect((await lastQueue(world.b, world.conversation, 1)).map((item) => item.turn)).toEqual([second.turn]);
    const lastSeq = world.b.lastSeq();
    world.b.cut();

    await world.daemon.close();
    const restarted = await startDaemon({
      dataDir: world.dataDir,
      home: world.home,
      port: 0,
      platform: "linux",
      stderr: () => undefined,
      loadProvider: () => Promise.resolve({ provider: world.model.provider(), account: account() }),
    });
    running.push(restarted);
    expect(stateOf(world.db, first.turn)).toBe("interrupted");
    await untilState(world.db, second.turn, "done");
    await untilState(world.db, onlyTurn(world.db, "resume"), "done");

    const resumed = await connect(restarted.port);
    expect((await resumed.hello(world.second.id, world.second.key, lastSeq)).ok).toBe(true);
    expect(await list(resumed, world.conversation)).toEqual([]);
  });

  it("closes a stuck answered queued turn on startup without losing its message", async () => {
    const world = await boot();
    world.db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, ended_at, attempts, queued, answer)
       VALUES ('turn-answered', ?, 'user', 'done', '2026-01-01T00:02:00.000Z', '2026-01-01T00:05:00.000Z', '[]', 0, 'answer both')`,
    ).run(world.conversation);
    world.db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
       VALUES ('turn-stuck', ?, 'user', 'running', '2026-01-01T00:01:00.000Z', '[]', 1)`,
    ).run(world.conversation);
    world.db
      .prepare("UPDATE turns SET team = json_object('conversation', ?, 'post', 'post-1') WHERE id IN ('turn-answered', 'turn-stuck')")
      .run(world.conversation);
    insertMessage(world.db, {
      id: "msg-stuck",
      conversationId: world.conversation,
      kind: "user",
      authorBotId: null,
      turnId: "turn-stuck",
      text: "one",
      data: { attachments: [] },
      createdAt: "2026-01-01T00:01:00.000Z",
      unread: false,
    });

    await world.daemon.close();
    const restarted = await startDaemon({
      dataDir: world.dataDir,
      home: world.home,
      port: 0,
      platform: "linux",
      stderr: () => undefined,
      loadProvider: () => Promise.resolve({ provider: world.model.provider(), account: account() }),
    });
    running.push(restarted);
    const row = world.db.prepare("SELECT status, queued, answer FROM turns WHERE id = 'turn-stuck'").get();
    expect(row === undefined ? null : [text(row, "status"), int(row, "queued"), text(row, "answer")]).toEqual([
      "done",
      0,
      "answer both",
    ]);
    const message = world.db.prepare("SELECT count(*) AS n FROM messages WHERE id = 'msg-stuck' AND replaced_by IS NULL").get();
    expect(int(message ?? {}, "n")).toBe(1);
    expect(world.model.requests).toHaveLength(0);
  });

  it("refuses an edit or a remove once the running turn has read the waiting message", () => {
    const db = openDatabase(tempDatabaseFile());
    extra.push(db);
    migrate(db);
    db.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
      ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
    ).run();
    const now = "2026-01-02T03:04:05.000Z";
    createBot(db, { id: "bot-1", name: "Bot", chain: [{ account: "acct-1", model: "model-a" }] }, now);
    const conversation = listBots(db).conversations[0];
    if (conversation === undefined) throw new Error("no conversation");
    const queuedTurn = (id: string, queued: number): void => {
      db.prepare(
        `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
         VALUES (?, ?, 'user', 'running', ?, '[]', ?)`,
      ).run(id, conversation.id, now, queued);
    };
    queuedTurn("turn-running", 0);
    queuedTurn("turn-queued", 1);
    insertMessage(db, {
      id: "msg-waiting",
      conversationId: conversation.id,
      kind: "user",
      authorBotId: null,
      turnId: "turn-queued",
      text: "hello",
      data: { attachments: [] },
      createdAt: now,
      unread: false,
    });
    const edit = (key: string) => editQueued(db, { conversation: conversation.id, turn: "turn-queued", text: "changed", key }, now);
    const remove = (key: string) => removeQueued(db, { conversation: conversation.id, turn: "turn-queued", key }, now);

    expect(edit("edit-before-read").text).toBe("changed");
    noteTurnRead(db, conversation.id, ["msg-waiting"]);
    expect(() => edit("edit-after-read")).toThrowError("turn turn-queued is queued, but the running turn has already read this message");
    expect(() => remove("remove-after-read")).toThrowError("turn turn-queued is queued, but the running turn has already read this message");
    clearTurnRead(db, conversation.id);
    expect(remove("remove-after-clear")).toEqual({});
  });

  it("runs the queue commands", async () => {
    const world = await boot();
    const hold = world.model.hold(0);
    const holdNow = world.model.hold(1);
    await send(world.a, world.conversation, "msg-1", "alpha");
    await world.model.called(1);
    const second = await send(world.a, world.conversation, "msg-2", "bravo");
    const third = await send(world.a, world.conversation, "msg-3", "charlie");
    const fourth = await send(world.a, world.conversation, "msg-4", "delta");
    const maru = (...argv: string[]): ReturnType<typeof run> =>
      run(["conversation", "queue", ...argv], { env: { MARU_HOME: world.dataDir }, home: world.home });

    expect((await maru("list", world.conversation)).stdout).toBe(
      `0  ${second.turn}  bravo\n1  ${third.turn}  charlie\n2  ${fourth.turn}  delta\n`,
    );
    expect((await maru("edit", world.conversation, second.turn, "echo")).stdout).toBe(`0  ${second.turn}  echo\n`);
    expect((await maru("move", world.conversation, fourth.turn, "0")).stdout).toBe(
      `0  ${fourth.turn}  delta\n1  ${second.turn}  echo\n2  ${third.turn}  charlie\n`,
    );
    expect(await maru("rm", world.conversation, second.turn)).toEqual({
      exitCode: 0,
      stdout: `removed ${second.turn}\n`,
      stderr: "",
    });
    expect((await maru("send-now", world.conversation, third.turn)).stdout).toBe(`${third.turn}\n`);
    expect((await maru("list", world.conversation)).stdout).toBe(`0  ${fourth.turn}  delta\n`);
    const refused = await maru("rm", world.conversation, third.turn);
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain(`turn ${third.turn} is running`);
    const usage = await maru("move", world.conversation, fourth.turn);
    expect(usage.exitCode).toBe(2);
    expect(usage.stderr).toContain("usage: classify conversation queue move <id> <turn> <index>");

    hold.release();
    holdNow.release();
    await untilState(world.db, fourth.turn, "done");
    expect((await maru("list", world.conversation)).stdout).toBe("no queued turns\n");
  });
});

interface Paired {
  readonly id: string;
  readonly key: TestKey;
}

interface World {
  readonly daemon: RunningDaemon;
  readonly home: string;
  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly model: FakeModel;
  readonly conversation: string;
  readonly other: string;
  readonly a: TestClient;
  readonly b: TestClient;
  readonly second: Paired;
}

interface Gate {
  readonly opened: Promise<void>;
  release(): void;
}

class FakeModel {
  readonly requests: ModelRequest[] = [];
  readonly #gates = new Map<number, Gate>();
  readonly #toolCalls = new Set<number>();

  callTool(index: number): void {
    this.#toolCalls.add(index);
  }

  hold(index: number): Gate {
    let open = (): void => undefined;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    const gate = { opened, release: open };
    this.#gates.set(index, gate);
    return gate;
  }

  releaseAll(): void {
    for (const gate of this.#gates.values()) gate.release();
  }

  async called(count: number): Promise<void> {
    await until(() => this.requests.length >= count, `the model was not called ${String(count)} times`);
  }

  provider(): Provider {
    return {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: (request) => this.#answer(request),
      classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
    };
  }

  async *#answer(request: ModelRequest): AsyncIterable<ModelEvent> {
    const index = this.requests.length;
    this.requests.push(request);
    await this.#gates.get(index)?.opened;
    if (this.#toolCalls.has(index)) {
      yield { type: "tool_call", call: { id: `call-${String(index)}`, name: "search", arguments: "{}" } };
      yield { type: "done", stop: "tool_use", rawStop: "tool_use", refusal: "", output: [], error: undefined };
      return;
    }
    yield { type: "text", text: `reply-${String(index)}` };
    yield { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined };
  }
}

async function boot(): Promise<World> {
  const { home, dataDir } = tempHome();
  const model = new FakeModel();
  models.push(model);
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    loadProvider: () => Promise.resolve({ provider: model.provider(), account: account() }),
  });
  running.push(daemon);
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  extra.push(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  for (const id of ["bot-1", "bot-2"]) {
    await callMethod(daemon.socketPath, "bot.create", { id, name: id, chain: [{ account: "acct-1", model: "model-a" }] });
  }
  const listedBots = await callMethod(daemon.socketPath, "bot.list", {});
  const conversation = listedBots.conversations.find((item) => item.bot === "bot-1")?.id;
  const other = listedBots.conversations.find((item) => item.bot === "bot-2")?.id;
  if (conversation === undefined || other === undefined) throw new Error("no conversation");
  const a = await connect(daemon.port);
  const b = await connect(daemon.port);
  const first = await pair(daemon, home, dataDir, "Box one");
  const second = await pair(daemon, home, dataDir, "Box two");
  expect((await a.hello(first.id, first.key, null)).ok).toBe(true);
  expect((await b.hello(second.id, second.key, null)).ok).toBe(true);
  return { daemon, home, dataDir, db, model, conversation, other, a, b, second };
}

async function pair(daemon: RunningDaemon, home: string, dataDir: string, name: string): Promise<Paired> {
  const listed = await run(["device", "pair", name], { env: { MARU_HOME: dataDir }, home });
  expect(listed.exitCode).toBe(0);
  const code = /^code: (\S+)$/m.exec(listed.stdout)?.[1];
  if (code === undefined) throw new Error(`no code in ${listed.stdout}`);
  const key = newKey();
  const response = await pairOver(daemon.port, code, key);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { device: string };
  return { id: body.device, key };
}

async function connect(port: number): Promise<TestClient> {
  const client = await TestClient.connect(port);
  clients.push(client);
  return client;
}

async function send(client: TestClient, conversation: string, id: string, body: string): Promise<Result<"conversation.send">> {
  return ok<"conversation.send">(await client.call("conversation.send", { conversation, id, text: body }));
}

async function readPage(client: TestClient, conversation: string): Promise<Result<"conversation.read">> {
  return ok<"conversation.read">(await client.call("conversation.read", { conversation }));
}

function transcript(page: Result<"conversation.read">): string[] {
  return page.messages.filter((message) => !message.replaced).map((message) => message.id);
}

async function list(client: TestClient, conversation: string): Promise<readonly QueuedItem[]> {
  return ok<"conversation.queue.list">(await client.call("conversation.queue.list", { conversation })).items;
}

async function move(
  client: TestClient,
  conversation: string,
  turn: string,
  index: number,
  key: string,
): Promise<readonly QueuedItem[]> {
  return ok<"conversation.queue.move">(await client.call("conversation.queue.move", { conversation, turn, index, key })).items;
}

interface QueueFrame {
  readonly seq: number;
  readonly items: readonly QueuedItem[];
}

function queueFramesOf(events: readonly EventFrame[], conversation: string): QueueFrame[] {
  return events.flatMap((event) =>
    event.event === "conversation.queue" && event.data.conversation === conversation
      ? [{ seq: event.seq, items: event.data.items }]
      : [],
  );
}

async function queueFrames(client: TestClient, conversation: string, count: number): Promise<QueueFrame[]> {
  await until(
    () => queueFramesOf(client.events, conversation).length >= count,
    `fewer than ${String(count)} queue events arrived`,
  );
  return queueFramesOf(client.events, conversation);
}

async function lastQueue(client: TestClient, conversation: string, count: number): Promise<readonly QueuedItem[]> {
  const frames = await queueFrames(client, conversation, count);
  expect(frames).toHaveLength(count);
  const last = frames.at(-1);
  if (last === undefined) throw new Error("no queue event");
  return last.items;
}

async function preview(client: TestClient, conversation: string): Promise<string | null> {
  const listed = ok<"bot.list">(await client.call("bot.list", {}));
  return listed.conversations.find((item) => item.id === conversation)?.preview ?? null;
}

function startOrder(events: readonly EventFrame[]): string[] {
  const order: string[] = [];
  for (const event of events) {
    if (event.event !== "turn" || event.data.state !== "running" || order.includes(event.data.id)) continue;
    order.push(event.data.id);
  }
  return order;
}

function queueEvents(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS n FROM events WHERE type = 'queue'").get();
  if (row === undefined) throw new Error("no count");
  return int(row, "n");
}

function turnCount(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS n FROM turns").get();
  if (row === undefined) throw new Error("no count");
  return int(row, "n");
}

function onlyTurn(db: DatabaseSync, trigger: string): string {
  const rows = db.prepare("SELECT id FROM turns WHERE trigger = ?").all(trigger);
  const row = rows[0];
  if (row === undefined || rows.length !== 1) throw new Error(`expected one ${trigger} turn`);
  return text(row, "id");
}

function stateOf(db: DatabaseSync, turnId: string): string {
  const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(turnId);
  return row === undefined ? "missing" : text(row, "status");
}

function queuedFlag(db: DatabaseSync, turnId: string): number {
  const row = db.prepare("SELECT queued FROM turns WHERE id = ?").get(turnId);
  if (row === undefined) throw new Error(`no turn ${turnId}`);
  return int(row, "queued");
}

async function untilState(db: DatabaseSync, turnId: string, state: string): Promise<void> {
  await until(() => stateOf(db, turnId) === state, `turn ${turnId} did not become ${state}`);
}

async function until(ready: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (ready()) return;
    await pause(5);
  }
  throw new Error(label);
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

function errorOf(frame: ResponseFrame): { readonly code: string; readonly message: string } {
  if (frame.ok) throw new Error("the call was not refused");
  return frame.error;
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
