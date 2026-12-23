import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Message, Worker } from "@chaeyn/classify-protocol";
import { agentProblem } from "../agents/agents.js";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { engineAuthSettingKey } from "../engines/acp-engines.js";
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

function sign(world: CopilotWorld): void {
  writeFileSync(join(world.fakeDir, "signed-in"), "");
}

async function transcript(world: CopilotWorld, id: string): Promise<readonly Message[]> {
  const worker = await read(world, id);
  if (worker.transcript === null) return [];
  return (await callMethod(world.daemon.socketPath, "conversation.read", { conversation: worker.transcript })).messages;
}

describe("Antigravity Workers over ACP", () => {
  it("starts agy acp, steers, and stops when the sign-in status is unknown", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    sign(world);
    const { agents } = await callMethod(world.daemon.socketPath, "agent.list", { device: world.primary, refresh: true });
    expect(agents.find((agent) => agent.name === "antigravity")).toMatchObject({ version: "1.0.0-test", signedIn: null, connected: true });
    const result = await run(
      ["worker", "start", "--bot", "bot-1", "--title", "Antigravity worker", "--kind", "local-agent", "--prompt", "TOOL please", "--engine", "antigravity", "--folder", world.work, "--id", "wrk-agy"],
      world.cli,
    );
    expect(result.exitCode).toBe(0);
    const started = await read(world, "wrk-agy");
    expect(started).toMatchObject({ engine: "antigravity", device: world.primary, folder: world.work, tmux: null, capabilities: LIVE });
    expect(readFileSync(join(world.fakeDir, "argv"), "utf8")).toContain("acp\n");
    expect(mark(world, "cwd")).toBe(world.work);
    expect(mark(world, "methods")?.split("\n").slice(0, 3)).toEqual(["initialize", "authenticate", "session/new"]);
    expect(mark(world, "auth-method")).toBe("oauth-personal");
    expect((await settled(world, "wrk-agy", (worker) => worker.status === "done", "the first turn to end")).capabilities).toEqual(LIVE);

    await callMethod(world.daemon.socketPath, "worker.steer", { id: "wrk-agy", key: "k-steer-1", text: "SLOW" });
    expect((await read(world, "wrk-agy")).status).toBe("running");
    await until(() => mark(world, "prompts"), (value) => value === "2", "the steer to reach the agent");

    await callMethod(world.daemon.socketPath, "worker.stop", { id: "wrk-agy", key: "k-stop-1" });
    const cancelled = await settled(world, "wrk-agy", (worker) => worker.status === "cancelled", "the stop");
    expect(cancelled.capabilities).toEqual(["rerun"]);
    expect(mark(world, "cancel")).toBe("cancel");
  }, 60_000);

  it("stays running until Antigravity finishes background work, then stores the tool names and usage", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity", { ACP_FAKE_AGY: "late" });
    sign(world);
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-late",
      title: "Late",
      kind: "local-agent",
      prompt: "please",
      bot: "bot-1",
      engine: "antigravity",
      folder: world.work,
    });
    await until(() => mark(world, "replied"), (value) => value === "1", "the prompt reply");
    expect((await read(world, "wrk-late")).status).toBe("running");
    expect(mark(world, "settled")).toBeNull();
    await until(() => mark(world, "settled"), (value) => value === "1", "the background work to finish");
    await settled(world, "wrk-late", (worker) => worker.status === "done", "the turn to end");
    const rows = await until(
      () => transcript(world, "wrk-late"),
      (messages) => messages.some((message) => message.kind === "step" && message.tool === "usage"),
      "the usage step",
    );
    expect(rows.flatMap((message) => (message.kind === "step" && message.tool !== "usage" ? [message.tool] : []))).toEqual(["Read", "create_issue"]);
    expect(rows.find((message) => message.kind === "step" && message.tool === "usage")).toMatchObject({
      summary: '{"input":12,"output":5,"cached":3,"thoughts":2}',
      status: "done",
    });
  }, 30_000);

  it("runs on the model it is asked for, and records the model Antigravity would use when none is asked", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity", { ACP_FAKE_MODELS: "1" });
    sign(world);
    const start = (id: string, model?: string) =>
      callMethod(world.daemon.socketPath, "worker.start", {
        id,
        title: "Model",
        kind: "local-agent",
        prompt: "hello",
        bot: "bot-1",
        engine: "antigravity",
        folder: world.work,
        ...(model === undefined ? {} : { model }),
      });
    await start("wrk-default");
    expect(await settled(world, "wrk-default", (worker) => worker.status === "done", "the turn to end")).toMatchObject({ model: "fake-fast-low" });
    expect(mark(world, "model")).toBeNull();

    await start("wrk-chosen", "fake-deep-high");
    expect(await settled(world, "wrk-chosen", (worker) => worker.status === "done", "the turn to end")).toMatchObject({ model: "fake-deep-high" });
    expect(mark(world, "model")).toBe("fake-deep-high");
  }, 30_000);

  it("adds the bot's effort to a model Antigravity offers only per effort", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity", {
      ACP_FAKE_MODELS: "gemini-4-neon-high,claude-opus-5-5-low,claude-opus-5-5-medium,claude-opus-5-5-high",
    });
    sign(world);
    await callMethod(world.daemon.socketPath, "bot.update", { id: "bot-1", key: "k-effort", effort: "high" });
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-effort",
      title: "Model",
      kind: "local-agent",
      prompt: "hello",
      bot: "bot-1",
      engine: "antigravity",
      folder: world.work,
      model: "claude-opus-5-5",
    });
    expect(await settled(world, "wrk-effort", (worker) => worker.status === "done", "the turn to end")).toMatchObject({ model: "claude-opus-5-5-high" });
    expect(mark(world, "model")).toBe("claude-opus-5-5-high");
  }, 30_000);

  it("fails a Worker whose model Antigravity does not offer, and names the models it does", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity", { ACP_FAKE_MODELS: "1" });
    sign(world);
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-nomodel",
      title: "Model",
      kind: "local-agent",
      prompt: "hello",
      bot: "bot-1",
      engine: "antigravity",
      folder: world.work,
      model: "fake-missing",
    });
    expect(await settled(world, "wrk-nomodel", (worker) => worker.status === "failed", "the worker to fail")).toMatchObject({
      progress: "Antigravity did not start: Antigravity has no model fake-missing. It offers: fake-fast-low, fake-deep-high. Without a model it runs fake-fast-low.",
    });
    expect(mark(world, "model")).toBeNull();
  }, 30_000);

  it("uses the device auth method when the setting names one", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity", { ACP_FAKE_AUTH: "oauth-business" });
    sign(world);
    world.services.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(engineAuthSettingKey("antigravity"), JSON.stringify("gemini-api-key"));
    world.services.db
      .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
      .run(engineAuthSettingKey("antigravity", world.primary), JSON.stringify("oauth-business"));
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-auth",
      title: "Auth",
      kind: "local-agent",
      prompt: "hello",
      bot: "bot-1",
      engine: "antigravity",
      folder: world.work,
    });
    expect(await settled(world, "wrk-auth", (worker) => worker.status === "done", "the turn to end")).toMatchObject({ status: "done" });
    expect(mark(world, "auth-method")).toBe("oauth-business");
  }, 30_000);

  it("fails with the exit code in Antigravity's name, and refuses a missing CLI", async () => {
    const world = await bootCopilotWorld(true, "hang", "antigravity");
    sign(world);
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-die",
      title: "Dies",
      kind: "local-agent",
      prompt: "DIE now",
      bot: "bot-1",
      engine: "antigravity",
      folder: world.work,
    });
    expect(await settled(world, "wrk-die", (worker) => worker.status === "failed", "the worker to fail")).toMatchObject({
      progress: "Antigravity exited with code 3",
    });
    const { devices } = await callMethod(world.daemon.socketPath, "device.list", {});
    const primary = devices.find((device) => device.id === world.primary);
    if (primary === undefined) throw new Error("no primary");
    expect(agentProblem(world.services.db, { ...primary, kind: "ssh", sshAlias: "test-box", name: "test-box" }, "antigravity")).toBeNull();
    expect(agentProblem(world.services.db, { ...primary, kind: "joined", name: "test-box" }, "antigravity")).toBeNull();

    const missing = await bootCopilotWorld(false, "hang", "antigravity");
    const absent = await callMethod(missing.daemon.socketPath, "worker.start", {
      id: "wrk-absent",
      title: "Absent",
      kind: "local-agent",
      prompt: "hello",
      bot: "bot-1",
      engine: "antigravity",
      folder: missing.work,
    });
    expect(absent.status).not.toBe("running");
    expect(absent.progress ?? "").toContain("the agent antigravity is not installed");
  }, 30_000);
});
