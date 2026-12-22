import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { setSdkLoader } from "../engines/claude-sdk.js";
import { FakeSdk, assistantText, success } from "../engines/claude-sdk-fake.test-util.js";
import { roomyProbe } from "../test/capacity.test-util.js";
import { systemPath } from "../test/system-path.test-util.js";
import type { Services } from "../protocol/dispatch.js";
import { setWorkerSdk } from "../workers/sdk-workers.js";
import { until } from "../workers/copilot-world.test-util.js";
import type { FetchLike } from "../providers/index.js";
import { providerAccountFor } from "./accounts.js";

const KEY = "og-test-canary-5d1e8b7a2c90f4e3";
const PASSPHRASE = "passphrase-canary-41aa-90de";
const GATEWAY = "https://gateway.example.com";
const PREFIXED = "anthropic/claude-opus-5-5";

type Call = { readonly url: string; readonly method: string; readonly apiKey: string | null; readonly bearer: string | null; readonly body: string };

const running: RunningDaemon[] = [];
const boxes: string[] = [];

afterEach(async () => {
  setSdkLoader(null);
  setWorkerSdk(null);
  for (const daemon of running.splice(0)) await daemon.close();
  for (const box of boxes.splice(0)) rmSync(box, { recursive: true, force: true });
  removeTempHomes();
});

function urlOf(input: Parameters<FetchLike>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function refused(sent: string): Response {
  return json({ error: { type: "authentication_error", message: `Invalid or missing API key: ${sent}` } }, 401);
}

type GatewayOptions = {
  readonly auth?: "bearer-only" | "x-api-key-only" | "both";
  readonly apiKeyModels?: readonly unknown[];
  readonly bearerModels?: readonly unknown[];
};

const RESTRICTED_MODELS = [
  { id: PREFIXED, object: "model", owned_by: "anthropic", status: "active", endpoints: ["chat_completions", "messages", "responses"], name: "Gateway Opus" },
  { id: "anthropic/claude-retired-1", object: "model", owned_by: "anthropic", status: "retired", endpoints: ["messages"] },
  { id: "openai/gpt-synthetic", object: "model", owned_by: "openai", status: "active", endpoints: ["chat_completions", "responses"] },
];

function fakeGateway(options: GatewayOptions = {}): { readonly fetch: FetchLike; readonly calls: Call[] } {
  const calls: Call[] = [];
  const auth = options.auth ?? "bearer-only";
  const answer = (input: Parameters<FetchLike>[0], init: Parameters<FetchLike>[1]): Response => {
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : "";
    const call: Call = { url: urlOf(input), method: init?.method ?? "GET", apiKey: headers.get("x-api-key"), bearer: headers.get("authorization"), body };
    calls.push(call);
    const url = new URL(call.url);
    if (url.origin === "https://api.anthropic.com") {
      if (call.apiKey !== KEY) return refused(call.apiKey ?? call.bearer ?? "");
      return json({ data: [{ id: "claude-synthetic", display_name: "Claude Synthetic" }] });
    }
    const bearerAccepted = call.bearer === `Bearer ${KEY}`;
    const apiKeyAccepted = call.apiKey === KEY;
    if (auth === "bearer-only" && !bearerAccepted) return refused(call.apiKey ?? call.bearer ?? "");
    if (auth === "x-api-key-only" && !apiKeyAccepted) return refused(call.apiKey ?? call.bearer ?? "");
    if (auth === "both" && !bearerAccepted && !apiKeyAccepted) return refused(call.apiKey ?? call.bearer ?? "");
    if (call.method === "GET" && url.pathname === "/v1/models") {
      const data = call.bearer === null ? (options.apiKeyModels ?? RESTRICTED_MODELS) : (options.bearerModels ?? RESTRICTED_MODELS);
      return json({ object: "list", data });
    }
    if (call.method === "POST" && url.pathname === "/v1/messages") {
      const model = (JSON.parse(body) as { model?: unknown }).model;
      if (model !== PREFIXED) return json({ error: { type: "not_found_error", message: "unknown model" } }, 404);
      const events = [
        { event: "message_start", data: { type: "message_start", message: { id: "m1", model: PREFIXED, usage: { input_tokens: 3, output_tokens: 0 } } } },
        { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
        { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "gateway says hi" } } },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
        { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } } },
        { event: "message_stop", data: { type: "message_stop" } },
      ];
      const sse = events.map((item) => `event: ${item.event}\ndata: ${JSON.stringify(item.data)}\n\n`).join("");
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    return json({ error: { type: "not_found_error", message: `no route ${url.pathname}` } }, 404);
  };
  return { fetch: (input, init) => Promise.resolve(answer(input, init)), calls };
}

function filesUnder(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const info = statSync(path, { throwIfNoEntry: false });
    if (info === undefined) continue;
    if (info.isDirectory()) found.push(...filesUnder(path));
    else if (info.isFile()) found.push(path);
  }
  return found;
}

async function boot(options: GatewayOptions = {}): Promise<{ daemon: RunningDaemon; services: Services; calls: Call[]; logs: string[]; cli: { env: Record<string, string>; home: string }; dataDir: string; home: string; work: string }> {
  const { home, dataDir } = tempHome();
  const box = mkdtempSync(join(tmpdir(), "test-box-"));
  boxes.push(box);
  const work = join(box, "work");
  mkdirSync(work, { recursive: true });
  const gateway = fakeGateway(options);
  const logs: string[] = [];
  const held: { services?: Services } = {};
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    fetch: gateway.fetch,
    stderr: (line) => logs.push(line),
    runEnv: { PATH: systemPath(), HOME: home, ANTHROPIC_API_KEY: "inherited-should-not-pass" },
    probeCapacity: roomyProbe,
    workerWatchMs: 100,
    ready: (services) => {
      held.services = services;
    },
  });
  running.push(daemon);
  if (held.services === undefined) throw new Error("the daemon did not hand over its services");
  const cli = { env: { MARU_HOME: dataDir }, home };
  const unlocked = await run(["unlock"], { ...cli, stdinText: PASSPHRASE });
  expect(unlocked.exitCode).toBe(0);
  return { daemon, services: held.services, calls: gateway.calls, logs, cli, dataDir, home, work };
}

async function modelIds(daemon: RunningDaemon, account: string): Promise<string[]> {
  const listed = await callMethod(daemon.socketPath, "model.list", { account });
  return listed.accounts.find((item) => item.account === account)?.models.flatMap((model) => [model.id]) ?? [];
}

describe("an Anthropic-format gateway account", () => {
  it("switches to bearer auth on a 401, lists the gateway's messages models, and answers turns with the gateway's IDs", async () => {
    const world = await boot();
    const added = await run(["account", "add", "og", "--provider", "anthropic", "--label", "Gateway", "--base-url", GATEWAY], { ...world.cli, stdinText: KEY });
    expect(added.exitCode).toBe(0);

    const tested = await run(["account", "test", "og"], world.cli);
    expect(tested.stdout).toBe("ok\n");
    expect(tested.exitCode).toBe(0);
    expect(world.calls.some((call) => call.url.startsWith(`${GATEWAY}/v1/models`) && call.bearer === `Bearer ${KEY}`)).toBe(true);

    await callMethod(world.daemon.socketPath, "model.refresh", { key: "refresh-og-1", account: "og" });
    const ids = await modelIds(world.daemon, "og");
    expect(ids).toContain("claude-opus-5-5");
    expect(ids).not.toContain("claude-opus-5-6");
    expect(ids).not.toContain("claude-sonnet-5-6");
    expect(ids).not.toContain(PREFIXED);
    expect(ids).not.toContain("openai/gpt-synthetic");
    expect(ids).not.toContain("anthropic/claude-retired-1");
    const listed = await callMethod(world.daemon.socketPath, "model.list", { account: "og" });
    const gatewayModel = listed.accounts
      .find((item) => item.account === "og")
      ?.models.find((model) => model.id === "claude-opus-5-5");
    expect(gatewayModel).toMatchObject({
      id: "claude-opus-5-5",
      label: "Gateway Opus",
      name: "Claude Opus 5.5",
      status: "current",
    });

    const before = world.calls.length;
    const again = await run(["account", "test", "og"], world.cli);
    expect(again.stdout).toBe("ok\n");
    const later = world.calls.slice(before);
    expect(later.length).toBeGreaterThan(0);
    expect(later.every((call) => call.apiKey === null && call.bearer === `Bearer ${KEY}`)).toBe(true);

    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      query.push(assistantText("gateway says hi"), success("gateway says hi"));
    };
    setSdkLoader(() => Promise.resolve(sdk));
    setWorkerSdk(sdk);
    await callMethod(world.daemon.socketPath, "bot.create", { id: "bot-og", name: "Ada", conversation: "conv-og", chain: [{ account: "og", model: "claude-opus-5-5" }] });
    await callMethod(world.daemon.socketPath, "conversation.send", { conversation: "conv-og", id: "msg-og-1", text: "hello" });
    await until(
      () => callMethod(world.daemon.socketPath, "conversation.read", { conversation: "conv-og" }),
      (value) => value.messages.some((message) => message.kind === "assistant"),
      "the gateway answer",
    );
    const turn = sdk.queries[0];
    expect(turn?.options.model).toBe(PREFIXED);
    expect(turn?.options.env["ANTHROPIC_AUTH_TOKEN"]).toBe(KEY);
    expect(turn?.options.env["ANTHROPIC_API_KEY"]).toBeUndefined();
    expect(turn?.options.env["ANTHROPIC_BASE_URL"]).toBe(GATEWAY);

    sdk.onQuery = null;
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-og",
      title: "Gateway worker",
      kind: "local-agent",
      prompt: "work on it",
      bot: "bot-og",
      engine: "claude",
      folder: world.work,
    } as never);
    const worker = await until(() => Promise.resolve(sdk.queries.at(-1)), (query) => query !== undefined && query !== turn, "the worker query");
    expect(worker?.options.env["ANTHROPIC_AUTH_TOKEN"]).toBe(KEY);
    expect(worker?.options.env["ANTHROPIC_API_KEY"]).toBeUndefined();
    expect(worker?.options.env["ANTHROPIC_BASE_URL"]).toBe(GATEWAY);

    const accounts = await callMethod(world.daemon.socketPath, "account.list", {});
    expect(JSON.stringify(accounts)).not.toContain(KEY);
    expect(world.logs.join("\n")).not.toContain(KEY);
    await world.daemon.close();
    for (const root of [world.dataDir, world.home]) {
      for (const file of filesUnder(root)) expect(readFileSync(file).includes(KEY), file).toBe(false);
    }
  }, 60_000);

  it("lists only the models bearer can use when x-api-key returns a larger catalog", async () => {
    const globalModels = [
      ...RESTRICTED_MODELS,
      { id: "acme/global-only-model", object: "model", owned_by: "acme", status: "active", endpoints: ["messages"], name: "Global Only" },
    ];
    const world = await boot({ auth: "both", apiKeyModels: globalModels, bearerModels: RESTRICTED_MODELS });
    await run(["account", "add", "og", "--provider", "anthropic", "--label", "Gateway", "--base-url", GATEWAY], { ...world.cli, stdinText: KEY });
    expect((await run(["account", "test", "og"], world.cli)).exitCode).toBe(0);

    await callMethod(world.daemon.socketPath, "model.refresh", { key: "refresh-og-1", account: "og" });
    const ids = await modelIds(world.daemon, "og");
    expect(ids).toContain("claude-opus-5-5");
    expect(ids).not.toContain("acme/global-only-model");
    const listings = world.calls.filter((call) => call.method === "GET" && new URL(call.url).pathname === "/v1/models");
    expect(listings.length).toBeGreaterThan(0);
    expect(listings.every((call) => call.apiKey === null && call.bearer === `Bearer ${KEY}`)).toBe(true);
  }, 60_000);

  it("falls back to x-api-key when the gateway refuses bearer and keeps turns on x-api-key", async () => {
    const world = await boot({ auth: "x-api-key-only" });
    await run(["account", "add", "og", "--provider", "anthropic", "--label", "Gateway", "--base-url", GATEWAY], { ...world.cli, stdinText: KEY });
    const tested = await run(["account", "test", "og"], world.cli);
    expect(tested.stdout).toBe("ok\n");
    expect(tested.exitCode).toBe(0);
    expect(world.calls.some((call) => call.bearer === `Bearer ${KEY}` && call.apiKey === null)).toBe(true);
    expect(world.calls.some((call) => call.apiKey === KEY && call.bearer === null)).toBe(true);

    await callMethod(world.daemon.socketPath, "model.refresh", { key: "refresh-og-1", account: "og" });
    const ids = await modelIds(world.daemon, "og");
    expect(ids).toContain("claude-opus-5-5");

    const sdk = new FakeSdk();
    sdk.onQuery = (query) => {
      query.push(assistantText("gateway says hi"), success("gateway says hi"));
    };
    setSdkLoader(() => Promise.resolve(sdk));
    setWorkerSdk(sdk);
    await callMethod(world.daemon.socketPath, "bot.create", { id: "bot-og", name: "Ada", conversation: "conv-og", chain: [{ account: "og", model: "claude-opus-5-5" }] });
    await callMethod(world.daemon.socketPath, "conversation.send", { conversation: "conv-og", id: "msg-og-1", text: "hello" });
    await until(
      () => callMethod(world.daemon.socketPath, "conversation.read", { conversation: "conv-og" }),
      (value) => value.messages.some((message) => message.kind === "assistant"),
      "the gateway answer",
    );
    const turn = sdk.queries[0];
    expect(turn?.options.env["ANTHROPIC_API_KEY"]).toBe(KEY);
    expect(turn?.options.env["ANTHROPIC_AUTH_TOKEN"]).toBeUndefined();
  }, 60_000);

  it("streams an HTTP model call to the gateway with bearer auth and the prefixed ID", async () => {
    const world = await boot();
    await run(["account", "add", "og", "--provider", "anthropic", "--label", "Gateway", "--base-url", `${GATEWAY}/v1`], { ...world.cli, stdinText: KEY });
    expect((await run(["account", "test", "og"], world.cli)).exitCode).toBe(0);
    const loaded = await providerAccountFor(world.services.db, world.services.secrets, "og");
    const events: string[] = [];
    for await (const event of loaded.provider.stream({ model: PREFIXED, messages: [{ role: "user", text: "hi" }] }, loaded.account, { fetch: fakeGateway().fetch })) {
      if (event.type === "text") events.push(event.text);
    }
    expect(events.join("")).toBe("gateway says hi");
  }, 60_000);

  it("keeps the real Anthropic API on x-api-key and never retries a refused key as a bearer token", async () => {
    const world = await boot();
    await run(["account", "add", "plain", "--provider", "anthropic", "--label", "Plain"], { ...world.cli, stdinText: KEY });
    const ok = await run(["account", "test", "plain"], world.cli);
    expect(ok.stdout).toBe("ok\n");
    const plain = world.calls.filter((call) => new URL(call.url).origin === "https://api.anthropic.com");
    expect(plain.length).toBeGreaterThan(0);
    expect(plain.every((call) => call.apiKey === KEY && call.bearer === null)).toBe(true);
    expect(plain[0]?.url.startsWith("https://api.anthropic.com/v1/models")).toBe(true);

    await run(["account", "add", "wrong", "--provider", "anthropic", "--label", "Wrong"], { ...world.cli, stdinText: "og-test-wrong-key-000000" });
    const before = world.calls.length;
    const refusedTest = await run(["account", "test", "wrong"], world.cli);
    expect(refusedTest.exitCode).toBe(1);
    expect(world.calls.slice(before).every((call) => call.bearer === null)).toBe(true);
    expect(refusedTest.stdout).not.toContain("og-test-wrong-key-000000");
  }, 60_000);
});
