import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { MethodName, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { TURN_TOKEN_ENV, tokenForTurn } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DaemonError } from "../daemon/errors.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { int, text, textOrNull } from "../db/rows.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: DatabaseSync[] = [];
const releases: Array<(events: ModelEvent[]) => void> = [];

afterEach(async () => {
  for (let guard = 0; guard < 20 && releases.length > 0; guard += 1) {
    for (const release of releases.splice(0)) release(modelReply("ok"));
    await pause(10);
  }
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("direct mention handoff", () => {
  it("waits for the bot to read the message, then sends the brief the bot wrote", async () => {
    const world = await boot("hold");
    const chats = await mains(world.a);
    const lead = chatId(chats, "lead");
    const scout = chatId(chats, "scout");

    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: lead, id: "msg-hand", text: "@scout fix #1034" }),
    );
    const env = tokenEnv(await untilToken(sent.turn));
    await untilCaptured(world.captured, 1);
    expect(countType(world.db, "bot-message")).toBe(0);
    expect(countType(world.db, "handoff")).toBe(0);
    expect(storedData(world.db, "msg-hand")["mentioned"]).toEqual([{ id: "scout", name: "Scout" }]);
    const cue = blob(world.captured[0]);
    expect(cue).toContain("The user mentioned Scout (scout). Nothing has been sent to them.");
    expect(cue).toContain("classify bot message --handoff <bot> <brief>");

    const brief = "Fix issue #1034. Decided: keep the old file name. Send back the PR link.";
    const handed = await callMethod(
      world.daemon.socketPath,
      "bot.message",
      { bot: "scout", text: brief, key: "k-1", handoff: "send" },
      undefined,
      env,
    );
    if (handed.turn === null) throw new Error("expected a scout turn");
    expect(
      await refusal(() =>
        callMethod(
          world.daemon.socketPath,
          "bot.message",
          { bot: "scout", text: "again", key: "k-2", handoff: "send" },
          undefined,
          env,
        ),
      ),
    ).toEqual({ code: "conflict", message: "the handoff to Scout (scout) for this message is already decided" });

    await releaseUntilQuiet(world.db, [sent.turn, handed.turn]);
    const scoutPage = await read(world.a, scout);
    const inbound = scoutPage.messages.find((message) => message.kind === "event" && message.type === "bot-message");
    if (inbound === undefined || inbound.kind !== "event") throw new Error("no bot message");
    expect(inbound.text).toBe(`Message from Lead\nFor the user\n${brief}`);
    expect(inbound.forUser).toBe(true);
    expect(record(storedData(world.db, inbound.id)["handoff"])["source"]).toBe(lead);

    const leadPage = await read(world.a, lead);
    const row = leadPage.messages.find((message) => message.kind === "event" && message.type === "handoff");
    if (row === undefined || row.kind !== "event") throw new Error("no handoff row");
    expect(row.text).toBe("Handed to Scout");
    expect(row.handoff).toEqual({ bot: "scout", name: "Scout", conversation: scout, brief });
    const card = leadPage.messages.find((message) => message.kind === "card" && message.link !== undefined);
    if (card === undefined || card.kind !== "card") throw new Error("no reply card");
    expect(card.link).toEqual({ bot: "scout", name: "Scout", conversation: scout });
    expect(record(storedData(world.db, inbound.id)["handoff"])["reply"]).toBe(card.id);
    expect(countType(world.db, "handoff-skipped")).toBe(0);
    expect(countKey(world.db, "handoff:msg-hand:scout")).toBe(1);
  });

  it("sends nothing when the bot treats the mention as a reference", async () => {
    const world = await boot("answer");
    const lead = chatId(await mains(world.a), "lead");
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: lead,
        id: "msg-ref",
        text: "You must not run workers; design only and hand to @scout",
      }),
    );
    await untilDone(world.db, sent.turn);
    expect(countType(world.db, "bot-message")).toBe(0);
    expect(countType(world.db, "handoff")).toBe(0);
    const page = await read(world.a, lead);
    const note = page.messages.find((message) => message.kind === "event" && message.type === "handoff-skipped");
    expect(note?.kind === "event" ? note.text : "").toBe("Not handed off to Scout");
    expect(note?.kind === "event" ? note.handoff : "none").toBeUndefined();
  });

  it("keeps the bot's one-line reason when it declines", async () => {
    const world = await boot("hold");
    const lead = chatId(await mains(world.a), "lead");
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: lead, id: "msg-why", text: "plan it, then @scout" }),
    );
    const env = tokenEnv(await untilToken(sent.turn));
    const declined = await callMethod(
      world.daemon.socketPath,
      "bot.message",
      { bot: "scout", text: "the user wants a plan first", key: "k-why", handoff: "skip" },
      undefined,
      env,
    );
    expect(declined).toMatchObject({ turn: null, reason: "Not handed off to Scout" });
    await releaseUntilQuiet(world.db, [sent.turn]);
    const notes = (await read(world.a, lead)).messages.flatMap((message) =>
      message.kind === "event" && message.type === "handoff-skipped" ? [message.text] : [],
    );
    expect(notes).toEqual(["Not handed off to Scout: the user wants a plan first"]);
    expect(countType(world.db, "bot-message")).toBe(0);
  });

  it("refuses a handoff to a bot the message did not mention", async () => {
    const world = await boot("hold");
    const lead = chatId(await mains(world.a), "lead");
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: lead, id: "msg-one", text: "@scout look" }),
    );
    const env = tokenEnv(await untilToken(sent.turn));
    expect(
      await refusal(() =>
        callMethod(
          world.daemon.socketPath,
          "bot.message",
          { bot: "ada", text: "take this", key: "k-ada", handoff: "send" },
          undefined,
          env,
        ),
      ),
    ).toEqual({
      code: "forbidden",
      message:
        "Ada (ada) was not mentioned in the message this turn answers. The message this turn answers mentions Scout (scout); hand off to one of them by id or name.",
    });
    expect(
      await refusal(() =>
        callMethod(world.daemon.socketPath, "bot.message", {
          bot: "scout",
          text: "take this",
          key: "k-local",
          from: "lead",
          handoff: "send",
        }),
      ),
    ).toEqual({ code: "forbidden", message: "only a bot hands off, from its own turn" });
    await releaseUntilQuiet(world.db, [sent.turn]);
    expect(countType(world.db, "bot-message")).toBe(0);
  });

  it("hands off by display name when the mention has Korean text right after it", async () => {
    const world = await boot("hold");
    const lead = chatId(await mains(world.a), "lead");
    await callMethod(world.daemon.socketPath, "bot.create", {
      id: "reviewer",
      name: "Code Reviewer",
      chain: [{ account: "acct-1", model: "model-a" }],
    });
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: lead,
        id: "msg-ko",
        text: "@SCOUT에게 맡기고 @code reviewer도 봐줘",
      }),
    );
    const env = tokenEnv(await untilToken(sent.turn));
    expect(storedData(world.db, "msg-ko")["mentioned"]).toEqual([
      { id: "scout", name: "Scout" },
      { id: "reviewer", name: "Code Reviewer" },
    ]);
    const byName = await callMethod(
      world.daemon.socketPath,
      "bot.message",
      { bot: "@scout", text: "Take the dock.", key: "k-ko-1", handoff: "send" },
      undefined,
      env,
    );
    if (byName.turn === null) throw new Error("expected a scout turn");
    const spaced = await callMethod(
      world.daemon.socketPath,
      "bot.message",
      { bot: "code  REVIEWER", text: "Review the dock.", key: "k-ko-2", handoff: "send" },
      undefined,
      env,
    );
    if (spaced.turn === null) throw new Error("expected a reviewer turn");
    expect(
      await refusal(() =>
        callMethod(
          world.daemon.socketPath,
          "bot.message",
          { bot: "Nobody", text: "take this", key: "k-ko-3", handoff: "send" },
          undefined,
          env,
        ),
      ),
    ).toEqual({
      code: "forbidden",
      message:
        "there is no bot named Nobody. The message this turn answers mentions Scout (scout), Code Reviewer (reviewer); hand off to one of them by id or name.",
    });
    await releaseUntilQuiet(world.db, [sent.turn, byName.turn, spaced.turn]);
    expect(countKey(world.db, "handoff:msg-ko:scout")).toBe(1);
    expect(countKey(world.db, "handoff:msg-ko:reviewer")).toBe(1);
  });

  it("says why when the message this turn answers mentions no bot", async () => {
    const world = await boot("hold");
    const lead = chatId(await mains(world.a), "lead");
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: lead, id: "msg-none", text: "ask scout about it" }),
    );
    const env = tokenEnv(await untilToken(sent.turn));
    expect(
      await refusal(() =>
        callMethod(
          world.daemon.socketPath,
          "bot.message",
          { bot: "Scout", text: "take this", key: "k-none", handoff: "send" },
          undefined,
          env,
        ),
      ),
    ).toEqual({
      code: "forbidden",
      message:
        "the message this turn answers mentions no other bot (the person writes @Name to mention one), so there is nothing to hand off. Use classify bot message <bot> <text> to message a bot.",
    });
    await releaseUntilQuiet(world.db, [sent.turn]);
    expect(countType(world.db, "bot-message")).toBe(0);
  });

  it("decides each mentioned bot on its own", async () => {
    const world = await boot("hold");
    const lead = chatId(await mains(world.a), "lead");
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", {
        conversation: lead,
        id: "msg-two",
        text: "@scout check the dock, and @ada can review later",
      }),
    );
    const env = tokenEnv(await untilToken(sent.turn));
    await untilCaptured(world.captured, 1);
    expect(blob(world.captured[0])).toContain("The user mentioned Scout (scout), Ada (ada).");
    const handed = await callMethod(
      world.daemon.socketPath,
      "bot.message",
      { bot: "scout", text: "Check the dock and report.", key: "k-s", handoff: "send" },
      undefined,
      env,
    );
    if (handed.turn === null) throw new Error("expected a scout turn");
    await releaseUntilQuiet(world.db, [sent.turn, handed.turn]);
    expect(countKey(world.db, "handoff:msg-two:scout")).toBe(1);
    expect(countKey(world.db, "handoff:msg-two:ada")).toBe(0);
    const labels = (await read(world.a, lead)).messages.flatMap((message) =>
      message.kind === "event" && (message.type === "handoff" || message.type === "handoff-skipped")
        ? [message.text]
        : [],
    );
    expect(labels).toEqual(["Handed to Scout", "Not handed off to Ada"]);
  });

  it("leaves a mention of the current bot as plain text", async () => {
    const world = await boot("answer");
    const lead = chatId(await mains(world.a), "lead");
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: lead, id: "msg-self", text: "@lead hello" }),
    );
    await untilDone(world.db, sent.turn);
    expect(countType(world.db, "handoff")).toBe(0);
    expect(countType(world.db, "handoff-skipped")).toBe(0);
    expect(countType(world.db, "bot-message")).toBe(0);
    expect(storedData(world.db, "msg-self")["mentioned"]).toBeUndefined();
    expect(world.captured.some((request) => blob(request).includes("The user mentioned"))).toBe(false);
  });

  it("does not hand off a team post", async () => {
    const world = await boot("answer");
    const chats = await mains(world.a);
    const created = ok<"team.create">(
      await world.a.call("team.create", {
        id: "team-1",
        title: "Launch",
        coordinator: "lead",
        members: ["lead", "scout", "ada"],
      }),
    );
    expect(created.kind).toBe("team");
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: "team-1", id: "msg-team", text: "@scout hello" }),
    );
    await untilDone(world.db, sent.turn);
    expect(countType(world.db, "handoff")).toBe(0);
    expect(countType(world.db, "handoff-skipped")).toBe(0);
    const listedTeam = ok<"bot.list">(await world.a.call("bot.list", {})).conversations.find((item) => item.id === "team-1");
    const seat = listedTeam?.seats?.find((item) => item.bot === "scout")?.conversation;
    if (seat === undefined) throw new Error("no seat for scout");
    const scoutPage = await read(world.a, seat);
    expect(scoutPage.messages.some((message) => message.kind === "user" && message.text === "@scout hello")).toBe(true);
    expect((await read(world.a, chatId(chats, "scout"))).messages).toEqual([]);
  });

  it("does not offer the sender back while the handoff has no reply", async () => {
    const world = await boot("hold");
    const chats = await mains(world.a);
    const lead = chatId(chats, "lead");
    const scout = chatId(chats, "scout");
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: lead, id: "msg-loop", text: "@scout check the dock" }),
    );
    const env = tokenEnv(await untilToken(sent.turn));
    const handed = await callMethod(
      world.daemon.socketPath,
      "bot.message",
      { bot: "scout", text: "Check the dock.", key: "k-loop", handoff: "send" },
      undefined,
      env,
    );
    if (handed.turn === null) throw new Error("expected a scout turn");
    const inboundId = messageIdForKey(world.db, "handoff:msg-loop:scout");
    expect(record(storedData(world.db, inboundId)["handoff"])["reply"]).toBeNull();

    const reverse = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: scout, id: "msg-back", text: "@lead something" }),
    );
    expect(storedData(world.db, "msg-back")["mentioned"]).toBeUndefined();

    await releaseUntilQuiet(world.db, [sent.turn, handed.turn, reverse.turn]);
    const card = (await read(world.a, lead)).messages.find((message) => message.kind === "card");
    if (card === undefined) throw new Error("no reply card");
    expect(record(storedData(world.db, inboundId)["handoff"])["reply"]).toBe(card.id);
    expect(countKey(world.db, "handoff:msg-back:lead")).toBe(0);
    expect(countType(world.db, "handoff-skipped")).toBe(0);
  });
});

interface World {
  readonly daemon: RunningDaemon;
  readonly db: DatabaseSync;
  readonly a: TestClient;
  readonly captured: ModelRequest[];
}

async function boot(mode: "answer" | "hold"): Promise<World> {
  const captured: ModelRequest[] = [];
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    loadProvider: () => Promise.resolve({ provider: provider(captured, mode), account: account() }),
  });
  running.push(daemon);
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  extra.push(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  for (const bot of [
    { id: "lead", name: "Lead" },
    { id: "scout", name: "Scout" },
    { id: "ada", name: "Ada" },
  ]) {
    await callMethod(daemon.socketPath, "bot.create", {
      id: bot.id,
      name: bot.name,
      chain: [{ account: "acct-1", model: "model-a" }],
    });
  }
  const a = await connect(daemon.port);
  const first = await pair(daemon, home, dataDir, "Box one");
  expect((await a.hello(first.id, first.key, null)).ok).toBe(true);
  return { daemon, db, a, captured };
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

async function mains(client: TestClient): Promise<Map<string, string>> {
  const list = ok<"bot.list">(await client.call("bot.list", {}));
  const map = new Map<string, string>();
  for (const conversation of list.conversations) {
    if (conversation.kind === "main") map.set(conversation.bot, conversation.id);
  }
  return map;
}

function chatId(chats: ReadonlyMap<string, string>, botId: string): string {
  const id = chats.get(botId);
  if (id === undefined) throw new Error(`no main for ${botId}`);
  return id;
}

async function read(client: TestClient, conversationId: string): Promise<Result<"conversation.read">> {
  return ok<"conversation.read">(await client.call("conversation.read", { conversation: conversationId }));
}

function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

async function untilDone(db: DatabaseSync, id: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (isDone(db, id)) return;
    await pause(5);
  }
  const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(id);
  const status = row === undefined ? "missing" : text(row, "status");
  const error = row === undefined ? null : textOrNull(row, "error");
  throw new Error(`turn ${id} is ${status}${error === null ? "" : `: ${error}`}`);
}

function isDone(db: DatabaseSync, id: string): boolean {
  const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(id);
  return row !== undefined && text(row, "status") === "done";
}

async function untilCaptured(captured: readonly ModelRequest[], count: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (captured.length >= count) return;
    await pause(5);
  }
  throw new Error(`saw ${String(captured.length)} requests, wanted ${String(count)}`);
}

async function releaseUntilQuiet(db: DatabaseSync, ids: readonly string[]): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    for (const release of releases.splice(0)) release(modelReply("ok"));
    const runningTurn = db.prepare("SELECT count(*) AS n FROM turns WHERE status = 'running'").get();
    const quiet = ids.every((id) => isDone(db, id)) && runningTurn !== undefined && int(runningTurn, "n") === 0;
    if (quiet && releases.length === 0) return;
    await pause(10);
  }
  throw new Error("held turns did not finish");
}

function messageIdForKey(db: DatabaseSync, key: string): string {
  const row = db
    .prepare(`SELECT id FROM messages WHERE kind = 'event' AND json_extract(data, '$.key') = ?`)
    .get(key);
  if (row === undefined) throw new Error(`no message for ${key}`);
  return text(row, "id");
}

function countKey(db: DatabaseSync, key: string): number {
  const row = db.prepare("SELECT count(*) AS n FROM messages WHERE json_extract(data, '$.key') = ?").get(key);
  if (row === undefined) return 0;
  return int(row, "n");
}

function countType(db: DatabaseSync, type: string): number {
  const row = db.prepare("SELECT count(*) AS n FROM messages WHERE json_extract(data, '$.type') = ?").get(type);
  if (row === undefined) return 0;
  return int(row, "n");
}

function storedData(db: DatabaseSync, id: string): Record<string, unknown> {
  const row = db.prepare("SELECT data FROM messages WHERE id = ?").get(id);
  if (row === undefined) throw new Error(`no message ${id}`);
  const parsed: unknown = JSON.parse(text(row, "data"));
  return record(parsed);
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("expected an object");
  return value as Record<string, unknown>;
}

function blob(request: ModelRequest | undefined): string {
  if (request === undefined) return "";
  return request.messages.map((message) => ("text" in message ? message.text : "")).join("\n");
}

function tokenEnv(token: string): NodeJS.ProcessEnv {
  return { [TURN_TOKEN_ENV]: token };
}

async function untilToken(turnId: string): Promise<string> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const token = tokenForTurn(turnId);
    if (token !== null) return token;
    await pause(5);
  }
  throw new Error("no turn token");
}

async function refusal(call: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await call();
  } catch (error) {
    if (error instanceof DaemonError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("expected a refusal");
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function provider(captured: ModelRequest[], mode: "answer" | "hold"): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      captured.push(request);
      if (mode === "hold") {
        const pending = new Promise<ModelEvent[]>((resolve) => {
          releases.push(resolve);
        });
        return events(pending);
      }
      return events(modelReply("ok"));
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

function modelReply(body: string): ModelEvent[] {
  return [{ type: "text", text: body }, done("end")];
}

function done(stop: Stop): ModelEvent {
  return { type: "done", stop, rawStop: stop, refusal: "", output: [], error: undefined };
}

function events(list: ModelEvent[] | Promise<ModelEvent[]>): AsyncIterable<ModelEvent> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const value of await list) yield value;
    },
  };
}
