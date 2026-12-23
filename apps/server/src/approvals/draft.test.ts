import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval, MethodName, PermissionMode, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import type { McpClient } from "../connectors/connectors.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { APPROVAL_TTL_MS } from "./constants.js";
import { setToolRunner, unavailableTool } from "../loop/engine.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";
import { buildDraftPreview } from "./draft.js";

const SCHEMA = { type: "object", additionalProperties: true };
const SEND_ARGS = { page_id: "page-1", title: "Hello", text: "Body", files: ["a.txt", "b.txt"] };
const ANNOUNCE_ARGS = { channel: "town", text: "hi" };
const EDIT_ARGS = { q: "ok" };
const MODES = ["read-only", "guarded", "workspace", "full"] as const satisfies readonly PermissionMode[];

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

describe("draft cards", () => {
  it("sends nothing before Send, in every mode including Full access", async () => {
    const world = await boot();
    const seen = new Set<string>();
    for (const mode of MODES) {
      await setMode(world.client, world.conversation, mode);
      world.calls.length = 0;
      const sent = ok<"conversation.send">(
        await world.client.call("conversation.send", {
          conversation: world.conversation,
          id: `msg-${mode}`,
          text: "send_comment",
        }),
      );
      const card = await pendingDraft(world.client, seen);
      expect(Date.parse(card.expiresAt) - Date.parse(card.createdAt)).toBe(APPROVAL_TTL_MS);
      expect(world.calls).toEqual([]);
      expect(card.preview).toEqual({
        form: "mapped",
        address: "mail/work",
        to: "page-1",
        subject: "Hello",
        body: "Body",
        attachments: ["a.txt", "b.txt"],
      });
      const resolved = ok<"approval.resolve">(
        await world.client.call("approval.resolve", { id: card.id, decision: "send", key: `send-${mode}` }),
      );
      expect(resolved.kind).toBe("draft");
      expect(resolved.state).toBe("allowed");
      await untilCalled(world.calls);
      await untilDone(world.db, sent.turn);
      expect(world.calls).toEqual([{ name: "send_comment", arguments: SEND_ARGS }]);
    }
  });

  it("discards and expiry deny without sending", async () => {
    const world = await boot();
    const seen = new Set<string>();
    const discarded = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-discard",
        text: "send_comment",
      }),
    );
    const pending = await pendingDraft(world.client, seen);
    expect(world.calls).toEqual([]);
    const denied = ok<"approval.resolve">(
      await world.client.call("approval.resolve", { id: pending.id, decision: "discard", key: "discard-1" }),
    );
    expect(denied.state).toBe("denied");
    await untilDone(world.db, discarded.turn);
    expect(world.calls).toEqual([]);

    world.calls.length = 0;
    const expiring = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-expire",
        text: "send_comment",
      }),
    );
    const card = await pendingDraft(world.client, seen);
    world.db.prepare("UPDATE approvals SET expires_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", card.id);
    const listed = ok<"approval.list">(await world.client.call("approval.list", {}));
    expect(listed.approvals.find((item) => item.id === card.id)?.state).toBe("expired");
    await world.client.waitFor((event) => event.event === "approval" && event.data.id === card.id && event.data.state === "expired");
    await untilDone(world.db, expiring.turn);
    expect(world.calls).toEqual([]);
  });

  it("shows a table when the tool has no mapping, and the call matches the card", async () => {
    const world = await boot();
    const sent = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-table",
        text: "announce",
      }),
    );
    const card = await pendingDraft(world.client, new Set());
    expect(world.calls).toEqual([]);
    expect(card.preview).toEqual({
      form: "table",
      address: "mail/work",
      rows: [
        { name: "channel", value: "town" },
        { name: "text", value: "hi" },
      ],
    });
    ok<"approval.resolve">(
      await world.client.call("approval.resolve", { id: card.id, decision: "send", key: "send-table" }),
    );
    await untilCalled(world.calls);
    await untilDone(world.db, sent.turn);
    expect(world.calls).toEqual([{ name: "announce", arguments: ANNOUNCE_ARGS }]);
  });

  it("rejects the wrong button and does not send", async () => {
    const world = await boot();
    const drafted = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-wrong-draft",
        text: "send_comment",
      }),
    );
    const card = await pendingDraft(world.client, new Set());
    const wrong = await world.client.call("approval.resolve", { id: card.id, decision: "allow-once", key: "wrong-draft" });
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.error.code).toBe("invalid_params");
    expect(world.calls).toEqual([]);
    ok<"approval.resolve">(
      await world.client.call("approval.resolve", { id: card.id, decision: "discard", key: "wrong-draft-discard" }),
    );
    await untilDone(world.db, drafted.turn);
    expect(world.calls).toEqual([]);

    const asked = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-wrong-ask",
        text: "publish_page",
      }),
    );
    const ask = await world.client.waitFor(
      (event) => event.event === "approval" && event.data.state === "pending" && event.data.kind === "ask",
    );
    if (ask.event !== "approval") throw new Error("missing ask");
    const refused = await world.client.call("approval.resolve", { id: ask.data.id, decision: "send", key: "wrong-ask" });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe("invalid_params");
    expect(world.calls).toEqual([]);
    ok<"approval.resolve">(
      await world.client.call("approval.resolve", { id: ask.data.id, decision: "deny", key: "wrong-ask-deny" }),
    );
    await untilDone(world.db, asked.turn);
    expect(world.calls).toEqual([]);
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
          { name: "send_comment", title: "Send", description: "Send a comment", inputSchema: SCHEMA },
          { name: "announce", title: "Announce", description: "Post an announcement", inputSchema: SCHEMA },
          { name: "publish_page", title: "Publish", description: "Publish a page", inputSchema: SCHEMA },
        ],
      });
    },
    callTool(input) {
      calls.push({ name: input.name, arguments: input.arguments });
      return Promise.resolve({ ok: true, result: { text: "sent" } });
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
      {
        name: "send_comment",
        effect: "send",
        draft: { to: "page_id", subject: "title", body: "text", attachments: "files" },
      },
      { name: "announce", effect: "send" },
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

async function setMode(client: TestClient, conversation: string, mode: PermissionMode): Promise<void> {
  ok<"conversation.settings">(
    await client.call("conversation.settings", {
      conversation,
      key: `perm-${mode}`,
      permission: mode,
      ...(mode === "full" ? { confirm: "full-access" as const } : {}),
    }),
  );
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
      const name = userText(request);
      const args = name === "announce" ? ANNOUNCE_ARGS : name === "publish_page" ? EDIT_ARGS : SEND_ARGS;
      return events([
        {
          type: "tool_call",
          call: {
            id: "call-1",
            name: "connector_call",
            arguments: JSON.stringify({ connection: "mail", tool: name, arguments: args }),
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
  return message === undefined ? "send_comment" : message.text;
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

function turnStatus(db: DatabaseSync, id: string): { status: string; error: string | null } | null {
  const row = db.prepare("SELECT status, error FROM turns WHERE id = ?").get(id);
  if (row === undefined) return null;
  return { status: text(row, "status"), error: textOrNull(row, "error") };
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

async function untilCalled(calls: readonly unknown[]): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (calls.length > 0) return;
    await pause(5);
  }
  throw new Error("the connector was not called");
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

describe("draft preview of an address list", () => {
  it("shows a list of recipients as one line", () => {
    const preview = buildDraftPreview({
      address: "icloud/main",
      arguments: { to: ["a@example.com", "b@example.com"], subject: "Hi", text: "Body" },
      mapping: { to: "to", subject: "subject", body: "text" },
    });
    expect(preview).toEqual({ form: "mapped", address: "icloud/main", to: "a@example.com, b@example.com", subject: "Hi", body: "Body", attachments: [] });
  });
});
