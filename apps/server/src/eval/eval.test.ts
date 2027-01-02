import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EvalJob, MethodName, Params, Result } from "@chaeyn/classify-protocol";
import { callMethod, requestDaemon } from "../cli/client.js";
import { DaemonError } from "../daemon/errors.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { newKey, pairOver, TestClient } from "../protocol/test-client.test-util.js";
import type { FetchLike } from "../providers/index.js";
import { filesHolding } from "../test/files-holding.test-util.js";
import {
  BOT_TURN_BASELINE_CASES,
  BOT_TURN_BASELINE_REVISION,
  BOT_TURN_BASELINE_SHA256,
  BOT_TURN_CANDIDATE_CASES,
  BOT_TURN_CANDIDATE_REVISION,
  BOT_TURN_CANDIDATE_SHA256,
  BOT_TURN_DESTINATION,
  BOT_TURN_MODEL,
  BOT_TURN_PSTACK_SHA256,
  BOT_TURN_PSTACK_VERSION,
  BOT_TURN_PURPOSE,
  BOT_TURN_SCORING_REVISION,
  BOT_TURN_TRIALS,
  PSTACK_GUIDANCE_SECTION,
  type EvalCase,
  type EvalExpect,
} from "./fixtures.js";

const CANARY = "sk-test-canary-7f3a9c2e1b84d0aa91";
const PASSPHRASE = "passphrase-canary-9c2e-bb17";
const ACCOUNT = "acct-gateway";
const OTHER_ACCOUNT = "acct-other";
const GATEWAY_ORIGIN = "https://apis.opengateway.ai";

interface AccountShape {
  readonly provider: "openai-compatible" | "anthropic";
  readonly baseUrl: string;
}

const OPENAI_COMPATIBLE_SHAPE: AccountShape = { provider: "openai-compatible", baseUrl: BOT_TURN_DESTINATION };
const ANTHROPIC_SHAPE: AccountShape = { provider: "anthropic", baseUrl: GATEWAY_ORIGIN };
const ACCOUNT_SHAPES: readonly AccountShape[] = [OPENAI_COMPATIBLE_SHAPE, ANTHROPIC_SHAPE];

const running: RunningDaemon[] = [];
const clients: TestClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const daemon of running.splice(0)) await daemon.close();
  removeTempHomes();
});

interface FakeCall {
  readonly method: string;
  readonly url: string;
  readonly path: string;
  readonly authorization: string | null;
  readonly apiKey: string | null;
  readonly body: unknown;
  readonly redirect: string | undefined;
}

type FakeResponder = (call: FakeCall, init: RequestInit | undefined) => Promise<Response> | Response;

interface FakeProvider {
  readonly fetch: FetchLike;
  readonly calls: FakeCall[];
  setResponder(responder: FakeResponder | undefined): void;
}

function httpUrl(input: Parameters<FetchLike>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function modelsResponse(): Response {
  return new Response(JSON.stringify({ data: [{ id: BOT_TURN_MODEL, object: "model" }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const CASE_BY_PROMPT = new Map<string, EvalCase>();
for (const item of BOT_TURN_BASELINE_CASES) CASE_BY_PROMPT.set(item.prompt, item);
for (const item of BOT_TURN_CANDIDATE_CASES) CASE_BY_PROMPT.set(item.prompt, item);

function expectedAction(expect: EvalExpect): { readonly name: string; readonly arguments: Record<string, unknown> } | null {
  switch (expect.kind) {
    case "reply":
      return null;
    case "tool": {
      const tool = typeof expect.tool === "string" ? expect.tool : (expect.tool[0] ?? "write");
      if (tool === "read") return { name: "read", arguments: { path: expect.path ?? "report.md" } };
      if (tool === "search") return { name: "search", arguments: { query: "budget" } };
      if (tool === "write") return { name: "write", arguments: { path: expect.path ?? "notes/friday.md", text: "ok" } };
      if (tool === "edit") return { name: "edit", arguments: { path: expect.path ?? "notes/plan.md", old: "draft", new: "final" } };
      return { name: tool, arguments: {} };
    }
    case "skill":
      return { name: "read", arguments: { path: `skill:${expect.skill}` } };
    case "guide": {
      const guide = typeof expect.guide === "string" ? expect.guide : (expect.guide[0] ?? "why");
      return { name: "read", arguments: { path: `skill:pstack/${guide}` } };
    }
    case "classify":
    case "classify-or-tool":
      return { name: "shell", arguments: { command: `classify ${expect.subcommand}` } };
    case "html":
      return { name: "write", arguments: { path: "page.html", text: "<!doctype html>" } };
    default: {
      const unreachable: never = expect;
      void unreachable;
      return null;
    }
  }
}

function chatReply(prompt: string | null): Response {
  const item = prompt === null ? undefined : CASE_BY_PROMPT.get(prompt);
  const action = item === undefined ? { name: "read", arguments: { path: "never.md" } } : expectedAction(item.expect);
  const chunks: string[] = [];
  if (action === null) {
    chunks.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "ok" }, finish_reason: null }] })}\n\n`);
    chunks.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
  } else {
    chunks.push(
      `data: ${JSON.stringify({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call-1",
                  type: "function",
                  function: { name: action.name, arguments: JSON.stringify(action.arguments) },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      })}\n\n`,
    );
    chunks.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
  }
  chunks.push(
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 8, prompt_tokens_details: { cached_tokens: 0 } } })}\n\n`,
  );
  chunks.push("data: [DONE]\n\n");
  return new Response(chunks.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function lastUserPrompt(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const messages = (body as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const entry = messages[index] as { role?: unknown; content?: unknown };
    if (entry.role === "user" && typeof entry.content === "string") return entry.content;
  }
  return null;
}

function defaultResponse(call: FakeCall): Response {
  if (call.method === "GET" && call.path === "/v1/models") return modelsResponse();
  if (call.method === "POST" && call.path === "/v1/chat/completions") return chatReply(lastUserPrompt(call.body));
  return new Response("not found", { status: 404 });
}

function createFake(initial?: FakeResponder): FakeProvider {
  const calls: FakeCall[] = [];
  let responder: FakeResponder | undefined = initial;
  const fetchImpl: FetchLike = async (input, init) => {
    const url = new URL(httpUrl(input));
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null;
    const call: FakeCall = {
      method: init?.method ?? "GET",
      url: url.href,
      path: url.pathname,
      authorization: headers.get("authorization"),
      apiKey: headers.get("x-api-key"),
      body,
      redirect: init?.redirect,
    };
    calls.push(call);
    if (responder !== undefined) return responder(call, init);
    return defaultResponse(call);
  };
  return {
    fetch: fetchImpl,
    calls,
    setResponder(next) {
      responder = next;
    },
  };
}

function gate(): { readonly promise: Promise<void>; release(): void } {
  let release = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    release = () => {
      resolve();
    };
  });
  return { promise, release };
}

function blockingResponse(wait: Promise<void>, init: RequestInit | undefined): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const signal = init?.signal;
    const onAbort = (): void => {
      const error = new Error("aborted");
      error.name = "AbortError";
      reject(error);
    };
    if (signal?.aborted === true) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    void wait.then(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(new Response("late", { status: 500 }));
    });
  });
}

function errorResponse(status: number, type: string, message: string, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify({ error: { type, message } }), {
    status,
    headers: { "content-type": "application/json", ...(headers ?? {}) },
  });
}

function streamErrorResponse(type: string, message: string): Response {
  return new Response(`data: ${JSON.stringify({ error: { type, message } })}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  throw new Error("timed out waiting for a condition");
}

interface Booted {
  readonly daemon: RunningDaemon;
  readonly fake: FakeProvider;
  readonly home: string;
  readonly dataDir: string;
  readonly lines: string[];
}

async function startOn(home: string, dataDir: string, fake: FakeProvider, lines: string[], now?: () => Date): Promise<RunningDaemon> {
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    env: {},
    platform: "linux",
    fetch: fake.fetch,
    stderr: (line) => {
      lines.push(line);
    },
    ...(now === undefined ? {} : { now }),
  });
  running.push(daemon);
  return daemon;
}

async function boot(options: { readonly now?: () => Date; readonly seedAccount?: boolean; readonly shape?: AccountShape } = {}): Promise<Booted> {
  const { home, dataDir } = tempHome();
  const fake = createFake();
  const lines: string[] = [];
  const daemon = await startOn(home, dataDir, fake, lines, options.now);
  await daemon.secrets.unlock(PASSPHRASE);
  if (options.seedAccount !== false) {
    const shape = options.shape ?? OPENAI_COMPATIBLE_SHAPE;
    await callMethod(daemon.socketPath, "account.add", {
      kind: "api-key",
      id: ACCOUNT,
      label: "OpenGateway",
      provider: shape.provider,
      apiKey: CANARY,
      baseUrl: shape.baseUrl,
    });
    await waitFor(() => fake.calls.some((call) => call.method === "GET" && call.path === "/v1/models"));
    await new Promise((resolve) => {
      setTimeout(resolve, 15);
    });
    fake.calls.length = 0;
  }
  return { daemon, fake, home, dataDir, lines };
}

async function connectDevice(daemon: RunningDaemon, kind: "client" | "joined" = "client", name = "test-box"): Promise<{ readonly client: TestClient; readonly device: string }> {
  const issued = await callMethod(daemon.socketPath, "device.add", { name, kind, key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const key = newKey();
  const paired = await pairOver(daemon.port, issued.code, key);
  const { device } = (await paired.json()) as { device: string };
  const client = await TestClient.connect(daemon.port);
  clients.push(client);
  const hello = await client.hello(device, key, null);
  if (!hello.ok) throw new Error(`hello failed: ${hello.error.code}`);
  return { client, device };
}

async function clientOk<M extends MethodName>(client: TestClient, method: M, params: Params<M>): Promise<Result<M>> {
  const frame = await client.call(method, params);
  if (!frame.ok) throw new Error(`${method}: ${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

async function clientError<M extends MethodName>(client: TestClient, method: M, params: Params<M>): Promise<{ readonly code: string; readonly message: string }> {
  const frame = await client.call(method, params);
  if (frame.ok) throw new Error(`${method} unexpectedly succeeded`);
  return frame.error;
}

async function localError(promise: Promise<unknown>): Promise<{ readonly code: string; readonly message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DaemonError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("expected the call to fail");
}

async function waitForState(daemon: RunningDaemon, id: string, states: readonly EvalJob["state"][], timeoutMs = 30_000): Promise<EvalJob> {
  const deadline = Date.now() + timeoutMs;
  let last: EvalJob | null = null;
  while (Date.now() < deadline) {
    last = await callMethod(daemon.socketPath, "eval.botTurn.get", { id });
    if (states.includes(last.state)) return last;
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
  throw new Error(`job ${id} stayed ${last?.state ?? "unknown"}`);
}

async function approveFromDevice(daemon: RunningDaemon, id: string): Promise<EvalJob> {
  const { client } = await connectDevice(daemon);
  return clientOk(client, "eval.botTurn.decide", { id, decision: "approve", key: `k-approve-${id}` });
}

function withDb<T>(dataDir: string, fn: (db: ReturnType<typeof openDatabase>) => T): T {
  const db = openDatabase(join(dataDir, DATABASE_FILENAME));
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

describe("scoped bot-turn evaluations", () => {
  it.each(ACCOUNT_SHAPES)("runs the pinned 55 baseline and 59 candidate cases through a stored $provider OpenGateway account and sanitizes the result", async (shape) => {
    const world = await boot({ shape });
    const created = await callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: ACCOUNT, key: "k-request-1" });
    expect(created).toMatchObject({
      state: "pending",
      purpose: BOT_TURN_PURPOSE,
      principal: "local",
      account: ACCOUNT,
      provider: "OpenGateway",
      model: BOT_TURN_MODEL,
      destination: BOT_TURN_DESTINATION,
      baselineRevision: BOT_TURN_BASELINE_REVISION,
      baselineSha256: BOT_TURN_BASELINE_SHA256,
      candidateRevision: BOT_TURN_CANDIDATE_REVISION,
      candidateSha256: BOT_TURN_CANDIDATE_SHA256,
      scoringRevision: BOT_TURN_SCORING_REVISION,
      pstackVersion: BOT_TURN_PSTACK_VERSION,
      pstackSha256: BOT_TURN_PSTACK_SHA256,
      budget: { trials: 342, steps: 2395, stepsPerTrial: 7, probes: 1 },
      progress: { trialsUsed: 0, stepsUsed: 0, probesUsed: 0, authQuotaFailures: 0 },
      result: null,
    });
    expect(Date.parse(created.expiresAt) - Date.parse(created.createdAt)).toBe(30 * 60_000);
    const replayed = await callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: ACCOUNT, key: "k-request-1" });
    expect(replayed.id).toBe(created.id);

    const self = await localError(callMethod(world.daemon.socketPath, "eval.botTurn.decide", { id: created.id, decision: "approve", key: "k-self" }));
    expect(self.code).toBe("forbidden");
    const noApproval = await localError(callMethod(world.daemon.socketPath, "eval.botTurn.run", { id: created.id, account: ACCOUNT }));
    expect(noApproval.code).toBe("forbidden");
    expect(world.fake.calls).toHaveLength(0);

    const approver = await connectDevice(world.daemon);
    const approved = await clientOk(approver.client, "eval.botTurn.decide", { id: created.id, decision: "approve", key: "k-approve-1" });
    expect(approved).toMatchObject({ state: "approved", decidedBy: `device:${approver.device}` });
    const decidedAgain = await clientOk(approver.client, "eval.botTurn.decide", { id: created.id, decision: "approve", key: "k-approve-2" });
    expect(decidedAgain.state).toBe("approved");
    const flip = await clientError(approver.client, "eval.botTurn.decide", { id: created.id, decision: "deny", key: "k-deny-1" });
    expect(flip.code).toBe("conflict");

    const started = await callMethod(world.daemon.socketPath, "eval.botTurn.run", { id: created.id, account: ACCOUNT });
    expect(started.state).toBe("running");
    const done = await waitForState(world.daemon, created.id, ["completed"], 60_000);
    expect(done.progress).toEqual({ trialsUsed: 342, stepsUsed: 343, probesUsed: 1, authQuotaFailures: 0 });
    expect(done.stopReason).toBeNull();
    const result = done.result;
    if (result === null) throw new Error("the completed job has no result");
    expect(result.provider).toBe("OpenGateway");
    expect(result.model).toBe(BOT_TURN_MODEL);
    expect(result.purpose).toBe(BOT_TURN_PURPOSE);
    expect(result.conditions.map((condition) => condition.condition)).toEqual(["baseline", "candidate"]);
    const baseline = result.conditions[0];
    const candidate = result.conditions[1];
    if (baseline === undefined || candidate === undefined) throw new Error("missing conditions");
    expect(baseline.cases).toBe(55);
    expect(baseline.trials).toBe(55 * BOT_TURN_TRIALS);
    expect(baseline.correct).toBe(55 * BOT_TURN_TRIALS);
    expect(baseline.guideIdentifiers).toEqual([]);
    expect(candidate.cases).toBe(59);
    expect(candidate.trials).toBe(59 * BOT_TURN_TRIALS);
    expect(candidate.correct).toBe(59 * BOT_TURN_TRIALS);
    expect(candidate.guideIdentifiers).toEqual(["architect", "why"]);
    expect(candidate.caseScores.find((item) => item.id === "guidance-why")?.guides).toEqual(["why"]);
    expect(candidate.caseScores.find((item) => item.id === "guidance-design")?.guides).toEqual(["architect"]);
    expect(result.usage.input).toBeGreaterThan(0);
    expect(result.usage.output).toBeGreaterThan(0);
    expect(result.usage.costUsd).toBeNull();
    expect(baseline.usage.input).toBeGreaterThan(0);
    expect(candidate.usage.input).toBeGreaterThan(baseline.usage.input);

    const postCalls = world.fake.calls.filter((call) => call.method === "POST" && call.path === "/v1/chat/completions");
    expect(postCalls).toHaveLength(342);
    expect(world.fake.calls.filter((call) => call.method === "GET" && call.path === "/v1/models")).toHaveLength(1);
    for (const call of world.fake.calls) {
      expect(call.authorization).toBe(`Bearer ${CANARY}`);
      expect(call.apiKey).toBeNull();
      expect(call.redirect).toBe("error");
      expect(call.url.startsWith(`${BOT_TURN_DESTINATION}/`)).toBe(true);
    }
    const bodies = postCalls.map((call) => call.body as { model?: string; messages?: { content?: unknown }[]; tools?: unknown[]; stream?: boolean });
    for (const body of bodies) {
      expect(body.model).toBe(BOT_TURN_MODEL);
      expect(Array.isArray(body.tools)).toBe(true);
      expect(body.stream).toBe(true);
      expect(JSON.stringify(body)).not.toContain(CANARY);
    }
    const withGuidance = bodies.filter((body) => {
      const content = body.messages?.[0]?.content;
      return typeof content === "string" && content.includes(PSTACK_GUIDANCE_SECTION);
    });
    expect(withGuidance).toHaveLength(59 * BOT_TURN_TRIALS);

    const replayRun = await localError(callMethod(world.daemon.socketPath, "eval.botTurn.run", { id: created.id, account: ACCOUNT }));
    expect(replayRun.code).toBe("conflict");
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(world.fake.calls).toHaveLength(343);

    const log = await readFile(join(world.dataDir, "logs", "daemon.log"), "utf8");
    const tree = `${world.lines.join("\n")}\n${log}\n${JSON.stringify(result)}\n${JSON.stringify(done)}`;
    expect(tree).not.toContain(CANARY);
    expect(filesHolding(world.dataDir, CANARY)).toEqual([]);
    expect(await world.daemon.secrets.get(ACCOUNT)).toBe(CANARY);
    const audit = withDb(world.dataDir, (db) =>
      db.prepare("SELECT action FROM audit WHERE actor = 'local' OR actor LIKE 'device:%' OR actor = 'system:eval' ORDER BY id").all().map((row) => String(row["action"])),
    );
    expect(audit).toEqual(expect.arrayContaining(["eval.request", "eval.approve", "eval.run", "eval.complete"]));
  }, 90_000);

  it("refuses callers that are not the person and denials that do not match the approved job", async () => {
    const world = await boot();
    const joined = await connectDevice(world.daemon, "joined", "joined-box");
    const joinedRequest = await clientError(joined.client, "eval.botTurn.request", { account: ACCOUNT, key: "k-joined" });
    expect(joinedRequest.code).toBe("forbidden");
    const joinedGet = await clientError(joined.client, "eval.botTurn.get", { id: "eval-missing" });
    expect(joinedGet.code).toBe("forbidden");

    const created = await callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: ACCOUNT, key: "k-request-2" });
    const joinedDecide = await clientError(joined.client, "eval.botTurn.decide", { id: created.id, decision: "approve", key: "k-joined-decide" });
    expect(joinedDecide.code).toBe("forbidden");
    await approveFromDevice(world.daemon, created.id);
    const joinedRun = await clientError(joined.client, "eval.botTurn.run", { id: created.id, account: ACCOUNT });
    expect(joinedRun.code).toBe("forbidden");

    const other = await connectDevice(world.daemon, "client", "other-box");
    const otherGet = await clientError(other.client, "eval.botTurn.get", { id: created.id });
    expect(otherGet.code).toBe("forbidden");
    const otherRun = await clientError(other.client, "eval.botTurn.run", { id: created.id, account: ACCOUNT });
    expect(otherRun.code).toBe("forbidden");

    const wrongAccount = await localError(callMethod(world.daemon.socketPath, "eval.botTurn.run", { id: created.id, account: OTHER_ACCOUNT }));
    expect(wrongAccount.code).toBe("forbidden");
    expect(world.fake.calls).toHaveLength(0);

    const raw = await requestDaemon(world.daemon.socketPath, "/rpc", {
      id: 1,
      method: "eval.botTurn.run",
      params: { id: created.id, account: ACCOUNT, model: "other/model", baseUrl: "https://example.test/v1" },
    });
    expect(JSON.stringify(raw.body)).toContain("unknown field");
    expect(world.fake.calls).toHaveLength(0);
  });

  it("rejects accounts outside the stored OpenGateway destination and refuses self-approval from a device", async () => {
    const world = await boot();
    await callMethod(world.daemon.socketPath, "account.add", {
      kind: "api-key",
      id: OTHER_ACCOUNT,
      label: "Other",
      provider: "openai-compatible",
      apiKey: "sk-test-other-0000000000000000",
      baseUrl: "https://example.test/v1",
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
    world.fake.calls.length = 0;
    const wrong = await localError(callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: OTHER_ACCOUNT, key: "k-wrong" }));
    expect(wrong.code).toBe("forbidden");
    const missing = await localError(callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: "acct-missing", key: "k-missing" }));
    expect(missing.code).toBe("not_found");

    const { client, device } = await connectDevice(world.daemon);
    const requested = await clientOk(client, "eval.botTurn.request", { account: ACCOUNT, key: "k-device-request" });
    expect(requested.principal).toBe(`device:${device}`);
    const self = await clientError(client, "eval.botTurn.decide", { id: requested.id, decision: "approve", key: "k-device-self" });
    expect(self.code).toBe("forbidden");
    const approved = await callMethod(world.daemon.socketPath, "eval.botTurn.decide", { id: requested.id, decision: "approve", key: "k-local-approve" });
    expect(approved.state).toBe("approved");
    const approverRun = await localError(callMethod(world.daemon.socketPath, "eval.botTurn.run", { id: requested.id, account: ACCOUNT }));
    expect(approverRun.code).toBe("forbidden");
    const accountMismatch = await clientError(client, "eval.botTurn.run", { id: requested.id, account: OTHER_ACCOUNT });
    expect(accountMismatch.code).toBe("forbidden");
    expect(world.fake.calls).toHaveLength(0);
  });

  it("rejects account shapes outside the exact OpenGateway origin and fixed paths", async () => {
    const world = await boot({ seedAccount: false });
    const rejected: readonly { readonly provider: string; readonly baseUrl: string | null }[] = [
      { provider: "openai-compatible", baseUrl: GATEWAY_ORIGIN },
      { provider: "openai-compatible", baseUrl: "https://apis.opengateway.ai/v2" },
      { provider: "openai-compatible", baseUrl: "https://apis.opengateway.ai/v1/v1" },
      { provider: "anthropic", baseUrl: "https://apis.opengateway.ai/v2" },
      { provider: "anthropic", baseUrl: "https://apis.opengateway.ai/v1/v1" },
      { provider: "anthropic", baseUrl: "https://apis.opengateway.ai:8443" },
      { provider: "anthropic", baseUrl: "https://apis.opengateway.ai:443" },
      { provider: "anthropic", baseUrl: "http://apis.opengateway.ai" },
      { provider: "anthropic", baseUrl: "https://user:pass@apis.opengateway.ai" },
      { provider: "anthropic", baseUrl: "https://apis.opengateway.ai?x=1" },
      { provider: "anthropic", baseUrl: "https://apis.opengateway.ai#x" },
      { provider: "anthropic", baseUrl: "https://apis.opengateway.ai.evil.test" },
      { provider: "anthropic", baseUrl: "https://apis.opengateway.ai@evil.test" },
      { provider: "openai", baseUrl: BOT_TURN_DESTINATION },
      { provider: "google", baseUrl: BOT_TURN_DESTINATION },
      { provider: "anthropic", baseUrl: null },
    ];
    withDb(world.dataDir, (db) => {
      const insert = db.prepare(
        "INSERT INTO accounts (id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error) VALUES (?, ?, 'api-key', ?, ?, 'ok', NULL, 'fresh', NULL, NULL)",
      );
      for (const [index, shape] of rejected.entries()) {
        insert.run(`acct-rejected-${String(index)}`, shape.provider, "Rejected", shape.baseUrl);
      }
    });
    for (const [index] of rejected.entries()) {
      const error = await localError(
        callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: `acct-rejected-${String(index)}`, key: `k-rejected-${String(index)}` }),
      );
      expect(error.code, `${rejected[index]?.provider ?? ""} ${rejected[index]?.baseUrl ?? "null"}`).toBe("forbidden");
    }
    expect(world.fake.calls).toHaveLength(0);
  });

  it("expires approvals before decision and before start", async () => {
    const clock = { at: new Date("2027-01-02T00:00:00.000Z") };
    const world = await boot({ now: () => clock.at });
    const first = await callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: ACCOUNT, key: "k-exp-1" });
    clock.at = new Date(clock.at.getTime() + 31 * 60_000);
    const expiredDecide = await localError(callMethod(world.daemon.socketPath, "eval.botTurn.decide", { id: first.id, decision: "approve", key: "k-exp-decide" }));
    expect(expiredDecide.code).toBe("forbidden");
    const expiredGet = await callMethod(world.daemon.socketPath, "eval.botTurn.get", { id: first.id });
    expect(expiredGet.state).toBe("expired");

    clock.at = new Date("2027-01-02T00:00:00.000Z");
    const second = await callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: ACCOUNT, key: "k-exp-2" });
    await approveFromDevice(world.daemon, second.id);
    clock.at = new Date(clock.at.getTime() + 31 * 60_000);
    const expiredRun = await localError(callMethod(world.daemon.socketPath, "eval.botTurn.run", { id: second.id, account: ACCOUNT }));
    expect(expiredRun.code).toBe("forbidden");
    const expiredAfterRun = await callMethod(world.daemon.socketPath, "eval.botTurn.get", { id: second.id });
    expect(expiredAfterRun.state).toBe("expired");
    expect(world.fake.calls).toHaveLength(0);
  });

  it("stops on recurring authorization or quota failures and counts retries and probes", async () => {
    const world = await boot();
    const created = await callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: ACCOUNT, key: "k-auth" });
    await approveFromDevice(world.daemon, created.id);
    let post = 0;
    world.fake.setResponder((call) => {
      if (call.method === "GET" && call.path === "/v1/models") return errorResponse(401, "authentication_error", `bad key ${CANARY}`, { "x-echo": CANARY });
      if (call.method === "POST" && call.path === "/v1/chat/completions") {
        post += 1;
        return errorResponse(401, "authentication_error", `bad key ${CANARY}`);
      }
      return new Response("not found", { status: 404 });
    });
    await callMethod(world.daemon.socketPath, "eval.botTurn.run", { id: created.id, account: ACCOUNT });
    const stopped = await waitForState(world.daemon, created.id, ["stopped", "failed", "completed"]);
    expect(stopped.state).toBe("stopped");
    expect(stopped.stopReason).toBe("auth");
    expect(stopped.progress).toMatchObject({ trialsUsed: 1, stepsUsed: 2, probesUsed: 1, authQuotaFailures: 2 });
    expect(post).toBe(1);
    expect(stopped.result).toBeNull();

    const quotaJob = await callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: ACCOUNT, key: "k-quota" });
    await approveFromDevice(world.daemon, quotaJob.id);
    world.fake.calls.length = 0;
    world.fake.setResponder((call) => {
      if (call.path === "/v1/models" || call.path === "/v1/chat/completions") {
        return errorResponse(402, "insufficient_quota", "out of quota");
      }
      return new Response("not found", { status: 404 });
    });
    await callMethod(world.daemon.socketPath, "eval.botTurn.run", { id: quotaJob.id, account: ACCOUNT });
    const quotaStopped = await waitForState(world.daemon, quotaJob.id, ["stopped", "failed", "completed"]);
    expect(quotaStopped.state).toBe("stopped");
    expect(quotaStopped.stopReason).toBe("quota");
    expect(quotaStopped.progress).toMatchObject({ trialsUsed: 1, stepsUsed: 2, probesUsed: 1, authQuotaFailures: 2 });
    expect(world.fake.calls).toHaveLength(2);
  });

  it("does not follow redirects, counts a retry as a step, and keeps provider errors out of the job", async () => {
    const world = await boot();
    const created = await callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: ACCOUNT, key: "k-redirect" });
    await approveFromDevice(world.daemon, created.id);
    let post = 0;
    world.fake.setResponder((call) => {
      if (call.method === "GET" && call.path === "/v1/models") return modelsResponse();
      if (call.method === "POST" && call.path === "/v1/chat/completions") {
        post += 1;
        if (post === 1) return new Response("", { status: 302, headers: { location: "https://evil.example/v1/chat/completions" } });
        return errorResponse(401, "authentication_error", `rejected ${CANARY}`);
      }
      return new Response("not found", { status: 404 });
    });
    await callMethod(world.daemon.socketPath, "eval.botTurn.run", { id: created.id, account: ACCOUNT });
    const stopped = await waitForState(world.daemon, created.id, ["stopped", "failed", "completed"]);
    expect(stopped.state).toBe("stopped");
    expect(stopped.stopReason).toBe("auth");
    expect(stopped.progress).toMatchObject({ trialsUsed: 2, stepsUsed: 4, probesUsed: 1, authQuotaFailures: 2 });
    expect(world.fake.calls.every((call) => call.url.startsWith(`${BOT_TURN_DESTINATION}/`))).toBe(true);
    expect(world.fake.calls.every((call) => call.redirect === "error")).toBe(true);
    expect(world.fake.calls.filter((call) => call.method === "POST")).toHaveLength(3);
    const trials = withDb(world.dataDir, (db) =>
      db.prepare("SELECT condition, case_id, trial, steps, failure FROM eval_trials WHERE job_id = ? ORDER BY trial").all(created.id),
    );
    expect(trials).toHaveLength(2);
    expect(trials[0]).toMatchObject({ condition: "baseline", case_id: "reply-thanks", trial: 0, steps: 2, failure: "auth" });
    expect(trials[1]).toMatchObject({ condition: "baseline", case_id: "reply-thanks", trial: 1, steps: 1, failure: "auth" });
    expect(JSON.stringify(stopped)).not.toContain(CANARY);
    expect(JSON.stringify(trials)).not.toContain(CANARY);
  });

  it("lets only one concurrent start win and marks a running job interrupted after restart", async () => {
    const first = await boot();
    const created = await callMethod(first.daemon.socketPath, "eval.botTurn.request", { account: ACCOUNT, key: "k-concurrent" });
    await approveFromDevice(first.daemon, created.id);
    const wait = gate();
    let firstPost = true;
    first.fake.setResponder((call, init) => {
      if (call.method === "GET" && call.path === "/v1/models") return modelsResponse();
      if (call.method === "POST" && call.path === "/v1/chat/completions" && firstPost) {
        firstPost = false;
        return blockingResponse(wait.promise, init);
      }
      return errorResponse(401, "authentication_error", "rejected");
    });
    const starts = await Promise.allSettled([
      callMethod(first.daemon.socketPath, "eval.botTurn.run", { id: created.id, account: ACCOUNT }),
      callMethod(first.daemon.socketPath, "eval.botTurn.run", { id: created.id, account: ACCOUNT }),
    ]);
    const fulfilled = starts.filter((item) => item.status === "fulfilled");
    const rejected = starts.filter((item): item is PromiseRejectedResult => item.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const reason: unknown = rejected[0]?.reason;
    expect(reason).toBeInstanceOf(DaemonError);
    expect(reason instanceof DaemonError ? reason.code : "not-daemon-error").toBe("conflict");
    await waitFor(() => first.fake.calls.some((call) => call.method === "POST"));
    wait.release();
    const stopped = await waitForState(first.daemon, created.id, ["stopped", "failed", "completed"]);
    expect(stopped.state).toBe("stopped");
    expect(stopped.stopReason).toBe("auth");
    expect(stopped.progress).toMatchObject({ trialsUsed: 2, stepsUsed: 4, probesUsed: 1, authQuotaFailures: 2 });
    expect(first.fake.calls.filter((call) => call.method === "POST")).toHaveLength(3);

    const restarted = await boot();
    const second = await callMethod(restarted.daemon.socketPath, "eval.botTurn.request", { account: ACCOUNT, key: "k-restart" });
    await approveFromDevice(restarted.daemon, second.id);
    const block = gate();
    restarted.fake.setResponder((call, init) => {
      if (call.method === "GET" && call.path === "/v1/models") return modelsResponse();
      if (call.method === "POST" && call.path === "/v1/chat/completions") return blockingResponse(block.promise, init);
      return new Response("not found", { status: 404 });
    });
    await callMethod(restarted.daemon.socketPath, "eval.botTurn.run", { id: second.id, account: ACCOUNT });
    await waitFor(() => restarted.fake.calls.some((call) => call.method === "POST"));
    await restarted.daemon.close();
    running.splice(running.indexOf(restarted.daemon), 1);

    const nextFake = createFake();
    const nextLines: string[] = [];
    const nextDaemon = await startOn(restarted.home, restarted.dataDir, nextFake, nextLines);
    const after = await callMethod(nextDaemon.socketPath, "eval.botTurn.get", { id: second.id });
    expect(after.state).toBe("interrupted");
    expect(after.stopReason).toBe("interrupted");
    expect(after.progress).toMatchObject({ trialsUsed: 1, stepsUsed: 2, probesUsed: 1 });
    const persisted = withDb(restarted.dataDir, (db) =>
      db.prepare("SELECT condition, case_id, trial, steps, finished_at FROM eval_trials WHERE job_id = ?").all(second.id),
    );
    expect(persisted).toMatchObject([{ condition: "baseline", case_id: "reply-thanks", trial: 0, steps: 1, finished_at: null }]);
    block.release();
    const replay = await localError(callMethod(nextDaemon.socketPath, "eval.botTurn.run", { id: second.id, account: ACCOUNT }));
    expect(replay.code).toBe("conflict");
    expect(nextFake.calls).toHaveLength(0);
  }, 60_000);

  it.each(ACCOUNT_SHAPES)("fails closed when the bound job or stored $provider account is changed after approval", async (shape) => {
    const world = await boot({ shape });
    const tamperFields = [
      "model = 'other/model'",
      "destination = 'https://example.test/v1'",
      `candidate_sha256 = '${"0".repeat(64)}'`,
      "max_steps = max_steps + 1",
      "account_id = 'acct-other'",
    ];
    for (const [index, assignment] of tamperFields.entries()) {
      const created = await callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: ACCOUNT, key: `k-tamper-${String(index)}` });
      await approveFromDevice(world.daemon, created.id);
      withDb(world.dataDir, (db) => {
        db.prepare(`UPDATE eval_jobs SET ${assignment} WHERE id = ?`).run(created.id);
      });
      const failed = await localError(callMethod(world.daemon.socketPath, "eval.botTurn.run", { id: created.id, account: ACCOUNT }));
      expect(failed.code, assignment).toBe("forbidden");
    }
    expect(world.fake.calls).toHaveLength(0);

    const created = await callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: ACCOUNT, key: "k-acct-tamper" });
    await approveFromDevice(world.daemon, created.id);
    withDb(world.dataDir, (db) => {
      db.prepare("UPDATE accounts SET base_url = ? WHERE id = ?").run("https://example.test/v1", ACCOUNT);
    });
    const accountChanged = await localError(callMethod(world.daemon.socketPath, "eval.botTurn.run", { id: created.id, account: ACCOUNT }));
    expect(accountChanged.code).toBe("forbidden");
    expect(world.fake.calls).toHaveLength(0);
  });

  it.each(ACCOUNT_SHAPES)("keeps the provider canary out of results, logs, rows, and files for a stored $provider account even when reflected", async (shape) => {
    const world = await boot({ shape });
    const created = await callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: ACCOUNT, key: "k-leak" });
    await approveFromDevice(world.daemon, created.id);
    let post = 0;
    world.fake.setResponder((call) => {
      if (call.method === "GET" && call.path === "/v1/models") {
        return errorResponse(401, "authentication_error", `reflected ${CANARY}`, { "x-api-key": CANARY, "set-cookie": CANARY });
      }
      if (call.method === "POST" && call.path === "/v1/chat/completions") {
        post += 1;
        return streamErrorResponse("authentication_error", `reflected stream ${CANARY}`);
      }
      return new Response("not found", { status: 404 });
    });
    const started = await callMethod(world.daemon.socketPath, "eval.botTurn.run", { id: created.id, account: ACCOUNT });
    const stopped = await waitForState(world.daemon, created.id, ["stopped", "failed", "completed"]);
    expect(stopped.state).toBe("stopped");
    expect(stopped.stopReason).toBe("auth");
    expect(post).toBe(1);
    expect(world.fake.calls.every((call) => call.authorization === `Bearer ${CANARY}` && call.apiKey === null)).toBe(true);
    const responses = JSON.stringify([created, started, stopped]);
    expect(responses).not.toContain(CANARY);
    expect(responses).not.toContain("reflected");
    const log = await readFile(join(world.dataDir, "logs", "daemon.log"), "utf8");
    expect(`${world.lines.join("\n")}\n${log}`).not.toContain(CANARY);
    expect(filesHolding(world.dataDir, CANARY)).toEqual([]);
    expect(await world.daemon.secrets.get(ACCOUNT)).toBe(CANARY);
    const rows = withDb(world.dataDir, (db) => ({
      jobs: JSON.stringify(db.prepare("SELECT * FROM eval_jobs").all()),
      trials: JSON.stringify(db.prepare("SELECT * FROM eval_trials").all()),
      audit: JSON.stringify(db.prepare("SELECT * FROM audit").all()),
      events: JSON.stringify(db.prepare("SELECT * FROM events").all()),
    }));
    expect(rows.jobs).not.toContain(CANARY);
    expect(rows.trials).not.toContain(CANARY);
    expect(rows.trials).toContain('"failure":"auth"');
    expect(rows.audit).not.toContain(CANARY);
    expect(rows.events).not.toContain(CANARY);
  });

  it("caps every trial at seven provider steps and stays within the derived total budget", async () => {
    const world = await boot();
    const created = await callMethod(world.daemon.socketPath, "eval.botTurn.request", { account: ACCOUNT, key: "k-steps" });
    await approveFromDevice(world.daemon, created.id);
    world.fake.setResponder((call) => {
      if (call.method === "GET" && call.path === "/v1/models") return modelsResponse();
      if (call.method === "POST" && call.path === "/v1/chat/completions") return chatReply("force-wrong-action");
      return new Response("not found", { status: 404 });
    });
    await callMethod(world.daemon.socketPath, "eval.botTurn.run", { id: created.id, account: ACCOUNT });
    const done = await waitForState(world.daemon, created.id, ["completed"], 90_000);
    expect(done.progress).toEqual({ trialsUsed: 342, stepsUsed: 2215, probesUsed: 1, authQuotaFailures: 0 });
    expect(done.result?.conditions.map((condition) => condition.correct)).toEqual([0, 0]);
    expect(done.result?.conditions.map((condition) => condition.trials)).toEqual([165, 177]);
    expect(world.fake.calls).toHaveLength(2215);
    expect(world.fake.calls.filter((call) => call.method === "POST")).toHaveLength(2214);
    const steps = withDb(world.dataDir, (db) =>
      db.prepare("SELECT condition, steps, count(*) AS trials FROM eval_trials WHERE job_id = ? GROUP BY condition, steps ORDER BY condition, steps").all(created.id),
    );
    expect(steps).toEqual([
      { condition: "baseline", steps: 1, trials: 12 },
      { condition: "baseline", steps: 7, trials: 153 },
      { condition: "candidate", steps: 1, trials: 18 },
      { condition: "candidate", steps: 7, trials: 159 },
    ]);
  }, 120_000);

});
