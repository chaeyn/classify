import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { OAUTH_SCOPES_MAX, parseParams, parseResult } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { eventsAfter, migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { MethodError } from "../protocol/errors.js";
import type { FetchLike } from "../providers/types.js";
import type { SecretStore } from "../secrets/store.js";
import {
  addConnection,
  addConnector,
  callConnection,
  listConnectors,
  readConnection,
  removeConnection,
  testConnection,
  type McpClient,
  type McpToolList,
} from "./connectors.js";
import { unionScopes } from "./oauth.js";

const ORIGIN = "http://127.0.0.1:9";
const RESOURCE = `${ORIGIN}/mcp`;
const ACCESS = "access-canary-0123456789";
const REFRESH = "refresh-canary-0123456789";
const SECRET = "secret-canary-0123456789";
const NOW = "2026-11-19T00:00:00.000Z";
const NOW_MS = Date.parse(NOW);

const tool: McpToolList = {
  name: "search",
  title: "Search",
  description: "find pages",
  inputSchema: { type: "object" },
};

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  removeTempDirs();
});

describe("oauth connections", () => {
  it("seals a credential and keeps the refresh token and client secret out of the list", async () => {
    const db = open();
    const secrets = memorySecrets();
    const issuer = scriptedIssuer();
    addCloud(db);
    const added = await addConnection(db, secrets, oauthParams("cloud-1", far()), NOW, {
      fetch: issuer.fetch,
      mcp: listing("ok"),
    });
    expect(added.state).toBe("connected");
    expect(added.issuer).toBe(ORIGIN);
    expect(added.clientId).toBe("client-1");
    expect(added.scopes).toEqual(["files.read"]);
    expect(added.tools).toHaveLength(1);
    const seal = await secrets.get("connection/cloud-1");
    expect(seal).toContain(REFRESH);
    expect(seal).toContain(SECRET);
    expect(seal).toContain(ACCESS);
    const visible = JSON.stringify({ added, listed: listConnectors(db), events: eventsAfter(db, 0) });
    expect(visible).not.toContain(REFRESH);
    expect(visible).not.toContain(SECRET);
    expect(visible).not.toContain(ACCESS);
    expect(issuer.posts).toBe(0);
    await removeConnection(db, secrets, "cloud-1", NOW);
    expect(await secrets.get("connection/cloud-1")).toBeNull();
    expect(readConnection(db, "cloud-1")).toBeNull();
  });

  it("stores the icon a custom OAuth connector's server declares after sign-in", async () => {
    const db = open();
    const secrets = memorySecrets();
    const issuer = scriptedIssuer();
    addCloud(db);
    const icon = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
    const declaring: McpClient = {
      listTools: () => Promise.resolve({ ok: true, tools: [tool], icons: [{ src: icon }] }),
    };

    await addConnection(db, secrets, oauthParams("cloud-1", far()), NOW, { fetch: issuer.fetch, mcp: declaring });

    expect(listConnectors(db).connectors.find((connector) => connector.id === "cloud")?.icon).toBe(icon);
  });

  it("refuses a wrong issuer and a bad resource without writing a seal", async () => {
    const db = open();
    const secrets = memorySecrets();
    const issuer = scriptedIssuer();
    addCloud(db);
    const wrong = oauthParams("cloud-1", far());
    wrong.oauth.issuer = "https://auth.example.test";
    const refused = await refusal(
      addConnection(db, secrets, wrong, NOW, { fetch: issuer.fetch, mcp: listing("ok") }),
    );
    expect(refused.code).toBe("invalid_params");
    expect(refused.message).toBe("the authorization server does not match this connector");
    expect(readConnection(db, "cloud-1")).toBeNull();
    expect(await secrets.get("connection/cloud-1")).toBeNull();
    expect(issuer.posts).toBe(0);

    let fetched = false;
    const quiet: FetchLike = () => {
      fetched = true;
      return Promise.reject(new Error("fetch was not used"));
    };
    const resource = oauthParams("cloud-2", far());
    resource.oauth.resource = "https://example.com/other";
    const mismatched = await refusal(
      addConnection(db, secrets, resource, NOW, { fetch: quiet, mcp: listing("ok") }),
    );
    expect(mismatched.message).toBe("the resource does not match this connector");
    expect(fetched).toBe(false);
    expect(await secrets.get("connection/cloud-2")).toBeNull();

    const endpoint = oauthParams("cloud-3", far());
    endpoint.oauth.tokenEndpoint = `${ORIGIN}/other`;
    const token = await refusal(
      addConnection(db, secrets, endpoint, NOW, { fetch: issuer.fetch, mcp: listing("ok") }),
    );
    expect(token.message).toBe("the token endpoint does not match this connector");
    expect(await secrets.get("connection/cloud-3")).toBeNull();

    const offline: FetchLike = () => Promise.reject(new TypeError("offline"));
    const discovered = await refusal(
      addConnection(db, secrets, oauthParams("cloud-4", far()), NOW, { fetch: offline, mcp: listing("ok") }),
    );
    expect(discovered.message).toBe("the authorization server could not be discovered");
    expect(readConnection(db, "cloud-4")).toBeNull();
    expect(await secrets.get("connection/cloud-4")).toBeNull();
  });

  it("writes one rotated refresh token when two refreshes overlap", async () => {
    const db = open();
    const secrets = memorySecrets();
    const issuer = scriptedIssuer();
    issuer.delayMs = 50;
    addCloud(db);
    const mcp = listing("ok");
    await addConnection(db, secrets, oauthParams("cloud-1", far()), NOW, { fetch: issuer.fetch, mcp });
    await expireSoon(secrets, "cloud-1");
    issuer.posts = 0;
    const puts = secrets.puts;
    const [first, second] = await Promise.all([
      testConnection(db, secrets, mcp, "cloud-1", NOW, issuer.fetch),
      testConnection(db, secrets, mcp, "cloud-1", NOW, issuer.fetch),
    ]);
    expect(first).toEqual({ outcome: "ok", tools: 1 });
    expect(second).toEqual({ outcome: "ok", tools: 1 });
    expect(issuer.posts).toBe(1);
    expect(secrets.puts - puts).toBe(1);
    const seal = await secrets.get("connection/cloud-1");
    expect(seal).toContain("refresh-2");
    expect(seal).not.toContain(REFRESH);
    expect(readConnection(db, "cloud-1")?.state).toBe("connected");
  });

  it("ends invalid_grant in needs_auth and does not refresh again", async () => {
    const db = open();
    const secrets = memorySecrets();
    const issuer = scriptedIssuer();
    issuer.mode = "invalid_grant";
    addCloud(db);
    const mcp = listing("ok");
    await addConnection(db, secrets, oauthParams("cloud-1", far()), NOW, { fetch: issuer.fetch, mcp });
    await expireSoon(secrets, "cloud-1");
    issuer.posts = 0;
    const failed = await testConnection(db, secrets, mcp, "cloud-1", NOW, issuer.fetch);
    expect(failed.outcome).toBe("failed");
    expect(readConnection(db, "cloud-1")?.state).toBe("needs_auth");
    expect(issuer.posts).toBe(1);
    expect(await secrets.get("connection/cloud-1")).toContain(REFRESH);
    const again = await testConnection(db, secrets, mcp, "cloud-1", NOW, issuer.fetch);
    expect(again.outcome).toBe("failed");
    await callConnection(db, secrets, mcp, "cloud-1", "search", {}, NOW, issuer.fetch);
    expect(issuer.posts).toBe(1);
    expect(await secrets.get("connection/cloud-1")).toContain(REFRESH);
  });

  it("remembers the scope union when the server returns insufficient_scope", async () => {
    const db = open();
    const secrets = memorySecrets();
    const issuer = scriptedIssuer();
    addCloud(db);
    const added = await addConnection(db, secrets, oauthParams("cloud-1", far()), NOW, {
      fetch: issuer.fetch,
      mcp: listing("permission"),
    });
    expect(added.state).toBe("needs_permission");
    expect(added.detail).toBe("need files");
    expect(added.scopes).toEqual(["files.read", "files.write"]);
    expect(issuer.posts).toBe(0);
    expect(await secrets.get("connection/cloud-1")).toContain(REFRESH);
  });

  it("saves a connection whose server granted 405 scopes and lists its tools", async () => {
    const db = open();
    const secrets = memorySecrets();
    const issuer = scriptedIssuer();
    addCloud(db);
    const scopes = Array.from({ length: 405 }, (_, index) => `account.${String(index)}:read`);
    const params = parseParams("connection.add", withScopes(oauthParams("cloud-1", far()), scopes));
    if (!params.ok) throw new Error(JSON.stringify(params.issues));
    const added = await addConnection(db, secrets, params.value, NOW, { fetch: issuer.fetch, mcp: listing("ok") });
    expect(parseResult("connection.add", added, "closed").ok).toBe(true);
    expect(added.state).toBe("connected");
    expect(added.scopes).toEqual(scopes);
    expect(added.detail).toBeNull();
    expect(added.tools.map((item) => item.name)).toEqual(["search"]);
  });

  it("says so in the detail when the scope list is full", async () => {
    const db = open();
    const secrets = memorySecrets();
    const issuer = scriptedIssuer();
    addCloud(db);
    const scopes = Array.from({ length: OAUTH_SCOPES_MAX }, (_, index) => `scope.${String(index)}`);
    const params = parseParams("connection.add", withScopes(oauthParams("cloud-1", far()), scopes));
    if (!params.ok) throw new Error(JSON.stringify(params.issues));
    const added = await addConnection(db, secrets, params.value, NOW, { fetch: issuer.fetch, mcp: listing("ok") });
    expect(added.state).toBe("connected");
    expect(added.scopes).toHaveLength(OAUTH_SCOPES_MAX);
    expect(added.detail).toBe(
      "Kept the first 1024 scopes the server granted; any beyond them are not remembered for the next sign-in.",
    );
    const over = withScopes(oauthParams("cloud-2", far()), [...scopes, "one.more"]);
    expect(parseParams("connection.add", over).ok).toBe(false);
  });

  it("keeps a scope union past 64 and stops at the limit", () => {
    const current = Array.from({ length: 100 }, (_, index) => `scope.${String(index)}`);
    expect(unionScopes(current, "extra")).toEqual([...current, "extra"]);
    const full = Array.from({ length: OAUTH_SCOPES_MAX }, (_, index) => `scope.${String(index)}`);
    expect(unionScopes(full, `extra ${"x".repeat(257)}`)).toEqual(full);
  });

  it("computes the scope union without loading the CJS MCP client", () => {
    const require = createRequire(import.meta.url);
    const loaded = (): string[] =>
      Object.keys(require.cache).filter((key) => key.split("/").includes("@modelcontextprotocol"));
    expect(loaded()).toEqual([]);
    expect(unionScopes(["files.read"], "files.write files.read")).toEqual(["files.read", "files.write"]);
    expect(loaded()).toEqual([]);
  });

  it("keeps the previous refresh token when refresh cannot reach the network", async () => {
    const db = open();
    const secrets = memorySecrets();
    const issuer = scriptedIssuer();
    issuer.mode = "network";
    addCloud(db);
    const mcp = listing("ok");
    await addConnection(db, secrets, oauthParams("cloud-1", far()), NOW, { fetch: issuer.fetch, mcp });
    await expireSoon(secrets, "cloud-1");
    issuer.posts = 0;
    const tested = await testConnection(db, secrets, mcp, "cloud-1", NOW, issuer.fetch);
    expect(tested).toEqual({ outcome: "ok", tools: 1 });
    expect(issuer.posts).toBe(1);
    expect(readConnection(db, "cloud-1")?.state).toBe("connected");
    expect(await secrets.get("connection/cloud-1")).toContain(REFRESH);
    expect(await secrets.get("connection/cloud-1")).not.toContain("refresh-2");
  });

  it("refreshes once after a 401 and then needs sign-in", async () => {
    const db = open();
    const secrets = memorySecrets();
    const issuer = scriptedIssuer();
    addCloud(db);
    let lists = 0;
    const mcp: McpClient = {
      listTools() {
        lists += 1;
        return Promise.resolve({ ok: false, error: "unauthorized", kind: "auth" });
      },
    };
    const added = await addConnection(db, secrets, oauthParams("cloud-1", far()), NOW, { fetch: issuer.fetch, mcp });
    expect(added.state).toBe("needs_auth");
    expect(lists).toBe(2);
    expect(issuer.posts).toBe(1);
    lists = 0;
    const again = await testConnection(db, secrets, mcp, "cloud-1", NOW, issuer.fetch);
    expect(again.outcome).toBe("failed");
    expect(lists).toBe(0);
    expect(issuer.posts).toBe(1);
  });

  it("replaces the seal on a second sign-in and refuses the other shapes", async () => {
    const db = open();
    const secrets = memorySecrets();
    const issuer = scriptedIssuer();
    addCloud(db);
    const mcp = listing("ok");
    await addConnection(db, secrets, oauthParams("cloud-1", far()), NOW, { fetch: issuer.fetch, mcp });
    const next = oauthParams("cloud-1", far(), "refresh-next");
    const replaced = await addConnection(db, secrets, next, NOW, { fetch: issuer.fetch, mcp });
    expect(replaced.state).toBe("connected");
    expect(await secrets.get("connection/cloud-1")).toContain("refresh-next");
    expect(await secrets.get("connection/cloud-1")).not.toContain(REFRESH);

    const both = await refusal(
      addConnection(
        db,
        secrets,
        { ...oauthParams("cloud-2", far()), fields: [{ field: "token", value: "x" }] },
        NOW,
        { fetch: issuer.fetch, mcp },
      ),
    );
    expect(both.message).toBe("a connection takes fields or an oauth credential");
    expect(readConnection(db, "cloud-2")).toBeNull();

    addConnector(db, {
      id: "notes",
      title: "Notes",
      auth: "key",
      target: { transport: "http", url: RESOURCE },
      keyFields: [{ id: "token", label: "Token", where: "header", name: "Authorization", secret: true }],
    }, NOW);
    const keyed = await refusal(
      addConnection(db, secrets, { ...oauthParams("notes-1", far()), connector: "notes", label: "work" }, NOW, {
        fetch: issuer.fetch,
        mcp,
      }),
    );
    expect(keyed.message).toBe("this connector does not take an oauth credential");
    expect(await secrets.get("connection/notes-1")).toBeNull();

    addConnector(db, {
      id: "desk",
      title: "Desk",
      auth: "oauth",
      target: { transport: "stdio", command: "notes", args: [], cwd: null },
    }, NOW);
    let fetched = false;
    const quiet: FetchLike = () => {
      fetched = true;
      return Promise.reject(new Error("fetch was not used"));
    };
    const local = await refusal(
      addConnection(db, secrets, { ...oauthParams("desk-1", far()), connector: "desk" }, NOW, { fetch: quiet, mcp }),
    );
    expect(local.message).toBe("an oauth connector needs a remote url");
    expect(fetched).toBe(false);
    expect(await secrets.get("connection/desk-1")).toBeNull();
  });

  it("signs a placeholder gateway connector in to the connection's own gateway and calls it there", async () => {
    const db = open();
    const secrets = memorySecrets();
    addConnector(
      db,
      { id: "gmail", title: "Gmail", auth: "oauth", target: { transport: "http", url: "https://gateway.invalid/mcp/gmail" } },
      NOW,
    );
    const issuer = scriptedIssuer(`${ORIGIN}/mcp/gmail`);
    const targets: string[] = [];
    const mcp: McpClient = {
      listTools(input) {
        if (input.target.transport === "http") targets.push(input.target.url);
        return Promise.resolve({ ok: true, tools: [tool] });
      },
      callTool(input) {
        if (input.target.transport === "http") targets.push(input.target.url);
        return Promise.resolve({ ok: true, result: { content: [] } });
      },
    };
    const added = await addConnection(db, secrets, gmailParams("gmail-home", "home", ACCESS, REFRESH), NOW, {
      fetch: issuer.fetch,
      mcp,
    });
    expect(added).toMatchObject({ state: "connected", issuer: ORIGIN });
    expect(await callConnection(db, secrets, mcp, "gmail-home", "gmail_search_messages", {}, NOW, issuer.fetch)).toMatchObject({
      ok: true,
    });
    expect(targets).toEqual([`${ORIGIN}/mcp/gmail`, `${ORIGIN}/mcp/gmail`]);

    const drive = gmailParams("gmail-drive", "drive", ACCESS, REFRESH);
    drive.oauth.resource = `${ORIGIN}/mcp/drive`;
    expect((await refusal(addConnection(db, secrets, drive, NOW, { fetch: issuer.fetch, mcp }))).message).toContain(
      "the resource does not match",
    );
    const foreign = gmailParams("gmail-foreign", "foreign", ACCESS, REFRESH);
    foreign.oauth.resource = "https://other.example.com/mcp/gmail";
    expect((await refusal(addConnection(db, secrets, foreign, NOW, { fetch: issuer.fetch, mcp }))).message).toContain(
      "the resource does not match",
    );
    const placeholder = gmailParams("gmail-none", "none", ACCESS, REFRESH);
    placeholder.oauth.issuer = "https://gateway.invalid";
    placeholder.oauth.resource = "https://gateway.invalid/mcp/gmail";
    expect((await refusal(addConnection(db, secrets, placeholder, NOW, { fetch: issuer.fetch, mcp }))).message).toContain(
      "the resource does not match",
    );
  });

  it("keeps two Gmail accounts on separate seals and leaves the other when one is removed", async () => {
    const db = open();
    const secrets = memorySecrets();
    const resource = `${ORIGIN}/mcp/gmail`;
    const issuer = scriptedIssuer(resource);
    addConnector(db, { id: "gmail", title: "Gmail", auth: "oauth", target: { transport: "http", url: resource } }, NOW);
    const seen: string[] = [];
    const mcp: McpClient = {
      listTools(input) {
        seen.push(input.headers.Authorization ?? "");
        return Promise.resolve({ ok: true, tools: [tool] });
      },
    };
    const home = gmailParams("gmail-primary", "primary", "home-access-token", "home-refresh-token", "home@example.com");
    const school = gmailParams("gmail-school", "school", "school-access-token", "school-refresh-token", "school@example.com");
    const addedHome = await addConnection(db, secrets, home, NOW, { fetch: issuer.fetch, mcp });
    const addedSchool = await addConnection(db, secrets, school, NOW, { fetch: issuer.fetch, mcp });
    expect(addedHome.state).toBe("connected");
    expect(addedSchool.state).toBe("connected");
    expect(addedHome.tools.map((item) => item.name)).toEqual(["search"]);
    expect(addedSchool.tools.map((item) => item.name)).toEqual(["search"]);
    expect(addedHome.account).toBe("home@example.com");
    expect(addedSchool.account).toBe("school@example.com");
    expect(seen).toEqual(["Bearer home-access-token", "Bearer school-access-token"]);
    const homeSeal = await secrets.get("connection/gmail-primary");
    const schoolSeal = await secrets.get("connection/gmail-school");
    expect(homeSeal).toContain("home-access-token");
    expect(homeSeal).toContain("home-refresh-token");
    expect(schoolSeal).toContain("school-access-token");
    expect(schoolSeal).toContain("school-refresh-token");
    expect(homeSeal).not.toContain("school-access-token");
    expect(schoolSeal).not.toContain("home-access-token");
    expect(homeSeal).not.toContain("home@example.com");
    expect(schoolSeal).not.toContain("school@example.com");
    const listed = listConnectors(db);
    const gmail = listed.connectors.find((connector) => connector.id === "gmail");
    expect(gmail?.defaultConnection).toBe("gmail-primary");
    const visible = JSON.stringify(listed);
    expect(visible).toContain("home@example.com");
    expect(visible).toContain("school@example.com");
    expect(visible).not.toContain("home-access-token");
    expect(visible).not.toContain("school-refresh-token");

    const again = gmailParams("gmail-primary", "primary", "home-access-token", "home-refresh-token");
    const kept = await addConnection(db, secrets, again, NOW, { fetch: issuer.fetch, mcp });
    expect(kept.account).toBe("home@example.com");

    await removeConnection(db, secrets, "gmail-school", NOW);
    expect(readConnection(db, "gmail-school")).toBeNull();
    expect(await secrets.get("connection/gmail-school")).toBeNull();
    expect(readConnection(db, "gmail-primary")?.state).toBe("connected");
    expect(readConnection(db, "gmail-primary")?.tools.map((item) => item.name)).toEqual(["search"]);
    expect(await secrets.get("connection/gmail-primary")).toContain("home-refresh-token");
    expect(listConnectors(db).connectors.find((connector) => connector.id === "gmail")?.defaultConnection).toBe(
      "gmail-primary",
    );
    expect(issuer.posts).toBe(0);
  });
});

function open(): DatabaseSync {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  return db;
}

function addCloud(db: DatabaseSync): void {
  addConnector(db, { id: "cloud", title: "Cloud", auth: "oauth", target: { transport: "http", url: RESOURCE } }, NOW);
}

function far(): string {
  return new Date(NOW_MS + 3_600_000).toISOString();
}

function oauthParams(id: string, expiresAt: string, refresh = REFRESH) {
  return {
    id,
    connector: "cloud",
    label: "work",
    oauth: {
      issuer: ORIGIN,
      tokenEndpoint: `${ORIGIN}/token`,
      clientId: "client-1",
      clientSecret: SECRET,
      accessToken: ACCESS,
      refreshToken: refresh,
      expiresAt,
      scopes: ["files.read"] as string[],
      resource: RESOURCE,
    },
  };
}

function withScopes<T extends { oauth: { scopes: string[] } }>(params: T, scopes: readonly string[]): T {
  return { ...params, oauth: { ...params.oauth, scopes: [...scopes] } };
}

function listing(kind: "ok" | "permission"): McpClient {
  return {
    listTools() {
      if (kind === "permission") {
        return Promise.resolve({ ok: false, error: "need files", kind: "permission", scope: "files.write" });
      }
      return Promise.resolve({ ok: true, tools: [tool] });
    },
  };
}

function gmailParams(id: string, label: string, accessToken: string, refreshToken: string, account?: string) {
  return {
    id,
    connector: "gmail",
    label,
    oauth: {
      issuer: ORIGIN,
      tokenEndpoint: `${ORIGIN}/token`,
      clientId: "client-1",
      accessToken,
      refreshToken,
      expiresAt: far(),
      scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
      resource: `${ORIGIN}/mcp/gmail`,
      ...(account === undefined ? {} : { account }),
    },
  };
}

function scriptedIssuer(resource = RESOURCE): {
  fetch: FetchLike;
  posts: number;
  mode: "ok" | "invalid_grant" | "network";
  delayMs: number;
} {
  const state: { fetch: FetchLike; posts: number; mode: "ok" | "invalid_grant" | "network"; delayMs: number } = {
    posts: 0,
    mode: "ok",
    delayMs: 0,
    fetch: () => Promise.reject(new Error("fetch was not installed")),
  };
  const fetch: FetchLike = async (input) => {
    const url = requestUrl(input);
    if (url.pathname.includes("oauth-protected-resource")) {
      return json({ resource, authorization_servers: [ORIGIN] });
    }
    if (url.pathname.includes("oauth-authorization-server")) {
      return json({
        issuer: ORIGIN,
        authorization_endpoint: `${ORIGIN}/authorize`,
        token_endpoint: `${ORIGIN}/token`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
      });
    }
    if (url.pathname === "/token") {
      state.posts += 1;
      if (state.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
      if (state.mode === "invalid_grant") return json({ error: "invalid_grant" }, 400);
      if (state.mode === "network") throw new TypeError("offline");
      return json({
        access_token: "access-2",
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: "refresh-2",
        scope: "files.read",
      });
    }
    return json({ error: "not_found" }, 404);
  };
  state.fetch = fetch;
  return state;
}

function requestUrl(input: Parameters<FetchLike>[0]): URL {
  if (typeof input === "string") return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function expireSoon(secrets: SecretStore, id: string): Promise<void> {
  const blob = await secrets.get(`connection/${id}`);
  if (blob === null) throw new Error("missing seal");
  const parsed: unknown = JSON.parse(blob);
  if (typeof parsed !== "object" || parsed === null) throw new Error("seal was not an object");
  const next = { ...parsed, expiresAt: new Date(NOW_MS + 30_000).toISOString() };
  await secrets.put(`connection/${id}`, JSON.stringify(next));
}

function memorySecrets(): SecretStore & { puts: number } {
  const values = new Map<string, string>();
  const store = {
    puts: 0,
    filePath: "memory",
    source: () => "unlock" as const,
    locked: () => false,
    reason: () => "",
    put(id: string, value: string) {
      store.puts += 1;
      values.set(id, value);
      return Promise.resolve();
    },
    get: (id: string) => Promise.resolve(values.get(id) ?? null),
    delete(id: string) {
      values.delete(id);
      return Promise.resolve();
    },
    ids: () => Promise.resolve([...values.keys()]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
  return store;
}

async function refusal(value: Promise<unknown>): Promise<MethodError> {
  try {
    await value;
  } catch (error) {
    if (error instanceof MethodError) return error;
    throw error;
  }
  throw new Error("expected a method error");
}
