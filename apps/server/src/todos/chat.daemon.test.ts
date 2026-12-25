import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { MethodName, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";

const NOW = new Date(2026, 11, 25, 9, 0);
const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: DatabaseSync[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

interface World {
  readonly daemon: RunningDaemon;
  readonly db: DatabaseSync;
  readonly client: TestClient;
  readonly botConversation: string;
  readonly teamConversation: string;
  readonly captured: ModelRequest[];
}

async function boot(): Promise<World> {
  const { home, dataDir } = tempHome();
  const captured: ModelRequest[] = [];
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    now: () => NOW,
    loadProvider: () => Promise.resolve({ provider: provider(captured), account: account() }),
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
    { id: "bot-1", name: "Primary" },
    { id: "lead", name: "Lead" },
    { id: "scout", name: "Scout" },
  ]) {
    await callMethod(daemon.socketPath, "bot.create", {
      id: bot.id,
      name: bot.name,
      chain: [{ account: "acct-1", model: "model-a" }],
    });
  }
  const listed = await callMethod(daemon.socketPath, "bot.list", {});
  const botConversation = listed.conversations.find((item) => item.bot === "bot-1" && item.kind === "main")?.id;
  if (botConversation === undefined) throw new Error("no main conversation for bot-1");
  await callMethod(daemon.socketPath, "team.create", {
    id: "team-1",
    title: "Launch",
    coordinator: "lead",
    members: ["lead", "scout"],
  });
  const client = await connect(daemon.port);
  const paired = await pair(daemon, home, dataDir);
  expect((await client.hello(paired.id, paired.key, null)).ok).toBe(true);
  return { daemon, db, client, botConversation, teamConversation: "team-1", captured };
}

async function pair(daemon: RunningDaemon, home: string, dataDir: string): Promise<{ id: string; key: TestKey }> {
  const listed = await run(["device", "pair", "Test box"], { env: { MARU_HOME: dataDir }, home });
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

function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

async function untilDone(db: DatabaseSync, turnId: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(turnId);
    if (row !== undefined && text(row, "status") === "done") return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`turn ${turnId} did not finish`);
}

function turnCount(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS n FROM turns").get();
  return row === undefined || typeof row["n"] !== "number" ? 0 : row["n"];
}

async function read(client: TestClient, conversation: string): Promise<Result<"conversation.read">> {
  return ok<"conversation.read">(await client.call("conversation.read", { conversation }));
}

describe("todo phrase in chat", () => {
  it("adds a todo from a one-to-one message without a turn or a model call", async () => {
    const world = await boot();
    const frame = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.botConversation,
        id: "msg-1",
        text: "  add Buy milk to my todo list!  ",
      }),
    );
    expect(frame).toEqual({ message: "msg-1", turn: "msg-1" });
    expect(world.captured).toHaveLength(0);
    expect(turnCount(world.db)).toBe(0);

    const page = await read(world.client, world.botConversation);
    expect(page.turns).toEqual([]);
    expect(page.messages).toHaveLength(2);
    expect(page.messages[0]).toMatchObject({
      id: "msg-1",
      kind: "user",
      turn: null,
      text: "  add Buy milk to my todo list!  ",
    });
    expect(page.messages[1]).toMatchObject({
      kind: "event",
      type: "todo-added",
      turn: null,
      text: "Added to today's list: Buy milk",
    });

    expect(await callMethod(world.daemon.socketPath, "todo.list", {})).toMatchObject({
      date: "2026-12-25",
      todos: [{ text: "Buy milk", done: false, source: "chat" }],
    });

    const again = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.botConversation,
        id: "msg-1",
        text: "  add Buy milk to my todo list!  ",
      }),
    );
    expect(again).toEqual(frame);
    expect((await read(world.client, world.botConversation)).messages).toHaveLength(2);
    expect((await callMethod(world.daemon.socketPath, "todo.list", {})).todos).toHaveLength(1);
  });

  it("adds a todo from a team message without routing, a seat turn, or a model call", async () => {
    const world = await boot();
    const frame = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.teamConversation,
        id: "msg-team-1",
        text: "\uD560 \uC77C\uC5D0 \uC6B0\uC720 \uC0AC\uAE30 \uCD94\uAC00\uD574\uC918!",
      }),
    );
    expect(frame).toEqual({ message: "msg-team-1", turn: "msg-team-1" });
    expect(world.captured).toHaveLength(0);
    expect(turnCount(world.db)).toBe(0);

    const page = await read(world.client, world.teamConversation);
    expect(page.turns).toEqual([]);
    expect(page.messages).toHaveLength(2);
    expect(page.messages[0]).toMatchObject({ kind: "user", turn: null, text: "\uD560 \uC77C\uC5D0 \uC6B0\uC720 \uC0AC\uAE30 \uCD94\uAC00\uD574\uC918!" });
    expect(page.messages[1]).toMatchObject({
      kind: "event",
      type: "todo-added",
      turn: null,
      text: "Added to today's list: \uC6B0\uC720 \uC0AC\uAE30",
    });
    expect(await callMethod(world.daemon.socketPath, "todo.list", {})).toMatchObject({
      date: "2026-12-25",
      todos: [{ text: "\uC6B0\uC720 \uC0AC\uAE30", source: "chat" }],
    });
  });

  it("treats an empty or overlong phrase as a normal message", async () => {
    const world = await boot();
    for (const [index, body] of [
      "add    to todos",
      `add ${"x".repeat(201)} to todos`,
      "please add milk to todos",
    ].entries()) {
      const before = world.captured.length;
      const frame = ok<"conversation.send">(
        await world.client.call("conversation.send", {
          conversation: world.botConversation,
          id: `msg-normal-${String(index)}`,
          text: body,
        }),
      );
      expect(frame.turn).not.toBe(frame.message);
      await untilDone(world.db, frame.turn);
      expect(world.captured.length).toBe(before + 1);
    }
    expect((await callMethod(world.daemon.socketPath, "todo.list", {})).todos).toEqual([]);
    expect(turnCount(world.db)).toBe(3);
  });

  it("keeps the original text case and punctuation outside the captured phrase", async () => {
    const world = await boot();
    ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.botConversation,
        id: "msg-case",
        text: "ADD Call the Bank TODAY to TODOS?",
      }),
    );
    expect((await callMethod(world.daemon.socketPath, "todo.list", {})).todos).toMatchObject([
      { text: "Call the Bank TODAY", source: "chat" },
    ]);
  });
});

function provider(captured: ModelRequest[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      if (request.tools?.some((tool) => tool.name === "team_route") === true) return events(reply("no route"));
      captured.push(request);
      return events(reply("ok"));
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
