import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { signInWithChatGpt } from "@chaeyn/classify-sign-in";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { HOST_ID_FILENAME, SIGNIN_HOST_ID_FILENAME } from "../daemon/host-id.js";
import { dataPaths } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { newKey, pairOver, TestClient } from "../protocol/test-client.test-util.js";
import { isHttpAccount, type FetchLike } from "../providers/index.js";
import { providerAccountFor } from "./accounts.js";
import { signIdToken, testKey, type TestKey } from "./jwt.test-util.js";

const ISSUER = "https://auth.openai.com";
const ISSUED = "oaiapp_testclient0001";
const OTHER = "oaiapp_testclient0002";
const SUBJECT = "subject-synthetic-0001";
const ACCESS = "test-access-token-canary-aaaaaaaaaaaaaaaa";
const REFRESH = "test-refresh-token-canary-bbbbbbbbbbbbbbbb";
const NEW_ACCESS = "test-access-token-canary-cccccccccccccc";
const NEW_REFRESH = "test-refresh-token-canary-dddddddddddddddd";
const SHARING = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const HOST = "urn:uuid:11111111-1111-4111-8111-111111111111";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

type Mode = "ok" | "no-scope" | "bad-nonce" | "invalid_grant" | "code-invalid-grant" | "network";

function createIssuer(key: TestKey) {
  let authorize = "";
  let mode: Mode = "ok";
  let hold = false;
  let releaseHold: (() => void) | undefined;
  let gate = Promise.resolve();
  const presented: string[] = [];
  const forms: string[] = [];
  let tokenPosts = 0;
  let lastIdToken = "";
  let planModels: readonly unknown[] | undefined;
  const fetchImpl: FetchLike = async (input, init) => {
    const url = urlOf(input);
    if (url === "https://api.openai.com/v1/models") {
      return planModels === undefined ? json({ error: "no" }, 404) : json({ models: planModels });
    }
    if (url.startsWith(`${ISSUER}/.well-known/openid-configuration`)) {
      return json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/api/accounts/authorize`,
        token_endpoint: `${ISSUER}/api/accounts/oauth/token`,
        jwks_uri: `${ISSUER}/jwks`,
      });
    }
    if (url.startsWith(`${ISSUER}/jwks`)) return json({ keys: [key.jwk] });
    if (init?.method === "POST") {
      const body = typeof init.body === "string" ? init.body : "";
      forms.push(body);
      const params = new URLSearchParams(body);
      if (params.get("grant_type") === "refresh_token") {
        const refresh = params.get("refresh_token") ?? "";
        presented.push(refresh);
        tokenPosts += 1;
        if (hold) await gate;
        if (mode === "network") throw new Error("socket down");
        if (mode === "invalid_grant") return json({ error: "invalid_grant" }, 400);
        if (refresh !== REFRESH) return json({ error: "refresh_token_reused" }, 400);
        return json({
          access_token: NEW_ACCESS,
          refresh_token: NEW_REFRESH,
          expires_in: 3600,
          token_type: "Bearer",
          scope: SHARING,
        });
      }
      if (mode === "code-invalid-grant") return json({ error: "invalid_grant" }, 400);
      const nonce = authorize.length === 0 ? "" : (new URL(authorize).searchParams.get("nonce") ?? "");
      const token = signIdToken(key, {
        iss: ISSUER,
        aud: ISSUED,
        sub: SUBJECT,
        iat: 1_700_000_000,
        exp: Math.floor(Date.now() / 1000) + 3_600,
        nonce: mode === "bad-nonce" ? "not-the-nonce" : nonce,
        email: "hidden@example.com",
      });
      lastIdToken = token;
      return json({
        access_token: ACCESS,
        refresh_token: REFRESH,
        id_token: token,
        expires_in: 3600,
        token_type: "Bearer",
        scope: mode === "no-scope" ? "openid profile email" : SHARING,
      });
    }
    return json({ error: "no" }, 404);
  };
  return {
    fetch: fetchImpl,
    forms,
    presented,
    get tokenPosts() {
      return tokenPosts;
    },
    get lastIdToken() {
      return lastIdToken;
    },
    setAuthorize(url: string) {
      authorize = url;
    },
    authorizeUrl() {
      return authorize;
    },
    setMode(next: Mode) {
      mode = next;
    },
    setPlanModels(next: readonly unknown[]) {
      planModels = next;
    },
    armHold() {
      hold = true;
      gate = new Promise((resolve) => {
        releaseHold = resolve;
      });
    },
    release() {
      releaseHold?.();
    },
  };
}

function urlOf(input: Parameters<FetchLike>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function callbackFor(authorize: string, query: Record<string, string>): string {
  const parsed = new URL(authorize);
  const redirect = parsed.searchParams.get("redirect_uri");
  if (redirect === null) throw new Error("the authorize URL has no redirect");
  const url = new URL(redirect);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url.toString();
}

describe("ChatGPT account on the server", () => {
  const key = testKey("RS256", "kid-server");

  it("stores the issued client id and keeps tokens out of results, events, and logs", async () => {
    const started = await boot(key);
    const before = await readFile(join(started.dataDir, HOST_ID_FILENAME), "utf8");
    expect((await run(["unlock"], started.options)).exitCode).toBe(0);
    const paired = await pair(started);
    const signed = await run(["account", "signin", "plan", "--label", "Plan"], {
      ...started.options,
      fetch: started.issuer.fetch,
      open: (url) => {
        started.issuer.setAuthorize(url);
        return false;
      },
      readPaste: () => {
        const authorize = started.issuer.authorizeUrl();
        const state = new URL(authorize).searchParams.get("state") ?? "";
        return callbackFor(authorize, { code: "test-code", state, client_id: ISSUED });
      },
    });
    expect(signed.exitCode).toBe(0);
    expect(signed.stdout).toBe("signed in plan\n");
    const added = await callMethod(started.daemon.socketPath, "account.list", {});
    const account = added.accounts.find((item) => item.id === "plan");
    expect(account).toMatchObject({ kind: "chatgpt", clientId: ISSUED, status: "signed-in" });
    const row = accountRow(started.dataDir, "plan");
    expect(row).toMatchObject({ kind: "chatgpt", clientId: ISSUED, subject: SUBJECT });
    await waitFor(async () => {
      const listed = await callMethod(started.daemon.socketPath, "model.list", { account: "plan" });
      return listed.accounts[0]?.state === "fresh";
    });
    const models = await callMethod(started.daemon.socketPath, "model.list", { account: "plan" });
    expect(models.accounts[0]).toMatchObject({ builtIn: true, state: "fresh" });
    expect(models.accounts[0]?.models.map((model) => model.id)).toEqual(["gpt-6-2-sol", "gpt-6-1-sol"]);
    const event = paired.events.find((item) => item.event === "account");
    const after = await readFile(join(started.dataDir, HOST_ID_FILENAME), "utf8");
    const signinHost = await readFile(join(started.dataDir, SIGNIN_HOST_ID_FILENAME), "utf8");
    expect(after).toBe(before);
    expect(signinHost.trim()).not.toBe(after.trim());
    const log = await readFile(join(started.dataDir, "logs", "daemon.log"), "utf8");
    const rendered = [signed.stdout, signed.stderr, JSON.stringify(added), JSON.stringify(event), log, started.lines.join("\n"), (await treeBytes(started.dataDir)).toString("latin1")].join("\n");
    expect(rendered).not.toContain(ACCESS);
    expect(rendered).not.toContain(REFRESH);
    expect(rendered).not.toContain(started.issuer.lastIdToken);
    expect((await run(["account", "rm", "plan"], started.options)).exitCode).toBe(0);
    expect(await started.daemon.secrets.get("plan")).toBeNull();
  });

  it("offers the plan's listed models and marks one the manifest does not know", async () => {
    const started = await boot(key);
    expect((await run(["unlock"], started.options)).exitCode).toBe(0);
    started.issuer.setPlanModels([{ slug: "gpt-7.1-sol", display_name: "GPT 7.1 Sol", visibility: "list" }]);
    const signed = await run(["account", "signin", "plan", "--label", "Plan"], signOptions(started));
    expect(signed.exitCode).toBe(0);
    await waitFor(async () => (await callMethod(started.daemon.socketPath, "model.list", { account: "plan" })).accounts[0]?.state === "fresh");
    const listed = await callMethod(started.daemon.socketPath, "model.list", { account: "plan" });
    expect(listed.accounts[0]?.models.map((model) => model.id)).toEqual(["gpt-6-2-sol", "gpt-6-1-sol", "gpt-7.1-sol"]);
    expect(listed.accounts[0]?.models.find((model) => model.id === "gpt-7.1-sol")).toMatchObject({
      name: "GPT 7.1 Sol",
      status: "current",
      isNew: true,
    });
  });

  it("adds nothing when the plan was not shared or the callback is refused", async () => {
    const started = await boot(key);
    expect((await run(["unlock"], started.options)).exitCode).toBe(0);
    started.issuer.setMode("no-scope");
    const scope = await run(["account", "signin", "plan", "--label", "Plan"], signOptions(started));
    expect(scope.exitCode).toBe(1);
    expect(scope.stderr).toBe("classify: the plan was not shared\n");
    started.issuer.setMode("code-invalid-grant");
    const free = await run(["account", "signin", "plan", "--label", "Plan"], signOptions(started));
    expect(free.exitCode).toBe(1);
    expect(free.stderr).toBe(
      "classify: your ChatGPT plan can't be shared with other apps. Sign in with a Plus or Pro plan, or add an OpenAI API key.\n",
    );
    expect((await callMethod(started.daemon.socketPath, "account.list", {})).accounts).toEqual([]);
    expect(await started.daemon.secrets.get("plan")).toBeNull();
    started.issuer.setMode("ok");
    const state = await run(["account", "signin", "plan", "--label", "Plan"], {
      ...signOptions(started),
      readPaste: () => callbackFor(started.issuer.authorizeUrl(), { code: "test-code", state: "wrong-state", client_id: ISSUED }),
    });
    expect(state.exitCode).toBe(1);
    started.issuer.setMode("bad-nonce");
    const nonce = await run(["account", "signin", "plan", "--label", "Plan"], signOptions(started));
    expect(nonce.exitCode).toBe(1);
    started.issuer.setMode("ok");
    await expect(
      signInWithChatGpt({
        fetch: started.issuer.fetch,
        issuer: ISSUER,
        hostId: HOST,
        clientId: ISSUED,
        now: new Date(),
        open: (url) => {
          started.issuer.setAuthorize(url);
          return false;
        },
        readPaste: () => callbackFor(started.issuer.authorizeUrl(), { code: "test-code", state: new URL(started.issuer.authorizeUrl()).searchParams.get("state") ?? "", client_id: OTHER }),
      }),
    ).rejects.toMatchObject({ code: "client" });
    expect((await callMethod(started.daemon.socketPath, "account.list", {})).accounts).toEqual([]);
    expect(accountRow(started.dataDir, "plan")).toBeUndefined();
  });

  it("refuses a credential the issuer does not accept and writes nothing", async () => {
    const started = await boot(key);
    expect((await run(["unlock"], started.options)).exitCode).toBe(0);
    const valid = token(key, {});
    const cases = [
      token(key, { aud: OTHER }),
      token(key, { iss: "https://evil.example" }),
      token(key, { exp: Math.floor(Date.now() / 1000) - 120 }),
      brokenSignature(valid),
    ];
    for (const idToken of cases) {
      await expect(callMethod(started.daemon.socketPath, "account.add", addParams(idToken))).rejects.toMatchObject({ code: "invalid_params" });
    }
    await expect(
      callMethod(started.daemon.socketPath, "account.add", { ...addParams(valid), scopes: ["openid"] }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    await expect(
      callMethod(started.daemon.socketPath, "account.add", { ...addParams(valid), clientId: "dynamic_agent_client" }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    expect((await callMethod(started.daemon.socketPath, "account.list", {})).accounts).toEqual([]);
    expect(await started.daemon.secrets.get("plan")).toBeNull();
    expect(accountRow(started.dataDir, "plan")).toBeUndefined();
    const log = await readFile(join(started.dataDir, "logs", "daemon.log"), "utf8");
    expect(log).not.toContain(ACCESS);
    expect(log).not.toContain(valid);
  });

  it("keeps a replay from rolling back a refresh token and replaces a newer sign-in", async () => {
    const started = await boot(key);
    expect((await run(["unlock"], started.options)).exitCode).toBe(0);
    const first = token(key, { iat: 1_700_000_100 });
    const added = await callMethod(started.daemon.socketPath, "account.add", addParams(first));
    expect(added).toMatchObject({ kind: "chatgpt", clientId: ISSUED });
    expect(JSON.stringify(added)).not.toContain(ACCESS);
    const seal = await readSeal(started.daemon);
    seal.refreshToken = "test-refresh-token-canary-rotated-once";
    await started.daemon.secrets.put("plan", JSON.stringify(seal));
    const replay = await callMethod(started.daemon.socketPath, "account.add", {
      ...addParams(first),
      refreshToken: REFRESH,
    });
    expect(replay).toMatchObject({ id: "plan", clientId: ISSUED });
    expect((await readSeal(started.daemon)).refreshToken).toBe("test-refresh-token-canary-rotated-once");
    const newer = token(key, { iat: 1_700_000_200 });
    await callMethod(started.daemon.socketPath, "account.add", { ...addParams(newer), refreshToken: NEW_REFRESH });
    const replaced = await readSeal(started.daemon);
    expect(replaced.refreshToken).toBe(NEW_REFRESH);
    expect(JSON.stringify(replaced)).not.toContain("test-refresh-token-canary-rotated-once");
    await expect(
      callMethod(started.daemon.socketPath, "account.add", addParams(token(key, { sub: "subject-synthetic-0002", iat: 1_700_000_300 }))),
    ).rejects.toMatchObject({ code: "conflict" });
    expect((await readSeal(started.daemon)).refreshToken).toBe(NEW_REFRESH);
  });

  it("rotates one refresh token for overlapping callers", async () => {
    const started = await boot(key);
    expect((await run(["unlock"], started.options)).exitCode).toBe(0);
    await callMethod(started.daemon.socketPath, "account.add", addParams(token(key, { iat: 1_700_000_100 })));
    await waitFor(async () => (await callMethod(started.daemon.socketPath, "model.list", { account: "plan" })).accounts[0]?.state === "fresh");
    const seal = await readSeal(started.daemon);
    seal.expiresAt = new Date(Date.now() + 10_000).toISOString();
    await started.daemon.secrets.put("plan", JSON.stringify(seal));
    started.issuer.armHold();
    const db = openDatabase(dataPaths(started.dataDir).databasePath);
    try {
      const now = new Date();
      const first = providerAccountFor(db, started.daemon.secrets, "plan", { fetch: started.issuer.fetch, now });
      const second = providerAccountFor(db, started.daemon.secrets, "plan", { fetch: started.issuer.fetch, now });
      await waitFor(() => started.issuer.tokenPosts === 1);
      expect(started.issuer.presented).toEqual([REFRESH]);
      started.issuer.release();
      const [left, right] = await Promise.all([first, second]);
      if (!isHttpAccount(left.account) || !isHttpAccount(right.account)) throw new Error("expected an http account");
      expect(left.account.apiKey).toBe(NEW_ACCESS);
      expect(right.account.apiKey).toBe(NEW_ACCESS);
      expect(left.account.plan).toBe(true);
      expect(started.issuer.presented.filter((item) => item === REFRESH)).toEqual([REFRESH]);
      const stored = await readSeal(started.daemon);
      expect(stored.refreshToken).toBe(NEW_REFRESH);
      expect(JSON.stringify(stored)).not.toContain(REFRESH);
    } finally {
      db.close();
    }
  });

  it("stops after invalid_grant and keeps the refresh token after a network failure", async () => {
    const started = await boot(key);
    expect((await run(["unlock"], started.options)).exitCode).toBe(0);
    await callMethod(started.daemon.socketPath, "account.add", addParams(token(key, { iat: 1_700_000_100 })));
    await waitFor(async () => (await callMethod(started.daemon.socketPath, "model.list", { account: "plan" })).accounts[0]?.state === "fresh");
    const seal = await readSeal(started.daemon);
    seal.expiresAt = new Date(Date.now() + 10_000).toISOString();
    await started.daemon.secrets.put("plan", JSON.stringify(seal));
    started.issuer.setMode("network");
    const db = openDatabase(dataPaths(started.dataDir).databasePath);
    try {
      const kept = await providerAccountFor(db, started.daemon.secrets, "plan", { fetch: started.issuer.fetch, now: new Date() });
      if (!isHttpAccount(kept.account)) throw new Error("expected an http account");
      expect(kept.account.apiKey).toBe(ACCESS);
      expect((await readSeal(started.daemon)).refreshToken).toBe(REFRESH);
      const listed = await callMethod(started.daemon.socketPath, "account.list", {});
      expect(listed.accounts.find((item) => item.id === "plan")).toMatchObject({ status: "signed-in" });
      started.issuer.setMode("invalid_grant");
      const posts = started.issuer.tokenPosts;
      await expect(providerAccountFor(db, started.daemon.secrets, "plan", { fetch: started.issuer.fetch, now: new Date() })).rejects.toMatchObject({
        code: "unavailable",
      });
      expect(started.issuer.tokenPosts).toBe(posts + 1);
      expect((await callMethod(started.daemon.socketPath, "account.list", {})).accounts.find((item) => item.id === "plan")).toMatchObject({
        status: "needs-sign-in",
      });
      expect((await readSeal(started.daemon)).refreshToken).toBe(REFRESH);
      await expect(providerAccountFor(db, started.daemon.secrets, "plan", { fetch: started.issuer.fetch, now: new Date() })).rejects.toMatchObject({
        code: "unavailable",
      });
      expect(started.issuer.tokenPosts).toBe(posts + 1);
    } finally {
      db.close();
    }
  });
});

function brokenSignature(tokenValue: string): string {
  const parts = tokenValue.split(".");
  const header = parts[0];
  const payload = parts[1];
  const signature = parts[2];
  if (header === undefined || payload === undefined || signature === undefined || signature.length < 2) {
    throw new Error("bad token");
  }
  const first = signature.charAt(0) === "A" ? "B" : "A";
  return `${header}.${payload}.${first}${signature.slice(1)}`;
}

function token(key: TestKey, extra: Readonly<Record<string, unknown>>): string {
  return signIdToken(key, {
    iss: ISSUER,
    aud: ISSUED,
    sub: SUBJECT,
    iat: 1_700_000_100,
    exp: Math.floor(Date.now() / 1000) + 3_600,
    ...extra,
  });
}

function addParams(idToken: string) {
  return {
    kind: "chatgpt" as const,
    id: "plan",
    label: "Plan",
    clientId: ISSUED,
    accessToken: ACCESS,
    refreshToken: REFRESH,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    scopes: ["openid", "chatgpt.tokens.use.direct"],
    idToken,
  };
}

async function boot(key: TestKey) {
  const { home, dataDir } = tempHome();
  const lines: string[] = [];
  const issuer = createIssuer(key);
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    env: {},
    platform: "linux",
    fetch: issuer.fetch,
    stderr: (line) => {
      lines.push(line);
    },
  });
  running.push(daemon);
  return {
    home,
    dataDir,
    daemon,
    issuer,
    lines,
    options: { env: { MARU_HOME: dataDir }, home, stdinText: "passphrase-canary-9c2e-bb17", platform: "linux" as const },
  };
}

function signOptions(started: Awaited<ReturnType<typeof boot>>) {
  return {
    ...started.options,
    fetch: started.issuer.fetch,
    open: (url: string) => {
      started.issuer.setAuthorize(url);
      return false;
    },
    readPaste: () => {
      const authorize = started.issuer.authorizeUrl();
      const state = new URL(authorize).searchParams.get("state") ?? "";
      return callbackFor(authorize, { code: "test-code", state, client_id: ISSUED });
    },
  };
}

async function pair(started: Awaited<ReturnType<typeof boot>>): Promise<TestClient> {
  const key = newKey();
  const paired = await run(["device", "pair", "Test laptop"], started.options);
  expect(paired.exitCode).toBe(0);
  const code = /^code: (\S+)$/m.exec(paired.stdout)?.[1];
  if (code === undefined) throw new Error("no pairing code");
  const response = await pairOver(started.daemon.port, code, key);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { device: string };
  const client = await TestClient.connect(started.daemon.port);
  clients.push(client);
  expect((await client.hello(body.device, key, null)).ok).toBe(true);
  return client;
}

async function readSeal(daemon: RunningDaemon): Promise<{ refreshToken: string; expiresAt: string; accessToken: string } & Record<string, unknown>> {
  const raw = await daemon.secrets.get("plan");
  if (raw === null) throw new Error("missing seal");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("bad seal");
  const record = parsed as Record<string, unknown>;
  if (typeof record.refreshToken !== "string" || typeof record.expiresAt !== "string" || typeof record.accessToken !== "string") {
    throw new Error("bad seal");
  }
  return record as { refreshToken: string; expiresAt: string; accessToken: string } & Record<string, unknown>;
}

function accountRow(dataDir: string, id: string): { kind: string; clientId: string | null; subject: string | null } | undefined {
  const db = openDatabase(dataPaths(dataDir).databasePath);
  try {
    const row = db.prepare("SELECT kind, client_id, subject FROM accounts WHERE id = ?").get(id);
    if (row === undefined) return undefined;
    return {
      kind: String(row.kind),
      clientId: row.client_id === null || row.client_id === undefined ? null : String(row.client_id),
      subject: row.subject === null || row.subject === undefined ? null : String(row.subject),
    };
  } finally {
    db.close();
  }
}

async function treeBytes(dir: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const target = join(dir, entry.name);
    if (entry.isDirectory()) chunks.push(await treeBytes(target));
    else if (entry.isFile()) chunks.push(await readFile(target));
  }
  return Buffer.concat(chunks);
}

async function waitFor(ready: () => boolean | Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("timed out");
}
