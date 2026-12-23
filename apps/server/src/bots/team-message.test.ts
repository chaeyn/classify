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
import { openDatabase } from "../db/database.js";
import { int, text } from "../db/rows.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: DatabaseSync[] = [];
const heldLists: Held[][] = [];

afterEach(async () => {
  for (const held of heldLists.splice(0)) {
    for (const entry of held) if (!entry.released) entry.release(modelReply(""));
  }
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

interface Held {
  readonly request: ModelRequest;
  released: boolean;
  release(events: ModelEvent[]): void;
}

interface World {
  readonly daemon: RunningDaemon;
  readonly home: string;
  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly a: TestClient;
  readonly held: Held[];
}

describe("team bot messages", () => {
  it("returns the receiver's answer to the sender's team seat and starts its turn there", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const adaSeat = await seatId(world.a, teamId, "ada");
    const adaMain = await mainId(world.a, "ada");
    const portfolioMain = await mainId(world.a, "portfolio");

    const post = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-post", text: "@ada ask Portfolio for the chart" }),
    );
    const adaRequest = await waitRequest(world, requestText("@ada ask Portfolio for the chart"), "ada seat turn");
    const sent = await sendBot(world, await untilToken(post.turn), "portfolio", "find the chart", "k-team-1");
    if (sent.turn === null) throw new Error("expected a receiver turn");
    const portfolioRequest = await waitRequest(world, requestText("Message from Ada\nfind the chart"), "portfolio turn");
    worldRelease(adaRequest, modelReply("Handed it to Portfolio."));
    worldRelease(portfolioRequest, modelReply("Portfolio found the chart."));
    const followRequest = await waitRequest(
      world,
      requestText("Message from Portfolio\nPortfolio found the chart."),
      "ada follow-up turn",
    );
    worldRelease(followRequest, modelReply("Portfolio found the chart."));
    await untilStatus(world.db, sent.turn, "done");
    await untilBotTurnDone(world.db, adaSeat);

    const origin = { team: teamId, post: "msg-post", sender: adaSeat };
    const stored = world.db.prepare("SELECT data FROM messages WHERE id = ?").get(sent.message);
    if (stored === undefined) throw new Error("no bot message row");
    expect(JSON.parse(text(stored, "data"))).toMatchObject({
      type: "bot-message",
      from: "ada",
      key: "k-team-1",
      team: { conversation: teamId, post: "msg-post" },
      teamOrigin: origin,
    });
    const receiverTurn = world.db.prepare("SELECT team, team_post_id FROM turns WHERE id = ?").get(sent.turn);
    if (receiverTurn === undefined) throw new Error("no receiver turn");
    expect(JSON.parse(text(receiverTurn, "team"))).toEqual({ conversation: teamId, post: "msg-post" });
    expect(text(receiverTurn, "team_post_id")).toBe("msg-post");

    const receiver = await read(world.a, portfolioMain);
    const inbound = receiver.messages.find((message) => message.kind === "event" && message.type === "bot-message");
    expect(inbound).toMatchObject({
      text: "Message from Ada\nfind the chart",
      team: { conversation: teamId, post: "msg-post" },
    });
    const answer = receiver.messages.find((message) => message.kind === "assistant" && message.text === "Portfolio found the chart.");
    expect(answer?.team).toEqual({ conversation: teamId, post: "msg-post" });
    expect(unreadOf(world.db, portfolioMain)).toBe(0);
    expect(noticeCount(world.db, portfolioMain)).toBe(0);

    const adaSeatPage = await read(world.a, adaSeat);
    const replies = adaSeatPage.messages.filter((message) => message.kind === "event" && message.type === "bot-message");
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({
      text: "Message from Portfolio\nPortfolio found the chart.",
      team: { conversation: teamId, post: "msg-post" },
    });
    const follow = adaSeatPage.messages.find((message) => message.kind === "assistant" && message.text === "Portfolio found the chart.");
    expect(follow?.team).toEqual({ conversation: teamId, post: "msg-post" });
    const turns = world.db
      .prepare("SELECT trigger, team, team_post_id FROM turns WHERE conversation_id = ? ORDER BY rowid")
      .all(adaSeat);
    expect(turns.map((row) => text(row, "trigger"))).toEqual(["user", "bot"]);
    const followTurn = turns[1];
    if (followTurn === undefined) throw new Error("no follow-up turn");
    expect(JSON.parse(text(followTurn, "team"))).toEqual({ conversation: teamId, post: "msg-post" });
    expect(text(followTurn, "team_post_id")).toBe("msg-post");

    expect(botTurns(world.db, adaMain)).toBe(0);
    expect(botMessageCount(world.db, adaMain)).toBe(0);
    expect(botMessageCount(world.db, adaSeat)).toBe(1);
  });

  it("reports a failed receiver turn to the team origin", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const adaSeat = await seatId(world.a, teamId, "ada");
    const portfolioMain = await mainId(world.a, "portfolio");

    const post = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-fail", text: "@ada ask Portfolio for the chart" }),
    );
    const adaRequest = await waitRequest(world, requestText("@ada ask Portfolio for the chart"), "ada seat turn");
    const sent = await sendBot(world, await untilToken(post.turn), "portfolio", "find the chart", "k-team-2");
    if (sent.turn === null) throw new Error("expected a receiver turn");
    const portfolioRequest = await waitRequest(world, requestText("Message from Ada\nfind the chart"), "portfolio turn");
    worldRelease(adaRequest, modelReply("Handed it to Portfolio."));
    worldRelease(portfolioRequest, [done("error")]);
    const followRequest = await waitRequest(
      world,
      requestText("Message from Portfolio\nCould not answer: the provider request failed"),
      "ada follow-up turn",
    );
    worldRelease(followRequest, modelReply("Portfolio could not answer."));
    await untilStatus(world.db, sent.turn, "error");
    await untilBotTurnDone(world.db, adaSeat);

    const adaSeatPage = await read(world.a, adaSeat);
    const failedReply = adaSeatPage.messages.find((message) => message.kind === "event" && message.type === "bot-message");
    expect(failedReply).toMatchObject({
      text: "Message from Portfolio\nCould not answer: the provider request failed",
      team: { conversation: teamId, post: "msg-fail" },
    });
    expect(world.db.prepare("SELECT status, error FROM turns WHERE id = ?").get(sent.turn)).toEqual({
      status: "error",
      error: "the provider request failed",
    });
    expect(botTurns(world.db, adaSeat)).toBe(1);
    expect(unreadOf(world.db, portfolioMain)).toBe(0);
    expect(noticeCount(world.db, portfolioMain)).toBe(0);
  });

  it("maps two turns' bot messages to their own team posts", async () => {
    const world = await boot();
    const teamId = await createTeam(world);
    const adaSeat = await seatId(world.a, teamId, "ada");
    const scoutSeat = await seatId(world.a, teamId, "scout");

    const first = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-one", text: "@ada ask Portfolio one" }),
    );
    const adaRequest = await waitRequest(world, requestText("@ada ask Portfolio one"), "ada seat turn");
    const second = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: teamId, id: "msg-two", text: "@scout ask Portfolio two" }),
    );
    const scoutRequest = await waitRequest(world, requestText("@scout ask Portfolio two"), "scout seat turn");

    const sentOne = await sendBot(world, await untilToken(first.turn), "portfolio", "one", "k-one");
    const sentTwo = await sendBot(world, await untilToken(second.turn), "portfolio", "two", "k-two");
    if (sentOne.turn === null || sentTwo.turn === null) throw new Error("expected receiver turns");
    const portfolioOne = await waitRequest(world, requestText("Message from Ada\none"), "first receiver turn");
    worldRelease(adaRequest, modelReply("Handed it over."));
    worldRelease(portfolioOne, modelReply("answer one"));
    const adaFollow = await waitRequest(world, requestText("Message from Portfolio\nanswer one"), "ada follow-up");
    worldRelease(adaFollow, modelReply("answer one"));
    const portfolioTwo = await waitRequest(world, requestText("Message from Scout\ntwo"), "second receiver turn");
    worldRelease(scoutRequest, modelReply("Handed it over."));
    worldRelease(portfolioTwo, modelReply("answer two"));
    const scoutFollow = await waitRequest(world, requestText("Message from Portfolio\nanswer two"), "scout follow-up");
    worldRelease(scoutFollow, modelReply("answer two"));
    await untilBotTurnDone(world.db, adaSeat);
    await untilBotTurnDone(world.db, scoutSeat);

    const adaReply = (await read(world.a, adaSeat)).messages.find(
      (message) => message.kind === "event" && message.type === "bot-message",
    );
    expect(adaReply).toMatchObject({
      text: "Message from Portfolio\nanswer one",
      team: { conversation: teamId, post: "msg-one" },
    });
    const scoutReply = (await read(world.a, scoutSeat)).messages.find(
      (message) => message.kind === "event" && message.type === "bot-message",
    );
    expect(scoutReply).toMatchObject({
      text: "Message from Portfolio\nanswer two",
      team: { conversation: teamId, post: "msg-two" },
    });
    expect(botMessageCount(world.db, adaSeat)).toBe(1);
    expect(botMessageCount(world.db, scoutSeat)).toBe(1);
  });
});

function sendBot(
  world: World,
  token: string,
  bot: string,
  body: string,
  key: string,
): Promise<Result<"bot.message">> {
  return callMethod(
    world.daemon.socketPath,
    "bot.message",
    { bot, text: body, key },
    undefined,
    { [TURN_TOKEN_ENV]: token },
  );
}

function worldRelease(entry: Held, events: ModelEvent[]): void {
  entry.release(events);
}

async function boot(): Promise<World> {
  const { home, dataDir } = tempHome();
  const held: Held[] = [];
  heldLists.push(held);
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    loadProvider: () => Promise.resolve({ provider: providerFor(held), account: account() }),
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
    { id: "ada", name: "Ada" },
    { id: "scout", name: "Scout" },
    { id: "portfolio", name: "Portfolio" },
  ]) {
    await callMethod(daemon.socketPath, "bot.create", {
      id: bot.id,
      name: bot.name,
      chain: [{ account: "acct-1", model: "model-a" }],
    });
  }
  const a = await connect(daemon.port);
  const paired = await pair(daemon, home, dataDir, "Box one");
  expect((await a.hello(paired.id, paired.key, null)).ok).toBe(true);
  return { daemon, home, dataDir, db, a, held };
}

async function createTeam(world: World): Promise<string> {
  const created = ok<"team.create">(
    await world.a.call("team.create", { id: "team-1", title: "Launch", coordinator: "lead", members: ["lead", "ada", "scout"] }),
  );
  return created.id;
}

function requestText(body: string): (request: ModelRequest) => boolean {
  return (request) =>
    request.messages.some((message) => message.role === "user" && message.text.includes(body));
}

async function waitRequest(
  world: World,
  match: (request: ModelRequest) => boolean,
  label: string,
): Promise<Held> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const found = world.held.find((entry) => !entry.released && match(entry.request));
    if (found !== undefined) return found;
    await pause(5);
  }
  throw new Error(`no ${label}`);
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

async function untilStatus(db: DatabaseSync, turnId: string, status: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(turnId);
    if (row !== undefined && text(row, "status") === status) return;
    await pause(5);
  }
  const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(turnId);
  throw new Error(`turn ${turnId} is ${row === undefined ? "missing" : text(row, "status")}`);
}

async function untilBotTurnDone(db: DatabaseSync, conversationId: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const rows = db
      .prepare("SELECT status FROM turns WHERE conversation_id = ? AND trigger = 'bot'")
      .all(conversationId);
    if (rows.length > 0 && rows.every((row) => text(row, "status") === "done")) return;
    await pause(5);
  }
  throw new Error(`no finished bot turn in ${conversationId}`);
}

function botTurns(db: DatabaseSync, conversationId: string): number {
  const row = db
    .prepare("SELECT count(*) AS n FROM turns WHERE conversation_id = ? AND trigger = 'bot'")
    .get(conversationId);
  return row === undefined ? 0 : int(row, "n");
}

function botMessageCount(db: DatabaseSync, conversationId: string): number {
  const rows = db.prepare("SELECT data FROM messages WHERE conversation_id = ? AND kind = 'event'").all(conversationId);
  let count = 0;
  for (const row of rows) {
    const data = JSON.parse(text(row, "data")) as { type?: string };
    if (data.type === "bot-message") count += 1;
  }
  return count;
}

function unreadOf(db: DatabaseSync, conversationId: string): number {
  const row = db.prepare("SELECT unread_count FROM conversations WHERE id = ?").get(conversationId);
  if (row === undefined) throw new Error(`no conversation ${conversationId}`);
  return int(row, "unread_count");
}

function noticeCount(db: DatabaseSync, conversationId: string): number {
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM events
       JOIN messages ON messages.id = events.ref
       WHERE events.type = 'notice' AND messages.conversation_id = ?`,
    )
    .get(conversationId);
  if (row === undefined) throw new Error("no notice count");
  return int(row, "n");
}

async function listed(client: TestClient): Promise<Result<"bot.list">> {
  return ok<"bot.list">(await client.call("bot.list", {}));
}

async function read(client: TestClient, conversationId: string): Promise<Result<"conversation.read">> {
  return ok<"conversation.read">(await client.call("conversation.read", { conversation: conversationId }));
}

async function mainId(client: TestClient, botId: string): Promise<string> {
  const row = (await listed(client)).conversations.find((item) => item.bot === botId && item.kind === "main");
  if (row === undefined) throw new Error(`no main for ${botId}`);
  return row.id;
}

async function seatId(client: TestClient, teamId: string, botId: string): Promise<string> {
  const team = (await listed(client)).conversations.find((item) => item.id === teamId);
  const seat = team?.seats?.find((item) => item.bot === botId);
  if (seat === undefined) throw new Error(`no seat for ${botId}`);
  return seat.conversation;
}

async function pair(
  daemon: RunningDaemon,
  home: string,
  dataDir: string,
  name: string,
): Promise<{ id: string; key: TestKey }> {
  const listedDevices = await run(["device", "pair", name], { env: { MARU_HOME: dataDir }, home });
  expect(listedDevices.exitCode).toBe(0);
  const code = /^code: (\S+)$/m.exec(listedDevices.stdout)?.[1];
  if (code === undefined) throw new Error(`no code in ${listedDevices.stdout}`);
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

function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function providerFor(held: Held[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      if (request.tools?.some((tool) => tool.name === "team_route")) return events(modelReply("no route"));
      let resolveEvents: (list: ModelEvent[]) => void = () => undefined;
      const pending = new Promise<ModelEvent[]>((resolve) => {
        resolveEvents = resolve;
      });
      const entry: Held = {
        request,
        released: false,
        release: (list) => {
          entry.released = true;
          resolveEvents(list);
        },
      };
      held.push(entry);
      return events(pending);
    },
    classify: () => ({ failure: "network", action: "stop", retryAfterSeconds: null, message: "the provider request failed" }),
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
  return {
    type: "done",
    stop,
    rawStop: stop,
    refusal: "",
    output: [],
    error: stop === "error" ? { type: "server_error", message: "boom" } : undefined,
  };
}

function events(list: ModelEvent[] | Promise<ModelEvent[]>): AsyncIterable<ModelEvent> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const value of await list) yield value;
    },
  };
}
