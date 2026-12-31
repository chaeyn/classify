import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { MethodName, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { TURN_TOKEN_ENV, tokenForTurn } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase, withTransaction } from "../db/database.js";
import { int, text, textOrNull } from "../db/rows.js";
import { setToolRunner, unavailableTool } from "../loop/engine.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";
import { insertMessage, type NewMessage } from "./messages.js";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: DatabaseSync[] = [];

afterEach(async () => {
  setToolRunner(unavailableTool);
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("unread, reactions, and edit", () => {
  it("counts assistant, card, and file rows and moves the read cursor forward once", async () => {
    const world = await boot([], () => reply("from the bot"));
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-1", text: "hello" }),
    );
    await untilDone(world.db, sent.turn);
    expect(await listed(world.a, world.conversation)).toEqual({ readSeq: 0, unread: 1 });
    expect(await listed(world.b, world.conversation)).toEqual({ readSeq: 0, unread: 1 });

    withTransaction(world.db, () => {
      put(world.db, world.conversation, "card-1", "card", "a card", "bot-1");
      put(world.db, world.conversation, "step-1", "step", "", "bot-1");
      put(world.db, world.conversation, "event-1", "event", "noted", null);
      put(world.db, world.conversation, "progress-1", "progress", "working", "bot-1");
      put(world.db, world.conversation, "file-1", "file", "notes.txt", "bot-1");
      put(world.db, world.conversation, "user-2", "user", "aside", null);
    });
    expect(await listed(world.a, world.conversation)).toEqual({ readSeq: 0, unread: 3 });
    expect(await listed(world.b, world.conversation)).toEqual({ readSeq: 0, unread: 3 });

    const page = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversation }));
    expect(page.messages.map((message) => message.kind)).toEqual([
      "user",
      "assistant",
      "card",
      "step",
      "event",
      "assistant",
      "assistant",
      "user",
    ]);
    const posts = page.messages.flatMap((message) => (message.kind === "assistant" ? [message.post] : []));
    expect(posts).toEqual(["reply", "progress", "file"]);
    const lastSeq = page.messages.at(-1)?.seq;
    if (lastSeq === undefined) throw new Error("no messages");
    const conversationsBefore = countEvents(world.db, "conversation");

    const marked = ok<"conversation.markRead">(
      await world.a.call("conversation.markRead", { conversation: world.conversation, seq: lastSeq }),
    );
    expect(marked).toEqual({ readSeq: lastSeq, unread: 0 });
    expect(countEvents(world.db, "conversation")).toBe(conversationsBefore);
    expect(countEvents(world.db, "read")).toBe(1);
    const seenA = await world.a.waitFor((event) => event.event === "read");
    const seenB = await world.b.waitFor((event) => event.event === "read");
    expect(seenA.event === "read" ? seenA.data : null).toEqual({
      conversation: world.conversation,
      readSeq: marked.readSeq,
      unread: marked.unread,
    });
    expect(seenB.event === "read" ? seenB.data : null).toEqual({
      conversation: world.conversation,
      readSeq: marked.readSeq,
      unread: marked.unread,
    });
    expect(await listed(world.b, world.conversation)).toEqual(marked);
    expect(world.a.events.filter((event) => event.event === "read")).toHaveLength(1);
    expect(world.b.events.filter((event) => event.event === "read")).toHaveLength(1);

    const again = ok<"conversation.markRead">(
      await world.a.call("conversation.markRead", { conversation: world.conversation, seq: lastSeq }),
    );
    expect(again).toEqual(marked);
    await pause(50);
    expect(world.a.events.filter((event) => event.event === "read")).toHaveLength(1);
    expect(world.b.events.filter((event) => event.event === "read")).toHaveLength(1);
    expect(countEvents(world.db, "read")).toBe(1);

    const lower = ok<"conversation.markRead">(
      await world.a.call("conversation.markRead", { conversation: world.conversation, seq: lastSeq - 1 }),
    );
    expect(lower).toEqual(marked);
    await pause(50);
    expect(await listed(world.b, world.conversation)).toEqual(marked);
    expect(countEvents(world.db, "read")).toBe(1);

    const ahead = ok<"conversation.markRead">(
      await world.a.call("conversation.markRead", { conversation: world.conversation, seq: lastSeq + 50 }),
    );
    expect(ahead).toEqual({ readSeq: lastSeq + 50, unread: 0 });
    put(world.db, world.conversation, "late-reply", "assistant", "late", "bot-1");
    expect(await listed(world.b, world.conversation)).toEqual({ readSeq: lastSeq + 50, unread: 0 });
  });

  it("stores progress without adding an unread message or a reply notice", async () => {
    const captured: ModelRequest[] = [];
    const world = await boot(captured, (index) => (index === 0 ? toolCall() : reply("Final line\nstill more")));
    setToolRunner((call) => {
      const token = tokenForTurn(call.turnId);
      if (token === null) return Promise.reject(new Error("no turn token"));
      return callMethod(
        world.daemon.socketPath,
        "conversation.post",
        { id: "progress-row", text: "still working", key: "progress-key", post: "progress" },
        undefined,
        { MARU_HOME: world.dataDir, [TURN_TOKEN_ENV]: token },
      ).then(() => ({ status: "done" as const, summary: "posted", text: "posted" }));
    });
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-1", text: "go" }),
    );
    await untilDone(world.db, sent.turn);
    const page = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversation }));
    expect(page.messages.filter((message) => message.kind === "assistant" && message.post === "progress")).toEqual([
      expect.objectContaining({ id: "progress-row", turn: sent.turn, text: "still working" }),
    ]);
    const answer = page.messages.find((message) => message.kind === "assistant" && message.post === "reply");
    if (answer?.kind !== "assistant") throw new Error("missing rows");
    expect(answer.text).toBe("Final line\nstill more");
    const turn = world.db.prepare("SELECT status_text, progress FROM turns WHERE id = ?").get(sent.turn);
    expect(turn?.["status_text"]).toBeNull();
    expect((JSON.parse(String(turn?.["progress"])) as { text: string }[]).map((line) => line.text)).toEqual(["still working"]);
    expect(await listed(world.a, world.conversation)).toEqual({ readSeq: 0, unread: 1 });
    expect(await listed(world.b, world.conversation)).toEqual({ readSeq: 0, unread: 1 });

    const noticeA = await world.a.waitFor((event) => event.event === "notice");
    const noticeB = await world.b.waitFor((event) => event.event === "notice");
    const expected = { kind: "reply", text: "Final line", title: "Bot", seq: answer.seq, bot: "bot-1", conversation: world.conversation };
    expect(noticeA.event === "notice" ? noticeA.data : null).toEqual(expected);
    expect(noticeB.event === "notice" ? noticeB.data : null).toEqual(expected);
    expect(world.a.events.filter((event) => event.event === "notice")).toHaveLength(1);
    expect(world.b.events.filter((event) => event.event === "notice")).toHaveLength(1);
  });

  it("puts a user reaction on the next message of the person once, and toggles a bot reaction", async () => {
    const captured: ModelRequest[] = [];
    const world = await boot(captured, (index) => (index === 2 ? toolCall() : reply(`answer-${String(index)}`)));
    const missing = await run(["react", "msg-1", "star"], { env: { MARU_HOME: world.dataDir }, home: world.home });
    expect(missing).toEqual({ exitCode: 1, stdout: "", stderr: "classify: classify react needs a bot turn token. Run it through the classify MCP shell tool (the shell tool in the classify MCP server) instead.\n" });
    const bad = await run(["react"], { env: { MARU_HOME: world.dataDir }, home: world.home });
    expect(bad.exitCode).toBe(2);
    expect(bad.stderr).toContain("usage: classify react <message> <emoji>");

    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-1", text: "hello" }),
    );
    await untilDone(world.db, sent.turn);
    await pause(50);
    const before = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversation }));
    const replyId = before.messages.find((message) => message.kind === "assistant")?.id;
    if (replyId === undefined) throw new Error("no reply");
    const turns = before.turns.map((turn) => turn.id);
    ok<"message.react">(
      await world.a.call("message.react", { message: replyId, emoji: "star", key: "react-user" }),
    );
    const afterReact = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversation }));
    expect(afterReact.turns.map((turn) => turn.id)).toEqual(turns);
    expect(afterReact.reactions).toEqual([{ message: replyId, bot: null, emoji: "star" }]);
    await pause(50);

    const second = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-2", text: "again" }),
    );
    await untilDone(world.db, second.turn);
    const line = `The user reacted star to message ${replyId}.`;
    const noted = `again\n\n[reactions]\n${line}`;
    expect(captured[1]?.messages.at(-1)).toEqual({ role: "user", text: noted });
    expect(JSON.stringify(captured[0])).not.toContain("The user reacted");
    await pause(50);

    setToolRunner((call) => {
      const token = tokenForTurn(call.turnId);
      if (token === null) return Promise.reject(new Error("no turn token"));
      const env = { MARU_HOME: world.dataDir, [TURN_TOKEN_ENV]: token };
      return run(["react", replyId, "bolt"], { env, home: world.home }).then(async (first) => {
        expect(first).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const secondReact = await run(["react", replyId, "bolt"], { env, home: world.home });
        expect(secondReact).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        ok<"message.react">(
          await world.a.call("message.react", { message: replyId, emoji: "heart", key: "react-during" }),
        );
        return { status: "done" as const, summary: "reacted", text: "reacted" };
      });
    });
    const third = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-3", text: "tools" }),
    );
    await untilDone(world.db, third.turn);
    expect(captured).toHaveLength(4);
    const userTexts = (request: ModelRequest | undefined): string[] =>
      (request?.messages ?? []).flatMap((message) => (message.role === "user" ? [message.text] : []));
    expect(userTexts(captured[2])).toEqual(["hello", noted, "tools"]);
    expect(userTexts(captured[3])).toEqual(["hello", noted, "tools"]);
    expect(captured.every((request) => !JSON.stringify(request).includes("bolt"))).toBe(true);
    const during = `The user reacted heart to message ${replyId}.`;
    expect(captured.every((request) => !JSON.stringify(request).includes(during))).toBe(true);

    const fourth = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-4", text: "after" }),
    );
    await untilDone(world.db, fourth.turn);
    const notedAfter = `after\n\n[reactions]\n${during}`;
    expect(userTexts(captured[4])).toEqual(["hello", noted, "tools", notedAfter]);

    const fifth = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-5", text: "later" }),
    );
    await untilDone(world.db, fifth.turn);
    expect(userTexts(captured[5])).toEqual(["hello", noted, "tools", notedAfter, "later"]);
    expect(captured.every((request) => !(request.system ?? "").includes("# Reactions"))).toBe(true);
    expect(new Set(captured.map((request) => request.system)).size).toBe(1);

    await world.a.waitFor((event) => event.event === "reaction" && event.data.emoji === "bolt" && event.data.removed);
    const restored = ok<"conversation.read">(await world.b.call("conversation.read", { conversation: world.conversation }));
    expect(restored.reactions).toEqual([
      { message: replyId, bot: null, emoji: "star" },
      { message: replyId, bot: null, emoji: "heart" },
    ]);
    const last = ok<"conversation.read">(await world.b.call("conversation.read", { conversation: world.conversation, limit: 1 }));
    expect(last.reactions).toEqual([]);
    const reactions = world.a.events.flatMap((event) => (event.event === "reaction" ? [event.data] : []));
    expect(reactions).toEqual([
      { message: replyId, conversation: world.conversation, bot: null, emoji: "star", removed: false },
      { message: replyId, conversation: world.conversation, bot: "bot-1", emoji: "bolt", removed: false },
      { message: replyId, conversation: world.conversation, bot: "bot-1", emoji: "bolt", removed: true },
      { message: replyId, conversation: world.conversation, bot: null, emoji: "heart", removed: false },
    ]);
  });

  it("replaces later rows when a user message is edited and runs that text again", async () => {
    const captured: ModelRequest[] = [];
    const world = await boot(captured, (index) => reply(index === 0 ? "old-reply" : "edit-answer"));
    ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-stale", text: "stale-words" }),
    );
    await untilDone(world.db, turnId(world.db));
    const before = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversation }));
    const snapshot = before.messages.map((message) => message.id);
    expect(snapshot).toContain("msg-stale");

    const edited = ok<"conversation.edit">(
      await world.a.call("conversation.edit", {
        conversation: world.conversation,
        message: "msg-stale",
        text: "fresh-words",
        key: "edit-once",
      }),
    );
    await untilDone(world.db, edited.turn);
    expect(captured).toHaveLength(2);
    const body = JSON.stringify(captured[1]?.messages);
    expect(body).toContain("fresh-words");
    expect(body).not.toContain("stale-words");
    expect(body).not.toContain("old-reply");

    const page = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversation }));
    for (const id of snapshot) {
      const message = page.messages.find((item) => item.id === id);
      if (message === undefined) throw new Error(`missing ${id}`);
      if (id === "msg-stale") {
        expect(message).toMatchObject({ kind: "user", text: "fresh-words", replaced: false });
      } else {
        expect(message.replaced).toBe(true);
      }
    }
    const added = page.messages.filter((message) => !snapshot.includes(message.id));
    expect(added.some((message) => message.kind === "assistant" && message.text === "edit-answer" && !message.replaced)).toBe(
      true,
    );
    expect(added.every((message) => !message.replaced)).toBe(true);
    expect(page.messages.filter((message) => message.kind === "user")).toEqual([
      expect.objectContaining({ id: "msg-stale", text: "fresh-words", replaced: false }),
    ]);

    const repeat = ok<"conversation.edit">(
      await world.a.call("conversation.edit", {
        conversation: world.conversation,
        message: "msg-stale",
        text: "other-words",
        key: "edit-once",
      }),
    );
    expect(repeat.turn).toBe(edited.turn);
    await pause(100);
    expect(captured).toHaveLength(2);
    const reread = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversation }));
    expect(reread.messages.find((message) => message.id === "msg-stale")).toMatchObject({ text: "fresh-words", replaced: false });
    expect(await listed(world.a, world.conversation)).toEqual({ readSeq: 0, unread: 1 });
    expect(await listed(world.b, world.conversation)).toEqual({ readSeq: 0, unread: 1 });
  });
});

interface World {
  readonly daemon: RunningDaemon;
  readonly home: string;
  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly conversation: string;
  readonly a: TestClient;
  readonly b: TestClient;
}

async function boot(captured: ModelRequest[], next: (index: number) => ModelEvent[]): Promise<World> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    loadProvider: () => Promise.resolve({ provider: provider(captured, next), account: account() }),
  });
  running.push(daemon);
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  extra.push(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  await callMethod(daemon.socketPath, "bot.create", {
    id: "bot-1",
    name: "Bot",
    chain: [{ account: "acct-1", model: "model-a" }],
  });
  const listedBots = await callMethod(daemon.socketPath, "bot.list", {});
  const conversation = listedBots.conversations.find((item) => item.bot === "bot-1")?.id;
  if (conversation === undefined) throw new Error("no conversation");
  const a = await connect(daemon.port);
  const b = await connect(daemon.port);
  const first = await pair(daemon, home, dataDir, "Box one");
  const second = await pair(daemon, home, dataDir, "Box two");
  expect((await a.hello(first.id, first.key, null)).ok).toBe(true);
  expect((await b.hello(second.id, second.key, null)).ok).toBe(true);
  return { daemon, home, dataDir, db, conversation, a, b };
}

async function pair(
  daemon: RunningDaemon,
  home: string,
  dataDir: string,
  name: string,
): Promise<{ id: string; key: TestKey }> {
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

function put(
  db: DatabaseSync,
  conversationId: string,
  id: string,
  kind: NewMessage["kind"],
  body: string,
  bot: string | null,
): void {
  insertMessage(db, {
    id,
    conversationId,
    kind,
    authorBotId: bot,
    turnId: null,
    text: body,
    data: {},
    createdAt: new Date().toISOString(),
    unread: true,
  });
}

async function listed(client: TestClient, conversationId: string): Promise<{ readSeq: number; unread: number }> {
  const list = ok<"bot.list">(await client.call("bot.list", {}));
  const row = list.conversations.find((item) => item.id === conversationId);
  if (row === undefined) throw new Error("no conversation");
  return { readSeq: row.readSeq, unread: row.unread };
}

function countEvents(db: DatabaseSync, type: string): number {
  const row = db.prepare("SELECT count(*) AS n FROM events WHERE type = ?").get(type);
  if (row === undefined) throw new Error("no count");
  return int(row, "n");
}

function turnId(db: DatabaseSync): string {
  const row = db.prepare("SELECT id FROM turns ORDER BY started_at DESC LIMIT 1").get();
  if (row === undefined) throw new Error("no turn");
  return text(row, "id");
}

function turnStatus(db: DatabaseSync, id: string): { status: string; error: string | null } | null {
  const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(id);
  if (row === undefined) return null;
  return { status: text(row, "status"), error: textOrNull(row, "error") };
}

async function untilDone(db: DatabaseSync, id: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (turnStatus(db, id)?.status === "done") return;
    await pause(5);
  }
  const row = turnStatus(db, id);
  throw new Error(`turn ${id} is ${row?.status ?? "missing"}${row?.error === null || row === null ? "" : `: ${row.error}`}`);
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

function provider(captured: ModelRequest[], next: (index: number) => ModelEvent[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      const index = captured.length;
      captured.push(request);
      return events(next(index));
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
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

function reply(body: string): ModelEvent[] {
  return [{ type: "text", text: body }, done("end")];
}

function toolCall(): ModelEvent[] {
  return [{ type: "tool_call", call: { id: "call-1", name: "search", arguments: "{}" } }, done("tool_use")];
}

function done(stop: Stop): ModelEvent {
  return { type: "done", stop, rawStop: stop, refusal: "", output: [], error: undefined };
}

function events(list: readonly ModelEvent[]): AsyncIterable<ModelEvent> {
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
