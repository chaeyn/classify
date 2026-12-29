import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelList } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { openDatabase } from "../db/database.js";
import { closeAgentProcesses, setAgentRuntime } from "../providers/agent/index.js";
import type { FetchLike } from "../providers/index.js";
import { bundledManifest } from "./manifest.js";
import { CATALOG_UPDATED_REASON } from "./store.js";

const CANARY = "sk-test-provider-models-0001";
const PASSPHRASE = "passphrase-provider-models-11";
const FAKE_AGENT = fileURLToPath(new URL("../providers/agent/fake-agent.ts", import.meta.url));

const running: RunningDaemon[] = [];
const dirs: string[] = [];

afterEach(async () => {
  setAgentRuntime(null);
  await closeAgentProcesses();
  for (const daemon of running.splice(0)) await daemon.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempHomes();
});

function urlOf(input: Parameters<FetchLike>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function modelsFetch(models: readonly string[]): FetchLike {
  return (input) => {
    const url = urlOf(input);
    if (!url.endsWith("/models") && !url.includes("/models?")) throw new Error(`unexpected request ${url}`);
    return Promise.resolve(json({ data: models.map((id) => ({ id })) }));
  };
}

async function boot(
  fetchImpl: FetchLike,
  reuse?: { readonly home: string; readonly dataDir: string },
  now?: () => Date,
) {
  const temp = reuse ?? tempHome();
  const daemon = await startDaemon({
    dataDir: temp.dataDir,
    home: temp.home,
    port: 0,
    env: {},
    fetch: fetchImpl,
    stderr: () => undefined,
    ...(now === undefined ? {} : { now }),
  });
  running.push(daemon);
  if (reuse === undefined) {
    const env = { MARU_HOME: temp.dataDir };
    expect((await run(["unlock"], { env, home: temp.home, stdinText: PASSPHRASE })).exitCode).toBe(0);
    return { ...temp, daemon, env };
  }
  return { ...temp, daemon };
}

async function oneList(socketPath: string, account = "work"): Promise<ModelList> {
  const result = await callMethod(socketPath, "model.list", { account });
  const entry = result.accounts[0];
  if (entry === undefined) throw new Error("missing model list");
  return entry;
}

async function waitFresh(socketPath: string, account = "work"): Promise<ModelList> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    const list = await oneList(socketPath, account);
    if (list.state === "fresh" && list.models.length > 0) return list;
    if (Date.now() > deadline) throw new Error(`timed out waiting for the model list: ${JSON.stringify(list)}`);
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
}

describe("provider model lists", () => {
  it("offers only the models an Anthropic API key reports, naming and marking a new one", async () => {
    const world = await boot(modelsFetch(["claude-synthetic-6.0"]));
    await callMethod(world.daemon.socketPath, "account.add", {
      kind: "api-key",
      id: "work",
      label: "Work",
      provider: "anthropic",
      apiKey: CANARY,
    });
    const list = await waitFresh(world.daemon.socketPath);
    expect(list.models.map((model) => model.id)).toEqual(["claude-synthetic-6.0"]);
    expect(list.models[0]).toMatchObject({
      name: "Claude Synthetic 6.0",
      status: "current",
      isNew: true,
    });
    for (const key of ["pricing", "tools", "family", "description", "releasedAt"]) {
      expect(list.models[0], key).not.toHaveProperty(key);
    }
  });


  it("refreshes an official Anthropic API-key list early when the manifest is newer than the stored list", async () => {
    const catalogAt = Date.parse(bundledManifest().updatedAt);
    const now = () => new Date(catalogAt + 12 * 60 * 60 * 1000);
    const first = await boot(modelsFetch(["claude-synthetic-6.0"]), undefined, now);
    await callMethod(first.daemon.socketPath, "account.add", {
      kind: "api-key",
      id: "work",
      label: "Work",
      provider: "anthropic",
      apiKey: CANARY,
    });
    const before = await waitFresh(first.daemon.socketPath);
    expect(before.models.map((model) => model.id)).toEqual(["claude-synthetic-6.0"]);

    const storedBeforeCatalog = new Date(catalogAt - 6 * 60 * 60 * 1000).toISOString();
    const side = openDatabase(join(first.dataDir, DATABASE_FILENAME));
    side.prepare("UPDATE models SET fetched_at = ? WHERE account_id = 'work'").run(storedBeforeCatalog);
    side.close();
    const stale = await oneList(first.daemon.socketPath);
    expect(stale.state).toBe("stale");
    if (stale.state === "stale") expect(stale.reason).toBe(CATALOG_UPDATED_REASON);

    await first.daemon.close();
    const index = running.indexOf(first.daemon);
    if (index >= 0) running.splice(index, 1);
    const second = await boot(
      modelsFetch(["claude-opus-5-6", "claude-sonnet-5-6"]),
      { home: first.home, dataDir: first.dataDir },
      now,
    );
    expect(
      (await run(["unlock"], { env: { MARU_HOME: first.dataDir }, home: first.home, stdinText: PASSPHRASE })).exitCode,
    ).toBe(0);
    const deadline = Date.now() + 8_000;
    let after = await oneList(second.daemon.socketPath);
    while (
      (after.state !== "fresh" || !after.models.some((model) => model.id === "claude-opus-5-6")) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => {
        setTimeout(resolve, 25);
      });
      after = await oneList(second.daemon.socketPath);
    }
    expect(after.state).toBe("fresh");
    expect(after.models.map((model) => model.id)).toEqual(["claude-opus-5-6", "claude-sonnet-5-6"]);
  });

  it("names a dotted model an OpenAI-compatible endpoint reports", async () => {
    const world = await boot(modelsFetch(["acme-v4.1-pro"]));
    await callMethod(world.daemon.socketPath, "account.add", {
      kind: "api-key",
      id: "work",
      label: "Work",
      provider: "openai-compatible",
      apiKey: CANARY,
      baseUrl: "https://compat.example.com/v1",
    });
    const list = await waitFresh(world.daemon.socketPath);
    expect(list.models.map((model) => model.id)).toEqual(["acme-v4.1-pro"]);
    expect(list.models[0]).toMatchObject({
      name: "Acme V4.1 Pro",
      status: "current",
      isNew: true,
    });
  });

  it("offers only the models an OpenAI API key reports", async () => {
    const world = await boot(modelsFetch(["gpt-7.0-nova"]));
    await callMethod(world.daemon.socketPath, "account.add", {
      kind: "api-key",
      id: "work",
      label: "Work",
      provider: "openai",
      apiKey: CANARY,
    });
    const list = await waitFresh(world.daemon.socketPath);
    expect(list.models.map((model) => model.id)).toEqual(["gpt-7.0-nova"]);
    expect(list.models[0]).toMatchObject({
      name: "GPT 7.0 Nova",
      status: "current",
      isNew: true,
    });
    for (const key of ["pricing", "tools", "family", "description", "releasedAt"]) {
      expect(list.models[0], key).not.toHaveProperty(key);
    }
  });

  it("also offers the manifest current models a Claude subscription list omits", async () => {
    const fakeDir = mkdtempSync(join(tmpdir(), "classify-provider-models-"));
    dirs.push(fakeDir);
    setAgentRuntime({
      command: [process.execPath, FAKE_AGENT],
      env: {
        CLASSIFY_FAKE_DIR: fakeDir,
        CLASSIFY_FAKE_MODELS: "claude-fable-5-2,claude-opus-4-8,claude-synthetic-6.0",
      },
      idleMs: 60_000,
    });
    const world = await boot(() => Promise.reject(new Error("offline")));
    await callMethod(world.daemon.socketPath, "account.add", {
      kind: "subscription",
      id: "claude",
      label: "Claude",
      engine: "claude",
    });
    const list = await waitFresh(world.daemon.socketPath, "claude");
    const ids = list.models.map((model) => model.id);
    expect(ids).toContain("claude-opus-5-6");
    expect(ids).toContain("claude-sonnet-5-6");
    expect(list.models.find((model) => model.id === "claude-opus-5-6")).toMatchObject({
      name: "Claude Opus 5.6",
      status: "current",
      family: "claude",
      tools: true,
      pricing: { input: 15, output: 75 },
      description: "Claude Opus 5.6 for complex reasoning, coding, and agentic work.",
      contextWindow: 1_000_000,
      images: true,
      releasedAt: "2026-12-21T00:00:00.000Z",
    });
    expect(list.models.find((model) => model.id === "claude-synthetic-6.0")).toMatchObject({
      name: "Claude Synthetic 6.0",
      status: "current",
      isNew: true,
    });
    expect(list.models.find((model) => model.id === "claude-synthetic-6.0")).not.toHaveProperty("pricing");
  });

  it("offers the manifest current models an Antigravity adapter omits", async () => {
    const fakeDir = mkdtempSync(join(tmpdir(), "classify-provider-models-"));
    dirs.push(fakeDir);
    setAgentRuntime({
      command: [process.execPath, FAKE_AGENT],
      env: {
        CLASSIFY_FAKE_DIR: fakeDir,
        CLASSIFY_FAKE_MODELS: "gemini-9.1-neon,claude-opus-5-5",
        CLASSIFY_FAKE_AUTH: "oauth-personal",
      },
      idleMs: 60_000,
    });
    const world = await boot(() => Promise.reject(new Error("offline")));
    await callMethod(world.daemon.socketPath, "account.add", {
      kind: "subscription",
      id: "engine:antigravity",
      label: "Antigravity",
      engine: "antigravity",
    });
    const list = await waitFresh(world.daemon.socketPath, "engine:antigravity");
    const ids = list.models.map((model) => model.id);
    expect(new Set(ids)).toEqual(
      new Set([
        "gemini-4-neon",
        "gemini-4-hydrogen",
        "gemini-4-carbon",
        "gemini-pro-orchestrator",
        "gemini-pro-orchestrator-argon",
        "gemini-pro-orchestrator-neon",
        "claude-opus-5-5",
        "gemini-9.1-neon",
      ]),
    );
    expect(list.models.find((model) => model.id === "gemini-9.1-neon")).toMatchObject({
      name: "Gemini 9.1 Neon",
      status: "current",
      isNew: true,
    });
    expect(list.models.find((model) => model.id === "gemini-9.1-neon")).not.toHaveProperty("pricing");
    expect(list.models.find((model) => model.id === "gemini-4-neon")).toMatchObject({
      family: "gemini",
      tools: true,
      pricing: { input: 3, output: 15 },
      contextWindow: 1_000_000,
      images: true,
    });
    expect(list.models.find((model) => model.id === "claude-opus-5-5")).toMatchObject({
      name: "Claude Opus 5.5",
      isNew: false,
      family: "claude",
      tools: true,
      pricing: { input: 15, output: 75 },
    });
    expect(ids).not.toContain("gemini-3-pro");
  });

  it("keeps the cached provider models when a refresh fails and after an offline restart", async () => {
    let offline = false;
    const fetchImpl: FetchLike = (input) => {
      if (offline) return Promise.reject(new Error("offline"));
      const url = urlOf(input);
      if (!url.includes("/models")) throw new Error(`unexpected request ${url}`);
      return Promise.resolve(json({ data: [{ id: "acme-v4.1-pro" }] }));
    };
    const first = await boot(fetchImpl);
    await callMethod(first.daemon.socketPath, "account.add", {
      kind: "api-key",
      id: "work",
      label: "Work",
      provider: "openai-compatible",
      apiKey: CANARY,
      baseUrl: "https://compat.example.com/v1",
    });
    await waitFresh(first.daemon.socketPath);
    offline = true;
    await callMethod(first.daemon.socketPath, "model.refresh", { key: "offline", account: "work" });
    const failed = await oneList(first.daemon.socketPath);
    expect(failed.state).toBe("failed");
    expect(failed.models).toEqual([
      expect.objectContaining({
        id: "acme-v4.1-pro",
        name: "Acme V4.1 Pro",
        isNew: true,
      }),
    ]);

    await first.daemon.close();
    const index = running.indexOf(first.daemon);
    if (index >= 0) running.splice(index, 1);
    const second = await boot(fetchImpl, { home: first.home, dataDir: first.dataDir });
    const cached = await oneList(second.daemon.socketPath);
    expect(cached.state).toBe("failed");
    expect(cached.models.map((model) => model.id)).toEqual(["acme-v4.1-pro"]);
    expect(cached.models[0]).toMatchObject({ name: "Acme V4.1 Pro", isNew: true });
  });
});
