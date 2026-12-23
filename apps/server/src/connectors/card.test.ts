import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Message, MethodName, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { TURN_TOKEN_ENV, tokenForTurn } from "../approvals/token.js";
import { run } from "../cli/run.js";
import { callMethod } from "../cli/client.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import { setToolRunner, startTurn, unavailableTool } from "../loop/engine.js";
import type { Services } from "../protocol/dispatch.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";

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

describe("connect card", () => {
  it("writes one card per connection and conversation and continues once", async () => {
    const scripts = [
      connectorCall(),
      reply("noted"),
      connectorCall(),
      reply("noted again"),
      connectorCall(),
      reply("other chat"),
    ];
    const world = await boot(() => scripts.shift() ?? reply("continued"));
    await addMail(world, "needs_auth");
    const first = ok<"conversation.send">(
      await world.client.call("conversation.send", { conversation: world.conversation, id: "msg-1", text: "read mail" }),
    );
    await untilDone(world.db, first.turn);
    expect(await unread(world.client, world.conversation)).toBe(1);
    expect(connectRows(await readMessages(world.client, world.conversation))).toEqual([
      expect.objectContaining({
        connector: "mail",
        label: "work",
        plugin: null,
        reason: "sign-in",
        state: "needs_auth",
        text: "Sign in to Mail (work)",
      }),
    ]);

    const second = ok<"conversation.send">(
      await world.client.call("conversation.send", { conversation: world.conversation, id: "msg-2", text: "try again" }),
    );
    await untilDone(world.db, second.turn);
    expect(connectRows(await readMessages(world.client, world.conversation))).toHaveLength(1);

    await callMethod(world.daemon.socketPath, "bot.create", {
      id: "bot-2",
      name: "Other",
      chain: [{ account: "acct-1", model: "model-a" }],
    });
    const other = await conversationOf(world.client, "bot-2");
    const third = ok<"conversation.send">(
      await world.client.call("conversation.send", { conversation: other, id: "msg-3", text: "read mail too" }),
    );
    await untilDone(world.db, third.turn);
    expect(connectRows(await readMessages(world.client, other))).toHaveLength(1);
    expect(turnIds(world.db, "connect")).toEqual([]);

    ok<"connection.add">(
      await world.client.call("connection.add", { id: "mail-work", connector: "mail", label: "work" }),
    );
    const continued = turnIds(world.db, "connect");
    expect(continued).toHaveLength(2);
    for (const id of continued) await untilDone(world.db, id);
    expect(connectRows(await readMessages(world.client, world.conversation))[0]).toMatchObject({
      state: "connected",
      text: "Connected",
    });
    expect(connectRows(await readMessages(world.client, other))[0]).toMatchObject({
      state: "connected",
      text: "Connected",
    });
    expect(world.captured.some(sawContinue)).toBe(true);

    ok<"connection.add">(
      await world.client.call("connection.add", { id: "mail-work", connector: "mail", label: "work" }),
    );
    expect(turnIds(world.db, "connect")).toHaveLength(2);
  });

  it("writes a permission card and no card for an error", async () => {
    const scripts = [connectorCall(), reply("noted"), connectorCall(), reply("noted")];
    const world = await boot(() => scripts.shift() ?? reply("noted"));
    await addMail(world, "needs_permission");
    const asked = ok<"conversation.send">(
      await world.client.call("conversation.send", { conversation: world.conversation, id: "msg-1", text: "send mail" }),
    );
    await untilDone(world.db, asked.turn);
    expect(connectRows(await readMessages(world.client, world.conversation))).toEqual([
      expect.objectContaining({ reason: "permission", state: "needs_permission", text: "Allow Mail (work)" }),
    ]);

    world.db.prepare("UPDATE connections SET state = 'error' WHERE id = ?").run("mail-work");
    const failed = ok<"conversation.send">(
      await world.client.call("conversation.send", { conversation: world.conversation, id: "msg-2", text: "send again" }),
    );
    await untilDone(world.db, failed.turn);
    expect(connectRows(await readMessages(world.client, world.conversation))).toHaveLength(1);
  });

  it("puts a routine message above its connect card and does not continue", async () => {
    const scripts = [connectorCall(), reply("morning")];
    let services: Services | undefined;
    const world = await boot(() => scripts.shift() ?? reply("continued"), (value) => {
      services = value;
    });
    await addMail(world, "needs_auth");
    if (services === undefined) throw new Error("daemon did not start");
    const started = startTurn(services, {
      conversationId: world.conversation,
      trigger: "routine",
      routineId: "routine-1",
      prompt: "check mail",
    });
    await untilDone(world.db, started.turn);
    const messages = await readMessages(world.client, world.conversation);
    const cardAt = messages.findIndex((message) => message.kind === "assistant" && message.routine !== undefined);
    const connectAt = messages.findIndex((message) => message.kind === "connect");
    expect(cardAt).toBeGreaterThanOrEqual(0);
    expect(connectAt).toBe(cardAt + 1);
    expect(messages[connectAt]).toMatchObject({ reason: "sign-in", state: "needs_auth" });

    ok<"connection.add">(
      await world.client.call("connection.add", { id: "mail-work", connector: "mail", label: "work" }),
    );
    expect(turnIds(world.db, "connect")).toEqual([]);
    expect(connectRows(await readMessages(world.client, world.conversation))[0]).toMatchObject({
      state: "connected",
      text: "Connected",
    });
  });

  it("proposes one catalog card from a bot turn", async () => {
    let release: (events: ModelEvent[]) => void = () => undefined;
    const held = new Promise<ModelEvent[]>((resolve) => {
      release = resolve;
    });
    try {
      const world = await boot(() => held);
      const refused = await world.client.call("connector.propose", { connector: "github" });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.message).toBe("connector.propose runs inside a bot turn");

      const sent = ok<"conversation.send">(
        await world.client.call("conversation.send", { conversation: world.conversation, id: "msg-1", text: "need github" }),
      );
      const token = await untilToken(sent.turn);
      const env = { MARU_HOME: world.dataDir, [TURN_TOKEN_ENV]: token };
      const proposed = await run(["connector", "propose", "github"], { env, home: world.home, platform: "linux" });
      expect(proposed.exitCode).toBe(0);
      expect(proposed.stdout).toBe("proposed github\n");
      const first = connectRows(await readMessages(world.client, world.conversation));
      expect(first).toEqual([
        expect.objectContaining({
          plugin: "github",
          connector: null,
          label: null,
          reason: "install",
          state: "needs_auth",
          text: "Connect GitHub",
        }),
      ]);
      const again = await run(["connector", "propose", "github"], { env, home: world.home, platform: "linux" });
      expect(again.stdout).toBe("proposed github\n");
      const second = connectRows(await readMessages(world.client, world.conversation));
      expect(second.map((message) => message.id)).toEqual(first.map((message) => message.id));
    } finally {
      release(reply("done"));
    }
  });
});

interface World {
  readonly daemon: RunningDaemon;
  readonly home: string;
  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly client: TestClient;
  readonly conversation: string;
  readonly captured: ModelRequest[];
}

async function boot(next: () => ModelEvent[] | Promise<ModelEvent[]>, ready?: (services: Services) => void): Promise<World> {
  const { home, dataDir } = tempHome();
  const captured: ModelRequest[] = [];
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    loadProvider: () => Promise.resolve({ provider: provider(captured, next), account: account() }),
    ...(ready === undefined ? {} : { ready }),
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
  const client = await TestClient.connect(daemon.port);
  clients.push(client);
  const paired = await pair(daemon, home, dataDir, "Box");
  expect((await client.hello(paired.id, paired.key, null)).ok).toBe(true);
  const conversation = await conversationOf(client, "bot-1");
  return { daemon, home, dataDir, db, client, conversation, captured };
}

async function addMail(world: World, state: "needs_auth" | "needs_permission" | "error"): Promise<void> {
  ok<"connector.add">(
    await world.client.call("connector.add", {
      id: "mail",
      title: "Mail",
      auth: "none",
      target: { transport: "http", url: "https://example.com/mcp" },
    }),
  );
  ok<"connection.add">(
    await world.client.call("connection.add", { id: "mail-work", connector: "mail", label: "work" }),
  );
  world.db.prepare("UPDATE connections SET state = ? WHERE id = ?").run(state, "mail-work");
}

async function readMessages(client: TestClient, conversationId: string): Promise<readonly Message[]> {
  const page = ok<"conversation.read">(await client.call("conversation.read", { conversation: conversationId }));
  return page.messages;
}

function connectRows(messages: readonly Message[]): Extract<Message, { kind: "connect" }>[] {
  return messages.filter((message) => message.kind === "connect");
}

async function unread(client: TestClient, conversationId: string): Promise<number> {
  const listed = await conversationRow(client, conversationId);
  return listed.unread;
}

async function conversationOf(client: TestClient, botId: string): Promise<string> {
  const listed = ok<"bot.list">(await client.call("bot.list", {}));
  const row = listed.conversations.find((item) => item.bot === botId && item.kind === "main");
  if (row === undefined) throw new Error(`no conversation for ${botId}`);
  return row.id;
}

async function conversationRow(client: TestClient, conversationId: string): Promise<{ unread: number }> {
  const listed = ok<"bot.list">(await client.call("bot.list", {}));
  const row = listed.conversations.find((item) => item.id === conversationId);
  if (row === undefined) throw new Error("no conversation");
  return { unread: row.unread };
}

function turnIds(db: DatabaseSync, trigger: string): string[] {
  return db
    .prepare("SELECT id FROM turns WHERE trigger = ? ORDER BY rowid")
    .all(trigger)
    .map((row) => text(row, "id"));
}

function sawContinue(request: ModelRequest): boolean {
  return request.messages.some((message) => message.role === "user" && message.text === "mail/work is connected. Continue.");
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

async function untilDone(db: DatabaseSync, id: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(id);
    if (row !== undefined && text(row, "status") === "done") return;
    await pause(5);
  }
  const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(id);
  throw new Error(`turn ${id} is ${row === undefined ? "missing" : text(row, "status")}`);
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

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

function provider(captured: ModelRequest[], next: () => ModelEvent[] | Promise<ModelEvent[]>): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      captured.push(request);
      return events(next());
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

let callCount = 0;

function connectorCall(): ModelEvent[] {
  callCount += 1;
  return [
    {
      type: "tool_call",
      call: {
        id: `call-${String(callCount)}`,
        name: "connector_call",
        arguments: JSON.stringify({ connection: "mail/work", tool: "search", arguments: { q: "ok" } }),
      },
    },
    done("tool_use"),
  ];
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
