import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { DSH_PRIMARY_ONLY_REASON, dshAgentsHomePath, dshHomePath, dshProfileDir } from "../engines/dsh.js";
import { agentProblem } from "../agents/agents.js";
import { writeMemoryText } from "../bots/files.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { commitModelList, normalizeModels } from "../models/store.js";
import { openDatabase } from "../db/database.js";
import { dataPaths } from "../daemon/paths.js";
import { teamMemoryFolder } from "../permissions/paths.js";
import { PSTACK_DISABLED_REASON } from "./pstack.js";
import { provisionedPstackDshPath, verifyPstackDshTree, type PstackDshVerification } from "../pstack/dsh.js";
import { reportWorkerUsage } from "./worker-usage.js";
import { readWorker } from "./workers.js";
import { bootCopilotWorld, closeCopilotWorlds, until, type CopilotWorld } from "./copilot-world.test-util.js";

const LIVE = ["steer", "stop", "rerun"];
const API_KEY = "test-dsh-secret-canary-4a1f";
const ACCOUNT = "acct-key";

afterEach(async () => {
  await closeCopilotWorlds();
});

function mark(world: CopilotWorld, name: string): string | null {
  const path = join(world.marks, name);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

async function unlock(world: CopilotWorld): Promise<void> {
  const unlocked = await run(["unlock"], { ...world.cli, stdinText: "passphrase-dsh-test" });
  expect(unlocked.exitCode).toBe(0);
}

async function addAccount(world: CopilotWorld): Promise<void> {
  await unlock(world);
  await callMethod(world.daemon.socketPath, "account.add", {
    kind: "api-key",
    id: ACCOUNT,
    label: "OpenGateway",
    provider: "openai",
    apiKey: API_KEY,
    baseUrl: "https://gateway.example.com/v1",
  });
  commitModelList(
    world.services.db,
    ACCOUNT,
    {
      state: "fresh",
      error: null,
      models: normalizeModels(
        [
          { id: "deepseek-v4-test", label: "DeepSeek V4 Test", efforts: ["low", "high"], contextWindow: 128000, images: false },
          { id: "deepseek-v4-eco", label: null, efforts: [], contextWindow: null, images: false },
        ],
        new Date().toISOString(),
      ),
    },
    new Date().toISOString(),
  );
}

async function workerOf(world: CopilotWorld, id: string, bot = "bot-1") {
  const { workers } = await callMethod(world.daemon.socketPath, "worker.list", { bot });
  const found = workers.find((item) => item.id === id);
  if (found === undefined) throw new Error(`no worker ${id}`);
  return found;
}

function settled(
  world: CopilotWorld,
  id: string,
  done: (worker: Awaited<ReturnType<typeof workerOf>>) => boolean,
  what: string,
  bot = "bot-1",
) {
  return until(() => workerOf(world, id, bot), done, what);
}

async function transcript(world: CopilotWorld, id: string) {
  const worker = await workerOf(world, id);
  if (worker.transcript === null) return [];
  return (await callMethod(world.daemon.socketPath, "conversation.read", { conversation: worker.transcript })).messages;
}

function usageRows(world: CopilotWorld, db = world.services.db): unknown[] {
  return db
    .prepare("SELECT kind, bot_id, conversation_id, account_id, model, wire, input, cache_read, cache_write, output, cost_usd FROM model_usage ORDER BY id")
    .all();
}

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const info = statSync(path);
    if (info.isDirectory()) return filesUnder(path);
    return info.isFile() ? [path] : [];
  });
}

function patchFromArgv(world: CopilotWorld): string {
  const argv = mark(world, "argv") ?? "";
  const line = argv.split("\n").find((entry) => entry.includes("--profile classify-acp") && entry.includes("--patch"));
  if (line === undefined) throw new Error("no dsh ACP launch in argv");
  const parts = line.split(" ");
  const at = parts.indexOf("--patch");
  const path = parts[at + 1];
  if (at < 0 || path === undefined) throw new Error("no --patch path");
  return path;
}

describe("DeepSeek Harness Workers over ACP", () => {
  it("launches with an isolated home and route patch, streams rows, answers permission, and reruns a fresh session", async () => {
    const world = await bootCopilotWorld(true, "hang", "dsh", {
      DSH_FAKE_PROVIDER: "classify-acct-key",
      DSH_FAKE_MODELS: "deepseek-v4-test,deepseek-v4-eco",
      DSH_FAKE_EFFORTS: "low,high",
      DSH_FAKE_CAPTURE_ENV: "1",
      DSH_FAKE_SESSION_LOG: "1",
    });
    await addAccount(world);
    const started = await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-dsh",
      title: "DeepSeek worker",
      kind: "local-agent",
      prompt: "TOOL PERMISSION please",
      bot: "bot-1",
      engine: "dsh",
      account: ACCOUNT,
      model: "deepseek-v4-test",
      folder: world.work,
    });
    expect(started).toMatchObject({
      engine: "dsh",
      account: ACCOUNT,
      status: "running",
      device: world.primary,
      folder: world.work,
      tmux: null,
      capabilities: LIVE,
      model: "deepseek-v4-test",
    });
    expect(started.pstack).toEqual({ state: "active", version: "0.15.51", entry: "default" });

    const done = await settled(world, "wrk-dsh", (worker) => worker.status === "done", "the first turn to end");
    expect(done.capabilities).toEqual(LIVE);
    expect(usageRows(world)).toEqual([
      {
        kind: "worker",
        bot_id: "bot-1",
        conversation_id: done.conversation,
        account_id: ACCOUNT,
        model: "deepseek-v4-test",
        wire: "responses",
        input: 45,
        cache_read: 12,
        cache_write: 3,
        output: 5,
        cost_usd: null,
      },
    ]);
    const storedSession = world.services.db.prepare("SELECT engine_session_id FROM workers WHERE id = 'wrk-dsh'").get()?.["engine_session_id"];
    expect(typeof storedSession).toBe("string");
    expect(JSON.stringify(done)).not.toContain(String(storedSession));
    const rows = await until(
      () => transcript(world, "wrk-dsh"),
      (messages) => messages.length === 4,
      "the transcript rows",
    );
    expect(rows.map((message) => message.kind)).toEqual(["user", "assistant", "step", "assistant"]);
    expect(mark(world, "permission")).toBe("allow-once");
    expect(mark(world, "config-options")?.split("\n").filter((line) => line.length > 0)).toEqual([
      `model=${JSON.stringify(["classify-acct-key", "deepseek-v4-test"])}`,
    ]);

    const patchPath = patchFromArgv(world);
    expect(statSync(patchPath).mode & 0o777).toBe(0o600);
    const patchText = readFileSync(patchPath, "utf8");
    expect(patchText).not.toContain(API_KEY);
    const patch = parse(patchText) as unknown[];
    expect(patch).toEqual([
      {
        insert: [
          {
            id: "classify-dsh-provider",
            name: "@deepseek-ai/dsh-llm-pi-ai/provider",
            config: {
              provider: "classify-acct-key",
              displayName: "Classify",
              apiKeyEnv: "CLASSIFY_DSH_API_KEY",
              api: "openai-responses",
              baseURL: "https://gateway.example.com/v1",
              models: [
                { id: "deepseek-v4-eco", name: "Deepseek V4 Eco" },
                {
                  id: "deepseek-v4-test",
                  name: "DeepSeek V4 Test",
                  contextWindow: 128000,
                  reasoningEfforts: { low: "low", high: "high" },
                },
              ],
            },
          },
        ],
      },
      { id: "acp", config: { provider: "classify-acct-key", model: "deepseek-v4-test" } },
    ]);

    const env = JSON.parse(mark(world, "env.json") ?? "{}") as Record<string, string | undefined>;
    expect(env).toEqual({
      DSH_HOME: dshHomePath(world.dataDir),
      DSH_AGENTS_HOME: dshAgentsHomePath(world.dataDir),
      DSH_PERMISSION_MODE: "danger-full-access",
      DSH_TELEMETRY_DISABLED: "1",
      CLASSIFY_DSH_API_KEY: API_KEY,
    });
    expect(statSync(dshHomePath(world.dataDir)).mode & 0o777).toBe(0o700);
    expect(statSync(join(dshHomePath(world.dataDir), "profiles", "classify-acp", "cordis.patch.yml")).mode & 0o777).toBe(0o600);
    expect(existsSync(join(world.home, ".dsh"))).toBe(false);
    expect(existsSync(join(dshHomePath(world.dataDir), ".credentials.yaml"))).toBe(false);

    const artifacts = [
      ...filesUnder(world.home),
      ...filesUnder(world.dataDir),
      ...world.logs,
      JSON.stringify(done),
      JSON.stringify(rows),
    ];
    const bodies = artifacts.map((item) => (existsSync(item) ? readFileSync(item, "utf8") : item));
    expect(bodies.every((body) => !body.includes(API_KEY))).toBe(true);
    const commandLines = filesUnder(world.marks)
      .filter((path) => path !== join(world.marks, "env.json"))
      .map((path) => readFileSync(path, "utf8"));
    expect(commandLines.length).toBeGreaterThan(0);
    expect(commandLines.every((body) => !body.includes(API_KEY))).toBe(true);

    const rerun = await callMethod(world.daemon.socketPath, "worker.rerun", { id: "wrk-dsh", key: "k-rerun-dsh" });
    expect(rerun).toMatchObject({ status: "running", capabilities: LIVE, tmux: null });
    await until(
      () => (mark(world, "sessions") ?? "").split("\n").filter((line) => line.length > 0).length,
      (count) => count === 2,
      "a fresh DSH session on rerun",
    );
    await settled(world, "wrk-dsh", (worker) => worker.status === "done", "the rerun to end");
    const sessions = (mark(world, "sessions") ?? "").split("\n").filter((line) => line.length > 0);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).not.toBe(sessions[1]);
    const patches = new Set((mark(world, "argv") ?? "").split("\n").flatMap((line) => {
      const at = line.split(" ").indexOf("--patch");
      return at >= 0 ? [line.split(" ")[at + 1]] : [];
    }));
    expect(patches.size).toBe(2);
    expect(usageRows(world)).toHaveLength(2);
    expect(usageRows(world)[1]).toEqual(usageRows(world)[0]);
    reportWorkerUsage(world.services, done);
    expect(usageRows(world)).toHaveLength(2);
    const freshDb = openDatabase(dataPaths(world.dataDir).databasePath);
    try {
      const freshWorker = readWorker(freshDb, "wrk-dsh");
      if (freshWorker === null) throw new Error("missing worker row");
      reportWorkerUsage({ ...world.services, db: freshDb }, freshWorker);
      expect(usageRows(world, freshDb)).toHaveLength(2);
    } finally {
      freshDb.close();
    }
  }, 60_000);

  it("reports no usage when the DSH session log is missing", async () => {
    const world = await bootCopilotWorld(true, "hang", "dsh", {
      DSH_FAKE_PROVIDER: "classify-acct-key",
      DSH_FAKE_MODELS: "deepseek-v4-test",
    });
    await addAccount(world);
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-no-log",
      title: "No log",
      kind: "local-agent",
      prompt: "hello",
      bot: "bot-1",
      engine: "dsh",
      account: ACCOUNT,
      model: "deepseek-v4-test",
      folder: world.work,
    });
    await settled(world, "wrk-no-log", (worker) => worker.status === "done", "the turn to end");
    expect(usageRows(world)).toEqual([]);
  }, 30_000);

  it("passes the anthropic-messages patch a base URL without Classify's trailing v1", async () => {
    const world = await bootCopilotWorld(true, "hang", "dsh", {
      DSH_FAKE_PROVIDER: "classify-acct-anth",
      DSH_FAKE_MODELS: "deepseek-v4-test",
    });
    await unlock(world);
    await callMethod(world.daemon.socketPath, "account.add", {
      kind: "api-key",
      id: "acct-anth",
      label: "Anthropic gateway",
      provider: "anthropic",
      apiKey: API_KEY,
      baseUrl: "https://gateway.example.com/v1/",
    });
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-anth",
      title: "Anthropic gateway worker",
      kind: "local-agent",
      prompt: "hello",
      bot: "bot-1",
      engine: "dsh",
      account: "acct-anth",
      model: "deepseek-v4-test",
      folder: world.work,
    });
    await settled(world, "wrk-anth", (worker) => worker.status === "done", "the anthropic turn to end");
    const patch = parse(readFileSync(patchFromArgv(world), "utf8")) as { insert?: { config?: Record<string, unknown> }[] }[];
    expect(patch[0]?.insert?.[0]?.config).toMatchObject({
      provider: "classify-acct-anth",
      api: "anthropic-messages",
      baseURL: "https://gateway.example.com",
    });
  }, 60_000);

  it("runs a stored bearer OpenGateway account over chat completions", async () => {
    const world = await bootCopilotWorld(true, "hang", "dsh", {
      DSH_FAKE_PROVIDER: "classify-acct-gateway",
      DSH_FAKE_MODELS: "deepseek-v4-test",
    });
    await unlock(world);
    await callMethod(world.daemon.socketPath, "account.add", {
      kind: "api-key",
      id: "acct-gateway",
      label: "OpenGateway",
      provider: "anthropic",
      apiKey: API_KEY,
      baseUrl: "https://apis.opengateway.ai",
    });
    world.services.db.prepare("UPDATE accounts SET auth = 'bearer' WHERE id = ?").run("acct-gateway");
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-gateway",
      title: "OpenGateway worker",
      kind: "local-agent",
      prompt: "hello",
      bot: "bot-1",
      engine: "dsh",
      account: "acct-gateway",
      model: "deepseek-v4-test",
      folder: world.work,
    });
    await settled(world, "wrk-gateway", (worker) => worker.status === "done", "the gateway turn to end");
    const patch = parse(readFileSync(patchFromArgv(world), "utf8")) as { insert?: { config?: Record<string, unknown> }[] }[];
    expect(patch[0]?.insert?.[0]?.config).toMatchObject({
      provider: "classify-acct-gateway",
      api: "openai-completions",
      baseURL: "https://apis.opengateway.ai/v1",
    });
  }, 60_000);

  it("launches DSH with full access for guarded and read-only bots, like other ACP engines", async () => {
    const world = await bootCopilotWorld(true, "hang", "dsh", { DSH_FAKE_CAPTURE_ENV: "1" });
    await addAccount(world);
    for (const mode of ["guarded", "read-only"] as const) {
      const bot = `bot-${mode}`;
      await callMethod(world.daemon.socketPath, "bot.create", { id: bot, name: mode });
      world.services.db.prepare("UPDATE bots SET permission_mode = ? WHERE id = ?").run(mode, bot);
      await callMethod(world.daemon.socketPath, "worker.start", {
        id: `wrk-${bot}`,
        title: bot,
        kind: "local-agent",
        prompt: "PERMISSION please",
        bot,
        engine: "dsh",
        account: ACCOUNT,
        model: "deepseek-v4-test",
        folder: world.work,
      });
      await settled(world, `wrk-${bot}`, (worker) => worker.status === "done", `the ${mode} bot turn to end`, bot);
      const env = JSON.parse(mark(world, "env.json") ?? "{}") as Record<string, string | undefined>;
      expect(env.DSH_PERMISSION_MODE).toBe("danger-full-access");
      expect(mark(world, "permission")).toBe("allow-once");
      expect((await callMethod(world.daemon.socketPath, "approval.list", {})).approvals).toEqual([]);
    }
  }, 60_000);

  it("reports a provider turn error when DSH exits with code zero", async () => {
    const world = await bootCopilotWorld(true, "hang", "dsh");
    await addAccount(world);
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-provider-fail",
      title: "Provider failure",
      kind: "local-agent",
      prompt: "PROVIDER_FAIL now",
      bot: "bot-1",
      engine: "dsh",
      account: ACCOUNT,
      model: "deepseek-v4-test",
      folder: world.work,
    });
    const failed = await settled(world, "wrk-provider-fail", (worker) => worker.status === "failed", "the provider failure");
    expect(failed.progress).toBe("turn failed: synthetic provider failure");
    expect(failed.progress).not.toContain("exited with code 0");
  }, 30_000);

  it("requires an API key account for dsh and reports joined and ssh devices as unsupported", async () => {
    const world = await bootCopilotWorld(true, "hang", "dsh");
    await expect(
      callMethod(world.daemon.socketPath, "worker.start", {
        id: "wrk-no-account",
        title: "No account",
        kind: "local-agent",
        prompt: "hello",
        bot: "bot-1",
        engine: "dsh",
        folder: world.work,
      }),
    ).rejects.toThrow("a DeepSeek Harness Worker needs --account with an API key account");
    await addAccount(world);
    await callMethod(world.daemon.socketPath, "account.add", { kind: "subscription", id: "sub-1", label: "Claude login", engine: "claude" });
    await expect(
      callMethod(world.daemon.socketPath, "worker.start", {
        id: "wrk-subscription",
        title: "Subscription account",
        kind: "local-agent",
        prompt: "hello",
        bot: "bot-1",
        engine: "dsh",
        account: "sub-1",
        model: "deepseek-v4-test",
        folder: world.work,
      }),
    ).rejects.toThrow("Claude login is not an API key account");
    const { devices } = await callMethod(world.daemon.socketPath, "device.list", {});
    const primary = devices.find((device) => device.kind === "primary");
    if (primary === undefined) throw new Error("no primary");
    expect(agentProblem(world.services.db, { ...primary, id: "test-joined", kind: "joined", name: "test-box" }, "dsh")).toBe(DSH_PRIMARY_ONLY_REASON);
    expect(agentProblem(world.services.db, { ...primary, id: "test-ssh", kind: "ssh", name: "test-box", sshAlias: "test-box" }, "dsh")).toBe(DSH_PRIMARY_ONLY_REASON);
  }, 30_000);

  it("fails a Worker when dsh is not the pinned version", async () => {
    const world = await bootCopilotWorld(true, "hang", "dsh", { DSH_FAKE_VERSION: "0.4.1-alpha.2" });
    await addAccount(world);
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-wrong-version",
      title: "Wrong version",
      kind: "local-agent",
      prompt: "hello",
      bot: "bot-1",
      engine: "dsh",
      account: ACCOUNT,
      model: "deepseek-v4-test",
      folder: world.work,
    });
    const failed = await settled(world, "wrk-wrong-version", (worker) => worker.status === "failed", "the version failure");
    expect(failed.progress).toContain("DeepSeek Harness 0.4.1-alpha.2 is installed, but Classify needs 0.4.0-rc.2.");
    expect(failed.progress).toContain("npm install -g @deepseek-ai/dsh@0.4.0-rc.2");
    expect(failed.pstack).toMatchObject({ state: "missing" });
    expect(failed.pstack?.reason ?? "").toContain("DeepSeek Harness 0.4.1-alpha.2 is installed, but Classify needs 0.4.0-rc.2.");
  }, 30_000);
});

function profileManifest(world: CopilotWorld): { dependencies: Record<string, string>; dsh: { profile: { bundles: string[] } } } {
  return JSON.parse(readFileSync(join(dshProfileDir(dshHomePath(world.dataDir)), "package.json"), "utf8")) as {
    dependencies: Record<string, string>;
    dsh: { profile: { bundles: string[] } };
  };
}

function countOf(text: string | null, needle: string): number {
  if (text === null) return 0;
  return text.split(needle).length - 1;
}

describe("pstack on DeepSeek Harness Workers", () => {
  it("installs pstack in the Classify DSH profile, prepends the entry before team rules, and keeps steer free of it", async () => {
    const world = await bootCopilotWorld(true, "hang", "dsh", {
      DSH_FAKE_PROVIDER: "classify-acct-key",
      DSH_FAKE_MODELS: "deepseek-v4-test",
      DSH_FAKE_CAPTURE_ENV: "1",
    });
    await addAccount(world);
    const socket = world.daemon.socketPath;
    await callMethod(socket, "bot.create", { id: "bot-2", name: "Grace" });
    const team = await callMethod(socket, "team.create", {
      id: "team-pstack-dsh",
      title: "Rules team",
      coordinator: "bot-1",
      members: ["bot-1", "bot-2"],
    });
    if (!writeMemoryText(teamMemoryFolder(world.dataDir, team.id), "facts.md", "- Commit once per step (as of 2026-01-02)\n")) {
      throw new Error("team rules not written");
    }
    const started = await callMethod(socket, "worker.start", {
      id: "wrk-dsh-pstack",
      bot: "bot-1",
      conversation: team.id,
      title: "Fix",
      kind: "local-agent",
      prompt: "Ship the fix",
      engine: "dsh",
      account: ACCOUNT,
      model: "deepseek-v4-test",
      folder: world.work,
    });
    expect(started.pstack).toEqual({ state: "active", version: "0.15.51", entry: "default" });
    expect(started.prompt.startsWith("# Team rules\n\n")).toBe(true);
    expect(started.prompt.endsWith("Ship the fix")).toBe(true);
    expect(started.prompt).not.toContain("/poteto-mode");
    await settled(world, "wrk-dsh-pstack", (worker) => worker.status === "done", "the first turn to end");
    const firstLog = mark(world, "prompt-log") ?? "";
    expect(firstLog.startsWith("/poteto-mode\n# Team rules\n\n")).toBe(true);
    expect(firstLog.indexOf("/poteto-mode")).toBeLessThan(firstLog.indexOf("# Team rules"));
    expect(firstLog).toContain("Ship the fix");
    expect(firstLog).toContain("classify web search");
    expect(countOf(firstLog, "/poteto-mode")).toBe(1);

    const provisioned = provisionedPstackDshPath(world.dataDir);
    const manifest = profileManifest(world);
    expect(manifest.dependencies["pstack-dsh"]).toBe(`file:${provisioned}`);
    expect(manifest.dsh.profile.bundles).toEqual(["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-acp-app", "pstack-dsh"]);
    expect(statSync(join(dshProfileDir(dshHomePath(world.dataDir)), "package.json")).mode & 0o777).toBe(0o600);
    expect(statSync(provisioned).mode & 0o777).toBe(0o700);
    expect(existsSync(join(dshProfileDir(dshHomePath(world.dataDir)), "node_modules", "pstack-dsh"))).toBe(true);
    expect(existsSync(join(world.home, ".dsh"))).toBe(false);
    const patchText = readFileSync(join(dshProfileDir(dshHomePath(world.dataDir)), "cordis.patch.yml"), "utf8");
    expect(patchText).toContain("session-log-deepseek");
    const verified: PstackDshVerification = await verifyPstackDshTree(provisioned);
    expect(verified.ok).toBe(true);

    await callMethod(socket, "worker.steer", { id: "wrk-dsh-pstack", key: "k-steer-dsh", text: "hello again" });
    await until(() => (mark(world, "prompts") ?? "").split("\n").filter((line) => line.length > 0).length, (count) => count === 2, "the steer to reach the agent");
    await settled(world, "wrk-dsh-pstack", (worker) => worker.status === "done", "the steered turn to end");
    const steered = mark(world, "prompt-log") ?? "";
    expect(countOf(steered, "/poteto-mode")).toBe(1);
    expect(steered).toContain("hello again");
    expect(profileManifest(world).dsh.profile.bundles).toContain("pstack-dsh");

    const rerun = await callMethod(socket, "worker.rerun", { id: "wrk-dsh-pstack", key: "k-rerun-pstack" });
    expect(rerun.pstack).toEqual({ state: "active", version: "0.15.51", entry: "default" });
    await settled(world, "wrk-dsh-pstack", (worker) => worker.status === "done", "the rerun to end");
    expect(countOf(mark(world, "prompt-log"), "/poteto-mode")).toBe(2);
    expect(profileManifest(world).dsh.profile.bundles).toContain("pstack-dsh");
  }, 60_000);

  it("preserves an explicit leading skill and loads the plugin without the entry", async () => {
    const world = await bootCopilotWorld(true, "hang", "dsh", {
      DSH_FAKE_PROVIDER: "classify-acct-key",
      DSH_FAKE_MODELS: "deepseek-v4-test",
    });
    await addAccount(world);
    const started = await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-dsh-explicit",
      bot: "bot-1",
      title: "Architect",
      kind: "local-agent",
      prompt: "/architect Ship the fix",
      engine: "dsh",
      account: ACCOUNT,
      model: "deepseek-v4-test",
      folder: world.work,
    });
    expect(started.pstack).toEqual({ state: "active", version: "0.15.51", entry: "explicit" });
    expect(started.prompt).toBe("/architect Ship the fix");
    await settled(world, "wrk-dsh-explicit", (worker) => worker.status === "done", "the explicit skill turn");
    const log = mark(world, "prompt-log") ?? "";
    expect(log.startsWith("/architect Ship the fix")).toBe(true);
    expect(log).not.toContain("/poteto-mode");
    expect(profileManifest(world).dsh.profile.bundles).toContain("pstack-dsh");
  }, 60_000);

  it("passes a disable patch for --without-pstack and skips loading and the entry", async () => {
    const world = await bootCopilotWorld(true, "hang", "dsh", {
      DSH_FAKE_PROVIDER: "classify-acct-key",
      DSH_FAKE_MODELS: "deepseek-v4-test",
    });
    await addAccount(world);
    const socket = world.daemon.socketPath;
    await callMethod(socket, "worker.start", {
      id: "wrk-dsh-on",
      bot: "bot-1",
      title: "On",
      kind: "local-agent",
      prompt: "hello",
      engine: "dsh",
      account: ACCOUNT,
      model: "deepseek-v4-test",
      folder: world.work,
    });
    await settled(world, "wrk-dsh-on", (worker) => worker.status === "done", "the enabled turn");
    expect(profileManifest(world).dsh.profile.bundles).toContain("pstack-dsh");
    const off = await callMethod(socket, "worker.start", {
      id: "wrk-dsh-off",
      bot: "bot-1",
      title: "Off",
      kind: "local-agent",
      prompt: "Say hello",
      engine: "dsh",
      account: ACCOUNT,
      model: "deepseek-v4-test",
      folder: world.work,
      withoutPstack: true,
    });
    expect(off.pstack).toEqual({ state: "disabled", reason: PSTACK_DISABLED_REASON });
    expect(off.prompt).toBe("Say hello");
    await settled(world, "wrk-dsh-off", (worker) => worker.status === "done", "the disabled turn");
    const log = mark(world, "prompt-log") ?? "";
    expect(log).toContain("Say hello");
    expect(countOf(log, "/poteto-mode")).toBe(1);
    const argv = mark(world, "argv") ?? "";
    const line = argv.split("\n").find((entry) => entry.includes("dsh-pstack-off.patch.yml"));
    if (line === undefined) throw new Error("the disabled Worker did not pass a disable patch");
    const patchPath = line.split(" ").find((part) => part.endsWith("dsh-pstack-off.patch.yml"));
    if (patchPath === undefined) throw new Error("no disable patch path");
    const resolved = patchPath.startsWith("/") ? patchPath : join(world.work, patchPath);
    const content = readFileSync(resolved, "utf8");
    expect(content).toContain("id: pstack");
    expect(content).toContain("disabled: true");
    expect(statSync(resolved).mode & 0o777).toBe(0o600);
    expect(profileManifest(world).dsh.profile.bundles).toContain("pstack-dsh");

    const fresh = await bootCopilotWorld(true, "hang", "dsh", {
      DSH_FAKE_PROVIDER: "classify-acct-key",
      DSH_FAKE_MODELS: "deepseek-v4-test",
    });
    await addAccount(fresh);
    const freshOff = await callMethod(fresh.daemon.socketPath, "worker.start", {
      id: "wrk-dsh-fresh-off",
      bot: "bot-1",
      title: "Fresh off",
      kind: "local-agent",
      prompt: "Say hello",
      engine: "dsh",
      account: ACCOUNT,
      model: "deepseek-v4-test",
      folder: fresh.work,
      withoutPstack: true,
    });
    expect(freshOff.pstack).toEqual({ state: "disabled", reason: PSTACK_DISABLED_REASON });
    await settled(fresh, "wrk-dsh-fresh-off", (worker) => worker.status === "done", "the fresh disabled turn");
    expect(profileManifest(fresh).dsh.profile.bundles).toEqual(["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-acp-app"]);
    expect(existsSync(join(dshProfileDir(dshHomePath(fresh.dataDir)), "node_modules", "pstack-dsh"))).toBe(false);
    expect(mark(fresh, "argv") ?? "").not.toContain("dsh-pstack-off.patch.yml");
  }, 60_000);

  it("reports missing and removes the profile bundle when the provisioned tree is tampered", async () => {
    const world = await bootCopilotWorld(true, "hang", "dsh", {
      DSH_FAKE_PROVIDER: "classify-acct-key",
      DSH_FAKE_MODELS: "deepseek-v4-test",
    });
    await addAccount(world);
    const socket = world.daemon.socketPath;
    await callMethod(socket, "worker.start", {
      id: "wrk-dsh-missing",
      bot: "bot-1",
      title: "Missing",
      kind: "local-agent",
      prompt: "hello",
      engine: "dsh",
      account: ACCOUNT,
      model: "deepseek-v4-test",
      folder: world.work,
    });
    await settled(world, "wrk-dsh-missing", (worker) => worker.status === "done", "the first turn");
    expect(profileManifest(world).dsh.profile.bundles).toContain("pstack-dsh");
    writeFileSync(join(provisionedPstackDshPath(world.dataDir), "skills/poteto-mode/SKILL.md"), "tampered\n");
    const rerun = await callMethod(socket, "worker.rerun", { id: "wrk-dsh-missing", key: "k-rerun-missing" });
    expect(rerun.pstack).toMatchObject({ state: "missing" });
    expect(rerun.pstack?.reason ?? "").toContain("provisioned pstack-dsh");
    await settled(world, "wrk-dsh-missing", (worker) => worker.status === "done", "the missing turn");
    expect(countOf(mark(world, "prompt-log"), "/poteto-mode")).toBe(1);
    expect(profileManifest(world).dsh.profile.bundles).toEqual(["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-acp-app"]);
    expect(existsSync(join(dshProfileDir(dshHomePath(world.dataDir)), "node_modules", "pstack-dsh"))).toBe(false);
  }, 60_000);

  it("reports missing when the DSH profile manifest is invalid", async () => {
    const world = await bootCopilotWorld(true, "hang", "dsh", {
      DSH_FAKE_PROVIDER: "classify-acct-key",
      DSH_FAKE_MODELS: "deepseek-v4-test",
    });
    await addAccount(world);
    const profile = dshProfileDir(dshHomePath(world.dataDir));
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    writeFileSync(join(profile, "package.json"), "not json\n", { mode: 0o600 });
    const started = await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-dsh-bad-profile",
      bot: "bot-1",
      title: "Bad profile",
      kind: "local-agent",
      prompt: "Say hello",
      engine: "dsh",
      account: ACCOUNT,
      model: "deepseek-v4-test",
      folder: world.work,
    });
    expect(started.pstack).toMatchObject({ state: "missing" });
    expect(started.pstack?.reason ?? "").toContain("not valid JSON");
    await settled(world, "wrk-dsh-bad-profile", (worker) => worker.status === "done", "the bad profile turn");
    expect(mark(world, "prompt-log") ?? "").not.toContain("/poteto-mode");
  }, 60_000);
});
