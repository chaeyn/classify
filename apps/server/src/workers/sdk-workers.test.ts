import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Message } from "@chaeyn/classify-protocol";
import { TURN_TOKEN_ENV, workerGrantForToken } from "../approvals/token.js";
import { callMethod } from "../cli/client.js";
import { apiError, assistantText, init, success, tick, toolResult, toolUse } from "../engines/claude-sdk-fake.test-util.js";
import { until } from "./copilot-world.test-util.js";
import { readSpend } from "../accounts/spend.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import { openDatabase } from "../db/database.js";
import { putEnvSetting } from "../envsettings/env-settings.js";
import { routeClaudeWorker } from "./sdk-workers.js";
import { promptWithWorkerHint } from "./worker-hint.js";
import { PSTACK_DISABLED_REASON } from "./pstack.js";
import { setWorkerAgentIdleMs } from "./acp-workers.js";
import { bootSdkWorld, closeSdkWorlds, readWorker, startSdk, type SdkWorld } from "./sdk-world.test-util.js";

const LIVE = ["steer", "stop", "rerun"];

afterEach(async () => {
  setWorkerAgentIdleMs(null);
  await closeSdkWorlds();
});

async function transcript(world: SdkWorld, id: string): Promise<readonly Message[]> {
  const worker = await readWorker(world, id);
  if (worker.transcript === null) return [];
  return (await callMethod(world.daemon.socketPath, "conversation.read", { conversation: worker.transcript })).messages;
}

function settled(world: SdkWorld, id: string, done: (status: string) => boolean, what: string): ReturnType<typeof readWorker> {
  return until(() => readWorker(world, id), (worker) => done(worker.status), what);
}

describe("Claude Workers on the Agent SDK for an API-key bot", () => {
  it("runs with no tmux, shows steps, steers the same session, stops, and offers no terminal", async () => {
    const world = await bootSdkWorld();
    const started = await startSdk(world, "wrk-sdk", "fix the build");
    expect(started).toMatchObject({ engine: "claude-sdk", account: "key-1", status: "running", tmux: null, device: world.primary, capabilities: LIVE });
    expect(started.capabilities).not.toContain("terminal");
    expect(started.pstack).toEqual({ state: "loaded", version: "0.15.51", entry: "default" });
    expect(started.prompt).toBe("fix the build");
    expect(world.sdk.last.options.plugins).toEqual([
      { type: "local", path: join(world.dataDir, "agents", "pstack", "0.15.51") },
    ]);
    expect(world.sdk.last.options.pluginDelivery).toBe("argv");
    expect(world.sdk.last.options.settingSources).toEqual([]);
    expect(world.sdk.last.options.systemPrompt).toEqual({ type: "preset", preset: "claude_code" });
    expect(world.sdk.last.options.cwd).toBe(world.work);
    expect(world.sdk.last.options.env["ANTHROPIC_API_KEY"]).toBeDefined();
    const scratch = join(world.dataDir, "tmp", "workers", "wrk-sdk");
    expect(world.sdk.last.options.env["TMPDIR"]).toBe(scratch);
    expect(existsSync(scratch)).toBe(true);
    expect(statSync(scratch).mode & 0o777).toBe(0o700);

    world.sdk.last.push(init(), assistantText("looking"), toolUse("t1", "Bash", { command: "npm test" }), toolResult("t1", true), success("fixed"));
    const done = await settled(world, "wrk-sdk", (status) => status === "done", "the first turn");
    expect(done.capabilities).toEqual(LIVE);
    const rows = await until(() => transcript(world, "wrk-sdk"), (messages) => messages.length === 3, "the rows");
    expect(rows.map((message) => message.kind)).toEqual(["user", "assistant", "step"]);
    expect(rows[2]).toMatchObject({ kind: "step", tool: "Bash", status: "failed" });

    await callMethod(world.daemon.socketPath, "worker.steer", { id: "wrk-sdk", key: "k-steer-1", text: "also add a test" });
    expect((await readWorker(world, "wrk-sdk")).status).toBe("running");
    await tick(5);
    expect(world.sdk.last.inputs).toEqual([
      promptWithWorkerHint("/pstack:poteto-mode\nfix the build", true),
      "also add a test",
    ]);
    expect(world.sdk.queries).toHaveLength(1);
    world.sdk.last.push(success("tested"));
    await settled(world, "wrk-sdk", (status) => status === "done", "the steered turn");

    await callMethod(world.daemon.socketPath, "worker.stop", { id: "wrk-sdk", key: "k-stop-1" });
    const stopped = await settled(world, "wrk-sdk", (status) => status === "cancelled", "the stop");
    expect(stopped.capabilities).toEqual(["rerun"]);
    expect(world.sdk.last.interrupts).toBe(1);
  }, 30_000);

  it("gives a main-device SDK Worker a worker token and the classify hint, and revokes the token when it ends", async () => {
    const world = await bootSdkWorld();
    const started = await startSdk(world, "wrk-token", "look it up");
    const token = world.sdk.last.options.env[TURN_TOKEN_ENV];
    if (token === undefined) throw new Error("the SDK process had no worker token");
    expect(token).toMatch(/^classify_wrk_[A-Za-z0-9_-]{43}$/);
    expect(workerGrantForToken(world.services.db, token)).toEqual({
      workerId: "wrk-token",
      botId: "bot-1",
      conversationId: started.conversation,
    });
    expect(world.sdk.last.inputs[0]).toContain("classify web search");
    expect(started.prompt).toBe("look it up");
    expect(JSON.stringify(await readWorker(world, "wrk-token"))).not.toContain(token);
    world.sdk.last.push(init(), assistantText("found it"), success("found it"));
    await settled(world, "wrk-token", (status) => status === "done", "the token Worker turn");
    expect(workerGrantForToken(world.services.db, token)).toBeNull();
  }, 30_000);

  it("closes the agent of a finished Worker after it has been idle", async () => {
    setWorkerAgentIdleMs(1);
    const world = await bootSdkWorld();
    await startSdk(world, "wrk-idle", "finish");
    world.sdk.last.push(init(), assistantText("done"), success("done"));
    await settled(world, "wrk-idle", (status) => status === "done", "the turn");
    const query = world.sdk.last;
    await until(() => query.closed, (closed) => closed, "the idle agent close");
    await expect(callMethod(world.daemon.socketPath, "worker.steer", { id: "wrk-idle", key: "k-steer-idle", text: "more" })).rejects.toThrow(
      "the worker's agent process is gone",
    );
  }, 30_000);

  it("lends an env setting named with --env to the SDK process and keeps it out of rows and logs", async () => {
    const value = "test-lent-canary-c05e-7d18";
    const world = await bootSdkWorld();
    await putEnvSetting(world.services.db, world.services.secrets, "TEST_TOKEN", "bot-1", value, new Date().toISOString());
    const started = await startSdk(world, "wrk-sdk-env", "publish it", { env: ["TEST_TOKEN"] });
    expect(started).toMatchObject({ engine: "claude-sdk", status: "running" });
    expect(world.sdk.last.options.env["TEST_TOKEN"]).toBe(value);
    world.sdk.last.push(init(), assistantText("published"), success("published"));
    const done = await settled(world, "wrk-sdk-env", (status) => status === "done", "the turn");
    expect(JSON.stringify([done, await transcript(world, "wrk-sdk-env"), world.logs])).not.toContain(value);
    expect(JSON.stringify(world.services.db.prepare("SELECT * FROM workers").all())).not.toContain(value);
  }, 30_000);

  it("preserves an explicit skill, skips entry for withoutPstack, and applies rerun overrides", async () => {
    const world = await bootSdkWorld();
    const explicit = await startSdk(world, "wrk-sdk-explicit", "/pstack:architect do it");
    await tick(5);
    expect(explicit.pstack).toEqual({ state: "loaded", version: "0.15.51", entry: "explicit" });
    expect(explicit.prompt).toBe("/pstack:architect do it");
    expect(world.sdk.last.inputs).toEqual([promptWithWorkerHint("/pstack:architect do it", true)]);
    expect(world.sdk.last.options.plugins).toEqual([
      { type: "local", path: join(world.dataDir, "agents", "pstack", "0.15.51") },
    ]);
    world.sdk.last.push(success("done"));
    await settled(world, "wrk-sdk-explicit", (status) => status === "done", "the explicit turn");

    const started = await startSdk(world, "wrk-sdk-off", "fix the build", { withoutPstack: true });
    await tick(5);
    expect(started.pstack).toEqual({ state: "disabled", reason: PSTACK_DISABLED_REASON });
    expect(started.prompt).toBe("fix the build");
    expect(world.sdk.last.inputs).toEqual([promptWithWorkerHint("fix the build", true)]);
    expect(world.sdk.last.options.plugins).toBeUndefined();
    world.sdk.last.push(success("done"));
    await settled(world, "wrk-sdk-off", (status) => status === "done", "the opted-out turn");

    await callMethod(world.daemon.socketPath, "worker.rerun", { id: "wrk-sdk-off", key: "k-rerun-on", withoutPstack: false });
    await tick(5);
    expect(world.sdk.last.inputs).toEqual([promptWithWorkerHint("/pstack:poteto-mode\nfix the build", true)]);
    expect(world.sdk.last.options.plugins).toEqual([
      { type: "local", path: join(world.dataDir, "agents", "pstack", "0.15.51") },
    ]);
    expect((await readWorker(world, "wrk-sdk-off")).pstack).toEqual({ state: "loaded", version: "0.15.51", entry: "default" });
    world.sdk.last.push(success("done"));
    await settled(world, "wrk-sdk-off", (status) => status === "done", "the re-enabled turn");

    await callMethod(world.daemon.socketPath, "worker.rerun", { id: "wrk-sdk-off", key: "k-rerun-off", withoutPstack: true });
    await tick(5);
    expect(world.sdk.last.inputs).toEqual([promptWithWorkerHint("fix the build", true)]);
    expect(world.sdk.last.options.plugins).toBeUndefined();
    expect((await readWorker(world, "wrk-sdk-off")).pstack).toEqual({ state: "disabled", reason: PSTACK_DISABLED_REASON });
    world.sdk.last.push(success("done"));
    await settled(world, "wrk-sdk-off", (status) => status === "done", "the re-disabled turn");
  }, 30_000);

  it("omits the plugin and entry when the provisioned pstack tree is invalid", async () => {
    const world = await bootSdkWorld();
    const target = join(world.dataDir, "agents", "pstack", "0.15.51");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "plugin.json"), '{"name":"pstack","version":"0.15.50","license":"MIT"}');
    const started = await startSdk(world, "wrk-sdk-missing", "fix the build");
    await tick(5);
    expect(started.pstack).toMatchObject({ state: "missing" });
    expect(started.pstack?.reason ?? "").toContain("provisioned pstack 0.15.51 tree is not valid");
    expect(world.sdk.last.options.plugins).toBeUndefined();
    expect(world.sdk.last.inputs).toEqual([promptWithWorkerHint("fix the build", true)]);
    world.sdk.last.push(success("done"));
    await settled(world, "wrk-sdk-missing", (status) => status === "done", "the missing-pstack turn");
  }, 30_000);

  it("adds tokens and the change in cumulative cost to the account's spend", async () => {
    const world = await bootSdkWorld();
    await startSdk(world, "wrk-spend", "count it");
    world.sdk.last.push(success("one", {}, 0.01));
    await settled(world, "wrk-spend", (status) => status === "done", "the first turn");
    await callMethod(world.daemon.socketPath, "worker.steer", { id: "wrk-spend", key: "k-steer-sp", text: "more" });
    world.sdk.last.push(success("two", {}, 0.03));
    await until(() => readSpend(world.services.db, "key-1"), (spend) => spend?.runs === 2, "the second result");
    const spend = readSpend(world.services.db, "key-1");
    expect(spend).toEqual({ input: 20, output: 10, cacheRead: 4, cacheWrite: 2, costUsd: 0.03, runs: 2 });
    const worker = await readWorker(world, "wrk-spend");
    const rows = world.services.db.prepare("SELECT kind, bot_id, conversation_id, turn_id, account_id, input FROM model_usage ORDER BY id").all();
    const row = { kind: "worker", bot_id: worker.bot, conversation_id: worker.conversation, turn_id: null, account_id: "key-1", input: 13 };
    expect(rows).toEqual([row, row]);
    const costs = world.services.db.prepare("SELECT cost_usd FROM model_usage ORDER BY id").all().map((item) => Number(item["cost_usd"]));
    expect(costs[0]).toBe(0.01);
    expect(costs[1]).toBeCloseTo(0.02, 10);

    await world.daemon.close();
    const reopened = openDatabase(join(world.dataDir, DATABASE_FILENAME));
    try {
      expect(readSpend(reopened, "key-1")).toEqual(spend);
    } finally {
      reopened.close();
    }
  }, 30_000);

  it("fails with the error text from the SDK result", async () => {
    const world = await bootSdkWorld();
    await startSdk(world, "wrk-err", "do it");
    world.sdk.last.push(apiError("API Error: 529 Overloaded", 529));
    const failed = await settled(world, "wrk-err", (status) => status === "failed", "the failure");
    expect(failed.progress).toBe("API Error: 529 Overloaded (HTTP 529)");
    expect(failed.capabilities).toEqual(["rerun"]);
  }, 30_000);

  it("fails with the crash text when the SDK process dies", async () => {
    const world = await bootSdkWorld();
    await startSdk(world, "wrk-crash", "do it");
    world.sdk.last.crash(new Error("Claude Code process exited with code 1"));
    const failed = await settled(world, "wrk-crash", (status) => status === "failed", "the failure");
    expect(failed.progress).toBe("Claude Code process exited with code 1");
  }, 30_000);

  it("resumes the earlier session when a failed Worker reruns", async () => {
    const world = await bootSdkWorld();
    await startSdk(world, "wrk-resume", "long task");
    const firstSession = world.sdk.last.options.sessionId;
    expect(firstSession).toBeDefined();
    world.sdk.last.push(apiError("API Error: 500 oops", 500));
    await settled(world, "wrk-resume", (status) => status === "failed", "the failure");
    await callMethod(world.daemon.socketPath, "worker.rerun", { id: "wrk-resume", key: "k-rerun-1" });
    expect(world.sdk.queries).toHaveLength(2);
    expect(world.sdk.last.options.resume).toBe(firstSession);
    expect(world.sdk.last.inputs).toEqual([promptWithWorkerHint("Continue the task where you left off.", true)]);
    expect((await readWorker(world, "wrk-resume")).pstack).toEqual({ state: "loaded", version: "0.15.51", entry: "default" });
    expect(world.sdk.last.options.plugins).toEqual([
      { type: "local", path: join(world.dataDir, "agents", "pstack", "0.15.51") },
    ]);
    world.sdk.last.push(success());
    await settled(world, "wrk-resume", (status) => status === "done", "the resumed run");
  }, 30_000);

  it("resumes the session of a Worker that a server restart cut off", async () => {
    const world = await bootSdkWorld();
    await startSdk(world, "wrk-restart", "long task");
    const firstSession = world.sdk.last.options.sessionId;
    world.services.db.prepare("UPDATE workers SET progress = ? WHERE id = 'wrk-restart'").run("Classify Server restarted, so the worker's agent process ended");
    await callMethod(world.daemon.socketPath, "worker.stop", { id: "wrk-restart", key: "k-stop-r" });
    await settled(world, "wrk-restart", (status) => status === "cancelled", "the stop");
    world.services.db.prepare("UPDATE workers SET progress = ? WHERE id = 'wrk-restart'").run("Classify Server restarted, so the worker's agent process ended");
    await callMethod(world.daemon.socketPath, "worker.rerun", { id: "wrk-restart", key: "k-rerun-r" });
    expect(world.sdk.last.options.resume).toBe(firstSession);
  }, 30_000);

  it("shows an approval card through canUseTool and carries the answer back", async () => {
    const world = await bootSdkWorld();
    await startSdk(world, "wrk-ask", "clean up");
    expect(world.sdk.last.options.permissionMode).toBe("bypassPermissions");
    const gate = world.sdk.last.options.canUseTool;
    expect(gate).toBeDefined();
    const allowed = gate?.("Bash", { command: "rm -rf build" }, { signal: new AbortController().signal });
    const pending = await until(
      () => callMethod(world.daemon.socketPath, "approval.list", {}),
      (value) => value.approvals.some((item) => item.state === "pending"),
      "the approval card",
    );
    expect(pending.approvals.find((item) => item.state === "pending")).toMatchObject({ tool: "Bash", summary: "rm -rf build" });
    await callMethod(world.daemon.socketPath, "approval.resolve", { id: pending.approvals.find((item) => item.state === "pending")?.id ?? "", decision: "allow-once", key: "k-allow-1" });
    expect(await allowed).toEqual({ behavior: "allow", updatedInput: { command: "rm -rf build" } });

    const denied = gate?.("Write", { file_path: "/etc/x" }, { signal: new AbortController().signal });
    const next = await until(
      () => callMethod(world.daemon.socketPath, "approval.list", {}),
      (value) => value.approvals.some((item) => item.state === "pending"),
      "the second card",
    );
    const second = next.approvals.find((item) => item.state === "pending");
    await callMethod(world.daemon.socketPath, "approval.resolve", { id: second?.id ?? "", decision: "deny", key: "k-deny-1" });
    expect(await denied).toEqual({ behavior: "deny", message: "This call is not allowed." });
  }, 30_000);

  it("falls back to a Claude Code terminal Worker on an ssh device and says so", async () => {
    const world = await bootSdkWorld();
    world.services.db
      .prepare("INSERT INTO devices (id, name, kind, public_key, ssh_alias, paired_at) VALUES ('dev-ssh', 'test-box', 'ssh', NULL, 'test-box', ?)")
      .run(new Date().toISOString());
    const worker = await startSdk(world, "wrk-ssh", "remote job", { device: "dev-ssh" });
    expect(world.sdk.queries).toHaveLength(0);
    const after = await readWorker(world, worker.id);
    expect(after.engine).toBe("claude");
    expect(after.account).toBeUndefined();
    expect(after.pstack).toMatchObject({ state: "unsupported" });
    expect(after.placement ?? "").toContain("The Claude Agent SDK runs only on the main device for now (test-box)");
    expect(after.placement ?? "").toContain("never puts the API key on a command line");
    expect(world.services.db.prepare("SELECT count(*) AS n FROM worker_tokens").get()).toEqual({ n: 0 });
  }, 30_000);
});

describe("routing a Claude Worker by account kind", () => {
  it("picks the SDK only for an Anthropic API-key account and keeps everything else on the CLI", async () => {
    const world = await bootSdkWorld();
    const db = world.services.db;
    await callMethod(world.daemon.socketPath, "account.add", { kind: "subscription", id: "sub-1", label: "Claude login", engine: "claude" });
    await callMethod(world.daemon.socketPath, "bot.create", { id: "bot-sub", name: "Grace", chain: [{ account: "sub-1", model: "claude-synthetic" }] });
    await callMethod(world.daemon.socketPath, "bot.create", { id: "bot-bare", name: "Linus" });
    expect(routeClaudeWorker(db, { engine: "claude", bot: "bot-1" })).toEqual({ engine: "claude-sdk", account: "key-1" });
    expect(routeClaudeWorker(db, { engine: "claude", bot: "bot-sub" })).toBeNull();
    expect(routeClaudeWorker(db, { engine: "claude", bot: "bot-bare" })).toBeNull();
    expect(routeClaudeWorker(db, { engine: "claude" })).toBeNull();
    expect(routeClaudeWorker(db, { engine: "claude", bot: "bot-sub", account: "key-1" })).toEqual({ engine: "claude-sdk", account: "key-1" });
    expect(routeClaudeWorker(db, { engine: "claude", bot: "bot-1", account: "sub-1" })).toBeNull();
    expect(routeClaudeWorker(db, { engine: "claude-code", bot: "bot-1" })).toBeNull();
    expect(routeClaudeWorker(db, { engine: "codex", bot: "bot-1" })).toBeNull();
    expect(routeClaudeWorker(db, { engine: "copilot", bot: "bot-1" })).toBeNull();
    expect(routeClaudeWorker(db, { engine: "claude-sdk", bot: "bot-1" })).toEqual({ engine: "claude-sdk", account: "key-1" });
  }, 30_000);
});
