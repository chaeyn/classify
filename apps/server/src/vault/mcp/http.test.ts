import { execFileSync } from "node:child_process";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../../cli/client.js";
import { text } from "../../db/rows.js";
import { openDatabase } from "../../db/database.js";
import { dataPaths } from "../../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../../daemon/serve.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";

const NOW = "2026-01-02T03:04:05.000Z";
const running: RunningDaemon[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => undefined);
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

describe("notes MCP over HTTP", () => {
  it("runs each tool on the vault and records the token name as the commit author and in the audit row", async () => {
    const world = await serve();
    const added = await callMethod(world.socketPath, "mcp.token.add", { name: "agent", key: "k-http" });
    const client = await connect(world.port, added.token);
    const names = (await client.listTools()).tools.map((tool) => tool.name).sort();
    expect(names).toEqual([
      "add_to_inbox",
      "daily_note",
      "delete_document",
      "edit_document",
      "list_documents",
      "list_memory",
      "move_document",
      "read_document",
      "read_memory",
      "search_documents",
      "search_memory",
      "write_document",
    ]);

    const plan = await call(client, "write_document", { title: "Plan", body: "alpha" });
    expect(plan.isError).toBe(false);
    await call(client, "write_document", { title: "Source", body: "see [[Plan]]" });
    const read = await call(client, "read_document", { path: "Plan" });
    expect(read.text).toContain("\"path\":\"Plan.md\"");
    expect(read.text).toContain("\"backlinks\":[\"Source.md\"]");
    const found = await call(client, "search_documents", { query: "alpha" });
    expect(found.text).toContain("\"path\":\"Plan.md\"");
    const listed = await call(client, "list_documents", {});
    expect(listed.text).toContain("\"kind\":\"children\"");
    const edited = await call(client, "edit_document", { path: "Plan.md", old_text: "alpha", new_text: "beta" });
    expect(edited.isError).toBe(false);
    expect(edited.text).toContain("beta");
    const inbox = await call(client, "add_to_inbox", { text: "captured", title: "Today" });
    expect(inbox.text).toContain("## 2026-01-02");
    expect(inbox.text).toContain("### Today");
    expect(inbox.text).toContain("captured");

    const status = await callMethod(world.socketPath, "vault.status", {});
    const log = execFileSync("git", ["-C", status.path, "log", "-1", "--format=%an", "--", "Plan.md"], { encoding: "utf8" });
    expect(log.trim()).toBe("agent");
    const db = openDatabase(dataPaths(world.dataDir).databasePath);
    try {
      const rows = db.prepare("SELECT actor, target FROM audit WHERE action = 'mcp.write'").all();
      expect(rows.map((row) => text(row, "actor"))).toContain("agent");
      expect(rows.map((row) => text(row, "target"))).toContain("Plan.md");
    } finally {
      db.close();
    }
  }, 60_000);

  it("answers a missing, wrong, or revoked token with one empty 401", async () => {
    const world = await serve();
    const added = await callMethod(world.socketPath, "mcp.token.add", { name: "agent", key: "k-http" });
    const missing = await exchange(world.port, {});
    const wrong = await exchange(world.port, { authorization: `Bearer classify_mcp_${"A".repeat(43)}` });
    await callMethod(world.socketPath, "mcp.token.remove", { id: added.record.id, key: "k-rm" });
    const revoked = await exchange(world.port, { authorization: `Bearer ${added.token}` });
    expect(signature(missing)).toBe(signature(wrong));
    expect(signature(wrong)).toBe(signature(revoked));
    expect(missing.status).toBe(401);
    expect(missing.body).toEqual(Buffer.alloc(0));
    expect(missing.headers["cache-control"]).toBe("no-store");
    expect(missing.headers["content-type"]).toBeUndefined();
    expect(missing.headers["content-length"]).toBe("0");
  });

  it("refuses any browser Origin before it checks the token", async () => {
    const world = await serve();
    const added = await callMethod(world.socketPath, "mcp.token.add", { name: "agent", key: "k-http" });
    const site = await exchange(world.port, { authorization: `Bearer ${added.token}`, origin: "https://example.com" });
    const local = await exchange(world.port, { authorization: `Bearer ${added.token}`, origin: "http://127.0.0.1" });
    const opaque = await exchange(world.port, { origin: "null" });
    expect(site.status).toBe(403);
    expect(signature(site)).toBe(signature(local));
    expect(signature(local)).toBe(signature(opaque));
    expect(site.body).toEqual(Buffer.alloc(0));
    const listed = await callMethod(world.socketPath, "mcp.token.list", {});
    expect(listed.tokens[0]?.lastUsed).toBeNull();
  });

  it("returns a tool error for a read-only token, not a 401", async () => {
    const world = await serve();
    const added = await callMethod(world.socketPath, "mcp.token.add", { name: "reader", key: "k-ro", readOnly: true });
    const client = await connect(world.port, added.token);
    const refused = await call(client, "write_document", { title: "Plan", body: "no" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toBe("This token can only search, read, and list.");
    const status = await callMethod(world.socketPath, "vault.status", {});
    expect(status.notes).toBe(3);
  });
});

async function serve(): Promise<RunningDaemon> {
  const { home, dataDir } = tempHome();
  const daemon = await startDaemon({
    dataDir,
    port: 0,
    home,
    platform: "linux",
    stderr: () => undefined,
    now: () => new Date(NOW),
  });
  running.push(daemon);
  return daemon;
}

async function connect(port: number, token: string): Promise<Client> {
  const client = new Client({ name: "classify-test", version: "0.0.0" });
  clients.push(client);
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${String(port)}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ readonly isError: boolean; readonly text: string }> {
  const result = await client.callTool({ name, arguments: args });
  const block = result.content[0];
  const text = block !== undefined && "text" in block && typeof block.text === "string" ? block.text : "";
  return { isError: result.isError === true, text };
}

interface RawResponse {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}

function exchange(port: number, headers: Record<string, string>): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path: "/mcp", method: "POST", headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) });
        });
      },
    );
    req.on("error", reject);
    req.end("{}");
  });
}

function signature(response: RawResponse): string {
  const headers = { ...response.headers };
  delete headers.date;
  return JSON.stringify({ status: response.status, headers, body: response.body.toString("utf8") });
}
