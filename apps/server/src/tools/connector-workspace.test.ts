import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  addConnection,
  addConnector,
  testConnection,
  type McpClient,
  type McpToolList,
} from "../connectors/connectors.js";
import { RESULT_PREVIEW_CHARS } from "../connectors/workspace-files.js";
import { migrate, openDatabase } from "../db/database.js";
import type { SecretStore } from "../secrets/store.js";
import { runConnectorTool } from "./connector.js";

const NOW = "2026-01-02T03:04:05.000Z";
const DOWNLOAD_SCHEMA = {
  type: "object",
  properties: { fileId: { type: "string" }, exportMimeType: { type: "string" } },
  required: ["fileId"],
  additionalProperties: false,
};
const DOC_SCHEMA = {
  type: "object",
  properties: { documentId: { type: "string" } },
  required: ["documentId"],
  additionalProperties: false,
};
const FILE_SCHEMA = {
  type: "object",
  properties: { fileId: { type: "string" } },
  required: ["fileId"],
  additionalProperties: false,
};
const READ_SCHEMA = {
  type: "object",
  properties: { q: { type: "string" } },
  required: ["q"],
  additionalProperties: false,
};

const dirs: string[] = [];
const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface CallResult {
  readonly ok: true;
  readonly result: unknown;
}

function tool(name: string, schema: unknown): McpToolList {
  return { name, title: name, description: "Synthetic tool", inputSchema: schema };
}

function client(tools: readonly McpToolList[], result: (input: { readonly name: string; readonly arguments: Record<string, unknown> }) => unknown): McpClient {
  return {
    listTools() {
      return Promise.resolve({ ok: true, tools });
    },
    callTool(input): Promise<CallResult> {
      return Promise.resolve({ ok: true, result: result(input) });
    },
  };
}

async function setup(
  id: string,
  url: string,
  tools: readonly McpToolList[],
  result: (input: { readonly name: string; readonly arguments: Record<string, unknown> }) => unknown,
): Promise<{ readonly db: DatabaseSync; readonly secrets: SecretStore; readonly mcp: McpClient }> {
  const dir = mkdtempSync(join(tmpdir(), "classify-connector-workspace-"));
  dirs.push(dir);
  const db = openDatabase(join(dir, "maru.db"));
  databases.push(db);
  migrate(db);
  const secrets = memorySecrets();
  const mcp = client(tools, result);
  addConnector(
    db,
    { id, title: "Synthetic", auth: "none", target: { transport: "http", url } },
    NOW,
  );
  const connectionId = `${id}-work`;
  await addConnection(db, secrets, { id: connectionId, connector: id, label: "work" }, NOW);
  expect(await testConnection(db, secrets, mcp, connectionId, NOW)).toMatchObject({ outcome: "ok" });
  return { db, secrets, mcp };
}

function botFolder(): string {
  const home = mkdtempSync(join(tmpdir(), "classify-bot-"));
  dirs.push(home);
  return join(home, "bot-1");
}

function storedResult(text: string): Record<string, unknown> {
  const marker = /<<classify-data:[0-9a-f]+>>/.exec(text)?.[0];
  if (marker === undefined) throw new Error("no marker");
  const start = text.indexOf(marker) + marker.length;
  const end = text.lastIndexOf(marker);
  const parsed: unknown = JSON.parse(text.slice(start, end));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
  return parsed as Record<string, unknown>;
}

function compactOf(stored: Record<string, unknown>): Record<string, unknown> {
  const result = stored["result"] as { readonly content?: readonly { readonly text?: unknown }[] } | undefined;
  const text = result?.content?.[0]?.text;
  if (typeof text !== "string") throw new Error("no text block");
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
  return parsed as Record<string, unknown>;
}

function memorySecrets(): SecretStore {
  const map = new Map<string, string>();
  return {
    filePath: "memory",
    source: () => "unlock",
    locked: () => false,
    reason: () => "",
    put: (id, value) => {
      map.set(id, value);
      return Promise.resolve();
    },
    get: (id) => Promise.resolve(map.get(id) ?? null),
    delete: (id) => {
      map.delete(id);
      return Promise.resolve();
    },
    ids: () => Promise.resolve([...map.keys()]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

describe("Workspace large results through connector_call", () => {
  it("saves a download_file_content export in the bot folder without keeping base64", async () => {
    const bytes = Buffer.from("%PDF-1.4 synthetic integration export");
    const data = bytes.toString("base64");
    const env = await setup(
      "drive-mcp",
      "https://drivemcp.googleapis.com/mcp/v1self",
      [tool("download_file_content", DOWNLOAD_SCHEMA)],
      (input) => ({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              fileId: input.arguments["fileId"],
              name: input.arguments["fileId"] === "f-1" ? "Report" : "Doc",
              mimeType: "application/vnd.google-apps.document",
              base64Content: data,
            }),
          },
        ],
      }),
    );
    const folder = botFolder();
    const outcome = await runConnectorTool(
      { db: env.db, secrets: env.secrets, mcp: env.mcp },
      "connector_call",
      {
        connection: "drive-mcp/work",
        tool: "download_file_content",
        arguments: { fileId: "f-1", exportMimeType: "application/pdf" },
      },
      folder,
    );
    expect(outcome.status).toBe("done");
    const compact = compactOf(storedResult(outcome.text));
    expect(compact).toMatchObject({
      fileId: "f-1",
      name: "Report.pdf",
      mimeType: "application/pdf",
      size: bytes.length,
      file: "attachments/drive-mcp/work/f-1/Report.pdf",
    });
    expect(String(compact["path"])).toBe(join(folder, "attachments", "drive-mcp", "work", "f-1", "Report.pdf"));
    expect(readFileSync(String(compact["path"])).equals(bytes)).toBe(true);
    expect(outcome.text).not.toContain(data.slice(0, 32));
    expect(outcome.text).not.toContain("base64Content");

    const missing = await runConnectorTool(
      { db: env.db, secrets: env.secrets, mcp: env.mcp },
      "connector_call",
      {
        connection: "drive-mcp/work",
        tool: "download_file_content",
        arguments: { fileId: "f-2", exportMimeType: "application/pdf" },
      },
      undefined,
    );
    expect(missing.status).toBe("done");
    const error = compactOf(storedResult(missing.text));
    expect(error["error"]).toMatch(/no bot folder/);
    expect(error["file"]).toBeUndefined();
    expect(missing.text).not.toContain(data.slice(0, 32));
    expect(existsSync(join(folder, "attachments", "drive-mcp", "work", "f-2"))).toBe(false);
  });

  it("spills an oversized read_doc JSON to a parseable file in the bot folder", async () => {
    const doc = {
      documentId: "doc-1",
      body: { content: [{ paragraph: { elements: [{ textRun: { content: "a".repeat(120_000) } }] } }] },
    };
    const full = JSON.stringify(doc);
    const env = await setup(
      "docs-mcp",
      "https://docsmcp.googleapis.com/mcp/v1self",
      [tool("read_doc", DOC_SCHEMA)],
      () => ({ content: [{ type: "text", text: full }] }),
    );
    const folder = botFolder();
    const outcome = await runConnectorTool(
      { db: env.db, secrets: env.secrets, mcp: env.mcp },
      "connector_call",
      { connection: "docs-mcp/work", tool: "read_doc", arguments: { documentId: "doc-1" } },
      folder,
    );
    expect(outcome.status).toBe("done");
    expect(outcome.text.length).toBeLessThanOrEqual(40_000);
    expect(outcome.text).not.toContain("[truncated]");
    const stored = storedResult(outcome.text);
    const spilled = stored["result"] as Record<string, unknown>;
    expect(spilled["file"]).toMatch(/^attachments\/docs-mcp\/work\/results\/read_doc-[0-9a-f]+\.json$/);
    expect(spilled["path"]).toBe(join(folder, String(spilled["file"])));
    expect(spilled["size"]).toBe(Buffer.byteLength(full));
    expect(spilled["characters"]).toBe(full.length);
    expect(spilled["preview"]).toBe(full.slice(0, RESULT_PREVIEW_CHARS));
    expect(String(spilled["note"])).toMatch(/rest of the result is in this file/i);
    expect(readFileSync(String(spilled["path"]), "utf8")).toBe(full);
    expect(JSON.parse(readFileSync(String(spilled["path"]), "utf8"))).toEqual(doc);
  });

  it("spills oversized plain text to a .txt file", async () => {
    const text = "synthetic line\n".repeat(4_000);
    const env = await setup(
      "drive-mcp",
      "https://drivemcp.googleapis.com/mcp/v1self",
      [tool("read_file_content", FILE_SCHEMA)],
      () => ({ content: [{ type: "text", text }] }),
    );
    const folder = botFolder();
    const outcome = await runConnectorTool(
      { db: env.db, secrets: env.secrets, mcp: env.mcp },
      "connector_call",
      { connection: "drive-mcp/work", tool: "read_file_content", arguments: { fileId: "f-1" } },
      folder,
    );
    expect(outcome.status).toBe("done");
    const spilled = storedResult(outcome.text)["result"] as Record<string, unknown>;
    expect(spilled["file"]).toMatch(/^attachments\/drive-mcp\/work\/results\/read_file_content-[0-9a-f]+\.txt$/);
    expect(readFileSync(String(spilled["path"]), "utf8")).toBe(text);
    expect(spilled["characters"]).toBe(text.length);
    expect(outcome.text.length).toBeLessThanOrEqual(40_000);
    expect(outcome.text).not.toContain("[truncated]");
  });

  it("keeps truncation for a connector that is not on a Workspace host", async () => {
    const env = await setup(
      "other",
      "https://mcp.example.com/mcp",
      [tool("read", READ_SCHEMA)],
      () => ({ content: [{ type: "text", text: "x".repeat(50_000) }] }),
    );
    const folder = botFolder();
    const outcome = await runConnectorTool(
      { db: env.db, secrets: env.secrets, mcp: env.mcp },
      "connector_call",
      { connection: "other/work", tool: "read", arguments: { q: "ok" } },
      folder,
    );
    expect(outcome.status).toBe("done");
    expect(outcome.text.length).toBeLessThanOrEqual(40_000);
    expect(outcome.text).toContain("\n[truncated]");
    expect(existsSync(join(folder, "attachments"))).toBe(false);
  });
});
