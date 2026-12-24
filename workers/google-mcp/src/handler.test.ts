import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from "vitest";
import type { Product } from "../../../catalog/google/server/tools.mjs";
import { refreshConnector, signInConnector, type ConnectorCredential } from "../../../packages/sign-in/src/mcp.js";
import { entryHash, INVITE_ONLY, removeEntry } from "./allow.js";
import { handle } from "./handler.js";
import { GOOGLE_RETIRED_AT_MS } from "./env.js";
import { openAccess } from "./grants.js";
import { startGateway, testEnv, TEST_GOOGLE, type GatewayHarness } from "./serve.test-util.js";

describe("gateway routes", () => {
  it("serves discovery without secrets and refuses OAuth until configured", async () => {
    const { env } = testEnv({ clientId: "", clientSecret: "", cookieKey: "" });
    const privacy = await handle(new Request("https://google.maru.chaeyn.com/privacy"), env);
    expect(privacy.status).toBe(200);
    const home = await handle(new Request("https://google.maru.chaeyn.com/"), env);
    expect(await home.text()).toContain("/privacy");
    const metadata = await handle(new Request("https://evil.example/.well-known/oauth-authorization-server"), env);
    const body = (await metadata.json()) as { issuer: string; authorization_endpoint: string; code_challenge_methods_supported: string[] };
    expect(body.issuer).toBe("https://google.maru.chaeyn.com");
    expect(body.authorization_endpoint).toBe("https://google.maru.chaeyn.com/authorize");
    expect(body.code_challenge_methods_supported).toEqual(["S256"]);
    expect(JSON.stringify(body)).not.toContain("evil.example");
    const token = await handle(new Request("https://google.maru.chaeyn.com/token", { method: "POST", body: "" }), env);
    expect(token.status).toBe(503);
    expect(await token.json()).toEqual({ error: "server_error", error_description: "the gateway is not configured" });
  });

  it("retires the Google routes on 2027-02-01 and keeps the client metadata document", async () => {
    const before = testEnv({ now: () => Date.UTC(2027, 0, 31, 23, 59), retiredAt: GOOGLE_RETIRED_AT_MS });
    const open = await handle(new Request("https://google.maru.chaeyn.com/.well-known/oauth-protected-resource/mcp/gmail"), before.env);
    expect(open.status).toBe(200);
    const { env } = testEnv({ now: () => Date.UTC(2027, 1, 1), retiredAt: GOOGLE_RETIRED_AT_MS });
    const token = await handle(
      new Request("https://google.maru.chaeyn.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "grant_type=refresh_token&refresh_token=synthetic&client_id=synthetic",
      }),
      env,
    );
    expect(token.status).toBe(400);
    expect(await token.json()).toMatchObject({ error: "invalid_grant" });
    for (const path of ["/mcp/gmail", "/authorize", "/register", "/.well-known/oauth-protected-resource/mcp/drive"]) {
      const response = await handle(new Request(`https://google.maru.chaeyn.com${path}`), env);
      expect(response.status, path).toBe(410);
      expect(await response.text(), path).toContain("Google's own MCP servers");
    }
    const document = await handle(new Request("https://google.maru.chaeyn.com/oauth/client-metadata.json"), env);
    expect(document.status).toBe(200);
    expect((await handle(new Request("https://google.maru.chaeyn.com/privacy"), env)).status).toBe(200);
  });

  it("refuses a non-loopback registration and limits /register", async () => {
    const { env } = testEnv();
    const refused = await handle(registerRequest("https://example.com/oauth/callback"), env);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: "invalid_redirect_uri" });
    const loopback = await handle(registerRequest("http://[::1]/oauth/callback"), env);
    expect(loopback.status).toBe(400);

    const clock = { ms: 1_700_000_000_000 };
    const limited = testEnv({ now: () => clock.ms });
    for (let count = 0; count < 10; count += 1) {
      const response = await handle(registerRequest("http://127.0.0.1:9/oauth/callback"), limited.env);
      expect(response.status).toBe(201);
    }
    const blocked = await handle(registerRequest("http://127.0.0.1:9/oauth/callback"), limited.env);
    expect(blocked.status).toBe(429);
  });

  it("challenges an MCP call and refuses a foreign origin", async () => {
    const { env } = testEnv();
    const missing = await handle(
      new Request("https://google.maru.chaeyn.com/mcp/calendar", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
      env,
    );
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://google.maru.chaeyn.com/.well-known/oauth-protected-resource/mcp/calendar"',
    );
    expect((await handle(new Request("https://google.maru.chaeyn.com/mcp/calendar"), env)).status).toBe(405);
    const foreign = await handle(
      new Request("https://google.maru.chaeyn.com/token", {
        method: "POST",
        headers: { origin: "https://evil.example" },
        body: "",
      }),
      env,
    );
    expect(foreign.status).toBe(403);
  });
});

describe("one-click Google sign-in", () => {
  it("connects Calendar, Gmail, and Drive without storing a readable Google token", async () => {
    const calls: { path: string; token: string }[] = [];
    let invalidRefresh = false;
    const harness = await startGateway({
      fetchImpl: (input, init) => fakeGoogle(input, init, calls, () => invalidRefresh),
    });
    try {
      const jar = new Jar();
      const saved: { clientId: string; redirect: string } = { clientId: "", redirect: "" };
      const calendar = await signIn(harness, "calendar", jar, saved);
      expect(calendar.account).toBe(TEST_GOOGLE.email);
      expect(saved.clientId.length).toBeGreaterThan(0);
      const listed = await callTool(calendar, "calendar_list_events", { time_min: "2026-01-02T00:00:00Z" });
      expect(listed).toContain("evt-1");
      const names = await toolNames(calendar);
      expect(names).toContain("calendar_list_calendars");
      expect(names).toContain("calendar_update_event");
      expect(calls.at(-1)?.path).toContain("/calendar/v3/calendars/primary/events?");
      expect(calls.at(-1)?.token).toBe(TEST_GOOGLE.access);
      const opened = await openAccess(harness.env, calendar.accessToken);
      expect(opened?.props.accessToken).toBe(TEST_GOOGLE.access);
      expect(opened?.props.email).toBe(TEST_GOOGLE.email);
      assertPrivate(harness);

      const skipped = await fetch(authorizeUrl(harness, saved), { headers: { cookie: jar.header() }, redirect: "manual" });
      expect(skipped.status).toBe(302);
      expect(new URL(skipped.headers.get("location") ?? "http://invalid").host).toBe("accounts.example");
      expect(await skipped.text()).not.toContain("<form");

      harness.clock.ms += 3_700_000;
      const refreshed = await refreshConnector(calendar, { fetch, now: new Date(harness.clock.ms) });
      expect(refreshed.ok).toBe(true);
      if (!refreshed.ok) return;
      const again = await callTool(refreshed.credential, "calendar_list_events", { time_min: "2026-01-02T00:00:00Z" });
      expect(again).toContain("evt-1");
      expect(calls.at(-1)?.token).toBe(TEST_GOOGLE.nextAccess);
      const rotated = await openAccess(harness.env, refreshed.credential.accessToken);
      expect(rotated?.props.accessToken).toBe(TEST_GOOGLE.nextAccess);
      assertPrivate(harness);

      const gmail = await signIn(harness, "gmail", jar, saved);
      expect(await callTool(gmail, "gmail_search_messages", { query: "newer_than:1d" })).toContain("messages");
      expect(calls.at(-1)?.path).toContain("/gmail/v1/users/me/messages?");
      const drive = await signIn(harness, "drive", jar, saved);
      const driveGrant = (await openAccess(harness.env, drive.accessToken))?.grantId ?? "";
      expect(driveGrant.length).toBeGreaterThan(0);
      expect(await callTool(drive, "drive_search_files", { query: "name contains 'plan'" })).toContain("files");
      expect(calls.at(-1)?.path).toContain("/drive/v3/files?");
      const wrong = await fetch(`${harness.issuer}/mcp/gmail`, {
        method: "POST",
        headers: { authorization: `Bearer ${refreshed.credential.accessToken}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(wrong.status).toBe(401);

      invalidRefresh = true;
      harness.clock.ms += 3_700_000;
      const denied = await refreshConnector(drive, { fetch, now: new Date(harness.clock.ms) });
      expect(denied).toEqual({ ok: false, final: true, code: "invalid_grant" });
      expect(harness.kv.dump()).not.toContain(`grant:${driveGrant}`);
      expect(await openAccess(harness.env, drive.accessToken)).toBeNull();
      assertPrivate(harness);
    } finally {
      await harness.close();
    }
  }, 30_000);

  it("keeps two Google accounts on separate grants", async () => {
    const home = { code: "code-home", email: "home@example.com", access: "ya29.home-access", refresh: "1//home-refresh" };
    const school = { code: "code-school", email: "school@example.com", access: "ya29.school-access", refresh: "1//school-refresh" };
    const people = [home, school];
    const calls: { path: string; token: string }[] = [];
    let schoolInvalid = false;
    const harness = await startGateway({
      fetchImpl: (input, init) => twoPeople(input, init, people, calls, () => schoolInvalid),
    });
    try {
      const jar = new Jar();
      const saved: { clientId: string; redirect: string } = { clientId: "", redirect: "" };
      const first = await signIn(harness, "gmail", jar, saved, home.code);
      const second = await signIn(harness, "gmail", jar, saved, school.code);
      expect(first.accessToken).not.toBe(second.accessToken);
      expect(first.account).toBe(home.email);
      expect(second.account).toBe(school.email);
      expect(await callTool(first, "gmail_search_messages", { query: "newer_than:1d" })).toContain(home.email);
      expect(await callTool(second, "gmail_search_messages", { query: "newer_than:1d" })).toContain(school.email);
      expect(calls.map((call) => call.token)).toEqual([home.access, school.access]);
      const openedHome = await openAccess(harness.env, first.accessToken);
      const openedSchool = await openAccess(harness.env, second.accessToken);
      expect(openedHome?.grantId).not.toBe(openedSchool?.grantId);
      expect(openedHome?.props.email).toBe(home.email);
      expect(openedHome?.props.accessToken).toBe(home.access);
      expect(openedHome?.props.refreshToken).toBe(home.refresh);
      expect(openedSchool?.props.email).toBe(school.email);
      expect(openedSchool?.props.refreshToken).toBe(school.refresh);
      const dump = harness.kv.dump().join("\n");
      expect(dump.split("\n").filter((line) => line.startsWith("grant:")).length).toBe(2);
      for (const secret of [home.email, school.email, home.access, school.access, home.refresh, school.refresh]) {
        expect(dump).not.toContain(secret);
      }

      schoolInvalid = true;
      harness.clock.ms += 3_540_000;
      const denied = await refreshConnector(second, { fetch, now: new Date(harness.clock.ms) });
      expect(denied).toEqual({ ok: false, final: true, code: "invalid_grant" });
      expect(await openAccess(harness.env, second.accessToken)).toBeNull();
      const stillHome = await openAccess(harness.env, first.accessToken);
      expect(stillHome?.props.refreshToken).toBe(home.refresh);
      expect(stillHome?.props.email).toBe(home.email);
      expect(harness.kv.dump().join("\n")).not.toContain(home.email);
    } finally {
      await harness.close();
    }
  }, 30_000);
});

describe("invite-only gateway", () => {
  const home = { code: "code-home", email: "home@example.com", access: "ya29.home-access", refresh: "1//home-refresh" };
  const guest = { code: "code-guest", email: "guest@example.net", access: "ya29.guest-access", refresh: "1//guest-refresh" };
  const unverified = {
    code: "code-unverified",
    email: "unverified@example.com",
    access: "ya29.unverified-access",
    refresh: "1//unverified-refresh",
    verified: false,
  };

  it("signs in an allow-listed account and refuses another with the sentence and no grant", async () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...items: unknown[]) => {
      logged.push(items.map(String).join(" "));
    });
    const harness = await startGateway({
      allow: [home.email],
      fetchImpl: (input, init) => twoPeople(input, init, [home, guest, unverified], [], () => false),
    });
    try {
      const jar = new Jar();
      const saved: { clientId: string; redirect: string } = { clientId: "", redirect: "" };
      const signed = await signIn(harness, "gmail", jar, saved, home.code);
      expect(signed.account).toBe(home.email);
      await expect(signInAs(harness, "gmail", jar, saved, guest.code)).rejects.toThrow(INVITE_ONLY);
      await expect(signInAs(harness, "gmail", jar, saved, unverified.code)).rejects.toThrow(
        "the authorization server answered access_denied",
      );
      const dump = harness.kv.dump().join("\n");
      expect(dump.split("\n").filter((line) => line.startsWith("grant:")).length).toBe(1);
      expect(dump.split("\n").filter((line) => line.startsWith("code:")).length).toBe(0);
      for (const secret of [home.email, guest.email, unverified.email, guest.access, guest.refresh]) {
        expect(dump).not.toContain(secret);
      }
      expect(logged).toContain("callback refused: account not on the allow list");
      expect(logged.join("\n")).not.toContain(guest.email);
    } finally {
      spy.mockRestore();
      await harness.close();
    }
  }, 30_000);

  it("admits a whole domain", async () => {
    const harness = await startGateway({
      allow: ["@example.net"],
      fetchImpl: (input, init) => twoPeople(input, init, [home, guest], [], () => false),
    });
    try {
      const jar = new Jar();
      const saved: { clientId: string; redirect: string } = { clientId: "", redirect: "" };
      expect((await signIn(harness, "drive", jar, saved, guest.code)).account).toBe(guest.email);
      await expect(signInAs(harness, "drive", jar, saved, home.code)).rejects.toThrow(INVITE_ONLY);
    } finally {
      await harness.close();
    }
  }, 30_000);

  it("revokes a removed account's grants and refuses it at refresh and on a call", async () => {
    const harness = await startGateway({
      allow: [home.email, "@example.net"],
      fetchImpl: (input, init) => twoPeople(input, init, [home, guest], [], () => false),
    });
    try {
      const jar = new Jar();
      const saved: { clientId: string; redirect: string } = { clientId: "", redirect: "" };
      const homeGmail = await signIn(harness, "gmail", jar, saved, home.code);
      const homeDrive = await signIn(harness, "drive", jar, saved, home.code);
      const guestGmail = await signIn(harness, "gmail", jar, saved, guest.code);
      expect(await callTool(homeGmail, "gmail_search_messages", { query: "newer_than:1d" })).toContain(home.email);

      expect(await removeEntry(harness.kv, home.email)).toMatchObject({ revoked: 2 });
      expect(await openAccess(harness.env, homeGmail.accessToken)).toBeNull();
      expect(await openAccess(harness.env, homeDrive.accessToken)).toBeNull();
      const refused = await refreshConnector(homeGmail, { fetch, now: new Date(harness.clock.ms) });
      expect(refused).toEqual({ ok: false, final: true, code: "invalid_grant" });
      expect((await mcpPing(guestGmail)).status).toBe(200);

      await harness.kv.delete(`allow:${await entryHash("@example.net")}`);
      const call = await mcpPing(guestGmail);
      expect(call.status).toBe(401);
      expect(call.headers.get("www-authenticate")).toContain(INVITE_ONLY);
      expect(await openAccess(harness.env, guestGmail.accessToken)).toBeNull();
      expect(harness.kv.dump().filter((line) => line.startsWith("grant:"))).toEqual([]);
    } finally {
      await harness.close();
    }
  }, 30_000);

  it("refuses a refresh once the account leaves the list", async () => {
    const harness = await startGateway({
      allow: [home.email],
      fetchImpl: (input, init) => twoPeople(input, init, [home], [], () => false),
    });
    try {
      const jar = new Jar();
      const saved: { clientId: string; redirect: string } = { clientId: "", redirect: "" };
      const signed = await signIn(harness, "calendar", jar, saved, home.code);
      await harness.kv.delete(`allow:${await entryHash(home.email)}`);
      const refused = await refreshConnector(signed, { fetch, now: new Date(harness.clock.ms) });
      expect(refused).toEqual({ ok: false, final: true, code: "invalid_grant" });
      expect(harness.kv.dump().filter((line) => line.startsWith("grant:"))).toEqual([]);
    } finally {
      await harness.close();
    }
  }, 30_000);
});

async function signInAs(
  harness: GatewayHarness,
  product: Product,
  jar: Jar,
  saved: { clientId: string; redirect: string },
  code: string,
): Promise<ConnectorCredential> {
  const result = await signInConnector({
    serverUrl: `${harness.issuer}/mcp/${product}`,
    fetch,
    now: new Date(harness.clock.ms),
    timeoutMs: 8_000,
    open: (authorize) => approve(harness, authorize, jar, saved, code),
  });
  if (!result.ok) throw new Error("needs a client");
  return result.credential;
}

function mcpPing(credential: ConnectorCredential): Promise<Response> {
  return fetch(credential.resource, {
    method: "POST",
    headers: { authorization: `Bearer ${credential.accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
}

function registerRequest(redirect: string): Request {
  return new Request("https://google.maru.chaeyn.com/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Maru",
      redirect_uris: [redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
}

function authorizeUrl(harness: GatewayHarness, saved: { readonly clientId: string; readonly redirect: string }): string {
  const url = new URL(`${harness.issuer}/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", saved.clientId);
  url.searchParams.set("redirect_uri", saved.redirect);
  url.searchParams.set("code_challenge", "a".repeat(43));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("resource", `${harness.issuer}/mcp/calendar`);
  url.searchParams.set("state", "state-1");
  return url.href;
}

async function signIn(
  harness: GatewayHarness,
  product: Product,
  jar: Jar,
  saved: { clientId: string; redirect: string },
  code: string = TEST_GOOGLE.code,
): Promise<ConnectorCredential> {
  const result = await signInConnector({
    serverUrl: `${harness.issuer}/mcp/${product}`,
    fetch,
    now: new Date(harness.clock.ms),
    timeoutMs: 8_000,
    open: (authorize) => approve(harness, authorize, jar, saved, code),
  });
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("sign-in did not finish");
  return result.credential;
}

async function approve(
  harness: GatewayHarness,
  authorize: string,
  jar: Jar,
  saved: { clientId: string; redirect: string },
  code: string = TEST_GOOGLE.code,
): Promise<boolean> {
  const page = new URL(authorize);
  if (saved.clientId.length === 0) {
    saved.clientId = page.searchParams.get("client_id") ?? "";
    saved.redirect = page.searchParams.get("redirect_uri") ?? "";
  }
  const first = await fetch(authorize, { headers: { cookie: jar.header() }, redirect: "manual" });
  jar.take(first);
  let google = first;
  if (first.status === 200) {
    const html = await first.text();
    expect(html).not.toContain(TEST_GOOGLE.clientId);
    expect(html).not.toContain(TEST_GOOGLE.clientSecret);
    const txn = /name="txn" value="([^"]+)"/.exec(html)?.[1];
    expect(txn).toBeDefined();
    if (txn === undefined) return false;
    google = await fetch(`${harness.issuer}/authorize`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie: jar.header(), "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ txn, decision: "approve" }),
    });
    jar.take(google);
  }
  expect(google.status).toBe(302);
  const upstream = new URL(google.headers.get("location") ?? "http://invalid");
  expect(upstream.host).toBe("accounts.example");
  const callback = await fetch(
    `${harness.issuer}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(upstream.searchParams.get("state") ?? "")}`,
    { headers: { cookie: jar.header() }, redirect: "manual" },
  );
  jar.take(callback);
  expect(callback.status).toBe(302);
  const back = callback.headers.get("location");
  expect(back).toBeTruthy();
  if (back === null) return false;
  const done = await fetch(back, { redirect: "manual" });
  return done.status < 500;
}

async function toolNames(credential: ConnectorCredential): Promise<string[]> {
  const client = new Client({ name: "classify-test", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(credential.resource), {
    authProvider: { token: () => Promise.resolve(credential.accessToken) },
  });
  await client.connect(transport);
  try {
    const listed = await client.listTools();
    return listed.tools.map((tool) => tool.name);
  } finally {
    await client.close();
  }
}

async function callTool(credential: ConnectorCredential, name: string, args: Record<string, string>): Promise<string> {
  const client = new Client({ name: "classify-test", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(credential.resource), {
    authProvider: { token: () => Promise.resolve(credential.accessToken) },
  });
  await client.connect(transport);
  try {
    const result = await client.callTool({ name, arguments: args });
    const content = "content" in result && Array.isArray(result.content) ? result.content : [];
    const block = content[0];
    if (block === undefined || block.type !== "text") throw new Error("the tool did not return text");
    return block.text;
  } finally {
    await client.close();
  }
}

function fakeGoogle(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
  calls: { path: string; token: string }[],
  invalidRefresh: () => boolean,
): Promise<Response> {
  const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
  const parsed = new URL(url);
  if (parsed.host !== "oauth2.example" && parsed.host !== "www.example") return Promise.reject(new Error(`refusing ${parsed.host}`));
  const headers = new Headers(init?.headers);
  if (parsed.pathname === "/token") {
    const raw = init?.body;
    const form = new URLSearchParams(typeof raw === "string" ? raw : raw instanceof URLSearchParams ? raw.toString() : "");
    if (form.get("grant_type") === "refresh_token" && invalidRefresh()) {
      return Promise.resolve(Response.json({ error: "invalid_grant" }, { status: 400 }));
    }
    const access = form.get("grant_type") === "refresh_token" ? TEST_GOOGLE.nextAccess : TEST_GOOGLE.access;
    const refresh = form.get("grant_type") === "authorization_code" ? TEST_GOOGLE.refresh : "";
    return Promise.resolve(Response.json({ access_token: access, refresh_token: refresh, expires_in: 3600, token_type: "Bearer" }));
  }
  const token = (headers.get("authorization") ?? "").replace(/^Bearer\s+/, "");
  if (parsed.pathname === "/userinfo") return Promise.resolve(Response.json({ email: TEST_GOOGLE.email, email_verified: true }));
  if (token !== TEST_GOOGLE.access && token !== TEST_GOOGLE.nextAccess) {
    return Promise.resolve(Response.json({ error: { message: "unauthorized" } }, { status: 401 }));
  }
  calls.push({ path: `${parsed.pathname}${parsed.search}`, token });
  return Promise.resolve(Response.json({ items: [{ id: "evt-1" }], messages: [], files: [] }));
}

function twoPeople(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
  people: readonly { code: string; email: string; access: string; refresh: string; verified?: boolean }[],
  calls: { path: string; token: string }[],
  schoolInvalid: () => boolean,
): Promise<Response> {
  const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
  const parsed = new URL(url);
  if (parsed.host !== "oauth2.example" && parsed.host !== "www.example") return Promise.reject(new Error(`refusing ${parsed.host}`));
  const headers = new Headers(init?.headers);
  const bearer = (headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (parsed.pathname === "/token") {
    const raw = init?.body;
    const form = new URLSearchParams(typeof raw === "string" ? raw : raw instanceof URLSearchParams ? raw.toString() : "");
    const grant = form.get("grant_type");
    if (grant === "authorization_code") {
      const person = people.find((item) => item.code === form.get("code"));
      if (person === undefined) return Promise.resolve(Response.json({ error: "invalid_grant" }, { status: 400 }));
      return Promise.resolve(
        Response.json({ access_token: person.access, refresh_token: person.refresh, expires_in: 3600, token_type: "Bearer" }),
      );
    }
    if (grant === "refresh_token") {
      const person = people.find((item) => item.refresh === form.get("refresh_token"));
      if (person === undefined || (person.email === "school@example.com" && schoolInvalid())) {
        return Promise.resolve(Response.json({ error: "invalid_grant" }, { status: 400 }));
      }
      return Promise.resolve(
        Response.json({ access_token: `${person.access}-next`, refresh_token: "", expires_in: 3600, token_type: "Bearer" }),
      );
    }
    return Promise.resolve(Response.json({ error: "unsupported_grant_type" }, { status: 400 }));
  }
  const person = people.find((item) => item.access === bearer);
  if (person === undefined) return Promise.resolve(Response.json({ error: { message: "unauthorized" } }, { status: 401 }));
  if (parsed.pathname === "/userinfo") {
    return Promise.resolve(Response.json({ email: person.email, email_verified: person.verified ?? true }));
  }
  calls.push({ path: `${parsed.pathname}${parsed.search}`, token: bearer });
  return Promise.resolve(Response.json({ messages: [{ id: person.email }], items: [], files: [] }));
}

function assertPrivate(harness: GatewayHarness): void {
  const dump = harness.kv.dump().join("\n");
  for (const secret of [
    TEST_GOOGLE.clientId,
    TEST_GOOGLE.clientSecret,
    TEST_GOOGLE.email,
    TEST_GOOGLE.access,
    TEST_GOOGLE.refresh,
    TEST_GOOGLE.nextAccess,
    TEST_GOOGLE.code,
  ]) {
    expect(dump).not.toContain(secret);
  }
}

class Jar {
  private readonly cookies = new Map<string, string>();

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  take(response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(";")[0] ?? "";
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const maxAge = /Max-Age=(\d+)/i.exec(line);
      if (maxAge?.[1] === "0") this.cookies.delete(name);
      else this.cookies.set(name, pair.slice(eq + 1));
    }
  }
}
