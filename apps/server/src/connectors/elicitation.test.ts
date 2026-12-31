import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  createMcpHandler,
  inputRequired,
  inputResponse,
  McpServer,
  type ElicitRequestFormParams,
} from "@modelcontextprotocol/server";
import { createBot, listBots } from "../bots/bots.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { eventsAfter, migrate, openDatabase } from "../db/database.js";
import { endTurnToken } from "../approvals/token.js";
import { renderEvent } from "../protocol/events.js";
import { Hub } from "../protocol/hub.js";
import { MethodError } from "../protocol/errors.js";
import { dispatch, type Services } from "../protocol/dispatch.js";
import { setToolRunner, unavailableTool, type StoredToolCall } from "../loop/engine.js";
import type { SecretStore } from "../secrets/store.js";
import { assessInstalled, installToolRunner, runTool } from "../tools/run.js";
import { runConnectorTool } from "../tools/connector.js";
import { addConnection, addConnector, removeConnection, testConnection } from "./connectors.js";
import { createMcpClient } from "./client.js";
import {
  answerElicitation,
  expireDueElicitations,
  listElicitations,
  validateElicitationContent,
} from "./elicitation.js";

const NOW = "2026-01-02T03:04:05.000Z";
const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "host", "content-length"]);
const CONFIRM_SCHEMA: ElicitRequestFormParams["requestedSchema"] = {
  type: "object",
  properties: {
    confirm: { type: "boolean", title: "Confirm" },
    note: { type: "string", title: "Note", description: "Why this reply is sent." },
    mode: { type: "string", title: "Mode", enum: ["short", "long"] },
  },
  required: ["confirm"],
};

const databases: DatabaseSync[] = [];
const closers: (() => Promise<void>)[] = [];
const dirs: string[] = [];
let steps = 0;

afterEach(async () => {
  setToolRunner(unavailableTool);
  for (const close of closers.splice(0)) await close();
  for (const db of databases.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
  removeTempHomes();
});

function driveServer(): McpServer {
  const server = new McpServer({ name: "fixture", version: "1.0.0" });
  server.registerTool("add_comment_reply", { title: "Add comment reply", description: "Reply to a comment thread" }, (ctx) => {
    const view = inputResponse(ctx.mcpReq.inputResponses, "confirm");
    if (view.kind === "missing") {
      return inputRequired({
        inputRequests: {
          confirm: inputRequired.elicit({
            message: "Google Drive asks you to confirm this reply.",
            requestedSchema: CONFIRM_SCHEMA,
          }),
        },
      });
    }
    if (view.kind !== "elicit") {
      return { isError: true as const, content: [{ type: "text" as const, text: "Google Drive could not use this answer." }] };
    }
    if (view.action === "decline") {
      return { isError: true as const, content: [{ type: "text" as const, text: "Google Drive refused the request: declined." }] };
    }
    if (view.action === "cancel") {
      return { isError: true as const, content: [{ type: "text" as const, text: "Google Drive refused the request: cancelled." }] };
    }
    const content = view.content;
    if (content?.["confirm"] !== true) {
      return { isError: true as const, content: [{ type: "text" as const, text: "Google Drive refused the request: not confirmed." }] };
    }
    const note = content["note"];
    const text = typeof note === "string" ? note : "";
    return { content: [{ type: "text" as const, text: `reply posted:${text}` }] };
  });
  return server;
}

async function listenMcp(): Promise<{ readonly url: string; readonly requests: () => number; readonly close: () => Promise<void> }> {
  const handler = createMcpHandler(() => driveServer());
  let requests = 0;
  const server: Server = createServer((req, res) => {
    requests += 1;
    void serve(req, res, handler).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await listen(server);
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const close = () => closeHttp(server);
  closers.push(close);
  return {
    url: `http://127.0.0.1:${String(address.port)}/mcp`,
    requests: () => requests,
    close,
  };
}

async function serve(
  req: IncomingMessage,
  res: ServerResponse,
  handler: { fetch: (request: Request) => Promise<Response> },
): Promise<void> {
  const response = await handler.fetch(await toWebRequest(req));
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

async function toWebRequest(req: IncomingMessage): Promise<Request> {
  const host = req.headers.host ?? "127.0.0.1";
  const url = new URL(req.url ?? "/", `http://${host}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined || HOP.has(key)) continue;
    if (Array.isArray(value)) for (const item of value) headers.append(key, item);
    else headers.set(key, value);
  }
  const method = req.method ?? "GET";
  if (method === "GET" || method === "HEAD") return new Request(url, { method, headers });
  const body = await readBody(req);
  if (body.length === 0) return new Request(url, { method, headers });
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

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  return db;
}

function memorySecrets(): SecretStore {
  const values = new Map<string, string>();
  return {
    filePath: "memory",
    source: () => "unlock",
    locked: () => false,
    reason: () => "",
    put(id, value) {
      values.set(id, value);
      return Promise.resolve();
    },
    get: (id) => Promise.resolve(values.get(id) ?? null),
    delete(id) {
      values.delete(id);
      return Promise.resolve();
    },
    ids: () => Promise.resolve([...values.keys()]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

function toolArguments(): Record<string, unknown> {
  return { fileId: "file-1", commentId: "thread-1", replyContent: "Thanks for the update." };
}

async function connectedWorld(url: string, rules: readonly { name: string; effect: "read" | "write" | "send" | "irreversible"; draft?: { to: string; body: string; subject?: string } }[] = []) {
  const db = open();
  const secrets = memorySecrets();
  const hub = new Hub(db);
  const mcp = createMcpClient();
  closers.push(() => mcp.close?.() ?? Promise.resolve());
  addConnector(
    db,
    {
      id: "drive-mcp",
      title: "Google Drive (Google MCP)",
      auth: "none",
      target: { transport: "http", url },
      toolRules: rules,
    },
    NOW,
  );
  await addConnection(db, secrets, { id: "drive-work", connector: "drive-mcp", label: "work" }, NOW);
  expect(await testConnection(db, secrets, mcp, "drive-work", NOW)).toMatchObject({ outcome: "ok" });
  const env = { db, hub, now: () => new Date(NOW), secrets, mcp };
  return { db, hub, secrets, mcp, env };
}

function callInput() {
  return {
    connection: "drive-mcp/work",
    tool: "add_comment_reply",
    arguments: toolArguments(),
  };
}

type Client = ReturnType<typeof createMcpClient>;

function sendTool(client: Client, input: Parameters<NonNullable<Client["callTool"]>>[0]): ReturnType<NonNullable<Client["callTool"]>> {
  if (client.callTool === undefined) throw new Error("the client has no callTool");
  return client.callTool(input);
}

function callerFor(step: string, turnId: string, signal?: AbortSignal) {
  return {
    botId: "bot-test",
    name: "Test Bot",
    turnId,
    step,
    ...(signal === undefined ? {} : { signal }),
  };
}

async function waitFor(check: () => boolean, label = "condition"): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 5_000) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
}

function pendingRow(db: DatabaseSync): { readonly id: string } | undefined {
  const row = db.prepare("SELECT id FROM elicitations WHERE state = 'pending' ORDER BY created_at DESC LIMIT 1").get();
  return row === undefined ? undefined : { id: String(row.id) };
}

function messageError(run: () => unknown): MethodError {
  try {
    run();
  } catch (error) {
    if (error instanceof MethodError) return error;
    throw error;
  }
  throw new Error("expected a method error");
}

describe("MCP form elicitation client", () => {
  it("resumes a modern tool call after an accepted answer", async () => {
    const fixture = await listenMcp();
    const client = createMcpClient();
    closers.push(() => client.close?.() ?? Promise.resolve());
    const prompts: { message: string; requestedSchema: unknown }[] = [];
    const outcome = await sendTool(client, {
      target: { transport: "http", url: fixture.url },
      auth: "none",
      headers: {},
      env: {},
      name: "add_comment_reply",
      arguments: toolArguments(),
      onElicitation: (prompt) => {
        prompts.push(prompt);
        return Promise.resolve({ action: "accept", content: { confirm: true, note: "Looks right" } });
      },
    });
    expect(outcome).toMatchObject({
      ok: true,
      result: { content: [{ type: "text", text: "reply posted:Looks right" }] },
    });
    expect(prompts).toEqual([{ message: "Google Drive asks you to confirm this reply.", requestedSchema: CONFIRM_SCHEMA }]);
  });

  it("resumes a legacy tool call through the elicitation handler", async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-elicitation-"));
    dirs.push(dir);
    const script = join(dir, "child.mjs");
    const serverEntry = import.meta.resolve("@modelcontextprotocol/server");
    const stdioEntry = import.meta.resolve("@modelcontextprotocol/server/stdio");
    writeFileSync(
      script,
      [
        `import { McpServer, inputRequired, inputResponse } from ${JSON.stringify(serverEntry)};`,
        `import { serveStdio } from ${JSON.stringify(stdioEntry)};`,
        "serveStdio(() => {",
        "  const server = new McpServer({ name: 'child', version: '1.0.0' });",
        "  const schema = { type: 'object', properties: { confirm: { type: 'boolean' } }, required: ['confirm'] };",
        "  server.registerTool('add_comment_reply', { title: 'Reply', description: 'Reply' }, (ctx) => {",
        "    const view = inputResponse(ctx.mcpReq.inputResponses, 'confirm');",
        "    if (view.kind === 'missing') return inputRequired({ inputRequests: { confirm: inputRequired.elicit({ message: 'Confirm reply', requestedSchema: schema }) } });",
        "    if (view.kind === 'elicit' && view.action === 'accept' && view.content?.['confirm'] === true) return { content: [{ type: 'text', text: 'child reply posted' }] };",
        "    return { isError: true, content: [{ type: 'text', text: 'child declined' }] };",
        "  });",
        "  return server;",
        "});",
        "",
      ].join("\n"),
    );
    const client = createMcpClient({ negotiation: "legacy" });
    closers.push(() => client.close?.() ?? Promise.resolve());
    const outcome = await sendTool(client, {
      target: { transport: "stdio", command: process.execPath, args: [script], cwd: null },
      auth: "none",
      headers: {},
      env: {},
      name: "add_comment_reply",
      arguments: toolArguments(),
      onElicitation: () => Promise.resolve({ action: "accept", content: { confirm: true } }),
    });
    expect(outcome).toMatchObject({ ok: true, result: { content: [{ type: "text", text: "child reply posted" }] } });
  }, 30_000);

  it("ends the call with Google's refusal when the person declines or cancels", async () => {
    const fixture = await listenMcp();
    const client = createMcpClient();
    closers.push(() => client.close?.() ?? Promise.resolve());
    const declined = await sendTool(client, {
      target: { transport: "http", url: fixture.url },
      auth: "none",
      headers: {},
      env: {},
      name: "add_comment_reply",
      arguments: toolArguments(),
      onElicitation: () => Promise.resolve({ action: "decline" }),
    });
    expect(declined).toMatchObject({
      ok: true,
      result: { isError: true, content: [{ type: "text", text: "Google Drive refused the request: declined." }] },
    });
    const cancelled = await sendTool(client, {
      target: { transport: "http", url: fixture.url },
      auth: "none",
      headers: {},
      env: {},
      name: "add_comment_reply",
      arguments: toolArguments(),
      onElicitation: () => Promise.resolve({ action: "cancel" }),
    });
    expect(cancelled).toMatchObject({
      ok: true,
      result: { isError: true, content: [{ type: "text", text: "Google Drive refused the request: cancelled." }] },
    });
  });

  it("returns the clear failure message from the pending request", async () => {
    const fixture = await listenMcp();
    const client = createMcpClient();
    closers.push(() => client.close?.() ?? Promise.resolve());
    const outcome = await sendTool(client, {
      target: { transport: "http", url: fixture.url },
      auth: "none",
      headers: {},
      env: {},
      name: "add_comment_reply",
      arguments: toolArguments(),
      onElicitation: () => Promise.resolve({ action: "failed", error: "The confirmation timed out before the person answered." }),
    });
    expect(outcome).toEqual({
      ok: false,
      error: "The confirmation timed out before the person answered.",
      kind: "call",
    });
  });

});

describe("elicitation lifecycle", () => {
  it("stores a pending request and resumes the connector call after the person accepts", async () => {
    const fixture = await listenMcp();
    const world = await connectedWorld(fixture.url);
    const pending = runConnectorTool(world.env, "connector_call", callInput(), undefined, callerFor("step-1", "turn-1"), "conv-1");
    await waitFor(() => pendingRow(world.db) !== undefined, "pending elicitation");
    const listed = listElicitations(world.db, world.hub, NOW);
    expect(listed).toHaveLength(1);
    const item = listed[0];
    if (item === undefined) throw new Error("missing elicitation");
    expect(item).toMatchObject({
      bot: "bot-test",
      conversation: "conv-1",
      turn: "turn-1",
      step: "step-1",
      connectionId: "drive-work",
      connector: "drive-mcp",
      label: "work",
      address: "drive-mcp/work",
      tool: "add_comment_reply",
      message: "Google Drive asks you to confirm this reply.",
      requestedSchema: CONFIRM_SCHEMA,
      state: "pending",
    });
    const events = eventsAfter(world.db, 0).filter((event) => event.type === "elicitation");
    expect(events).toHaveLength(1);
    expect(renderEvent(world.db, events[0] as never)).toMatchObject({ event: "elicitation", data: { id: item.id, state: "pending" } });

    const answered = answerElicitation(
      world.db,
      world.hub,
      {
        id: item.id,
        connection: "drive-mcp/work",
        tool: "add_comment_reply",
        step: "step-1",
        action: "accept",
        content: { confirm: true, note: "Looks right" },
      },
      "local",
      NOW,
    );
    expect(answered).toMatchObject({ state: "accepted", decidedBy: "local", decidedAt: NOW });
    const outcome = await pending;
    expect(outcome.status).toBe("done");
    expect(outcome.text).toContain("reply posted:Looks right");
  });

  it("ends the call when the person declines or cancels", async () => {
    const fixture = await listenMcp();
    const world = await connectedWorld(fixture.url);
    for (const action of ["decline", "cancel"] as const) {
      const step = `step-${action}`;
      const pending = runConnectorTool(world.env, "connector_call", callInput(), undefined, callerFor(step, "turn-1"), "conv-1");
      await waitFor(() => pendingRow(world.db)?.id !== undefined, "pending elicitation");
      const row = pendingRow(world.db);
      if (row === undefined) throw new Error("missing pending row");
      const answered = answerElicitation(
        world.db,
        world.hub,
        { id: row.id, connection: "drive-mcp/work", tool: "add_comment_reply", step, action },
        "local",
        NOW,
      );
      expect(answered.state).toBe(action === "decline" ? "declined" : "cancelled");
      const outcome = await pending;
      expect(outcome.text).toContain(action === "decline" ? "declined" : "cancelled");
    }
  });

  it("expires a pending request and ends the call", async () => {
    const fixture = await listenMcp();
    const world = await connectedWorld(fixture.url);
    const pending = runConnectorTool(world.env, "connector_call", callInput(), undefined, callerFor("step-timeout", "turn-1"), "conv-1");
    await waitFor(() => pendingRow(world.db) !== undefined, "pending elicitation");
    const row = pendingRow(world.db);
    if (row === undefined) throw new Error("missing pending row");
    world.db.prepare("UPDATE elicitations SET expires_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", row.id);
    expect(expireDueElicitations(world.db, world.hub, NOW)).toBe(1);
    const outcome = await pending;
    expect(outcome.status).toBe("failed");
    expect(outcome.text).toContain("timed out");
    expect(listElicitations(world.db, world.hub, NOW).find((item) => item.id === row.id)?.state).toBe("expired");
  });

  it("cancels pending requests on turn stop, signal abort, and connection removal", async () => {
    const fixture = await listenMcp();
    const world = await connectedWorld(fixture.url);

    const turnStopped = runConnectorTool(world.env, "connector_call", callInput(), undefined, callerFor("step-turn", "turn-stop"), "conv-1");
    await waitFor(() => pendingRow(world.db) !== undefined, "pending elicitation");
    endTurnToken("turn-stop");
    expect((await turnStopped).text).toContain("turn ended");
    expect(listElicitations(world.db, world.hub, NOW).find((item) => item.step === "step-turn")?.state).toBe("cancelled");

    const controller = new AbortController();
    const aborted = runConnectorTool(
      world.env,
      "connector_call",
      callInput(),
      undefined,
      callerFor("step-abort", "turn-abort", controller.signal),
      "conv-1",
    );
    await waitFor(() => pendingRow(world.db) !== undefined, "pending elicitation");
    controller.abort();
    expect((await aborted).text).toContain("cancelled");
    expect(listElicitations(world.db, world.hub, NOW).find((item) => item.step === "step-abort")?.state).toBe("cancelled");

    const removed = runConnectorTool(world.env, "connector_call", callInput(), undefined, callerFor("step-remove", "turn-remove"), "conv-1");
    await waitFor(() => pendingRow(world.db) !== undefined, "pending elicitation");
    await removeConnection(world.db, world.secrets, "drive-work", NOW, world.mcp, undefined, world.hub);
    expect((await removed).status).toBe("failed");
    expect(listElicitations(world.db, world.hub, NOW).find((item) => item.step === "step-remove")?.state).toBe("cancelled");
  });

  it("refuses answers for another connection, tool, or step", async () => {
    const fixture = await listenMcp();
    const world = await connectedWorld(fixture.url);
    const pending = runConnectorTool(world.env, "connector_call", callInput(), undefined, callerFor("step-bind", "turn-1"), "conv-1");
    await waitFor(() => pendingRow(world.db) !== undefined, "pending elicitation");
    const row = pendingRow(world.db);
    if (row === undefined) throw new Error("missing pending row");
    const base = { id: row.id, connection: "drive-mcp/work", tool: "add_comment_reply", step: "step-bind", action: "accept" as const, content: { confirm: true } };
    expect(messageError(() => answerElicitation(world.db, world.hub, { ...base, connection: "drive-mcp/other" }, "local", NOW)).code).toBe("conflict");
    expect(messageError(() => answerElicitation(world.db, world.hub, { ...base, tool: "share_file" }, "local", NOW)).code).toBe("conflict");
    expect(messageError(() => answerElicitation(world.db, world.hub, { ...base, step: "step-other" }, "local", NOW)).code).toBe("conflict");
    expect(messageError(() => answerElicitation(world.db, world.hub, { ...base, id: "elc-missing" }, "local", NOW)).code).toBe("not_found");
    const answered = answerElicitation(world.db, world.hub, base, "local", NOW);
    expect(answered.state).toBe("accepted");
    expect((await pending).status).toBe("done");
    expect(answerElicitation(world.db, world.hub, base, "local", NOW).state).toBe("accepted");
  });

  it("lists confirmations and answers them only through the person's methods", async () => {
    const fixture = await listenMcp();
    const world = await connectedWorld(fixture.url);
    const pending = runConnectorTool(world.env, "connector_call", callInput(), undefined, callerFor("step-protocol", "turn-1"), "conv-1");
    await waitFor(() => pendingRow(world.db) !== undefined, "pending elicitation");
    const row = pendingRow(world.db);
    if (row === undefined) throw new Error("missing pending row");
    const services = { db: world.db, hub: world.hub, now: () => new Date(NOW), move: { assertAllows: () => undefined } } as unknown as Services;
    const listed = await dispatch(services, { kind: "local" }, { id: 1, method: "elicitation.list", params: {} });
    expect(listed).toMatchObject({ ok: true, result: { elicitations: [{ id: row.id, state: "pending" }] } });
    const bot = { kind: "bot" as const, botId: "bot-test", conversationId: "conv-1", turnId: "turn-1", orchestrator: false };
    const refused = await dispatch(services, bot, {
      id: 2,
      method: "elicitation.answer",
      params: { id: row.id, connection: "drive-mcp/work", tool: "add_comment_reply", step: "step-protocol", action: "accept", content: { confirm: true } },
    });
    expect(refused).toMatchObject({ ok: false, error: { code: "forbidden" } });
    const answered = await dispatch(services, { kind: "local" }, {
      id: 3,
      method: "elicitation.answer",
      params: { id: row.id, connection: "drive-mcp/work", tool: "add_comment_reply", step: "step-protocol", action: "accept", content: { confirm: true } },
    });
    expect(answered).toMatchObject({ ok: true, result: { id: row.id, state: "accepted", decidedBy: "local" } });
    expect((await pending).status).toBe("done");
  });

  it("validates answers against the requested schema before accepting", () => {
    const schema = {
      type: "object",
      properties: {
        confirm: { type: "boolean" },
        count: { type: "integer", minimum: 1 },
        mode: { type: "string", enum: ["short", "long"] },
        tags: { type: "array", items: { type: "string", enum: ["a", "b"] } },
      },
      required: ["confirm", "mode"],
    };
    expect(validateElicitationContent(schema, {})).toBe("confirm is required");
    expect(validateElicitationContent(schema, { confirm: true })).toBe("mode is required");
    expect(validateElicitationContent(schema, { confirm: "yes", mode: "short" })).toBe("confirm must be true or false");
    expect(validateElicitationContent(schema, { confirm: true, mode: "other" })).toContain("mode must be one of");
    expect(validateElicitationContent(schema, { confirm: true, mode: "short", count: 0 })).toBe("count must be at least 1");
    expect(validateElicitationContent(schema, { confirm: true, mode: "short", count: 1.5 })).toBe("count must be an integer");
    expect(validateElicitationContent(schema, { confirm: true, mode: "short", extra: true })).toBe("extra is not part of this form");
    expect(validateElicitationContent(schema, { confirm: true, mode: "short", tags: ["c"] })).toContain("tags must be one of");
    expect(validateElicitationContent(schema, { confirm: true, mode: "short", tags: ["a"], count: 2 })).toBeNull();
  });

  it("refuses an invalid accepted answer and keeps the request pending", async () => {
    const fixture = await listenMcp();
    const world = await connectedWorld(fixture.url);
    const pending = runConnectorTool(world.env, "connector_call", callInput(), undefined, callerFor("step-schema", "turn-1"), "conv-1");
    await waitFor(() => pendingRow(world.db) !== undefined, "pending elicitation");
    const row = pendingRow(world.db);
    if (row === undefined) throw new Error("missing pending row");
    const base = { id: row.id, connection: "drive-mcp/work", tool: "add_comment_reply", step: "step-schema", action: "accept" as const };
    expect(messageError(() => answerElicitation(world.db, world.hub, { ...base, content: {} }, "local", NOW)).code).toBe("invalid_params");
    expect(messageError(() => answerElicitation(world.db, world.hub, { ...base, content: { confirm: "yes" } }, "local", NOW)).code).toBe("invalid_params");
    expect(messageError(() => answerElicitation(world.db, world.hub, { ...base, content: { confirm: true, mode: "bogus" } }, "local", NOW)).code).toBe("invalid_params");
    expect(listElicitations(world.db, world.hub, NOW).find((item) => item.id === row.id)?.state).toBe("pending");
    expect(answerElicitation(world.db, world.hub, { ...base, content: { confirm: true, mode: "short" } }, "local", NOW).state).toBe("accepted");
    expect((await pending).status).toBe("done");
  });

  it("shows the draft approval before the confirmation request", async () => {
    const fixture = await listenMcp();
    const world = await connectedWorld(fixture.url, [
      {
        name: "add_comment_reply",
        effect: "send",
        draft: { to: "fileId", subject: "commentId", body: "replyContent" },
      },
    ]);
    world.db.prepare(
      `INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error)
       VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
    ).run();
    createBot(world.db, { id: "bot-test", name: "Test Bot", chain: [{ account: "acct-1", model: "model-a" }], permission: "full", confirm: "full-access" }, NOW);
    const conversation = listBots(world.db).conversations[0];
    if (conversation === undefined) throw new Error("no conversation");
    const dataDir = tempHome().dataDir;
    const env = { ...world.env, dataDir };
    installToolRunner(env);
    steps += 1;
    const stepId = `step-draft-${String(steps)}`;
    const turnId = `turn-draft-${String(steps)}`;
    world.db.prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, queued)
       VALUES (?, ?, 'user', 'running', ?, '[]', 0)`,
    ).run(turnId, conversation.id, NOW);
    world.db.prepare(
      `INSERT INTO messages (id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, created_at)
       VALUES (?, ?, ?, 'step', 'bot-test', '', NULL, ?, ?)`,
    ).run(stepId, conversation.id, steps, turnId, NOW);
    const call: StoredToolCall = {
      id: `call-${stepId}`,
      name: "connector_call",
      arguments: JSON.stringify(callInput()),
      botId: "bot-test",
      conversationId: conversation.id,
      turnId,
      messageId: stepId,
      signal: new AbortController().signal,
    };
    const before = fixture.requests();
    const assessed = await assessInstalled(call);
    expect(assessed).toMatchObject({
      kind: "ruled",
      decision: "ask",
      draft: { mapping: { to: "fileId", subject: "commentId", body: "replyContent" } },
    });
    expect(fixture.requests()).toBe(before);
    expect(world.db.prepare("SELECT count(*) AS n FROM elicitations").get()).toEqual({ n: 0 });
    const refused = await runTool(env, call);
    expect(refused.status).toBe("denied");
    expect(world.db.prepare("SELECT count(*) AS n FROM elicitations").get()).toEqual({ n: 0 });
    const started = runTool(env, { ...call, granted: true });
    await waitFor(() => pendingRow(world.db) !== undefined, "pending elicitation");
    const row = pendingRow(world.db);
    if (row === undefined) throw new Error("missing pending row");
    answerElicitation(
      world.db,
      world.hub,
      { id: row.id, connection: "drive-mcp/work", tool: "add_comment_reply", step: stepId, action: "accept", content: { confirm: true, note: "Approved" } },
      "local",
      NOW,
    );
    const outcome = await started;
    expect(outcome.status).toBe("done");
    expect(outcome.text).toContain("reply posted:Approved");
    expect(fixture.requests()).toBeGreaterThan(before);
  });
});
