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
    roomId: { type: "string" },
    to: { type: "string" },
    contents: { type: "string" },
    confirmToken: { type: "string" },
  },
  required: ["roomId", "to", "contents"],
  additionalProperties: false,
};
const PREVIEW_ARGS = { roomId: "room-1", to: "person@example.com", contents: "Hello" };
const CONFIRM_ARGS = { ...PREVIEW_ARGS, confirmToken: "tok-1" };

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

describe("editing draft approvals", () => {
  it("edits a two-step draft, gets a new token, and sends the edited text", async () => {
    const world = await boot();
    const { card, confirm } = await startTwoStep(world);
    expect(world.calls).toHaveLength(1);
    const edited = await world.client.call("approval.edit", {
      id: card.id,
      arguments: { ...PREVIEW_ARGS, contents: "Edited", confirmToken: "confirmation token" },
      key: "edit-1",
    });
    expect(edited.ok).toBe(true);
    const result = ok<"approval.edit">(edited);
    expect(result.arguments).toEqual({ ...PREVIEW_ARGS, contents: "Edited", confirmToken: "confirmation token" });
    expect(result.observed).toEqual({ recipient: "Test Person" });
    expect(result.recipientChanged).toBe(false);
    expect(result.preview).toEqual({
      form: "mapped",
      address: "mail/work",
      to: "person@example.com",
      subject: null,
      body: "Edited",
      attachments: [],
    });
    const payload = JSON.stringify(edited);
    expect(payload).not.toContain("tok-1");
    expect(payload).not.toContain("tok-2");
    expect(world.calls).toHaveLength(2);
    expect(world.calls[1]).toEqual({ name: "send_preview", arguments: { ...PREVIEW_ARGS, contents: "Edited" } });

    const listed = ok<"approval.list">(await world.client.call("approval.list", {}));
    const shown = listed.approvals.find((item) => item.id === card.id);
    expect(shown).toMatchObject({
      kind: "draft",
      state: "pending",
      edited: true,
      observed: { recipient: "Test Person" },
      preview: { form: "mapped", address: "mail/work", body: "Edited" },
    });

    const resolved = ok<"approval.resolve">(
      await world.client.call("approval.resolve", { id: card.id, decision: "send", key: "send-1" }),
    );
    expect(resolved.state).toBe("allowed");
    await untilCalled(world.calls, 3);
    await untilDone(world.db, confirm.turn);
    expect(world.calls[2]).toEqual({
      name: "send_preview",
      arguments: { ...PREVIEW_ARGS, contents: "Edited", confirmToken: "tok-2" },
    });

    const stored = listStoredMessages(world.db, world.conversation).find(
      (row) => row.message.kind === "step" && row.step?.arguments.includes("Edited"),
    );
    expect(stored?.step?.arguments).toContain("Edited");
    expect(stored?.step?.result).toContain("Edited");
    expect(JSON.stringify(stored?.message)).not.toContain("tok-2");
    expect(world.requests.some((request) => JSON.stringify(request).includes("Edited"))).toBe(true);
  });

  it("does not plan again when the text is unchanged", async () => {
    const world = await boot();
    const { card } = await startTwoStep(world);
    expect(world.calls).toHaveLength(1);
    const result = ok<"approval.edit">(
      await world.client.call("approval.edit", {
        id: card.id,
        arguments: { ...PREVIEW_ARGS, confirmToken: "confirmation token" },
        key: "unchanged",
      }),
    );
    expect(world.calls).toHaveLength(1);
    expect(result).toEqual({
      arguments: { ...PREVIEW_ARGS, confirmToken: "confirmation token" },
      observed: { recipient: "Test Person" },
      preview: card.preview,
      recipientChanged: false,
    });
    const listed = ok<"approval.list">(await world.client.call("approval.list", {}));
    const shown = listed.approvals.find((item) => item.id === card.id);
    expect(shown).toBeDefined();
    if (shown?.kind === "draft") expect(shown.edited).toBeUndefined();
  });

  it("reports a changed recipient and does not send until the person approves again", async () => {
    const world = await boot();
    const { card, confirm } = await startTwoStep(world);
    const result = ok<"approval.edit">(
      await world.client.call("approval.edit", {
        id: card.id,
        arguments: { ...PREVIEW_ARGS, contents: "Meet @other" },
        key: "edit-recipient",
      }),
    );
    expect(result.recipientChanged).toBe(true);
    expect(result.observed).toEqual({ recipient: "Other Person" });
    expect(world.calls).toHaveLength(2);
    expect(world.calls.some((call) => typeof call.arguments["confirmToken"] === "string")).toBe(false);
    const listed = ok<"approval.list">(await world.client.call("approval.list", {}));
    expect(listed.approvals.find((item) => item.id === card.id)?.state).toBe("pending");

    ok<"approval.resolve">(await world.client.call("approval.resolve", { id: card.id, decision: "send", key: "send-r" }));
    await untilCalled(world.calls, 3);
    await untilDone(world.db, confirm.turn);
    expect(world.calls[2]).toEqual({
      name: "send_preview",
      arguments: { ...PREVIEW_ARGS, contents: "Meet @other", confirmToken: "tok-2" },
    });
  });

  it("refuses edits to ids, recipients, tokens, unknown arguments, and non-text values", async () => {
    const world = await boot();
    const { card } = await startTwoStep(world);
    const before = world.calls.length;
    const refused: Record<string, unknown>[] = [
      { ...PREVIEW_ARGS, roomId: "room-2" },
      { ...PREVIEW_ARGS, to: "other@example.com" },
      { ...PREVIEW_ARGS, contents: 42 },
      { ...PREVIEW_ARGS, extra: "nope" },
      { ...PREVIEW_ARGS, confirmToken: "tok-999" },
    ];
    for (const [index, args] of refused.entries()) {
      const response = await world.client.call("approval.edit", { id: card.id, arguments: args, key: `bad-${String(index)}` });
      expect(response).toMatchObject({ ok: false, error: { code: "invalid_params" } });
    }
    expect(world.calls).toHaveLength(before);
    const listed = ok<"approval.list">(await world.client.call("approval.list", {}));
    expect(listed.approvals.find((item) => item.id === card.id)?.state).toBe("pending");
  });

  it("refuses an answered approval", async () => {
    const world = await boot();
    const { card, confirm } = await startTwoStep(world);
    ok<"approval.resolve">(await world.client.call("approval.resolve", { id: card.id, decision: "discard", key: "discard" }));
    await untilDone(world.db, confirm.turn);
    const response = await world.client.call("approval.edit", {
      id: card.id,
      arguments: { ...PREVIEW_ARGS, contents: "Edited" },
      key: "after-answer",
    });
    expect(response).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(world.calls).toHaveLength(1);
  });

  it("refuses an expired approval", async () => {
    const world = await boot();
    const { card, confirm } = await startTwoStep(world);
    world.db.prepare("UPDATE approvals SET expires_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", card.id);
    await world.client.call("approval.list", {});
    const response = await world.client.call("approval.edit", {
      id: card.id,
      arguments: { ...PREVIEW_ARGS, contents: "Edited" },
      key: "after-expire",
    });
    expect(response).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(world.calls).toHaveLength(1);
    await untilDone(world.db, confirm.turn);
  });

  it("is idempotent by key and plans once", async () => {
    const world = await boot();
    const { card, confirm } = await startTwoStep(world);
    const first = ok<"approval.edit">(
      await world.client.call("approval.edit", {
        id: card.id,
        arguments: { ...PREVIEW_ARGS, contents: "Edited" },
        key: "same-key",
      }),
    );
    expect(world.calls).toHaveLength(2);
    const second = ok<"approval.edit">(
      await world.client.call("approval.edit", {
        id: card.id,
        arguments: { ...PREVIEW_ARGS, contents: "Different" },
        key: "same-key",
      }),
    );
    expect(second).toEqual(first);
    expect(world.calls).toHaveLength(2);
    ok<"approval.resolve">(await world.client.call("approval.resolve", { id: card.id, decision: "send", key: "send-idem" }));
    await untilCalled(world.calls, 3);
    await untilDone(world.db, confirm.turn);
    expect(world.calls[2]).toEqual({
      name: "send_preview",
      arguments: { ...PREVIEW_ARGS, contents: "Edited", confirmToken: "tok-2" },
    });
  });

  it("keeps tokens out of responses, events, stored approval rows, and logs", async () => {
    const world = await boot();
    const { card } = await startTwoStep(world);
    const editResponse = await world.client.call("approval.edit", {
      id: card.id,
      arguments: { ...PREVIEW_ARGS, contents: "Edited" },
      key: "secret-check",
    });
    const listResponse = await world.client.call("approval.list", {});
    const text = [JSON.stringify(editResponse), JSON.stringify(listResponse), JSON.stringify(world.client.events), world.logs.join("")]
      .join("\n");
    expect(text).not.toContain("tok-1");
    expect(text).not.toContain("tok-2");
    const row = world.db.prepare("SELECT detail, preview FROM approvals WHERE id = ?").get(card.id);
    expect(JSON.stringify(row)).not.toContain("tok-2");
    const saved = world.db.prepare("SELECT result FROM approval_edits WHERE approval_id = ?").get(card.id);
    expect(JSON.stringify(saved)).not.toContain("tok-2");
  });

  it("edits a single-step draft without calling the connector until Send", async () => {
    const world = await boot();
    const { card, sent } = await startSingle(world);
    expect(world.calls).toHaveLength(0);
    const result = ok<"approval.edit">(
      await world.client.call("approval.edit", {
        id: card.id,
        arguments: { ...PREVIEW_ARGS, contents: "Edited" },
        key: "single-edit",
      }),
    );
    expect(result.recipientChanged).toBe(false);
    expect(result.arguments).toEqual({ ...PREVIEW_ARGS, contents: "Edited" });
    expect(result.preview).toEqual({
      form: "mapped",
      address: "mail/work",
      to: "person@example.com",
      subject: null,
      body: "Edited",
      attachments: [],
    });
    expect(world.calls).toHaveLength(0);
    const listed = ok<"approval.list">(await world.client.call("approval.list", {}));
    expect(listed.approvals.find((item) => item.id === card.id)).toMatchObject({ kind: "draft", edited: true });
    ok<"approval.resolve">(await world.client.call("approval.resolve", { id: card.id, decision: "send", key: "single-send" }));
    await untilCalled(world.calls, 1);
    await untilDone(world.db, sent.turn);
    expect(world.calls).toEqual([{ name: "send_direct", arguments: { ...PREVIEW_ARGS, contents: "Edited" } }]);
  });
});

interface World {
  readonly daemon: RunningDaemon;
  readonly db: DatabaseSync;
  readonly client: TestClient;
  readonly conversation: string;
  readonly calls: { name: string; arguments: Record<string, unknown> }[];
  readonly requests: ModelRequest[];
  readonly logs: string[];
}

async function boot(): Promise<World> {
  const calls: World["calls"] = [];
  const requests: ModelRequest[] = [];
  const logs: string[] = [];
  let plans = 0;
  const mcp: McpClient = {
    listTools() {
      return Promise.resolve({
        ok: true,
        tools: [
          { name: "send_preview", title: "Send preview", description: "Two-step send", inputSchema: SCHEMA },
          { name: "send_direct", title: "Send direct", description: "Single-step send", inputSchema: SCHEMA },
        ],
      });
    },
    callTool(input) {
      calls.push({ name: input.name, arguments: input.arguments });
      if (input.name === "send_direct") {
        return Promise.resolve({
          ok: true,
          result: { content: [{ type: "text", text: JSON.stringify({ applied: true, id: "msg-single" }) }] },
        });
      }
      const token = input.arguments["confirmToken"];
      if (typeof token === "string") {
        return Promise.resolve({
          ok: true,
          result: { content: [{ type: "text", text: JSON.stringify({ applied: true, id: "msg-1" }) }] },
        });
      }
      plans += 1;
      const args = input.arguments;
      const body =
        args["contents"] === "Meet @other"
          ? {
              applied: false,
              plan: { ...args, to: "other@example.com", observed: { recipient: "Other Person" } },
              confirmToken: `tok-${String(plans)}`,
            }
          : { applied: false, plan: { ...args, observed: { recipient: "Test Person" } }, confirmToken: `tok-${String(plans)}` };
      return Promise.resolve({ ok: true, result: { content: [{ type: "text", text: JSON.stringify(body) }] } });
    },
  };
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: (line) => logs.push(line),
    mcp,
    fetch: () => Promise.reject(new TypeError("offline")),
    loadProvider: () => Promise.resolve({ provider: scripted(requests), account: account() }),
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
      { name: "send_preview", effect: "send", twoStep: true, draft: { to: "to", body: "contents" } },
      { name: "send_direct", effect: "send", draft: { to: "to", body: "contents" } },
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
  return { daemon, db, client, conversation, calls, requests, logs };
}

async function startTwoStep(world: World): Promise<{
  readonly card: Extract<Approval, { kind: "draft" }>;
  readonly confirm: Result<"conversation.send">;
}> {
  const preview = ok<"conversation.send">(
    await world.client.call("conversation.send", {
      conversation: world.conversation,
      id: "msg-preview",
      text: "preview",
    }),
  );
  await untilDone(world.db, preview.turn);
  const confirm = ok<"conversation.send">(
    await world.client.call("conversation.send", {
      conversation: world.conversation,
      id: "msg-confirm",
      text: "confirm",
    }),
  );
  const card = await pendingDraft(world.client, new Set());
  return { card, confirm };
}

async function startSingle(world: World): Promise<{
  readonly card: Extract<Approval, { kind: "draft" }>;
  readonly sent: Result<"conversation.send">;
}> {
  const sent = ok<"conversation.send">(
    await world.client.call("conversation.send", {
      conversation: world.conversation,
      id: "msg-single",
      text: "single",
    }),
  );
  const card = await pendingDraft(world.client, new Set());
  return { card, sent };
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

function scripted(requests: ModelRequest[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      requests.push(request);
      if (request.maxTokens === 128) return events([{ type: "text", text: "cleared\nfine" }, done("end")]);
      const latest = request.messages.at(-1);
      if (latest?.role === "tool") return events([{ type: "text", text: "done" }, done("end")]);
      const text = userText(request);
      const call =
        text === "preview"
          ? { tool: "send_preview", arguments: PREVIEW_ARGS }
          : text === "confirm"
            ? { tool: "send_preview", arguments: CONFIRM_ARGS }
            : { tool: "send_direct", arguments: PREVIEW_ARGS };
      return events([
        {
          type: "tool_call",
          call: {
            id: `call-${text}`,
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
