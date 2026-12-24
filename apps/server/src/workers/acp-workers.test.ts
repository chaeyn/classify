import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Message, Worker } from "@chaeyn/classify-protocol";
import { TURN_TOKEN_ENV, workerGrantForToken } from "../approvals/token.js";
import { agentProblem } from "../agents/agents.js";
import { putEnvSetting } from "../envsettings/env-settings.js";
import { filesHolding } from "../test/files-holding.test-util.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { watchAcpProgress } from "./acp-workers.js";
import { promptWithWorkerHint } from "./worker-hint.js";
import { STALL_MS } from "./stall.js";
import { readWorker, settleWorker } from "./workers.js";
import { bootCopilotWorld, closeCopilotWorlds, restartCopilotWorld, until, type CopilotWorld } from "./copilot-world.test-util.js";

const LIVE = ["steer", "stop", "rerun"];

afterEach(async () => {
  await closeCopilotWorlds();
});

async function start(world: CopilotWorld, id: string, prompt: string): Promise<Worker> {
  return callMethod(world.daemon.socketPath, "worker.start", {
    id,
    title: "Copilot worker",
    kind: "local-agent",
    prompt,
    bot: "bot-1",
    engine: "copilot",
    folder: world.work,
  });
}

async function read(world: CopilotWorld, id: string): Promise<Worker> {
  const { workers } = await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" });
  const worker = workers.find((item) => item.id === id);
  if (worker === undefined) throw new Error(`no worker ${id}`);
  return worker;
}

function settled(world: CopilotWorld, id: string, done: (worker: Worker) => boolean, what: string): Promise<Worker> {
  return until(() => read(world, id), done, what);
}

async function transcript(world: CopilotWorld, id: string): Promise<readonly Message[]> {
  const worker = await read(world, id);
  if (worker.transcript === null) return [];
  return (await callMethod(world.daemon.socketPath, "conversation.read", { conversation: worker.transcript })).messages;
}

function mark(world: CopilotWorld, name: string): string | null {
  const path = join(world.marks, name);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

describe("GitHub Copilot Workers over ACP", () => {
  it("starts through the protocol, stores transcript rows, steers, stops, and reruns", async () => {
    const world = await bootCopilotWorld();
    const started = await start(world, "wrk-acp", "TOOL please");
    expect(started).toMatchObject({
      id: "wrk-acp",
      status: "running",
      engine: "copilot",
      device: world.primary,
      folder: world.work,
      tmux: null,
      capabilities: LIVE,
    });
    expect(mark(world, "cwd")).toBe(world.work);

    const done = await settled(world, "wrk-acp", (worker) => worker.status === "done", "the first turn to end");
    expect(done.capabilities).toEqual(LIVE);
    const rows = await until(() => transcript(world, "wrk-acp"), (messages) => messages.length === 4, "the transcript rows");
    expect(rows.map((message) => message.kind)).toEqual(["user", "assistant", "step", "assistant"]);
    expect(rows[0]).toMatchObject({ kind: "user", text: promptWithWorkerHint("TOOL please", true) });
    expect(rows[1]).toMatchObject({ kind: "assistant", text: "working " });
    expect(rows[2]).toMatchObject({ kind: "step", tool: "Read", status: "done" });
    expect(rows[3]).toMatchObject({ kind: "assistant", text: "done" });
    expect(done.transcript).not.toBe(done.conversation);

    await callMethod(world.daemon.socketPath, "worker.steer", { id: "wrk-acp", key: "k-steer-1", text: "SLOW" });
    expect((await read(world, "wrk-acp")).status).toBe("running");
    await until(() => mark(world, "prompts"), (value) => value === "2", "the steer to reach the agent");
    await until(() => transcript(world, "wrk-acp"), (messages) => messages.some((message) => message.kind === "user" && message.text === "SLOW"), "the steer row");
    await callMethod(world.daemon.socketPath, "worker.steer", { id: "wrk-acp", key: "k-steer-1", text: "SLOW" });
    expect(mark(world, "prompts")).toBe("2");

    await callMethod(world.daemon.socketPath, "worker.stop", { id: "wrk-acp", key: "k-stop-1" });
    const cancelled = await settled(world, "wrk-acp", (worker) => worker.status === "cancelled", "the stop");
    expect(cancelled.capabilities).toEqual(["rerun"]);
    expect(mark(world, "cancel")).toBe("cancel");
    const { requests } = await callMethod(world.daemon.socketPath, "worker.inbox", { id: "wrk-acp" });
    expect(requests).toEqual([]);
    await expect(callMethod(world.daemon.socketPath, "worker.steer", { id: "wrk-acp", key: "k-steer-2", text: "again" })).rejects.toThrow();

    const rerun = await callMethod(world.daemon.socketPath, "worker.rerun", { id: "wrk-acp", key: "k-rerun-1" });
    expect(rerun).toMatchObject({ status: "running", stopRequested: false, capabilities: LIVE, tmux: null });
    const again = await settled(world, "wrk-acp", (worker) => worker.status === "done", "the rerun to end");
    expect(again.capabilities).toEqual(LIVE);
  }, 60_000);

  it("gives a main-device ACP Worker a worker token and the classify hint, and revokes the token when it ends", async () => {
    const world = await bootCopilotWorld(true, "hang", "copilot", { ACP_FAKE_ENV: TURN_TOKEN_ENV });
    const started = await start(world, "wrk-acp-token", "SLOW and search");
    const token = await until(() => mark(world, "env"), (value) => value !== null && value.length > 0, "the agent to see the token");
    if (token === null) throw new Error("the agent did not see a worker token");
    expect(token).toMatch(/^classify_wrk_[A-Za-z0-9_-]{43}$/);
    expect(workerGrantForToken(world.services.db, token)).toEqual({
      workerId: "wrk-acp-token",
      botId: "bot-1",
      conversationId: started.conversation,
    });
    expect(started.prompt).toBe("SLOW and search");
    const rows = await until(() => transcript(world, "wrk-acp-token"), (messages) => messages.some((message) => message.kind === "user"), "the prompt row");
    expect(rows[0]).toMatchObject({ kind: "user", text: promptWithWorkerHint("SLOW and search", true) });
    await callMethod(world.daemon.socketPath, "worker.stop", { id: "wrk-acp-token", key: "k-stop-token" });
    await settled(world, "wrk-acp-token", (worker) => worker.status === "cancelled", "the token Worker stop");
    expect(workerGrantForToken(world.services.db, token)).toBeNull();
  }, 60_000);

  it("marks an ACP Worker stale after ten quiet minutes, and running again when it moves", async () => {
    const world = await bootCopilotWorld();
    await start(world, "wrk-quiet", "SLOW");
    await until(() => mark(world, "prompts"), (value) => value === "1", "the prompt to reach the agent");
    await until(() => transcript(world, "wrk-quiet"), (messages) => messages.some((message) => message.kind === "user"), "the prompt row");
    await new Promise((resolve) => setTimeout(resolve, 500));
    const status = (): string | undefined => readWorker(world.services.db, "wrk-quiet")?.status;
    let at = Date.now();
    const host = { ...world.services, now: () => new Date(at) };
    watchAcpProgress(host);
    expect(status()).toBe("running");
    at += STALL_MS / 2;
    watchAcpProgress(host);
    expect(status()).toBe("running");
    at += STALL_MS;
    watchAcpProgress(host);
    expect(status()).toBe("stale");
    at += 1000;
    settleWorker(host, "wrk-quiet", { progress: "reading the notes" });
    watchAcpProgress(host);
    expect(status()).toBe("running");
  }, 30_000);

  it("fails a Worker whose agent process dies", async () => {
    const world = await bootCopilotWorld();
    await start(world, "wrk-die", "DIE now");
    const failed = await settled(world, "wrk-die", (worker) => worker.status === "failed", "the worker to fail");
    expect(failed).toMatchObject({ capabilities: ["rerun"], progress: "GitHub Copilot exited with code 3" });
  }, 30_000);

  it("settles a running Worker as an interrupted run after a daemon restart", async () => {
    const world = await bootCopilotWorld();
    await start(world, "wrk-lost", "SLOW");
    await until(() => mark(world, "prompts"), (value) => value === "1", "the prompt to reach the agent");
    await restartCopilotWorld(world);
    const lost = await settled(world, "wrk-lost", (worker) => worker.capabilities.length === 1, "the lost run to settle");
    expect(lost).toMatchObject({ status: "done", capabilities: ["rerun"], progress: "Classify Server restarted, so the worker's agent process ended" });
  }, 30_000);

  it("refuses an agent that is not installed or not connected", async () => {
    const missing = await bootCopilotWorld(false);
    const absent = await start(missing, "wrk-absent", "hello");
    expect(absent.status).not.toBe("running");
    expect(absent.progress ?? "").toContain("the agent copilot is not installed");

    const world = await bootCopilotWorld();
    await callMethod(world.daemon.socketPath, "agent.list", { refresh: true });
    await callMethod(world.daemon.socketPath, "agent.disconnect", { device: world.primary, name: "copilot", key: "k-off" });
    const off = await start(world, "wrk-off", "hello");
    expect(off.status).not.toBe("running");
    expect(off.progress ?? "").toContain("the agent copilot is not connected");

    const { devices } = await callMethod(world.daemon.socketPath, "device.list", {});
    const primary = devices.find((device) => device.id === world.primary);
    if (primary === undefined) throw new Error("no primary");
    expect(agentProblem(world.services.db, { ...primary, kind: "ssh", sshAlias: "test-box", name: "test-box" }, "copilot")).toBeNull();
    expect(agentProblem(world.services.db, { ...primary, kind: "joined", name: "test-box" }, "copilot")).toBe(
      "the agent copilot is not connected on the device test-box",
    );
  }, 30_000);

  it("lists the agent and starts a Worker from maru worker start --engine copilot", async () => {
    const world = await bootCopilotWorld();
    const { agents } = await callMethod(world.daemon.socketPath, "agent.list", { device: world.primary, refresh: true });
    expect(agents.find((agent) => agent.name === "copilot")).toMatchObject({ version: "1.0.0-test", signedIn: null, connected: true });
    const listed = await run(["agent", "ls"], world.cli);
    expect(listed.stdout).toContain("copilot");
    const result = await run(
      ["worker", "start", "--bot", "bot-1", "--title", "From the CLI", "--kind", "local-agent", "--prompt", "hello", "--engine", "copilot", "--folder", world.work, "--id", "wrk-cli"],
      world.cli,
    );
    expect(result.exitCode).toBe(0);
    await settled(world, "wrk-cli", (worker) => worker.status === "done", "the CLI worker to finish its turn");
  }, 30_000);

  it("points an ACP Worker's scratch TMPDIR at the data directory", async () => {
    const world = await bootCopilotWorld(true, "hang", "copilot", { ACP_FAKE_ENV: "TMPDIR" });
    await start(world, "wrk-acp-tmp", "hello");
    const seen = await until(() => mark(world, "env"), (value) => value !== null, "the ACP Worker TMPDIR");
    const scratch = join(world.dataDir, "tmp", "workers", "wrk-acp-tmp");
    expect(seen).toBe(scratch);
    expect(existsSync(scratch)).toBe(true);
    expect(statSync(scratch).mode & 0o777).toBe(0o700);
    await settled(world, "wrk-acp-tmp", (worker) => worker.status === "done", "the turn to end");
  }, 30_000);

  it("lends an env setting named with --env to the agent process and keeps it out of rows, transcripts, logs, and files", async () => {
    const value = "test-lent-canary-41d7-9e02";
    const world = await bootCopilotWorld(true, "hang", "copilot", { ACP_FAKE_ENV: "TEST_TOKEN" });
    expect((await run(["unlock"], { ...world.cli, stdinText: "passphrase-canary-5e1b-a7c4" })).exitCode).toBe(0);
    await putEnvSetting(world.services.db, world.services.secrets, "TEST_TOKEN", "bot-1", value, new Date().toISOString());
    const result = await run(
      ["worker", "start", "--bot", "bot-1", "--title", "Lent", "--kind", "local-agent", "--prompt", "TOOL please", "--engine", "copilot", "--folder", world.work, "--id", "wrk-env", "--env", "TEST_TOKEN"],
      world.cli,
    );
    expect(result.exitCode).toBe(0);
    await until(() => mark(world, "env"), (seen) => seen !== null, "the agent to read its environment");
    expect(mark(world, "env")).toBe(value);
    const done = await settled(world, "wrk-env", (worker) => worker.status === "done", "the turn to end");
    const rows = await until(() => transcript(world, "wrk-env"), (messages) => messages.length === 4, "the transcript rows");
    expect(JSON.stringify([done, rows, result.stdout, result.stderr, world.logs, world.frames])).not.toContain(value);
    for (const table of ["workers", "events", "messages"]) {
      expect(JSON.stringify(world.services.db.prepare(`SELECT * FROM ${table}`).all())).not.toContain(value);
    }
    expect(filesHolding(world.dataDir, value)).toEqual([]);
  }, 60_000);
});
