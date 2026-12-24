import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { newKey, pairOver, TestClient } from "../protocol/test-client.test-util.js";
import { closeAgentProcesses, setAgentRuntime, agentProvider } from "../providers/agent/index.js";
import {
  classifyResponses,
  ProviderError,
  type FetchLike,
  type ModelEvent,
  type Provider,
  type ProviderAccount,
} from "../providers/index.js";
import { signIdToken, testKey, type TestKey } from "./jwt.test-util.js";

const ISSUER = "https://auth.openai.com";
const ISSUED = "oaiapp_testclient0001";
const SUBJECT = "subject-synthetic-0001";
const ACCESS = "test-access-token-canary-aaaaaaaaaaaaaaaa";
const REFRESH = "test-refresh-token-canary-bbbbbbbbbbbbbbbb";
const SHARING = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const PASSPHRASE = "passphrase-canary-9c2e-bb17";
const FAKE = fileURLToPath(new URL("../providers/agent/fake-agent.ts", import.meta.url));
const PAST = "2020-01-01T00:00:00.000Z";

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];
const dirs: string[] = [];

afterEach(async () => {
  setAgentRuntime(null);
  await closeAgentProcesses();
  for (const client of clients.splice(0)) client.close();
  for (const daemon of running.splice(0)) await daemon.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempHomes();
});

describe("subscription account states", () => {
  const key = testKey("RS256", "kid-states");

  it("reports both kinds, drops the sealed entry on sign-out, and falls to the next entry", async () => {
    const fakeDir = mkdtempSync(join(tmpdir(), "classify-fake-"));
    dirs.push(fakeDir);
    setAgentRuntime({ command: [process.execPath, FAKE], env: { CLASSIFY_FAKE_DIR: fakeDir }, idleMs: 60_000 });
    const calls: string[] = [];
    let planMode: "limit" | "ok" = "limit";
    const started = await boot(key, (_db, _secrets, accountId) => {
      calls.push(accountId);
      if (accountId === "plan") {
        const provider = planMode === "limit" ? failing("subscription_sharing_usage_limit_exceeded", 429) : answer("responses");
        return Promise.resolve({ provider, account: planAccount(accountId) });
      }
      if (accountId === "plan-share") {
        return Promise.resolve({
          provider: failing("subscription_sharing_user_not_eligible", 403),
          account: planAccount(accountId),
        });
      }
      if (accountId === "claude") {
        return Promise.resolve({ provider: agentProvider, account: { id: accountId, provider: "claude", wire: "agent" } });
      }
      return Promise.resolve({ provider: answer("messages"), account: backupAccount(accountId) });
    });
    const client = await pair(started);
    expect((await run(["unlock"], started.options)).exitCode).toBe(0);
    const listed: string[] = [];

    expect((await run(["account", "signin", "plan", "--label", "Plan"], signOptions(started))).exitCode).toBe(0);
    const signedIn = await callMethod(started.daemon.socketPath, "account.list", {});
    expect(signedIn.accounts.find((item) => item.id === "plan")).toMatchObject({
      kind: "chatgpt",
      status: "signed-in",
      clientId: ISSUED,
    });
    listed.push((await run(["account", "ls"], started.options)).stdout);
    expect(listed.at(-1)).toContain(`plan  chatgpt  ${ISSUED}  Plan  signed in`);

    const beforeRemove = client.events.filter((event) => event.event === "account").length;
    expect((await run(["account", "rm", "plan"], started.options)).exitCode).toBe(0);
    const signedOut = await callMethod(started.daemon.socketPath, "account.list", {});
    expect(signedOut.accounts.find((item) => item.id === "plan")).toMatchObject({
      kind: "chatgpt",
      status: "signed-out",
      clientId: ISSUED,
    });
    expect(await started.daemon.secrets.get("plan")).toBeNull();
    const removal = await client.waitFor(
      (event) =>
        event.event === "account" &&
        event.data.change === "upsert" &&
        event.data.account.id === "plan" &&
        event.data.account.status === "signed-out",
    );
    expect(removal.data).toMatchObject({ change: "upsert", account: { id: "plan", status: "signed-out", clientId: ISSUED } });
    const accountEvents = client.events.filter((event) => event.event === "account").length;
    expect(accountEvents).toBeGreaterThan(beforeRemove);
    expect((await run(["account", "rm", "plan"], started.options)).exitCode).toBe(0);
    expect(client.events.filter((event) => event.event === "account")).toHaveLength(accountEvents);
    listed.push((await run(["account", "ls"], started.options)).stdout);
    expect(listed.at(-1)).toContain("signed out");
    expect(listed.at(-1)).toContain(ISSUED);

    expect((await run(["account", "signin", "plan", "--label", "Plan"], signOptions(started))).exitCode).toBe(0);
    await callMethod(started.daemon.socketPath, "account.add", shareParams(token(key)));
    const claude = await callMethod(started.daemon.socketPath, "account.add", {
      kind: "subscription",
      id: "claude",
      label: "Claude",
      engine: "claude",
    });
    expect(claude).toMatchObject({ kind: "subscription", engine: "claude", status: "signed-in" });
    await waitFor(async () => {
      const models = await callMethod(started.daemon.socketPath, "model.list", { account: "claude" });
      return models.accounts[0]?.models.some((model) => model.id === "synthetic-claude") === true;
    });
    writeFileSync(join(fakeDir, "auth"), "unauthenticated\n");
    const signedOutClaude = await callMethod(started.daemon.socketPath, "account.add", {
      kind: "subscription",
      id: "claude-out",
      label: "Out",
      engine: "claude",
    });
    expect(signedOutClaude).toMatchObject({ kind: "subscription", status: "signed-out" });
    await waitFor(async () => {
      const models = await callMethod(started.daemon.socketPath, "model.list", { account: "claude-out" });
      return models.accounts[0]?.state === "failed" && models.accounts[0].error === "signed out";
    });
    await callMethod(started.daemon.socketPath, "account.add", {
      kind: "api-key",
      id: "backup",
      label: "Backup",
      provider: "anthropic",
      apiKey: "backup-key",
    });
    listed.push((await run(["account", "ls"], started.options)).stdout);
    expect(listed.at(-1)).toContain("claude  subscription  claude  Claude  signed in");
    expect(listed.at(-1)).toContain("claude-out  subscription  claude  Out  signed out");

    const limitBot = await send(started.daemon.socketPath, "bot-limit", [
      { account: "plan", model: "gpt-6.1-sol" },
      { account: "backup", model: "backup-model" },
    ], "hello");
    await waitFor(() => turnStatus(started.dataDir, limitBot.turn) === "done");
    expect(calls).toEqual(["plan", "backup"]);
    const limited = await callMethod(started.daemon.socketPath, "account.list", {});
    expect(limited.accounts.find((item) => item.id === "plan")).toMatchObject({ status: "usage-limit-reached" });
    listed.push((await run(["account", "ls"], started.options)).stdout);
    expect(listed.at(-1)).toContain("usage limit reached");

    calls.splice(0);
    const shareBot = await send(started.daemon.socketPath, "bot-share", [
      { account: "plan-share", model: "gpt-6.1-sol" },
      { account: "backup", model: "backup-model" },
    ], "hello");
    await waitFor(() => turnStatus(started.dataDir, shareBot.turn) === "done");
    expect(calls).toEqual(["plan-share", "backup"]);
    const shared = await callMethod(started.daemon.socketPath, "account.list", {});
    expect(shared.accounts.find((item) => item.id === "plan-share")).toMatchObject({ status: "plan-sharing-not-granted" });
    listed.push((await run(["account", "ls"], started.options)).stdout);
    expect(listed.at(-1)).toContain("plan sharing not granted");

    calls.splice(0);
    const claudeBot = await send(started.daemon.socketPath, "bot-claude", [
      { account: "claude", model: "synthetic-claude" },
      { account: "backup", model: "backup-model" },
    ], "CLASSIFY_FAKE_FAIL");
    await waitFor(() => turnStatus(started.dataDir, claudeBot.turn) === "done");
    expect(calls).toEqual(["claude", "backup"]);
    const expired = await callMethod(started.daemon.socketPath, "account.list", {});
    expect(expired.accounts.find((item) => item.id === "claude")).toMatchObject({
      kind: "subscription",
      status: "needs-sign-in",
    });
    listed.push((await run(["account", "ls"], started.options)).stdout);
    expect(listed.at(-1)).toContain("claude  subscription  claude  Claude  needs sign-in");

    expireSkip(started.dataDir, "plan");
    const presented = await callMethod(started.daemon.socketPath, "account.list", {});
    expect(presented.accounts.find((item) => item.id === "plan")).toMatchObject({ status: "signed-in" });
    expect(rawStatus(started.dataDir, "plan")).toBe("usage-limit-reached");
    planMode = "ok";
    calls.splice(0);
    const again = await send(started.daemon.socketPath, "bot-again", [
      { account: "plan", model: "gpt-6.1-sol" },
      { account: "backup", model: "backup-model" },
    ], "again");
    await waitFor(() => turnStatus(started.dataDir, again.turn) === "done");
    expect(calls[0]).toBe("plan");
    expect(rawStatus(started.dataDir, "plan")).toBe("signed-in");

    const log = await readFile(join(started.dataDir, "logs", "daemon.log"), "utf8").catch(() => "");
    const rendered = [
      listed.join("\n"),
      JSON.stringify(client.events),
      JSON.stringify(await callMethod(started.daemon.socketPath, "account.list", {})),
      log,
      (await treeBytes(started.dataDir)).toString("latin1"),
    ].join("\n");
    expect(rendered).not.toContain(ACCESS);
    expect(rendered).not.toContain(REFRESH);
    expect(rendered).not.toContain(started.issuer.lastIdToken);
    expect(listed.join("\n")).toContain("signed out");
    expect(listed.join("\n")).toContain("signed in");
    expect(listed.join("\n")).toContain("needs sign-in");
    expect(listed.join("\n")).toContain("plan sharing not granted");
    expect(listed.join("\n")).toContain("usage limit reached");
  });
});

function planAccount(id: string): ProviderAccount {
  return { id, provider: "openai", wire: "responses", baseUrl: "https://api.openai.com/v1", apiKey: "scripted", plan: true };
}

function backupAccount(id: string): ProviderAccount {
  return { id, provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "backup-key" };
}

function failing(code: string, status: number): Provider {
  const error = new ProviderError("responses", code, status, {}, { error: { code, message: code } });
  return {
    wire: "responses",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: () => ({
      [Symbol.asyncIterator](): AsyncIterator<ModelEvent> {
        return { next: () => Promise.reject(error) };
      },
    }),
    classify: classifyResponses,
  };
}

function answer(wire: "responses" | "messages"): Provider {
  const done: ModelEvent = { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined };
  const text: ModelEvent = { type: "text", text: "from the next model" };
  return {
    wire,
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: () => ({
      [Symbol.asyncIterator](): AsyncIterator<ModelEvent> {
        const list = [text, done];
        let index = 0;
        return {
          next: () => {
            const value = list[index];
            if (value === undefined) return Promise.resolve({ done: true, value: undefined });
            index += 1;
            return Promise.resolve({ done: false, value });
          },
        };
      },
    }),
    classify: () => ({ failure: "network", action: "retry", retryAfterSeconds: null, message: "unused" }),
  };
}

async function send(
  socketPath: string,
  id: string,
  chain: readonly { readonly account: string; readonly model: string }[],
  text: string,
): Promise<{ turn: string }> {
  await callMethod(socketPath, "bot.create", { id, name: id, chain: [...chain] });
  await callMethod(socketPath, "bot.update", { id, key: `${id}-handoff`, handoff: "off" });
  const listed = await callMethod(socketPath, "bot.list", {});
  const conversation = listed.conversations.find((item) => item.bot === id && item.kind === "main");
  if (conversation === undefined) throw new Error("no conversation");
  return callMethod(socketPath, "conversation.send", { conversation: conversation.id, id: `${id}-msg`, text });
}

function createIssuer(key: TestKey) {
  let authorize = "";
  let lastIdToken = "";
  const fetchImpl: FetchLike = (input, init) => {
    const url = urlOf(input);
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
      const nonce = authorize.length === 0 ? "" : (new URL(authorize).searchParams.get("nonce") ?? "");
      const idToken = signIdToken(key, {
        iss: ISSUER,
        aud: ISSUED,
        sub: SUBJECT,
        iat: 1_700_000_000,
        exp: Math.floor(Date.now() / 1000) + 3_600,
        nonce,
      });
      lastIdToken = idToken;
      return json({
        access_token: ACCESS,
        refresh_token: REFRESH,
        id_token: idToken,
        expires_in: 3600,
        token_type: "Bearer",
        scope: SHARING,
      });
    }
    return json({ error: "no" }, 404);
  };
  return {
    fetch: fetchImpl,
    get lastIdToken() {
      return lastIdToken;
    },
    setAuthorize(url: string) {
      authorize = url;
    },
    authorizeUrl() {
      return authorize;
    },
  };
}

function token(key: TestKey): string {
  return signIdToken(key, {
    iss: ISSUER,
    aud: ISSUED,
    sub: SUBJECT,
    iat: 1_700_000_100,
    exp: Math.floor(Date.now() / 1000) + 3_600,
  });
}

function shareParams(idToken: string) {
  return {
    kind: "chatgpt" as const,
    id: "plan-share",
    label: "Share",
    clientId: ISSUED,
    accessToken: ACCESS,
    refreshToken: REFRESH,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    scopes: ["openid", "chatgpt.tokens.use.direct"],
    idToken,
  };
}

async function boot(key: TestKey, loadProvider: Parameters<typeof startDaemon>[0]["loadProvider"]) {
  const { home, dataDir } = tempHome();
  const issuer = createIssuer(key);
  const lines: string[] = [];
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    env: {},
    platform: "linux",
    fetch: issuer.fetch,
    ...(loadProvider === undefined ? {} : { loadProvider }),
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
    options: { env: { MARU_HOME: dataDir }, home, stdinText: PASSPHRASE, platform: "linux" as const },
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

function callbackFor(authorize: string, query: Record<string, string>): string {
  const redirect = new URL(authorize).searchParams.get("redirect_uri");
  if (redirect === null) throw new Error("the authorize URL has no redirect");
  const url = new URL(redirect);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  return url.toString();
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

function urlOf(input: Parameters<FetchLike>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

function turnStatus(dataDir: string, turnId: string): string | null {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(turnId);
    if (row === undefined) return null;
    const status = row.status;
    return typeof status === "string" ? status : null;
  } finally {
    db.close();
  }
}

function rawStatus(dataDir: string, id: string): string {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    const row = db.prepare("SELECT status FROM accounts WHERE id = ?").get(id);
    if (row === undefined || typeof row.status !== "string") throw new Error("no account");
    return row.status;
  } finally {
    db.close();
  }
}

function expireSkip(dataDir: string, id: string): void {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    db.prepare("UPDATE accounts SET skip_until = ? WHERE id = ?").run(PAST, id);
    db.prepare("UPDATE entry_skips SET skip_until = ? WHERE account_id = ?").run(PAST, id);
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
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    if (await ready()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  }
  throw new Error("timed out");
}
