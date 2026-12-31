import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildDraftPreview } from "../approvals/draft.js";
import { decide, RESOLVED_MODES } from "../permissions/decide.js";
import { shippedCatalogRoot } from "./catalog.js";
import { readPlugin, type ParsedConnector } from "./read.js";

const CANARY = "synthetic-token-do-not-log-0123456789";
const ACCESS = "synthetic-access-do-not-log-9876543210";

interface Bridge {
  readonly script: string;
  readonly args: readonly string[];
}

interface Exchange {
  readonly replies: readonly Record<string, unknown>[];
  readonly stdout: string;
  readonly stderr: string;
}

const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await closeHttp(server);
});

describe("shipped bridges", () => {
  it("announces exactly the tools the catalog declares", async () => {
    const root = catalogRoot();
    const gmail = readPlugin(join(root, "gmail"));
    const calendar = readPlugin(join(root, "google-calendar"));
    const drive = readPlugin(join(root, "google-drive"));
    const figma = readPlugin(join(root, "figma"));
    const cases: readonly { readonly connector: ParsedConnector; readonly bridge: Bridge }[] = [
      { connector: connectorOf(gmail.connectors, "gmail"), bridge: googleBridge(root, "gmail") },
      { connector: connectorOf(calendar.connectors, "calendar"), bridge: googleBridge(root, "calendar") },
      { connector: connectorOf(drive.connectors, "drive"), bridge: googleBridge(root, "drive") },
      { connector: connectorOf(figma.connectors, "figma-token"), bridge: { script: join(root, "figma", "server", "figma.mjs"), args: [] } },
    ];
    for (const item of cases) {
      const exchange = await speak(item.bridge, [
        listRequest(1),
      ], 1, { FIGMA_TOKEN: CANARY, GOOGLE_REFRESH_TOKEN: CANARY });
      const listed = toolsOf(exchange, 1);
      const names = listed.map((tool) => tool.name).sort();
      const declared = item.connector.toolRules.map((rule) => rule.name).sort();
      expect(names).toEqual(declared);
      expect(exchange.stderr).not.toContain(CANARY);
      expect(exchange.stdout).not.toContain(CANARY);
    }
  });

  it("maps every send rule onto arguments the tool takes", () => {
    const root = catalogRoot();
    const connectors = [
      ...readPlugin(join(root, "gmail")).connectors,
      ...readPlugin(join(root, "google-calendar")).connectors,
      ...readPlugin(join(root, "google-drive")).connectors,
      ...readPlugin(join(root, "figma")).connectors,
    ];
    const argued: Readonly<Record<string, Record<string, unknown>>> = {
      gmail_send_message: { to: "ada@example.com", subject: "Hello", body: "A note" },
      respond_to_event: { eventId: "synthetic-event", responseStatus: "accepted" },
      figma_post_comment: { file_key: "synthetic-file", message: "A note" },
      drive_share_file: { file_id: "synthetic-file", email: "ada@example.com", role: "reader", message: "A note" },
      add_comment_reply: { fileId: "synthetic-file", commentId: "synthetic-thread", replyContent: "A note" },
      share_file: { fileId: "synthetic-file", emailAddress: "ada@example.com", role: "reader" },
      request_access: { fileId: "synthetic-file", role: "writer", emailMessage: "A note" },
    };
    const sendRules = connectors.flatMap((connector) =>
      connector.toolRules.filter((rule) => rule.effect === "send").map((rule) => ({ connector, rule })),
    );
    expect(sendRules.length).toBeGreaterThanOrEqual(2);
    for (const { rule } of sendRules) {
      expect(rule.draft, rule.name).toBeDefined();
      const mapping = rule.draft;
      if (mapping === undefined) continue;
      const args = argued[rule.name];
      expect(args, rule.name).toBeDefined();
      if (args === undefined) continue;
      for (const field of [mapping.to, mapping.body, mapping.subject, mapping.attachments]) {
        if (field === undefined) continue;
        expect(Object.hasOwn(args, field), `${rule.name}.${field}`).toBe(true);
      }
      const preview = buildDraftPreview({ address: "connector/example", arguments: args, mapping });
      expect(preview.form).toBe("mapped");
      if (preview.form !== "mapped") continue;
      expect(preview.to).not.toBeNull();
      expect(preview.body).not.toBeNull();
    }
  });

  it("stops a send at a draft card in every mode", () => {
    const request = {
      tool: "connector_call",
      effect: "send" as const,
      contained: false,
      command: null,
      alwaysAsk: false,
      settingsChange: false,
      review: null,
      connector: {
        connectorId: "gmail",
        tool: "gmail_send_message",
        address: "gmail/work",
        arguments: { to: "ada@example.com", body: "A note" },
      },
    };
    for (const mode of RESOLVED_MODES) {
      const decision = decide(mode, request, { allowlist: [], orchestrator: false });
      expect(decision, mode).toBe("ask");
    }
  });

  it("never writes a token to its output when the API rejects the call", async () => {
    const root = catalogRoot();
    const api = await fakeApi((request, response) => {
      const url = request.url ?? "";
      if (url.startsWith("/token")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ access_token: ACCESS, expires_in: 3600 }));
        return;
      }
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: `rejected ${CANARY} with ${ACCESS}` } }));
    });
    const figma = await fakeApi((_request, response) => {
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify({ err: `rejected ${CANARY}` }));
    });
    const env = {
      GOOGLE_API_BASE: api.base,
      GOOGLE_TOKEN_URL: `${api.base}/token`,
      GOOGLE_CLIENT_ID: "synthetic-client-id",
      GOOGLE_CLIENT_SECRET: CANARY,
      GOOGLE_REFRESH_TOKEN: CANARY,
      FIGMA_API_BASE: figma.base,
      FIGMA_TOKEN: CANARY,
    };
    const googleCall = await speak(googleBridge(root, "gmail"), [
      callRequest(1, "gmail_search_messages", { query: "newer_than:7d" }),
    ], 1, env);
    const figmaCall = await speak({ script: join(root, "figma", "server", "figma.mjs"), args: [] }, [
      callRequest(1, "figma_get_file", { file_key: "synthetic-file" }),
    ], 1, env);
    for (const exchange of [googleCall, figmaCall]) {
      expect(exchange.stdout).not.toContain(CANARY);
      expect(exchange.stdout).not.toContain(ACCESS);
      expect(exchange.stderr).not.toContain(CANARY);
      expect(exchange.stderr).not.toContain(ACCESS);
      const outcome = exchange.replies[0]?.result as { isError?: boolean; content?: { text?: string }[] } | undefined;
      expect(outcome?.isError).toBe(true);
      expect(outcome?.content?.[0]?.text).toContain("[redacted]");
    }
  });
});

function catalogRoot(): string {
  const root = shippedCatalogRoot();
  if (root === null) throw new Error("shipped catalog missing");
  return root;
}

function googleBridge(root: string, mode: string): Bridge {
  return { script: join(root, "google", "server", "google.mjs"), args: [mode] };
}

function connectorOf(connectors: readonly ParsedConnector[], id: string): ParsedConnector {
  const found = connectors.find((connector) => connector.id === id);
  if (found === undefined) throw new Error(`missing connector ${id}`);
  return found;
}

function listRequest(id: number): Record<string, unknown> {
  return { jsonrpc: "2.0", id, method: "tools/list" };
}

function callRequest(id: number, name: string, args: Record<string, unknown>): Record<string, unknown> {
  return { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } };
}

function toolsOf(exchange: Exchange, id: number): { readonly name: string }[] {
  const reply = exchange.replies.find((item) => item.id === id);
  const result = reply?.result as { tools?: { name: string }[] } | undefined;
  if (result?.tools === undefined) throw new Error("the bridge announced no tools");
  return result.tools;
}

async function speak(
  bridge: Bridge,
  messages: readonly Record<string, unknown>[],
  expected: number,
  env: Readonly<Record<string, string>>,
): Promise<Exchange> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bridge.script, ...bridge.args], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const seen: Record<string, unknown>[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`the bridge did not answer within 20s: ${stderr}`));
    }, 20_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      let index = stdout.indexOf("\n");
      while (index >= 0) {
        const line = stdout.slice(0, index).trim();
        stdout = stdout.slice(index + 1);
        index = stdout.indexOf("\n");
        if (line.length === 0) continue;
        try {
          seen.push(JSON.parse(line) as Record<string, unknown>);
        } catch {
          continue;
        }
        if (seen.length >= expected) child.stdin.end();
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", () => {
      clearTimeout(timer);
      if (seen.length < expected) {
        reject(new Error(`the bridge answered ${String(seen.length)} of ${String(expected)} requests: ${stderr}`));
        return;
      }
      resolve({ replies: seen, stdout: stdout + JSON.stringify(seen), stderr });
    });
    for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
  });
}

async function fakeApi(handle: (request: { readonly url?: string | undefined }, response: import("node:http").ServerResponse) => void): Promise<{ readonly base: string; readonly server: Server }> {
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      handle(request, response);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the fake API did not bind");
  return { base: `http://127.0.0.1:${String(address.port)}`, server };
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
