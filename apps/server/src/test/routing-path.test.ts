import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import type { MethodName, ResponseFrame, Result } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { listStoredMessages } from "../conversations/messages.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { setToolRunner, unavailableTool } from "../loop/engine.js";
import { newKey, pairOver, TestClient, type TestKey } from "../protocol/test-client.test-util.js";
import type { ModelEvent, ModelRequest, Provider, ProviderAccount, Stop } from "../providers/index.js";

const SEND_ARGS = { to: "ada@example.com", subject: "Hello", body: "A note" };
const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "host", "content-length"]);

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const extra: DatabaseSync[] = [];
const httpServers: Server[] = [];

afterEach(async () => {
  setToolRunner(unavailableTool);
  for (const client of clients.splice(0)) client.close();
  for (const db of extra.splice(0)) db.close();
  for (const daemon of running.splice(0)) await daemon.close();
  for (const server of httpServers.splice(0)) await closeHttp(server);
  removeTempHomes();
});

describe("routing path", () => {
  it("searches, reads, asks, stops at a draft, then continues after sign-in", async () => {
    const world = await boot();
    const sent = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-page",
        text: "find the page",
      }),
    );
    const draft = await world.client.waitFor(
      (event) => event.event === "approval" && event.data.state === "pending" && event.data.kind === "draft",
    );
    if (draft.event !== "approval" || draft.data.kind !== "draft") throw new Error("missing draft");
    expect(world.calls).toEqual(["read_item", "edit_item"]);
    expect(draft.data.preview.address).toBe("desk/work");
    ok<"approval.resolve">(
      await world.client.call("approval.resolve", { id: draft.data.id, decision: "discard", key: "discard-note" }),
    );
    await untilDone(world.db, sent.turn);
    expect(world.calls).not.toContain("send_note");

    const page = ok<"conversation.read">(
      await world.client.call("conversation.read", { conversation: world.conversation }),
    );
    expect(page.turns.find((turn) => turn.id === sent.turn)?.state).toBe("done");
    const stored = listStoredMessages(world.db, world.conversation);
    const steps = stored.filter((row) => row.step !== null);
    expect(steps.map((row) => row.step?.tool)).toEqual([
      "connector_search",
      "connector_call",
      "connector_call",
      "connector_call",
    ]);
    expect(steps[0]?.step?.result).toContain("read_item");
    expect(steps[1]?.step?.result).toContain("page body");
    expect(steps[1]?.step?.result).toContain("desk/work");
    expect(steps[2]?.step?.status).toBe("done");
    expect(steps[3]?.step?.status).toBe("denied");
    expect(steps[3]?.step?.arguments).toContain("send_note");
    expect(world.captured.some((request) => hasRouting(request))).toBe(true);

    world.gate.current = "unauthorized";
    const signed = ok<"conversation.send">(
      await world.client.call("conversation.send", {
        conversation: world.conversation,
        id: "msg-signed",
        text: "signed out",
      }),
    );
    await untilDone(world.db, signed.turn);
    const signedPage = ok<"conversation.read">(
      await world.client.call("conversation.read", { conversation: world.conversation }),
    );
    expect(signedPage.turns.find((turn) => turn.id === signed.turn)?.state).toBe("done");
    expect(signedPage.messages.find((message) => message.kind === "connect")).toMatchObject({
      connector: "desk",
      label: "work",
      reason: "sign-in",
      state: "needs_auth",
    });
    const denied = listStoredMessages(world.db, world.conversation).find((row) =>
      (row.step?.result ?? "").includes("needs_auth"),
    );
    expect(denied?.step?.result).toContain("The connection is needs_auth");

    ok<"connection.add">(
      await world.client.call("connection.add", { id: "desk-work", connector: "desk", label: "work" }),
    );
    const connectId = await untilTriggerDone(world.db, "connect");
    const continued = ok<"conversation.read">(
      await world.client.call("conversation.read", { conversation: world.conversation }),
    );
    const connectTurn = continued.turns.find((turn) => turn.id === connectId);
    expect(connectTurn?.trigger).toBe("connect");
    expect(connectTurn?.state).toBe("done");
    const assistant = continued.messages.find((message) => message.kind === "assistant" && message.turn === connectId);
    expect(assistant?.kind === "assistant" ? assistant.text : null).toBe("continuing");
    expect(
      world.captured.some((request) =>
        request.messages.some((message) => message.role === "user" && message.text === "desk/work is connected. Continue."),
      ),
    ).toBe(true);
  });
});

interface Gate {
  current: "open" | "unauthorized";
}

interface World {
  readonly db: DatabaseSync;
  readonly client: TestClient;
  readonly conversation: string;
  readonly calls: string[];
  readonly captured: ModelRequest[];
  readonly gate: Gate;
}

async function boot(): Promise<World> {
  const calls: string[] = [];
  const captured: ModelRequest[] = [];
  const gate: Gate = { current: "open" };
  const url = await listenMcp(gate, calls);
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    stderr: () => undefined,
    loadProvider: () => Promise.resolve({ provider: scripted(captured), account: account() }),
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
    id: "desk",
    title: "Notes",
    auth: "none",
    target: { transport: "http", url },
    toolRules: [
      { name: "read_item", effect: "read" },
      { name: "edit_item", effect: "write" },
      { name: "send_note", effect: "send", draft: { to: "to", body: "body", subject: "subject" } },
    ],
  });
  await callMethod(daemon.socketPath, "connection.add", { id: "desk-work", connector: "desk", label: "work" });
  const tested = await callMethod(daemon.socketPath, "connection.test", { id: "desk-work" });
  expect(tested.outcome).toBe("ok");
  const listed = await callMethod(daemon.socketPath, "bot.list", {});
  const conversation = listed.conversations.find((item) => item.bot === "bot-1")?.id;
  if (conversation === undefined) throw new Error("no conversation");
  const client = await connect(daemon.port);
  const device = await pair(daemon, home, dataDir);
  expect((await client.hello(device.id, device.key, null)).ok).toBe(true);
  return { db, client, conversation, calls, captured, gate };
}

function hasRouting(request: ModelRequest): boolean {
  const system = request.system ?? "";
  if (system.startsWith("Line 1 must be exactly cleared")) return false;
  return (
    system.includes("# Routing") &&
    system.includes("classify connector search:") &&
    system.includes("call authorized tools directly; propose missing connections only")
  );
}

async function listenMcp(gate: Gate, calls: string[]): Promise<string> {
  const handler = createMcpHandler(() => notesServer());
  const server = createServer((req, res) => {
    void serve(req, res, handler, gate, calls).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  httpServers.push(server);
  await listen(server);
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${String(address.port)}/mcp`;
}

function notesServer(): McpServer {
  const server = new McpServer({ name: "fixture", version: "1.0.0" });
  server.registerTool("read_item", { title: "Read", description: "Read a page" }, () => ({
    content: [{ type: "text", text: "page body" }],
  }));
  server.registerTool("edit_item", { title: "Edit", description: "Edit an item" }, () => ({
    content: [{ type: "text", text: "edited" }],
  }));
  server.registerTool("send_note", { title: "Send", description: "Send a note" }, () => ({
    content: [{ type: "text", text: "sent" }],
  }));
  return server;
}

async function serve(
  req: IncomingMessage,
  res: ServerResponse,
  handler: { fetch: (request: Request) => Promise<Response> },
  gate: Gate,
  calls: string[],
): Promise<void> {
  const method = req.method ?? "GET";
  const body = method === "GET" || method === "HEAD" ? Buffer.alloc(0) : await readBody(req);
  recordCalls(body, calls);
  if (gate.current === "unauthorized") {
    res.writeHead(401, { "content-type": "text/plain" });
    res.end("unauthorized");
    return;
  }
  const response = await handler.fetch(webRequest(req, body));
  await writeWebResponse(res, response);
}

function recordCalls(body: Buffer, calls: string[]): void {
  if (body.length === 0) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8")) as unknown;
  } catch {
    return;
  }
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  for (const message of messages) {
    if (!isRecord(message) || message["method"] !== "tools/call") continue;
    const params = message["params"];
    if (!isRecord(params) || typeof params["name"] !== "string") continue;
    calls.push(params["name"]);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function webRequest(req: IncomingMessage, body: Buffer): Request {
  const host = req.headers.host ?? "127.0.0.1";
  const url = new URL(req.url ?? "/", `http://${host}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined || HOP.has(key)) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else headers.set(key, value);
  }
  const method = req.method ?? "GET";
  if (method === "GET" || method === "HEAD" || body.length === 0) return new Request(url, { method, headers });
  return new Request(url, { method, headers, body });
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    if (!HOP.has(key)) headers[key] = value;
  });
  res.writeHead(response.status, headers);
  if (response.body === null) {
    res.end();
    return;
  }
  const reader = response.body.getReader();
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (!res.write(Buffer.from(chunk.value))) {
        await new Promise((resolve) => {
          res.once("drain", resolve);
        });
      }
    }
    res.end();
  } catch {
    res.destroy();
  }
}

function listen(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
}

function closeHttp(server: Server): Promise<void> {
  server.closeAllConnections();
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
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

function scripted(captured: ModelRequest[]): Provider {
  return {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream(request) {
      captured.push(request);
      if (request.maxTokens === 128) return events([{ type: "text", text: "cleared\nfine" }, done("end")]);
      const latest = request.messages.at(-1);
      if (latest?.role === "tool") return events([{ type: "text", text: "noted" }, done("end")]);
      const textBody = latest?.role === "user" ? latest.text : "";
      if (textBody.endsWith("is connected. Continue.")) return events([{ type: "text", text: "continuing" }, done("end")]);
      if (textBody === "signed out") {
        return events([connectorCall("call-signed", "read_item", {}), done("tool_use")]);
      }
      if (textBody === "find the page") {
        return events([
          toolCall("call-search", "connector_search", JSON.stringify({ query: "page" })),
          connectorCall("call-read", "read_item", {}),
          connectorCall("call-edit", "edit_item", {}),
          connectorCall("call-send", "send_note", SEND_ARGS),
          done("tool_use"),
        ]);
      }
      throw new Error(`unexpected model request: ${textBody}`);
    },
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
}

function connectorCall(id: string, tool: string, args: Record<string, unknown>): ModelEvent {
  return toolCall(id, "connector_call", JSON.stringify({ connection: "desk/work", tool, arguments: args }));
}

function toolCall(id: string, name: string, argumentsText: string): ModelEvent {
  return { type: "tool_call", call: { id, name, arguments: argumentsText } };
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
    baseUrl: "https://example.com/v1",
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

async function untilTriggerDone(db: DatabaseSync, trigger: string): Promise<string> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT id FROM turns WHERE trigger = ? AND status = 'done' ORDER BY rowid DESC LIMIT 1").get(trigger);
    if (row !== undefined) return text(row, "id");
    await pause(5);
  }
  throw new Error(`${trigger} turn did not finish`);
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
