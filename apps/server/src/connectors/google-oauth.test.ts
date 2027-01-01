import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { googleScopes } from "@chaeyn/classify-sign-in";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { shippedCatalogRoot } from "../plugins/catalog.js";
import { installPlugin } from "../plugins/install.js";
import type { FetchLike } from "../providers/types.js";
import type { SecretStore } from "../secrets/store.js";
import { addConnection, listConnectors, readConnection, type McpClient, type McpToolList } from "./connectors.js";
import { encodeOAuthSeal } from "./oauth.js";

const NOW = "2026-01-02T03:04:05.000Z";
const NOW_MS = Date.parse(NOW);
const GOOGLE_ISSUER = "https://accounts.google.com";
const CLIENT = { clientId: "synthetic.apps.googleusercontent.com", clientSecret: "synthetic-secret" };
const OWN_CLIENT = { clientId: "own.apps.googleusercontent.com", clientSecret: "own-secret" };
const ACCESS = "synthetic-access-token";
const REFRESH = "synthetic-refresh-token";

const PRODUCTS = [
  { plugin: "gmail", connector: "gmail-mcp", product: "gmail", url: "https://gmailmcp.googleapis.com/mcp/v1self" },
  { plugin: "google-calendar", connector: "calendar-mcp", product: "calendar", url: "https://calendarmcp.googleapis.com/mcp/v1self" },
  { plugin: "google-drive", connector: "drive-mcp", product: "drive", url: "https://drivemcp.googleapis.com/mcp/v1" },
  { plugin: "google-docs", connector: "docs-mcp", product: "docs", url: "https://docsmcp.googleapis.com/mcp/v1self" },
  { plugin: "google-sheets", connector: "sheets-mcp", product: "sheets", url: "https://sheetsmcp.googleapis.com/mcp/v1self" },
  { plugin: "google-slides", connector: "slides-mcp", product: "slides", url: "https://slidesmcp.googleapis.com/mcp/v1self" },
] as const;

const tool: McpToolList = {
  name: "read_item",
  title: "Read item",
  description: "Read one item.",
  inputSchema: { type: "object" },
};

const databases: DatabaseSync[] = [];
const directories: string[] = [];

beforeEach(() => {
  vi.stubEnv("CLASSIFY_GOOGLE_MCP", "1");
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const db of databases.splice(0)) db.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempDirs();
});

describe("Google Workspace MCP connections", () => {
  it("connects all six official connectors with synthetic OAuth and preserves legacy connections", async () => {
    const root = shippedCatalogRoot();
    if (root === null) throw new Error("shipped catalog missing");
    const db = open();
    const data = tempDir();
    for (const item of PRODUCTS) {
      installPlugin(db, data, { key: `k-${item.plugin}`, catalog: item.plugin }, NOW, "local");
    }
    const secrets = memorySecrets();
    const legacySeal = encodeOAuthSeal({
      issuer: "https://google.maru.chaeyn.com",
      tokenEndpoint: "https://google.maru.chaeyn.com/token",
      clientId: "https://google.maru.chaeyn.com/oauth/client-metadata.json",
      accessToken: "legacy-access",
      refreshToken: "legacy-refresh",
      expiresAt: new Date(NOW_MS + 3_600_000).toISOString(),
      scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
      resource: "https://gateway.invalid/mcp/gmail",
    });
    db.prepare(
      `INSERT INTO connections (
        id, connector_id, label, state, detail, issuer, client_id, granted_scopes, settings, notes,
        tools, tools_fetched_at, last_error, created_at, account
      ) VALUES ('gmail-legacy', 'gmail', 'legacy', 'connected', NULL, 'https://google.maru.chaeyn.com',
                'https://google.maru.chaeyn.com/oauth/client-metadata.json', '[]', '[]', 'keep', '[]', NULL, NULL, ?, NULL)`,
    ).run(NOW);
    await secrets.put("connection/gmail-legacy", legacySeal);

    const discovery = googleDiscovery();
    const listed: string[] = [];
    const mcp: McpClient = {
      listTools(input) {
        if (input.target.transport === "http") listed.push(input.target.url);
        return Promise.resolve({ ok: true, tools: [tool] });
      },
    };
    for (const [index, item] of PRODUCTS.entries()) {
      const client = index % 2 === 0 ? CLIENT : OWN_CLIENT;
      const oauth = {
        issuer: GOOGLE_ISSUER,
        tokenEndpoint: "https://oauth2.googleapis.com/token",
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        accessToken: `${ACCESS}-${item.product}`,
        refreshToken: `${REFRESH}-${item.product}`,
        expiresAt: new Date(NOW_MS + 3_600_000).toISOString(),
        scopes: [...googleScopes(item.product)],
        resource: item.url,
        account: "test@example.com",
      };
      const added = await addConnection(
        db,
        secrets,
        { id: `${item.connector}-primary`, connector: item.connector, label: "primary", oauth },
        NOW,
        { fetch: discovery.fetch, mcp },
      );
      expect(added, item.connector).toMatchObject({
        connector: item.connector,
        label: "primary",
        state: "connected",
        issuer: GOOGLE_ISSUER,
        clientId: client.clientId,
        account: "test@example.com",
      });
      expect(added.scopes, item.connector).toEqual(googleScopes(item.product));
      expect(added.tools.map((entry) => entry.name), item.connector).toEqual(["read_item"]);
      const seal = await secrets.get(`connection/${item.connector}-primary`);
      expect(seal, item.connector).toContain(client.clientSecret);
      expect(seal, item.connector).toContain(`${ACCESS}-${item.product}`);
      expect(seal, item.connector).toContain(`${REFRESH}-${item.product}`);
    }
    expect(listed).toEqual(PRODUCTS.map((item) => item.url));
    expect(discovery.requested).toEqual(expect.arrayContaining(PRODUCTS.map((item) => item.url)));
    const visible = JSON.stringify(listConnectors(db));
    for (const secret of [CLIENT.clientSecret, OWN_CLIENT.clientSecret, ACCESS, REFRESH]) {
      expect(visible).not.toContain(secret);
    }
    expect(readConnection(db, "gmail-legacy")).toMatchObject({
      connector: "gmail",
      label: "legacy",
      state: "connected",
      notes: "keep",
    });
    expect(await secrets.get("connection/gmail-legacy")).toBe(legacySeal);
    expect(listConnectors(db).connectors.find((connector) => connector.id === "gmail")?.connections.map((entry) => entry.id)).toEqual([
      "gmail-legacy",
    ]);
    expect(listConnectors(db).connectors.find((connector) => connector.id === "gmail-mcp")?.connections.map((entry) => entry.id)).toEqual([
      "gmail-mcp-primary",
    ]);
  });
});

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  return db;
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-google-oauth-"));
  directories.push(dir);
  return dir;
}

function googleDiscovery(): { readonly fetch: FetchLike; readonly requested: string[] } {
  const requested: string[] = [];
  const fetchImpl: FetchLike = (input) => {
    const url = requestUrl(input);
    if (url.hostname.endsWith(".googleapis.com") && url.pathname.includes("oauth-protected-resource")) {
      const resource = PROTECTED_RESOURCES.get(url.hostname);
      if (resource === undefined) return Promise.resolve(json({ error: "not_found" }, 404));
      requested.push(resource);
      return Promise.resolve(
        json({
          resource,
          authorization_servers: [GOOGLE_ISSUER],
          bearer_methods_supported: ["header"],
        }),
      );
    }
    if (url.hostname === "accounts.google.com" && (url.pathname.includes("oauth-authorization-server") || url.pathname.includes("openid-configuration"))) {
      return Promise.resolve(
        json({
          issuer: GOOGLE_ISSUER,
          authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
          token_endpoint: "https://oauth2.googleapis.com/token",
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["plain", "S256"],
          token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
          authorization_response_iss_parameter_supported: true,
        }),
      );
    }
    return Promise.resolve(json({ error: "not_found" }, 404));
  };
  return { fetch: fetchImpl, requested };
}

const PROTECTED_RESOURCES: ReadonlyMap<string, string> = new Map(
  PRODUCTS.map((item) => [new URL(item.url).hostname, item.url]),
);

function requestUrl(input: Parameters<FetchLike>[0]): URL {
  if (typeof input === "string") return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function memorySecrets(): SecretStore & { put(id: string, value: string): Promise<void>; get(id: string): Promise<string | null> } {
  const values = new Map<string, string>();
  return {
    filePath: "memory",
    source: () => "unlock" as const,
    locked: () => false,
    reason: () => "",
    put: (id, value) => {
      values.set(id, value);
      return Promise.resolve();
    },
    get: (id) => Promise.resolve(values.get(id) ?? null),
    delete: (id) => {
      values.delete(id);
      return Promise.resolve();
    },
    ids: () => Promise.resolve([...values.keys()]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}
