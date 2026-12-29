import { request as httpRequest } from "node:http";
import { PassThrough } from "node:stream";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../../cli/client.js";
import { startDaemon, type RunningDaemon } from "../../daemon/serve.js";
import { removeTempHomes, tempHome } from "../../daemon/temp-home.test-util.js";
import { insertMemoryRecord } from "../../memory/records.js";
import { insertExternalSource } from "../../memory/external-store.js";
import { reindexExternalFts } from "../../memory/external-store.js";
import type { Services } from "../../protocol/dispatch.js";
import { serveNotesMcp } from "./stdio.js";

const NOW = "2026-01-02T03:04:05.000Z";
const running: RunningDaemon[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => undefined);
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

interface World {
  readonly daemon: RunningDaemon;
  readonly services: Services;
  readonly activeId: string;
  readonly secondId: string;
  readonly pendingId: string;
  readonly retiredId: string;
  readonly supersededId: string;
  readonly expiredId: string;
}

async function serve(): Promise<World> {
  const { home, dataDir } = tempHome();
  let services: Services | undefined;
  const daemon = await startDaemon({
    dataDir,
    port: 0,
    home,
    platform: "linux",
    stderr: () => undefined,
    now: () => new Date(NOW),
    ready(value) {
      services = value;
    },
  });
  running.push(daemon);
  if (services === undefined) throw new Error("the daemon did not open");
  seedMemory(services.db);
  return {
    daemon,
    services,
    activeId: "mem_1111111111111111",
    secondId: "mem_2222222222222222",
    pendingId: "mem_3333333333333333",
    retiredId: "mem_4444444444444444",
    supersededId: "mem_5555555555555555",
    expiredId: "mem_6666666666666666",
  };
}

function seedMemory(db: Services["db"]): void {
  insertMemoryRecord(db, {
    id: "mem_1111111111111111",
    scopeKind: "global",
    scopeRef: "default",
    kind: "fact",
    summary: "Staging host is heron-box.",
    detail: "Uses the jump host.",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  insertMemoryRecord(db, {
    id: "mem_2222222222222222",
    scopeKind: "global",
    scopeRef: "default",
    kind: "decision",
    summary: "Second active fact about review cadence.",
    createdAt: "2026-01-01T01:00:00.000Z",
    updatedAt: "2026-01-01T01:00:00.000Z",
  });
  insertMemoryRecord(db, {
    id: "mem_3333333333333333",
    scopeKind: "global",
    scopeRef: "default",
    kind: "fact",
    summary: "Staging host pending review fact.",
    status: "pending_review",
    createdAt: "2026-01-01T02:00:00.000Z",
    updatedAt: "2026-01-01T02:00:00.000Z",
  });
  insertMemoryRecord(db, {
    id: "mem_4444444444444444",
    scopeKind: "global",
    scopeRef: "default",
    kind: "fact",
    summary: "Staging host retired fact.",
    status: "retired",
    retireReason: "user_asked",
    createdAt: "2026-01-01T03:00:00.000Z",
    updatedAt: "2026-01-01T03:00:00.000Z",
  });
  insertMemoryRecord(db, {
    id: "mem_5555555555555555",
    scopeKind: "global",
    scopeRef: "default",
    kind: "fact",
    summary: "Staging host superseded fact.",
    status: "superseded",
    retireReason: "superseded",
    createdAt: "2026-01-01T04:00:00.000Z",
    updatedAt: "2026-01-01T04:00:00.000Z",
  });
  insertMemoryRecord(db, {
    id: "mem_6666666666666666",
    scopeKind: "global",
    scopeRef: "default",
    kind: "fact",
    summary: "Staging host expired fact.",
    expiresAt: "2020-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T05:00:00.000Z",
    updatedAt: "2026-01-01T05:00:00.000Z",
  });
  db.prepare("INSERT INTO devices (id, name, kind) VALUES ('dev-ext', 'test-box', 'joined')").run();
  insertExternalSource(db, {
    id: "src_1111111111111111",
    kind: "folder",
    label: "notes",
    deviceId: "dev-ext",
    rootPath: "~/Notes",
    include: [],
    exclude: [],
    createdAt: NOW,
  });
  db.prepare(
    `INSERT INTO memory_external_documents (
      id, source_id, rel_path, ordinal, heading, content, content_hash, file_hash, mtime, size, updated_at
    ) VALUES ('xmd_1111111111111111', 'src_1111111111111111', 'notes.md', 0, 'Notes', 'Staging host external note.', 'h', 'f', ?, 27, ?)`,
  ).run(NOW, NOW);
  db.prepare(
    `INSERT INTO memory_external_sources (
      id, kind, label, device_id, root_path, include_json, exclude_json, enabled, status,
      file_count, chunk_count, blocked_secret_count, created_at, updated_at
    ) VALUES ('src_2222222222222222', 'folder', 'disabled', 'dev-ext', '~/Disabled', '[]', '[]', 0, 'idle', 1, 1, 0, ?, ?)`,
  ).run(NOW, NOW);
  db.prepare(
    `INSERT INTO memory_external_documents (
      id, source_id, rel_path, ordinal, heading, content, content_hash, file_hash, mtime, size, updated_at
    ) VALUES ('xmd_2222222222222222', 'src_2222222222222222', 'disabled.md', 0, '', 'Staging host disabled note.', 'h', 'f', ?, 28, ?)`,
  ).run(NOW, NOW);
  reindexExternalFts(db);
}

async function httpConnect(port: number, token: string): Promise<Client> {
  const client = new Client({ name: "classify-test", version: "0.0.0" });
  clients.push(client);
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${String(port)}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ readonly isError: boolean; readonly text: string }> {
  const result = await client.callTool({ name, arguments: args });
  const block = result.content[0];
  const text = block !== undefined && "text" in block && typeof block.text === "string" ? block.text : "";
  return { isError: result.isError === true, text };
}

describe("memory tools over MCP", () => {
  it("serves read-only memory search, list, and read over HTTP for write and read tokens", async () => {
    const world = await serve();
    const writer = await callMethod(world.daemon.socketPath, "mcp.token.add", { name: "agent", key: "k-write" });
    const client = await httpConnect(world.daemon.port, writer.token);

    const searched = await callTool(client, "search_memory", { query: "staging host", limit: 10 });
    expect(searched.isError).toBe(false);
    const search = JSON.parse(searched.text) as {
      records: { id: string }[];
      external: { sourceId: string; sourceKind: string }[];
      rendered: string;
    };
    expect(search.records.map((record) => record.id)).toEqual([world.activeId]);
    expect(search.external.map((hit) => hit.sourceId)).toEqual(["src_1111111111111111"]);
    expect(search.external[0]?.sourceKind).toBe("folder");
    expect(search.rendered).toContain("Reference data from external memory sources");
    expect(search.rendered).not.toContain("disabled note");

    const firstPage = await callTool(client, "list_memory", { limit: 1 });
    expect(firstPage.isError).toBe(false);
    const page1 = JSON.parse(firstPage.text) as { records: { id: string }[]; hasMore: boolean; nextCursor?: string };
    expect(page1.records).toHaveLength(1);
    expect(page1.hasMore).toBe(true);
    expect([world.activeId, world.secondId]).toContain(page1.records[0]?.id);
    expect(page1.records[0]?.id).not.toBe(world.expiredId);
    const secondPage = await callTool(client, "list_memory", { limit: 1, cursor: page1.nextCursor ?? "" });
    const page2 = JSON.parse(secondPage.text) as { records: { id: string }[]; hasMore: boolean };
    expect(page2.records).toHaveLength(1);
    expect(page2.hasMore).toBe(false);
    expect(page2.records[0]?.id).not.toBe(page1.records[0]?.id);
    expect([world.activeId, world.secondId]).toContain(page2.records[0]?.id);

    const read = await callTool(client, "read_memory", { id: world.activeId });
    expect(read.isError).toBe(false);
    const record = JSON.parse(read.text) as { id: string; detail: string };
    expect(record).toMatchObject({ id: world.activeId, detail: "Uses the jump host." });

    for (const id of [world.pendingId, world.retiredId, world.supersededId, world.expiredId, "mem_missing00000000"]) {
      const refused = await callTool(client, "read_memory", { id });
      expect(refused.isError, id).toBe(true);
      expect(refused.text).toContain("no active memory record");
    }

    const reader = await callMethod(world.daemon.socketPath, "mcp.token.add", {
      name: "reader",
      key: "k-read",
      readOnly: true,
    });
    const readClient = await httpConnect(world.daemon.port, reader.token);
    const readerSearch = await callTool(readClient, "search_memory", { query: "staging host" });
    expect(readerSearch.isError).toBe(false);
    expect(readerSearch.text).toContain(`"id":"${world.activeId}"`);

    const before = countRecords(world.services);
    await callMethod(world.daemon.socketPath, "mcp.token.remove", { id: writer.record.id, key: "k-remove" });
    const revoked = await rawExchange(world.daemon.port, `Bearer ${writer.token}`);
    expect(revoked.status).toBe(401);
    expect(revoked.body.length).toBe(0);
    expect(countRecords(world.services)).toBe(before);
  }, 60_000);

  it("serves the same memory tools over stdio", async () => {
    const world = await serve();
    const client = await connectStdio(world.daemon.socketPath);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(["search_memory", "list_memory", "read_memory"]));

    const searched = await callTool(client, "search_memory", { query: "staging host" });
    expect(searched.isError).toBe(false);
    const search = JSON.parse(searched.text) as { records: { id: string }[]; rendered: string };
    expect(search.records.map((record) => record.id)).toEqual([world.activeId]);
    expect(search.rendered).toContain("Reference data from external memory sources");

    const listed = await callTool(client, "list_memory", { limit: 50 });
    const list = JSON.parse(listed.text) as { records: { id: string }[] };
    expect(list.records.map((record) => record.id).sort()).toEqual([world.activeId, world.secondId].sort());

    const read = await callTool(client, "read_memory", { id: world.activeId });
    expect(read.isError).toBe(false);
    expect(read.text).toContain("Uses the jump host.");
    const pending = await callTool(client, "read_memory", { id: world.pendingId });
    expect(pending.isError).toBe(true);
  }, 60_000);

  it("reports the stdio config and the loopback HTTP endpoint to the owner only", async () => {
    const world = await serve();
    const endpoint = await callMethod(world.daemon.socketPath, "memory.agent.endpoint", {});
    expect(endpoint.stdio).toEqual({ command: "classify", args: ["mcp", "serve"] });
    expect(endpoint.httpUrl).toBe(`http://127.0.0.1:${String(world.daemon.port)}/mcp`);
  });
});

function countRecords(services: Services): number {
  const row = services.db.prepare("SELECT count(*) AS n FROM memory_records").get();
  return typeof row?.["n"] === "number" ? row["n"] : 0;
}

function rawExchange(port: number, authorization: string): Promise<{ readonly status: number; readonly body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path: "/mcp", method: "POST", headers: { authorization } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) });
        });
      },
    );
    req.on("error", reject);
    req.end("{}");
  });
}

async function connectStdio(socketPath: string): Promise<Client> {
  const input = new PassThrough();
  const output = new PassThrough();
  const serving = serveNotesMcp({ socketPath, stdin: input, stdout: output });
  serving.catch(() => undefined);
  const client = new Client({ name: "classify-test", version: "0.0.0" });
  clients.push(client);
  await client.connect(new LineTransport(input, output));
  return client;
}

class LineTransport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: unknown) => void;
  readonly #input: PassThrough;
  readonly #output: PassThrough;
  #buffer = "";

  constructor(input: PassThrough, output: PassThrough) {
    this.#input = input;
    this.#output = output;
  }

  start(): Promise<void> {
    this.#output.setEncoding("utf8");
    this.#output.on("data", (chunk: string) => {
      this.#buffer += chunk;
      let newline = this.#buffer.indexOf("\n");
      while (newline >= 0) {
        const line = this.#buffer.slice(0, newline).replace(/\r$/, "");
        this.#buffer = this.#buffer.slice(newline + 1);
        if (line.trim().length > 0) {
          try {
            this.onmessage?.(JSON.parse(line) as unknown);
          } catch (error) {
            this.onerror?.(error instanceof Error ? error : new Error("bad line"));
          }
        }
        newline = this.#buffer.indexOf("\n");
      }
    });
    this.#output.on("close", () => {
      this.onclose?.();
    });
    return Promise.resolve();
  }

  async send(message: unknown): Promise<void> {
    const ready = this.#input.write(`${JSON.stringify(message)}\n`);
    if (ready) return;
    await new Promise((resolve) => {
      this.#input.once("drain", resolve);
    });
  }

  close(): Promise<void> {
    this.#input.end();
    return Promise.resolve();
  }
}
