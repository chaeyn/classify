import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import type { FetchLike } from "../providers/index.js";
import { signIdToken, testKey, type TestKey } from "./jwt.test-util.js";

const ISSUER = "https://auth.openai.com";
const API = "https://api.openai.com/v1";
const ISSUED = "oaiapp_testclient0001";
const SUBJECT = "subject-synthetic-0001";
const ACCESS = "test-access-token-canary-aaaaaaaaaaaaaaaa";
const REFRESH = "test-refresh-token-canary-bbbbbbbbbbbbbbbb";
const NEW_ACCESS = "test-access-token-canary-cccccccccccccc";
const NEW_REFRESH = "test-refresh-token-canary-dddddddddddddddd";
const BACKUP_KEY = "test-backup-key-canary-eeeeeeeeeeeeeeee";
const SHARING = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const PASSPHRASE = "passphrase-canary-9c2e-bb17";
const PLAN_MODEL = "gpt-plan-test";
const PLAN_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const running: RunningDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

type Reply = (call: ResponsesCall) => Response;

type ResponsesCall = {
  readonly bearer: string;
  readonly body: Record<string, unknown>;
};

function createOpenAi(key: TestKey) {
  let authorize = "";
  const replies: Reply[] = [];
  const calls: ResponsesCall[] = [];
  const refreshes: string[] = [];
  const route = (input: Parameters<FetchLike>[0], init: Parameters<FetchLike>[1]): Response => {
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
    if (url.startsWith(`${ISSUER}/api/accounts/oauth/token`)) {
      const params = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
      if (params.get("grant_type") === "refresh_token") {
        refreshes.push(params.get("refresh_token") ?? "");
        return json({ access_token: NEW_ACCESS, refresh_token: NEW_REFRESH, expires_in: 3600, scope: SHARING });
      }
      const nonce = new URL(authorize).searchParams.get("nonce") ?? "";
      const idToken = signIdToken(key, {
        iss: ISSUER,
        aud: ISSUED,
        sub: SUBJECT,
        iat: 1_700_000_000,
        exp: Math.floor(Date.now() / 1000) + 3_600,
        nonce,
      });
      return json({ access_token: ACCESS, refresh_token: REFRESH, id_token: idToken, expires_in: 3600, scope: SHARING });
    }
    const bearer = bearerOf(init);
    if (url === `${API}/models`) {
      if (bearer === BACKUP_KEY) return json({ data: [{ id: "backup-model" }] });
      return json({
        models: [
          {
            slug: PLAN_MODEL,
            display_name: "GPT Plan Test",
            visibility: "list",
            supported_reasoning_levels: PLAN_EFFORTS.map((effort) => ({ effort, description: effort })),
          },
          { slug: "gpt-hidden-test", display_name: "Hidden", visibility: "hide" },
        ],
      });
    }
    if (url === `${API}/responses`) {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>;
      const call = { bearer, body };
      calls.push(call);
      if (bearer === BACKUP_KEY) return stream([textEvent("from the backup")]);
      const reply = replies.shift();
      if (reply === undefined) return stream([textEvent("plan answer")]);
      return reply(call);
    }
    return json({ error: "no" }, 404);
  };
  const fetchImpl: FetchLike = (input, init) => Promise.resolve(route(input, init));
  return {
    fetch: fetchImpl,
    calls,
    refreshes,
    reply(...next: Reply[]) {
      replies.push(...next);
    },
    setAuthorize(url: string) {
      authorize = url;
    },
    authorizeUrl() {
      return authorize;
    },
  };
}

describe("ChatGPT plan in Maru's harness", () => {
  const key = testKey("RS256", "kid-chain");

  it("signs in, lists the plan's models, and answers a streamed turn that uses a Maru tool", async () => {
    const started = await boot(key);
    await signIn(started);
    const listed = await callMethod(started.daemon.socketPath, "account.list", {});
    expect(listed.accounts.find((item) => item.id === "plan")).toMatchObject({ kind: "chatgpt", status: "signed-in" });
    await waitFor(async () => {
      const models = await callMethod(started.daemon.socketPath, "model.list", { account: "plan" });
      return models.accounts[0]?.state === "fresh" && models.accounts[0].models.some((model) => model.id === PLAN_MODEL);
    });
    const models = await callMethod(started.daemon.socketPath, "model.list", { account: "plan" });
    expect(models.accounts[0]).toMatchObject({ builtIn: false });
    expect(models.accounts[0]?.models.map((model) => model.id)).toEqual(["gpt-6-2-sol", "gpt-6-1-sol", PLAN_MODEL]);

    started.openai.reply(
      () =>
        stream(
          [
            {
              type: "response.output_item.done",
              item: { type: "function_call", call_id: "call-1", name: "search", arguments: JSON.stringify({ query: "hello" }) },
            },
          ],
          "tool_use",
        ),
      () => stream([textEvent("plan answer")], "end", { "x-codex-primary-used-percent": "12", "x-codex-primary-window-minutes": "300" }),
    );
    const sent = await send(started.daemon.socketPath, "bot-plan", [{ account: "plan", model: PLAN_MODEL }], "hello");
    await waitFor(() => turnStatus(started.dataDir, sent.turn) === "done");
    expect(started.openai.calls).toHaveLength(2);
    const [first, second] = started.openai.calls;
    expect(first?.bearer).toBe(ACCESS);
    expect(first?.body).toMatchObject({ model: PLAN_MODEL, stream: true, store: false });
    expect(first?.body).not.toHaveProperty("max_output_tokens");
    expect(first?.body).not.toHaveProperty("temperature");
    expect(first?.body).not.toHaveProperty("previous_response_id");
    expect(typeof first?.body.instructions).toBe("string");
    const tools = first?.body.tools;
    expect(Array.isArray(tools) && tools.some((tool) => isNamed(tool, "search"))).toBe(true);
    expect(JSON.stringify(second?.body.input)).toContain("function_call_output");
    expect(assistantText(started.dataDir, "bot-plan")).toContain("plan answer");
    await waitFor(async () => {
      const after = await callMethod(started.daemon.socketPath, "account.list", {});
      return after.accounts.find((item) => item.id === "plan")?.usage?.windows[0]?.usedPercent === 12;
    });
  });

  it("offers every reasoning level the plan lists and sends the chosen one", async () => {
    const started = await boot(key);
    await signIn(started);
    await waitFor(async () => {
      const models = await callMethod(started.daemon.socketPath, "model.list", { account: "plan" });
      return models.accounts[0]?.state === "fresh";
    });
    const models = await callMethod(started.daemon.socketPath, "model.list", { account: "plan" });
    expect(models.accounts[0]?.models.find((model) => model.id === PLAN_MODEL)?.efforts).toEqual(PLAN_EFFORTS);
    await callMethod(started.daemon.socketPath, "settings.update", { key: "effort-max", effort: "max" });
    const sent = await send(started.daemon.socketPath, "bot-effort", [{ account: "plan", model: PLAN_MODEL }], "hello");
    await waitFor(() => turnStatus(started.dataDir, sent.turn) === "done");
    expect(started.openai.calls[0]?.body.reasoning).toEqual({ effort: "max" });
  });

  it("refreshes the plan token once after a 401 and answers with the new token", async () => {
    const started = await boot(key);
    await signIn(started);
    started.openai.reply(() => json({ error: { message: "the token expired" } }, 401));
    const sent = await send(started.daemon.socketPath, "bot-renew", [{ account: "plan", model: PLAN_MODEL }], "hello");
    await waitFor(() => turnStatus(started.dataDir, sent.turn) === "done");
    expect(started.openai.calls.map((call) => call.bearer)).toEqual([ACCESS, NEW_ACCESS]);
    expect(started.openai.refreshes).toEqual([REFRESH]);
    const listed = await callMethod(started.daemon.socketPath, "account.list", {});
    expect(listed.accounts.find((item) => item.id === "plan")).toMatchObject({ status: "signed-in" });
    expect(assistantText(started.dataDir, "bot-renew")).toContain("plan answer");
  });

  it("falls to the next entry on a second 401 and on the plan's usage limit", async () => {
    const started = await boot(key);
    await signIn(started);
    await callMethod(started.daemon.socketPath, "account.add", {
      kind: "api-key",
      id: "backup",
      label: "Backup",
      provider: "openai",
      apiKey: BACKUP_KEY,
    });
    started.openai.reply(
      () => json({ error: { code: "subscription_sharing_usage_limit_exceeded", message: "usage limit" } }, 429),
    );
    const limited = await send(started.daemon.socketPath, "bot-limit", [
      { account: "plan", model: PLAN_MODEL },
      { account: "backup", model: "backup-model" },
    ], "hello");
    await waitFor(() => turnStatus(started.dataDir, limited.turn) === "done");
    expect(started.openai.calls.map((call) => call.bearer)).toEqual([ACCESS, BACKUP_KEY]);
    expect(started.openai.refreshes).toEqual([]);
    const afterLimit = await callMethod(started.daemon.socketPath, "account.list", {});
    expect(afterLimit.accounts.find((item) => item.id === "plan")).toMatchObject({ status: "usage-limit-reached" });
    expect(assistantText(started.dataDir, "bot-limit")).toContain("from the backup");

    clearLimit(started.dataDir, "plan");
    started.openai.calls.splice(0);
    started.openai.reply(
      () => json({ error: { message: "the token expired" } }, 401),
      () => json({ error: { code: "subscription_sharing_invalid_user", message: "invalid user" } }, 401),
    );
    const rejected = await send(started.daemon.socketPath, "bot-rejected", [
      { account: "plan", model: PLAN_MODEL },
      { account: "backup", model: "backup-model" },
    ], "hello");
    await waitFor(() => turnStatus(started.dataDir, rejected.turn) === "done");
    expect(started.openai.calls.map((call) => call.bearer)).toEqual([ACCESS, NEW_ACCESS, BACKUP_KEY]);
    expect(started.openai.refreshes).toEqual([REFRESH]);
    const afterReject = await callMethod(started.daemon.socketPath, "account.list", {});
    expect(afterReject.accounts.find((item) => item.id === "plan")).toMatchObject({ status: "needs-sign-in" });
    expect(assistantText(started.dataDir, "bot-rejected")).toContain("from the backup");
  });
});

async function boot(key: TestKey) {
  const { home, dataDir } = tempHome();
  const openai = createOpenAi(key);
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    env: {},
    platform: "linux",
    fetch: openai.fetch,
    stderr: () => undefined,
  });
  running.push(daemon);
  return {
    home,
    dataDir,
    daemon,
    openai,
    options: { env: { MARU_HOME: dataDir }, home, stdinText: PASSPHRASE, platform: "linux" as const },
  };
}

async function signIn(started: Awaited<ReturnType<typeof boot>>): Promise<void> {
  expect((await run(["unlock"], started.options)).exitCode).toBe(0);
  const signed = await run(["account", "signin", "plan", "--label", "Plan"], {
    ...started.options,
    fetch: started.openai.fetch,
    open: (url: string) => {
      started.openai.setAuthorize(url);
      return false;
    },
    readPaste: () => {
      const authorize = started.openai.authorizeUrl();
      const redirect = new URL(authorize).searchParams.get("redirect_uri") ?? "";
      const callback = new URL(redirect);
      callback.searchParams.set("code", "test-code");
      callback.searchParams.set("state", new URL(authorize).searchParams.get("state") ?? "");
      callback.searchParams.set("client_id", ISSUED);
      return callback.toString();
    },
  });
  expect(signed.exitCode).toBe(0);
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

function textEvent(text: string): Record<string, unknown> {
  return { type: "response.output_text.delta", delta: text };
}

function stream(events: readonly Record<string, unknown>[], stop: "end" | "tool_use" = "end", headers: Record<string, string> = {}): Response {
  const completed = {
    type: "response.completed",
    response: { status: "completed", usage: { input_tokens: 3, output_tokens: 2 }, stop },
  };
  const frames = [...events, completed].map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`);
  return new Response(frames.join(""), { status: 200, headers: { "content-type": "text/event-stream", ...headers } });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function urlOf(input: Parameters<FetchLike>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function bearerOf(init: Parameters<FetchLike>[1]): string {
  const headers = new Headers(init?.headers);
  return (headers.get("authorization") ?? "").replace(/^Bearer /, "");
}

function isNamed(tool: unknown, name: string): boolean {
  return typeof tool === "object" && tool !== null && (tool as { name?: unknown }).name === name;
}

function withDb<T>(dataDir: string, work: (db: ReturnType<typeof openDatabase>) => T): T {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    return work(db);
  } finally {
    db.close();
  }
}

function turnStatus(dataDir: string, turnId: string): string | null {
  return withDb(dataDir, (db) => {
    const row = db.prepare("SELECT status FROM turns WHERE id = ?").get(turnId);
    return row !== undefined && typeof row.status === "string" ? row.status : null;
  });
}

function assistantText(dataDir: string, botId: string): string {
  return withDb(dataDir, (db) =>
    db
      .prepare("SELECT text FROM messages WHERE author_bot_id = ? AND text IS NOT NULL ORDER BY seq")
      .all(botId)
      .map((row) => (typeof row.text === "string" ? row.text : ""))
      .join("\n"),
  );
}

function clearLimit(dataDir: string, id: string): void {
  withDb(dataDir, (db) => {
    db.prepare("UPDATE accounts SET status = 'signed-in', skip_until = NULL, error = NULL WHERE id = ?").run(id);
    db.prepare("DELETE FROM entry_skips WHERE account_id = ?").run(id);
  });
}

async function waitFor(ready: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await ready()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  }
  throw new Error("timed out");
}
