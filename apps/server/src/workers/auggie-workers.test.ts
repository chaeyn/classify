import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Message, Worker } from "@chaeyn/classify-protocol";
import { agentProblem } from "../agents/agents.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { ENGINE_MEMORY_FLOOR, WORKER_LAUNCHERS } from "./launch.js";
import { bootCopilotWorld, closeCopilotWorlds, until, type CopilotWorld } from "./copilot-world.test-util.js";

const LIVE = ["steer", "stop", "rerun"];

afterEach(async () => {
  await closeCopilotWorlds();
});

function bootAuggieWorld(installed = true): Promise<CopilotWorld> {
  return bootCopilotWorld(installed, "hang", "auggie");
}

async function start(world: CopilotWorld, id: string, prompt: string): Promise<Worker> {
  return callMethod(world.daemon.socketPath, "worker.start", {
    id,
    title: "Auggie worker",
    kind: "local-agent",
    prompt,
    bot: "bot-1",
    engine: "auggie",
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

describe("Auggie Workers over ACP", () => {
  it("is a launcher with a memory floor", () => {
    expect(WORKER_LAUNCHERS).toContain("auggie");
    expect(ENGINE_MEMORY_FLOOR["auggie"]).toBe(2 * 1024 ** 3);
  });

  it("starts auggie --acp, steers, stops, and reruns", async () => {
    const world = await bootAuggieWorld();
    const started = await start(world, "wrk-aug", "TOOL please");
    expect(started).toMatchObject({ id: "wrk-aug", status: "running", engine: "auggie", device: world.primary, tmux: null, capabilities: LIVE });
    expect(mark(world, "cwd")).toBe(world.work);
    expect(readFileSync(join(world.fakeDir, "argv"), "utf8")).toContain("--acp\n");

    await settled(world, "wrk-aug", (worker) => worker.status === "done", "the first turn to end");
    const rows = await until(() => transcript(world, "wrk-aug"), (messages) => messages.length === 4, "the transcript rows");
    expect(rows.map((message) => message.kind)).toEqual(["user", "assistant", "step", "assistant"]);

    await callMethod(world.daemon.socketPath, "worker.steer", { id: "wrk-aug", key: "k-steer-1", text: "SLOW" });
    expect((await read(world, "wrk-aug")).status).toBe("running");
    await until(() => mark(world, "prompts"), (value) => value === "2", "the steer to reach the agent");

    await callMethod(world.daemon.socketPath, "worker.stop", { id: "wrk-aug", key: "k-stop-1" });
    const cancelled = await settled(world, "wrk-aug", (worker) => worker.status === "cancelled", "the stop");
    expect(cancelled.capabilities).toEqual(["rerun"]);
    expect(mark(world, "cancel")).toBe("cancel");

    const rerun = await callMethod(world.daemon.socketPath, "worker.rerun", { id: "wrk-aug", key: "k-rerun-1" });
    expect(rerun).toMatchObject({ status: "running", capabilities: LIVE });
    await settled(world, "wrk-aug", (worker) => worker.status === "done", "the rerun to end");
  }, 60_000);

  it("fails a Worker whose agent process dies with the Auggie label", async () => {
    const world = await bootAuggieWorld();
    await start(world, "wrk-die", "DIE now");
    const failed = await settled(world, "wrk-die", (worker) => worker.status === "failed", "the worker to fail");
    expect(failed).toMatchObject({ capabilities: ["rerun"], progress: "Auggie exited with code 3" });
  }, 30_000);

  it("refuses an agent that is not installed", async () => {
    const missing = await bootAuggieWorld(false);
    const absent = await start(missing, "wrk-absent", "hello");
    expect(absent.status).not.toBe("running");
    expect(absent.progress ?? "").toContain("the agent auggie is not installed");

    const { devices } = await callMethod(missing.daemon.socketPath, "device.list", {});
    const primary = devices.find((device) => device.id === missing.primary);
    if (primary === undefined) throw new Error("no primary");
    expect(agentProblem(missing.services.db, { ...primary, kind: "ssh", sshAlias: "test-box", name: "test-box" }, "auggie")).toBeNull();
    expect(agentProblem(missing.services.db, { ...primary, kind: "joined", name: "test-box" }, "auggie")).toBe(
      "the agent auggie is not installed on the device test-box",
    );
  }, 30_000);

  it("lists the agent and starts a Worker from maru worker start --engine auggie", async () => {
    const world = await bootAuggieWorld();
    const { agents } = await callMethod(world.daemon.socketPath, "agent.list", { device: world.primary, refresh: true });
    expect(agents.find((agent) => agent.name === "auggie")).toMatchObject({ version: "1.0.0-test", signedIn: null, connected: true });
    const result = await run(
      ["worker", "start", "--bot", "bot-1", "--title", "From the CLI", "--kind", "local-agent", "--prompt", "hello", "--engine", "auggie", "--folder", world.work, "--id", "wrk-cli"],
      world.cli,
    );
    expect(result.exitCode).toBe(0);
    await settled(world, "wrk-cli", (worker) => worker.status === "done", "the CLI worker to finish its turn");
  }, 30_000);
});
