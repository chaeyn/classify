import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  EventFrame,
  MethodName,
  ResponseFrame,
  Result,
} from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { text } from "../db/rows.js";
import type {
  ModelEvent,
  Provider,
  ProviderAccount,
  Stop,
} from "../providers/index.js";
import { activeSendLatencyCount } from "./send-latency.js";
import { newKey, pairOver, TestClient } from "./test-client.test-util.js";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: ReturnType<typeof openDatabase>[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

type Factory = (accountId: string) => AsyncIterable<ModelEvent>;

function events(list: readonly ModelEvent[]): AsyncIterable<ModelEvent> {
  return {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next(): Promise<IteratorResult<ModelEvent>> {
          const value = list[index];
          if (value === undefined)
            return Promise.resolve({ done: true, value: undefined });
          index += 1;
          return Promise.resolve({ done: false, value });
        },
      };
    },
  };
}

function answer(text: string): AsyncIterable<ModelEvent> {
  return events([{ type: "activity" }, { type: "text", text }, done("end")]);
}

function failing(text: string): AsyncIterable<ModelEvent> {
  return {
    [Symbol.asyncIterator]() {
      let sent = false;
      return {
        next(): Promise<IteratorResult<ModelEvent>> {
          if (sent) return Promise.reject(new Error("first model failed"));
          sent = true;
          return Promise.resolve({
            done: false,
            value: { type: "text", text },
          });
        },
      };
    },
  };
}

function gate(): { readonly promise: Promise<void>; release(): void } {
  let release = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    release = () => {
      resolve();
    };
  });
  return { promise, release };
}

function done(stop: Stop): ModelEvent {
  return {
    type: "done",
    stop,
    rawStop: stop,
    refusal: "",
    output: [],
    error: undefined,
  };
}

function provider(factory: Factory, accountId: string): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: (_request) => factory(accountId),
    classify: () => ({
      failure: "network",
      action: "skip",
      retryAfterSeconds: null,
      message: "failed",
    }),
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

async function boot(
  factory: Factory,
  accounts: readonly { id: string; label: string }[] = [
    { id: "acct-1", label: "Work" },
  ],
  chain: readonly { account: string; model: string }[] = [
    { account: "acct-1", model: "model-a" },
  ],
): Promise<{
  daemon: RunningDaemon;
  db: ReturnType<typeof openDatabase>;
  conversation: string;
}> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    loadProvider: (_db, _secrets, accountId) =>
      Promise.resolve({
        provider: provider(factory, accountId),
        account: account(accountId),
      }),
  });
  running.push(daemon);
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  extra.push(db);
  for (const row of accounts) {
    db.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
      ) VALUES (?, 'anthropic', 'api-key', ?, NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
    ).run(row.id, row.label);
  }
  await callMethod(daemon.socketPath, "bot.create", {
    id: "bot-1",
    name: "Bot",
    chain: [...chain],
  });
  const listed = await callMethod(daemon.socketPath, "bot.list", {});
  const conversation = listed.conversations.find(
    (item) => item.bot === "bot-1",
  )?.id;
  if (conversation === undefined) throw new Error("no conversation");
  return { daemon, db, conversation };
}

async function connect(daemon: RunningDaemon): Promise<TestClient> {
  const issued = await callMethod(daemon.socketPath, "device.add", {
    name: "test-box",
    kind: "client",
    key: randomUUID(),
  });
  if (issued.kind === "ssh") throw new Error("expected a client code");
  const key = newKey();
  const paired = await pairOver(daemon.port, issued.code, key);
  const { device } = (await paired.json()) as { device: string };
  const client = await TestClient.connect(daemon.port);
  clients.push(client);
  expect((await client.hello(device, key, null)).ok).toBe(true);
  return client;
}

function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

const until = (check: () => boolean) =>
  vi.waitFor(() => {
    expect(check()).toBe(true);
  });

function latencyFrames(
  client: TestClient,
  request?: string,
): Extract<EventFrame, { event: "send.latency" }>[] {
  return client.events.filter(
    (frame): frame is Extract<EventFrame, { event: "send.latency" }> =>
      frame.event === "send.latency" &&
      (request === undefined || frame.data.request === request),
  );
}

function turnState(
  db: ReturnType<typeof openDatabase>,
  turnId: string,
): string {
  const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(turnId);
  return row === undefined ? "" : text(row, "status");
}

describe("send latency over the real protocol", () => {
  it("sends elapsed intervals only to the requesting connection and never persists them", async () => {
    const world = await boot(() => answer("Hello"));
    const origin = await connect(world.daemon);
    const other = await connect(world.daemon);
    await origin.call("features.report", {
      events: ["send.latency", "message"],
    });
    await other.call("features.report", { events: ["message"] });
    const sent = ok<"conversation.send">(
      await origin.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-1",
        text: "hi",
      }),
    );
    await until(() => latencyFrames(origin, "msg-1").length === 1);
    const frame = latencyFrames(origin, "msg-1")[0];
    if (frame === undefined) return;
    expect(frame.data).toMatchObject({ request: "msg-1" });
    for (const key of [
      "ingressToAckMs",
      "ingressToContextReadyMs",
      "contextReadyToStreamCallMs",
      "ackToFirstAnswerMs",
      "streamCallToFirstAnswerMs",
      "firstAnswerToStreamEndMs",
      "firstAnswerToOutboundMs",
    ] as const) {
      expect(typeof frame.data[key], key).toBe("number");
      expect(frame.data[key], key).toBeGreaterThanOrEqual(0);
    }
    expect(Object.keys(frame.data).sort()).toEqual(
      [
        "ackToFirstAnswerMs",
        "contextReadyToStreamCallMs",
        "firstAnswerToOutboundMs",
        "firstAnswerToStreamEndMs",
        "ingressToAckMs",
        "ingressToContextReadyMs",
        "request",
        "streamCallToFirstAnswerMs",
      ].sort(),
    );
    expect(JSON.stringify(frame.data)).not.toContain("Hello");
    await until(() => turnState(world.db, sent.turn) === "done");
    expect(latencyFrames(other)).toEqual([]);
    expect(
      world.db
        .prepare(
          "SELECT count(*) AS count FROM events WHERE type = 'send.latency'",
        )
        .get(),
    ).toEqual({ count: 0 });
  });

  it("gives an old peer and a peer that did not report the event nothing", async () => {
    const world = await boot(() => answer("Hello"));
    const silent = await connect(world.daemon);
    const old = await connect(world.daemon);
    await silent.call("features.report", { events: ["message"] });
    const first = ok<"conversation.send">(
      await silent.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-silent",
        text: "hi",
      }),
    );
    await until(() => turnState(world.db, first.turn) === "done");
    const second = ok<"conversation.send">(
      await old.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-old",
        text: "hi",
      }),
    );
    await until(() => turnState(world.db, second.turn) === "done");
    expect(latencyFrames(silent)).toEqual([]);
    expect(latencyFrames(old)).toEqual([]);
    expect(activeSendLatencyCount()).toBe(0);
  });

  it("emits one cleaned event after the first model fails and the fallback answers", async () => {
    const world = await boot(
      (accountId) =>
        accountId === "acct-1"
          ? failing("partial narration")
          : answer("final answer"),
      [
        { id: "acct-1", label: "Work" },
        { id: "acct-2", label: "Spare" },
      ],
      [
        { account: "acct-1", model: "model-a" },
        { account: "acct-2", model: "model-b" },
      ],
    );
    const origin = await connect(world.daemon);
    await origin.call("features.report", {
      events: ["send.latency", "message"],
    });
    const sent = ok<"conversation.send">(
      await origin.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-fallback",
        text: "hi",
      }),
    );
    await until(() => latencyFrames(origin, "msg-fallback").length === 1);
    await until(() => turnState(world.db, sent.turn) === "done");
    await until(() => activeSendLatencyCount() === 0);
    expect(latencyFrames(origin, "msg-fallback")).toHaveLength(1);
    expect(latencyFrames(origin, "msg-fallback")[0]?.data.request).toBe(
      "msg-fallback",
    );
    expect(
      world.db
        .prepare(
          "SELECT count(*) AS count FROM events WHERE type = 'send.latency'",
        )
        .get(),
    ).toEqual({ count: 0 });
  });

  it("skips replies, and drops a busy follow-up that queues behind a running turn", async () => {
    const held = gate();
    const world = await boot(async function* () {
      yield { type: "text", text: "first" };
      await held.promise;
      yield done("end");
    });
    const origin = await connect(world.daemon);
    await origin.call("features.report", {
      events: ["send.latency", "message"],
    });
    const first = ok<"conversation.send">(
      await origin.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-1",
        text: "hi",
      }),
    );
    await until(() => turnState(world.db, first.turn) === "running");
    const follow = await origin.call("conversation.send", {
      conversation: world.conversation,
      id: "msg-2",
      text: "follow",
    });
    expect(follow.ok).toBe(true);
    await until(() => latencyFrames(origin, "msg-1").length === 0);
    held.release();
    await until(() => latencyFrames(origin, "msg-1").length === 1);
    await until(
      () =>
        !origin.events.some(
          (frame) =>
            frame.event === "send.latency" && frame.data.request === "msg-2",
        ),
    );
    expect(latencyFrames(origin, "msg-2")).toEqual([]);
    const page = ok<"conversation.read">(
      await origin.call("conversation.read", {
        conversation: world.conversation,
      }),
    );
    const assistant = page.messages.find(
      (row) => row.kind === "assistant" && row.text === "first",
    );
    if (assistant === undefined) throw new Error("no reply");
    const reply = ok<"conversation.send">(
      await origin.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-reply",
        replyTo: assistant.id,
        text: "thanks",
      }),
    );
    await until(() => turnState(world.db, reply.turn) === "done");
    expect(latencyFrames(origin)).toHaveLength(1);
    expect(latencyFrames(origin, "msg-reply")).toEqual([]);
  });

  it("cleans up a stopped turn and a disconnected requester without an event", async () => {
    const held = gate();
    const world = await boot(async function* () {
      yield { type: "text", text: "partial" };
      await held.promise;
      yield done("end");
    });
    const stopped = await connect(world.daemon);
    await stopped.call("features.report", {
      events: ["send.latency", "message"],
    });
    const sent = ok<"conversation.send">(
      await stopped.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-stop",
        text: "hi",
      }),
    );
    await until(() => turnState(world.db, sent.turn) === "running");
    ok<"conversation.stop">(
      await stopped.call("conversation.stop", {
        conversation: world.conversation,
        key: "stop-key",
      }),
    );
    held.release();
    await until(() => turnState(world.db, sent.turn) === "stopped");
    expect(latencyFrames(stopped, "msg-stop")).toEqual([]);
    expect(activeSendLatencyCount()).toBe(0);

    const heldAgain = gate();
    const world2 = await boot(async function* () {
      yield { type: "text", text: "partial" };
      await heldAgain.promise;
      yield done("end");
    });
    const leaving = await connect(world2.daemon);
    await leaving.call("features.report", {
      events: ["send.latency", "message"],
    });
    const second = ok<"conversation.send">(
      await leaving.call("conversation.send", {
        conversation: world2.conversation,
        id: "msg-drop",
        text: "hi",
      }),
    );
    await until(() => turnState(world2.db, second.turn) === "running");
    leaving.close();
    await until(() => activeSendLatencyCount() === 0);
    heldAgain.release();
    await until(() => turnState(world2.db, second.turn) === "done");
    expect(latencyFrames(leaving, "msg-drop")).toEqual([]);
  });
});
