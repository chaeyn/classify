import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval, MethodName, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import type { McpClient } from "../connectors/connectors.js";
import { listStoredMessages } from "../conversations/messages.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { setToolRunner, unavailableTool } from "../loop/engine.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";

const SCHEMA = {
  type: "object",
  properties: {
    page_id: { type: "string" },
    title: { type: "string" },
    text: { type: "string" },
    confirmToken: { type: "string" },
  },
  required: ["page_id", "text"],
  additionalProperties: false,
};
const PREVIEW_ARGS = { page_id: "page-1", title: "Hello", text: "Body" };
const CONFIRM_ARGS = { ...PREVIEW_ARGS, confirmToken: "tok-123" };
const PLAN = { page_id: "page-1", title: "Hello", text: "Body" };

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

describe("two-step connector approvals", () => {
  it("runs a declared preview without a card, then one card for the confirm call", async () => {
    const world = await boot();
    const seen = new Set<string>();

    const preview = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-preview",
        text: "preview",
      }),
    );
    await untilDone(world.db, preview.turn);
    expect(world.calls).toEqual([{ name: "send_preview", arguments: PREVIEW_ARGS }]);
    expect(ok<"approval.list">(await world.client.call("approval.list", {})).approvals).toEqual([]);
    const previewStep = listStoredMessages(world.db, world.conversation).find(
      (row) => row.message.kind === "step" && row.step?.tool === "connector_call",
    );
    expect(previewStep?.step?.result).toContain("tok-123");
    expect(JSON.stringify(previewStep?.message)).not.toContain("tok-123");
    expect(JSON.stringify(previewStep?.message)).toContain("confirmation token");

    const confirm = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-confirm",
        text: "confirm",
      }),
    );
    const card = await pendingDraft(world.client, seen);
    expect(world.calls).toHaveLength(1);
    expect(card.detail).not.toContain("tok-123");
    expect(card.detail).toContain("confirmation token");
    expect(JSON.stringify(card.preview)).not.toContain("tok-123");
    expect(card.preview).toEqual({
      form: "table",
      address: "mail/work",
      rows: [
        { name: "confirmToken", value: "confirmation token" },
        { name: "page_id", value: "page-1" },
        { name: "text", value: "Body" },
        { name: "title", value: "Hello" },
      ],
    });

    ok<"approval.resolve">(
      await world.client.call("approval.resolve", { id: card.id, decision: "send", key: "send-confirm" }),
    );
    await untilCalled(world.calls, 2);
    await untilDone(world.db, confirm.turn);
    expect(world.calls[1]).toEqual({ name: "send_preview", arguments: CONFIRM_ARGS });

    const stored = listStoredMessages(world.db, world.conversation).find(
      (row) => row.message.kind === "step" && row.step?.tool === "connector_call" && row.step.arguments.includes("tok-123"),
    );
    expect(stored?.step?.arguments).toContain("tok-123");
    expect(JSON.stringify(stored?.message)).not.toContain("tok-123");
    expect(JSON.stringify(stored?.message)).toContain("confirmation token");

    const again = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-confirm-again",
        text: "confirm",
      }),
    );
    await untilDone(world.db, again.turn);
    expect(world.calls).toHaveLength(3);
    expect(ok<"approval.list">(await world.client.call("approval.list", {})).approvals).toHaveLength(1);
  });

  it("recognises a preview result after the fact and never labels it Sent", async () => {
    const world = await boot();
    const seen = new Set<string>();

    const first = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-direct",
        text: "direct",
      }),
    );
    const card = await pendingDraft(world.client, seen);
    ok<"approval.resolve">(
      await world.client.call("approval.resolve", { id: card.id, decision: "send", key: "send-direct" }),
    );
    await untilCalled(world.calls, 1);
    await untilDone(world.db, first.turn);

    const stored = await untilPreviewOnly(world.client, card.id);
    expect(stored.previewOnly).toBe(true);
    expect(stored.state).toBe("allowed");

    const confirm = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-direct-confirm",
        text: "direct-confirm",
      }),
    );
    await untilDone(world.db, confirm.turn);
    expect(world.calls).toHaveLength(2);
    expect(world.calls[1]).toEqual({ name: "send_direct", arguments: CONFIRM_ARGS });
    expect(ok<"approval.list">(await world.client.call("approval.list", {})).approvals).toHaveLength(1);
  });

  it("marks a confirm card Preview when its result is another preview", async () => {
    const world = await boot();
    const seen = new Set<string>();

    const first = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-repreview",
        text: "repreview",
      }),
    );
    const firstCard = await pendingDraft(world.client, seen);
    ok<"approval.resolve">(
      await world.client.call("approval.resolve", { id: firstCard.id, decision: "send", key: "send-repreview" }),
    );
    await untilCalled(world.calls, 1);
    await untilDone(world.db, first.turn);
    await untilPreviewOnly(world.client, firstCard.id);

    const confirm = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-repreview-confirm",
        text: "repreview-confirm",
      }),
    );
    const secondCard = await pendingDraft(world.client, seen);
    ok<"approval.resolve">(
      await world.client.call("approval.resolve", {
        id: secondCard.id,
        decision: "send",
        key: "send-repreview-confirm",
      }),
    );
    await untilCalled(world.calls, 2);
    await untilDone(world.db, confirm.turn);
    expect((await untilPreviewOnly(world.client, secondCard.id)).state).toBe("allowed");
  });

  it("asks again when the confirm call's content differs from the approved preview", async () => {
    const world = await boot();
    const seen = new Set<string>();

    const first = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-direct",
        text: "direct",
      }),
    );
    const card = await pendingDraft(world.client, seen);
    ok<"approval.resolve">(
      await world.client.call("approval.resolve", { id: card.id, decision: "send", key: "send-direct" }),
    );
    await untilCalled(world.calls, 1);
    await untilDone(world.db, first.turn);
    await untilPreviewOnly(world.client, card.id);

    const changed = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-direct-changed",
        text: "direct-changed",
      }),
    );
    const second = await pendingDraft(world.client, seen);
    expect(world.calls).toHaveLength(1);
    ok<"approval.resolve">(
      await world.client.call("approval.resolve", { id: second.id, decision: "send", key: "send-changed" }),
    );
    await untilCalled(world.calls, 2);
    await untilDone(world.db, changed.turn);
    expect(world.calls[1]).toEqual({
      name: "send_direct",
      arguments: { ...CONFIRM_ARGS, text: "Changed" },
    });
  });
});

interface World {
  readonly daemon: RunningDaemon;
  readonly db: DatabaseSync;
  readonly client: TestClient;
  readonly conversation: string;
  readonly calls: { name: string; arguments: Record<string, unknown> }[];
}

async function boot(): Promise<World> {
  const calls: World["calls"] = [];
  const mcp: McpClient = {
    listTools() {
      return Promise.resolve({
        ok: true,
        tools: [
          { name: "send_preview", title: "Send preview", description: "Two-step send", inputSchema: SCHEMA },
          { name: "send_direct", title: "Send direct", description: "Result-shape send", inputSchema: SCHEMA },
          { name: "send_repreview", title: "Send re-preview", description: "Plan differs", inputSchema: SCHEMA },
        ],
      });
    },
    callTool(input) {
      calls.push({ name: input.name, arguments: input.arguments });
      const token = input.arguments["confirmToken"];
      const body =
        input.name === "send_repreview"
          ? { applied: false, plan: { ...PLAN, text: "Different" }, confirmToken: "tok-123" }
          : typeof token === "string"
            ? { applied: true, id: "msg-1" }
            : { applied: false, plan: PLAN, confirmToken: "tok-123" };
      return Promise.resolve({ ok: true, result: { content: [{ type: "text", text: JSON.stringify(body) }] } });
    },
  };
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    mcp,
    fetch: () => Promise.reject(new TypeError("offline")),
    loadProvider: () => Promise.resolve({ provider: scripted(), account: account() }),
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
  await callMethod(daemon.socketPath, "connector.add", {
    id: "mail",
    title: "Mail",
    auth: "none",
    target: { transport: "http", url: "https://example.com/mcp" },
    toolRules: [
      { name: "send_preview", effect: "send", twoStep: true },
      { name: "send_direct", effect: "send" },
      { name: "send_repreview", effect: "send" },
    ],
  });
  await callMethod(daemon.socketPath, "connection.add", { id: "mail-work", connector: "mail", label: "work" });
  const tested = await callMethod(daemon.socketPath, "connection.test", { id: "mail-work" });
  expect(tested.outcome).toBe("ok");
  const listed = await callMethod(daemon.socketPath, "bot.list", {});
  const conversation = listed.conversations.find((item) => item.bot === "bot-1")?.id;
  if (conversation === undefined) throw new Error("no conversation");
  const client = await connect(daemon.port);
  const device = await pair(daemon, home, dataDir);
  expect((await client.hello(device.id, device.key, null)).ok).toBe(true);
  return { daemon, db, client, conversation, calls };
}

async function pair(daemon: RunningDaemon, home: string, dataDir: string): Promise<{ id: string; key: TestKey }> {
  const listed = await run(["device", "pair", "Box"], { env: { MARU_HOME: dataDir }, home });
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

function scripted(): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      if (request.maxTokens === 128) return events([{ type: "text", text: "cleared\nfine" }, done("end")]);
      const latest = request.messages.at(-1);
      if (latest?.role === "tool") return events([{ type: "text", text: "done" }, done("end")]);
      const text = userText(request);
      const call =
        text === "preview"
          ? { tool: "send_preview", arguments: PREVIEW_ARGS }
          : text === "confirm"
            ? { tool: "send_preview", arguments: CONFIRM_ARGS }
            : text === "direct"
              ? { tool: "send_direct", arguments: PREVIEW_ARGS }
              : text === "direct-confirm"
                ? { tool: "send_direct", arguments: CONFIRM_ARGS }
                : text === "repreview"
                  ? { tool: "send_repreview", arguments: PREVIEW_ARGS }
                  : text === "repreview-confirm"
                    ? { tool: "send_repreview", arguments: CONFIRM_ARGS }
                    : { tool: "send_direct", arguments: { ...CONFIRM_ARGS, text: "Changed" } };
      return events([
        {
          type: "tool_call",
          call: {
            id: "call-1",
            name: "connector_call",
            arguments: JSON.stringify({ connection: "mail", tool: call.tool, arguments: call.arguments }),
          },
        },
        done("tool_use"),
      ]);
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
}

function userText(request: ModelRequest): string {
  const message = request.messages.findLast((item) => item.role === "user");
  return message === undefined ? "preview" : message.text;
}

function events(list: readonly ModelEvent[]): AsyncIterable<ModelEvent> {
  return {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next(): Promise<IteratorResult<ModelEvent>> {
          const value = list[index];
          index += 1;
          if (value === undefined) return Promise.resolve({ done: true, value: undefined });
          return Promise.resolve({ done: false, value });
        },
      };
    },
  };
}

function done(stop: Stop): ModelEvent {
  return { type: "done", stop, rawStop: stop, refusal: "", output: [], error: undefined };
}

function account(): ProviderAccount {
  return {
    id: "acct-1",
    provider: "anthropic",
    wire: "messages",
    baseUrl: "https://example.test/v1",
    apiKey: "test-key",
  };
}

async function pendingDraft(
  client: TestClient,
  seen: Set<string>,
): Promise<Extract<Approval, { kind: "draft" }>> {
  const frame = await client.waitFor(
    (event) =>
      event.event === "approval" &&
      event.data.state === "pending" &&
      event.data.kind === "draft" &&
      !seen.has(event.data.id),
  );
  if (frame.event !== "approval" || frame.data.kind !== "draft") throw new Error("missing draft");
  seen.add(frame.data.id);
  return frame.data;
}

async function untilPreviewOnly(client: TestClient, id: string): Promise<Extract<Approval, { kind: "draft" }>> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const listed = ok<"approval.list">(await client.call("approval.list", {}));
    const found = listed.approvals.find((item) => item.id === id);
    if (found?.kind === "draft" && found.previewOnly === true) return found;
    await pause(5);
  }
  throw new Error("the approval was not marked as a preview");
}

function turnStatus(db: DatabaseSync, id: string): { status: string; error: string | null } | null {
  const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(id);
  if (row === undefined) return null;
  const status = typeof row["status"] === "string" ? row["status"] : "";
  const error = typeof row["error"] === "string" ? row["error"] : null;
  return { status, error };
}

async function untilDone(db: DatabaseSync, id: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (turnStatus(db, id)?.status === "done") return;
    await pause(5);
  }
  const row = turnStatus(db, id);
  throw new Error(`turn ${id} is ${row?.status ?? "missing"}${row?.error === null || row === null ? "" : `: ${row.error}`}`);
}

async function untilCalled(calls: readonly unknown[], count: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (calls.length >= count) return;
    await pause(5);
  }
  throw new Error("the connector was not called");
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}