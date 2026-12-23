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
import { text, textOrNull } from "../db/rows.js";
import { setToolRunner, unavailableTool } from "../loop/engine.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, Provider, ProviderAccount, Stop } from "../providers/index.js";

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

describe("phase 1 exit drills", () => {
  it("falls back to the second model when the first account is disabled mid-turn", async () => {
    const script: Script = { failing: new Set(["acct-1"]), calls: [] };
    const world = await boot(script);
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-1", text: "hello" }),
    );
    await untilDone(world.db, sent.turn);

    for (const client of [world.a, world.b]) {
      const page = ok<"conversation.read">(await client.call("conversation.read", { conversation: world.conversation }));
      const turn = turnIn(page, sent.turn);
      expect(turn.state).toBe("done");
      const assistant = page.messages.filter((message) => message.kind === "assistant");
      expect(assistant).toHaveLength(1);
      expect(assistant[0]?.text).toBe("answer from acct-2");
      expect(turn.attempts[0]).toMatchObject({ account: "acct-1", model: "model-a" });
      expect(turn.attempts.at(-1)).toMatchObject({ account: "acct-2", model: "model-b", outcome: "answered" });
    }

    expect(script.calls).toEqual(["acct-1", "acct-2"]);
    const disabled = world.db.prepare("SELECT status FROM accounts WHERE id = 'acct-1'").get();
    if (disabled === undefined) throw new Error("no account row");
    expect(text(disabled, "status")).toBe("needs-sign-in");
  });

  it("ends in the error row when every account is disabled, and Retry works after one is restored", async () => {
    const script: Script = { failing: new Set(["acct-1", "acct-2"]), calls: [] };
    const world = await boot(script);
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-1", text: "hello" }),
    );
    await untilState(world.db, sent.turn, "error");

    for (const client of [world.a, world.b]) {
      const page = ok<"conversation.read">(await client.call("conversation.read", { conversation: world.conversation }));
      const turn = turnIn(page, sent.turn);
      expect(turn.state).toBe("error");
      expect(page.messages.filter((message) => message.kind === "assistant")).toHaveLength(0);
      expect(turn.attempts.map((item) => item.account)).toEqual(["acct-1", "acct-2"]);
    }

    script.failing.delete("acct-2");
    world.db.prepare("UPDATE accounts SET status = 'unknown', error = NULL, skip_until = NULL WHERE id = 'acct-2'").run();

    const retried = ok<"conversation.retry">(
      await world.b.call("conversation.retry", { conversation: world.conversation, turn: sent.turn, key: "retry-1" }),
    );
    await untilDone(world.db, retried.turn);
    const page = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversation }));
    expect(turnIn(page, retried.turn).state).toBe("done");
    const assistant = page.messages.filter((message) => message.kind === "assistant");
    expect(assistant).toHaveLength(1);
    expect(assistant[0]?.text).toBe("answer from acct-2");
  });

  it("shows the same unread state on two devices", async () => {
    const script: Script = { failing: new Set(), calls: [] };
    const world = await boot(script);
    const sent = ok<"conversation.send">(
      await world.a.call("conversation.send", { conversation: world.conversation, id: "msg-1", text: "hello" }),
    );
    await untilDone(world.db, sent.turn);

    expect(await listed(world.a, world.conversation)).toEqual({ readSeq: 0, unread: 1 });
    expect(await listed(world.b, world.conversation)).toEqual({ readSeq: 0, unread: 1 });

    const page = ok<"conversation.read">(await world.a.call("conversation.read", { conversation: world.conversation }));
    const last = page.messages.at(-1);
    if (last === undefined) throw new Error("no message");
    ok<"conversation.markRead">(
      await world.a.call("conversation.markRead", { conversation: world.conversation, seq: last.seq }),
    );

    const read = await listed(world.a, world.conversation);
    expect(read).toEqual({ readSeq: last.seq, unread: 0 });
    expect(await listed(world.b, world.conversation)).toEqual(read);
    await world.b.waitFor((event) => event.event === "read");
    expect(world.b.events.filter((event) => event.event === "read")).toHaveLength(1);
  });
});

interface Script {
  readonly failing: Set<string>;
  readonly calls: string[];
}

interface World {
  readonly daemon: RunningDaemon;
  readonly home: string;
  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly conversation: string;
  readonly a: TestClient;
  readonly b: TestClient;
}

async function boot(script: Script): Promise<World> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    loadProvider: (_db, _secrets, accountId) =>
      Promise.resolve({ provider: drillProvider(script, accountId), account: account(accountId) }),
  });
  running.push(daemon);
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  extra.push(db);
  const seeded: readonly (readonly [string, string])[] = [
    ["acct-1", "Work"],
    ["acct-2", "Spare"],
  ];
  for (const [id, label] of seeded) {
    db.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
      ) VALUES (?, 'anthropic', 'api-key', ?, NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
    ).run(id, label);
  }
  await callMethod(daemon.socketPath, "bot.create", {
    id: "bot-1",
    name: "Bot",
    chain: [
      { account: "acct-1", model: "model-a" },
      { account: "acct-2", model: "model-b" },
    ],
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

async function listed(client: TestClient, conversationId: string): Promise<{ readSeq: number; unread: number }> {
  const list = ok<"bot.list">(await client.call("bot.list", {}));
  const row = list.conversations.find((item) => item.id === conversationId);
  if (row === undefined) throw new Error("no conversation");
  return { readSeq: row.readSeq, unread: row.unread };
}

function turnIn(page: Result<"conversation.read">, id: string): Result<"conversation.read">["turns"][number] {
  const turn = page.turns.find((item) => item.id === id);
  if (turn === undefined) throw new Error(`no turn ${id}`);
  return turn;
}

function turnStatus(db: DatabaseSync, id: string): { status: string; error: string | null } | null {
  const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(id);
  if (row === undefined) return null;
  return { status: text(row, "status"), error: textOrNull(row, "error") };
}

async function untilDone(db: DatabaseSync, id: string): Promise<void> {
  await untilState(db, id, "done");
}

async function untilState(db: DatabaseSync, id: string, state: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (turnStatus(db, id)?.status === state) return;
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

function drillProvider(script: Script, accountId: string): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream() {
      script.calls.push(accountId);
      if (script.failing.has(accountId)) return failingEvents();
      return events(reply(`answer from ${accountId}`));
    },
    classify: () => ({ failure: "auth", action: "skip", retryAfterSeconds: null, message: "sign in" }),
  };
}

function account(id: string): ProviderAccount {
  return {
    id,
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

function failingEvents(): AsyncIterable<ModelEvent> {
  return {
    [Symbol.asyncIterator]() {
      let sent = false;
      return {
        next(): Promise<IteratorResult<ModelEvent>> {
          if (sent) return Promise.reject(new Error("sign in"));
          sent = true;
          return Promise.resolve({ done: false, value: { type: "text", text: "partial " } });
        },
      };
    },
  };
}
