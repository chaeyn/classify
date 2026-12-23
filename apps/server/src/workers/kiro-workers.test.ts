import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Worker } from "@chaeyn/classify-protocol";
import { agentProblem } from "../agents/agents.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { bootCopilotWorld, closeCopilotWorlds, until, type CopilotWorld } from "./copilot-world.test-util.js";

const LIVE = ["steer", "stop", "rerun"];

afterEach(async () => {
  await closeCopilotWorlds();
});

async function read(world: CopilotWorld, id: string): Promise<Worker> {
  const { workers } = await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" });
  const worker = workers.find((item) => item.id === id);
  if (worker === undefined) throw new Error(`no worker ${id}`);
  return worker;
}

function settled(world: CopilotWorld, id: string, done: (worker: Worker) => boolean, what: string): Promise<Worker> {
  return until(() => read(world, id), done, what);
}

function mark(world: CopilotWorld, name: string): string | null {
  const path = join(world.marks, name);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

describe("Kiro Workers over ACP", () => {
  it("starts kiro-cli acp from maru worker start --engine kiro, steers, and stops", async () => {
    const world = await bootCopilotWorld(true, "hang", "kiro");
    const { agents } = await callMethod(world.daemon.socketPath, "agent.list", { device: world.primary, refresh: true });
    expect(agents.find((agent) => agent.name === "kiro")).toMatchObject({ version: "1.0.0-test", signedIn: null, connected: true });
    const result = await run(
      ["worker", "start", "--bot", "bot-1", "--title", "Kiro worker", "--kind", "local-agent", "--prompt", "TOOL please", "--engine", "kiro", "--folder", world.work, "--id", "wrk-kiro"],
      world.cli,
    );
    expect(result.exitCode).toBe(0);
    const started = await read(world, "wrk-kiro");
    expect(started).toMatchObject({ engine: "kiro", device: world.primary, folder: world.work, tmux: null, capabilities: LIVE });
    expect(readFileSync(join(world.fakeDir, "argv"), "utf8")).toContain("acp\n");
    expect(mark(world, "cwd")).toBe(world.work);
    expect((await settled(world, "wrk-kiro", (worker) => worker.status === "done", "the first turn to end")).capabilities).toEqual(LIVE);

    await callMethod(world.daemon.socketPath, "worker.steer", { id: "wrk-kiro", key: "k-steer-1", text: "SLOW" });
    expect((await read(world, "wrk-kiro")).status).toBe("running");
    await until(() => mark(world, "prompts"), (value) => value === "2", "the steer to reach the agent");

    await callMethod(world.daemon.socketPath, "worker.stop", { id: "wrk-kiro", key: "k-stop-1" });
    const cancelled = await settled(world, "wrk-kiro", (worker) => worker.status === "cancelled", "the stop");
    expect(cancelled.capabilities).toEqual(["rerun"]);
    expect(mark(world, "cancel")).toBe("cancel");
  }, 60_000);

  it("fails with the exit code in Kiro's name, and refuses a missing CLI", async () => {
    const world = await bootCopilotWorld(true, "hang", "kiro");
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-die",
      title: "Dies",
      kind: "local-agent",
      prompt: "DIE now",
      bot: "bot-1",
      engine: "kiro",
      folder: world.work,
    });
    expect(await settled(world, "wrk-die", (worker) => worker.status === "failed", "the worker to fail")).toMatchObject({
      progress: "Kiro exited with code 3",
    });
    const { devices } = await callMethod(world.daemon.socketPath, "device.list", {});
    const primary = devices.find((device) => device.id === world.primary);
    if (primary === undefined) throw new Error("no primary");
    expect(agentProblem(world.services.db, { ...primary, kind: "ssh", sshAlias: "test-box", name: "test-box" }, "kiro")).toBeNull();
    expect(agentProblem(world.services.db, { ...primary, kind: "joined", name: "test-box" }, "kiro")).toBeNull();

    const missing = await bootCopilotWorld(false, "hang", "kiro");
    const absent = await callMethod(missing.daemon.socketPath, "worker.start", {
      id: "wrk-absent",
      title: "Absent",
      kind: "local-agent",
      prompt: "hello",
      bot: "bot-1",
      engine: "kiro",
      folder: missing.work,
    });
    expect(absent.status).not.toBe("running");
    expect(absent.progress ?? "").toContain("the agent kiro is not installed");
  }, 30_000);
});
