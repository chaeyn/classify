import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Worker } from "@chaeyn/classify-protocol";
import { agentProblem } from "../agents/agents.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { bootCopilotWorld, closeCopilotWorlds, until, type CopilotWorld } from "./copilot-world.test-util.js";
import { launchWorker } from "./launch.js";
import { bootTmuxWorld, closeTmuxWorlds, killWindow, tmuxWindows, type TmuxWorld } from "./tmux-world.test-util.js";

const LIVE = ["steer", "stop", "rerun"];

afterEach(async () => {
  await closeCopilotWorlds();
  await closeTmuxWorlds();
});

function settled(world: CopilotWorld, id: string, done: (worker: Worker) => boolean, what: string): Promise<Worker> {
  return until(() => readOn(world.daemon.socketPath, id), done, what);
}

async function readOn(socketPath: string, id: string): Promise<Worker> {
  const { workers } = await callMethod(socketPath, "worker.list", { bot: "bot-1" });
  const worker = workers.find((item) => item.id === id);
  if (worker === undefined) throw new Error(`no worker ${id}`);
  return worker;
}

function typed(world: TmuxWorld): string[] {
  const path = join(world.work, "input.log");
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line) => line !== "") : [];
}

async function legacyCursorRow(world: TmuxWorld, id: string): Promise<Worker> {
  await callMethod(world.daemon.socketPath, "worker.start", {
    id,
    title: "Hello",
    kind: "local-agent",
    prompt: "Say hello",
    bot: "bot-1",
    engine: "claude",
    status: "queued",
  });
  const launched = await launchWorker(world.services, id, { device: world.primary, folder: world.work });
  if (launched.tmux === null) throw new Error("no tmux target");
  world.services.db.prepare("UPDATE workers SET engine = 'cursor' WHERE id = ?").run(id);
  const dir = join(world.dataDir, "runs", launched.tmux.slice(launched.tmux.lastIndexOf(":") + 1));
  await until(() => (existsSync(join(dir, "tty.log")) ? readFileSync(join(dir, "tty.log"), "utf8") : ""), (log) => log.includes("ready"), "the agent to be ready");
  return readOn(world.daemon.socketPath, id);
}

function mark(world: CopilotWorld, name: string): string | null {
  const path = join(world.marks, name);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

describe("Grok Build Workers over ACP", () => {
  it("starts grok agent stdio from maru worker start --engine grok, steers, and stops", async () => {
    const world = await bootCopilotWorld(true, "hang", "grok");
    const { agents } = await callMethod(world.daemon.socketPath, "agent.list", { device: world.primary, refresh: true });
    expect(agents.find((agent) => agent.name === "grok")).toMatchObject({ version: "1.0.0-test", signedIn: null, connected: true });
    const result = await run(
      ["worker", "start", "--bot", "bot-1", "--title", "Grok Build worker", "--kind", "local-agent", "--prompt", "TOOL please", "--engine", "grok", "--folder", world.work, "--id", "wrk-grok"],
      world.cli,
    );
    expect(result.exitCode).toBe(0);
    const started = await readOn(world.daemon.socketPath, "wrk-grok");
    expect(started).toMatchObject({ engine: "grok", device: world.primary, folder: world.work, tmux: null, capabilities: LIVE });
    expect(readFileSync(join(world.fakeDir, "argv"), "utf8")).toContain("agent stdio\n");
    expect(mark(world, "cwd")).toBe(world.work);
    expect((await settled(world, "wrk-grok", (worker) => worker.status === "done", "the first turn to end")).capabilities).toEqual(LIVE);

    await callMethod(world.daemon.socketPath, "worker.steer", { id: "wrk-grok", key: "k-steer-1", text: "SLOW" });
    expect((await readOn(world.daemon.socketPath, "wrk-grok")).status).toBe("running");
    await until(() => mark(world, "prompts"), (value) => value === "2", "the steer to reach the agent");

    await callMethod(world.daemon.socketPath, "worker.stop", { id: "wrk-grok", key: "k-stop-1" });
    const cancelled = await settled(world, "wrk-grok", (worker) => worker.status === "cancelled", "the stop");
    expect(cancelled.capabilities).toEqual(["rerun"]);
    expect(mark(world, "cancel")).toBe("cancel");
  }, 60_000);

  it("sends no authenticate for an ACP engine without an auth method", async () => {
    const world = await bootCopilotWorld(true, "hang", "grok");
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-grok",
      title: "Grok",
      kind: "local-agent",
      prompt: "hello",
      bot: "bot-1",
      engine: "grok",
      folder: world.work,
    });
    await settled(world, "wrk-grok", (worker) => worker.status === "done", "the turn to end");
    expect(mark(world, "methods")?.split("\n")).not.toContain("authenticate");
    expect(mark(world, "methods")?.split("\n").slice(0, 2)).toEqual(["initialize", "session/new"]);
  }, 30_000);

  it("runs a Worker an older app starts with the engine cursor on Grok Build", async () => {
    const world = await bootCopilotWorld(true, "hang", "grok");
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-old-app",
      title: "Old app",
      kind: "local-agent",
      prompt: "hello",
      bot: "bot-1",
      engine: "cursor",
      folder: world.work,
    });
    const done = await settled(world, "wrk-old-app", (worker) => worker.status === "done", "the turn to end");
    expect(done.engine).toBe("grok");
    expect(mark(world, "methods")?.split("\n").slice(0, 2)).toEqual(["initialize", "session/new"]);
  }, 30_000);

  it("fails with the exit code in Grok Build's name, and refuses a missing CLI", async () => {
    const world = await bootCopilotWorld(true, "hang", "grok");
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-die",
      title: "Dies",
      kind: "local-agent",
      prompt: "DIE now",
      bot: "bot-1",
      engine: "grok",
      folder: world.work,
    });
    expect(await settled(world, "wrk-die", (worker) => worker.status === "failed", "the worker to fail")).toMatchObject({
      progress: "Grok Build exited with code 3",
    });
    const { devices } = await callMethod(world.daemon.socketPath, "device.list", {});
    const primary = devices.find((device) => device.id === world.primary);
    if (primary === undefined) throw new Error("no primary");
    expect(agentProblem(world.services.db, { ...primary, kind: "ssh", sshAlias: "test-box", name: "test-box" }, "grok")).toBeNull();
    expect(agentProblem(world.services.db, { ...primary, kind: "joined", name: "test-box" }, "grok")).toBeNull();

    const missing = await bootCopilotWorld(false, "hang", "grok");
    const absent = await callMethod(missing.daemon.socketPath, "worker.start", {
      id: "wrk-absent",
      title: "Absent",
      kind: "local-agent",
      prompt: "hello",
      bot: "bot-1",
      engine: "grok",
      folder: missing.work,
    });
    expect(absent.status).not.toBe("running");
    expect(absent.progress ?? "").toContain("the agent grok is not installed");
  }, 30_000);
});

describe("a Cursor Worker row left running in tmux by an older Classify Server, now Grok Build", () => {
  it("keeps steering and stopping the old tmux run, then reruns it over ACP", async () => {
    const world = await bootTmuxWorld(["claude"]);
    const socket = world.daemon.socketPath;
    const legacy = await legacyCursorRow(world, "wrk-old");
    expect(legacy).toMatchObject({ engine: "cursor", status: "running", capabilities: ["steer", "stop", "rerun", "terminal"] });
    const tmux = legacy.tmux;

    await callMethod(socket, "worker.steer", { id: "wrk-old", key: "k-old-1", text: "hello there" });
    await until(() => typed(world), (lines) => lines.includes("hello there"), "the steer to reach the old run");

    await callMethod(socket, "worker.stop", { id: "wrk-old", key: "k-old-stop" });
    const cancelled = await until(() => readOn(socket, "wrk-old"), (worker) => worker.status === "cancelled", "the stop");
    expect(cancelled).toMatchObject({ capabilities: ["rerun"], tmux });
    await until(() => tmuxWindows(world.runEnv), (windows) => windows.length === 0, "the old window to close");

    const rerun = await callMethod(socket, "worker.rerun", { id: "wrk-old", key: "k-old-rerun" });
    expect(rerun).toMatchObject({ engine: "cursor", status: "failed", tmux: null, capabilities: ["rerun"] });
    expect(rerun.progress).toMatch(/^Grok Build is not installed on this device\. Checked: .*\/grok/);
    expect(tmuxWindows(world.runEnv)).toEqual([]);
  }, 60_000);

  it("settles an old row whose tmux window is gone instead of leaving it running", async () => {
    const world = await bootTmuxWorld(["claude"]);
    const legacy = await legacyCursorRow(world, "wrk-gone");
    if (legacy.tmux === null) throw new Error("no tmux target");
    killWindow(world.runEnv, legacy.tmux);
    const ended = await until(() => readOn(world.daemon.socketPath, "wrk-gone"), (worker) => worker.status !== "running", "the old row to settle");
    expect(ended.capabilities).toEqual(["rerun"]);
    await expect(callMethod(world.daemon.socketPath, "worker.steer", { id: "wrk-gone", key: "k-gone", text: "late" })).rejects.toThrow(
      "this worker cannot steer",
    );
  }, 60_000);
});
