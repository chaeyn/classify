import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Message, Worker } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { ACP_ENGINES } from "../engines/acp-engines.js";
import { putEnvSetting } from "../envsettings/env-settings.js";
import { bootCopilotWorld, closeCopilotWorlds, until, type CopilotWorld } from "./copilot-world.test-util.js";

const LIVE = ["steer", "stop", "rerun"];

const ENGINES = [
  { engine: "qwen", label: "Qwen Code", argv: "--acp", signIn: "qwen, then /auth", listedSignIn: true },
  { engine: "opencode", label: "OpenCode", argv: "acp", signIn: "opencode auth login", listedSignIn: null },
  { engine: "pi", label: "Pi", argv: "", signIn: "pi, then /login", listedSignIn: null },
] as const;

afterEach(async () => {
  await closeCopilotWorlds();
});

async function readOn(world: CopilotWorld, id: string): Promise<Worker> {
  const { workers } = await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" });
  const worker = workers.find((item) => item.id === id);
  if (worker === undefined) throw new Error(`no worker ${id}`);
  return worker;
}

function settled(world: CopilotWorld, id: string, done: (worker: Worker) => boolean, what: string): Promise<Worker> {
  return until(() => readOn(world, id), done, what);
}

async function transcript(world: CopilotWorld, id: string): Promise<readonly Message[]> {
  const worker = await readOn(world, id);
  if (worker.transcript === null) return [];
  return (await callMethod(world.daemon.socketPath, "conversation.read", { conversation: worker.transcript })).messages;
}

function mark(world: CopilotWorld, name: string): string | null {
  const path = join(world.marks, name);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

async function primaryName(world: CopilotWorld): Promise<string> {
  const { devices } = await callMethod(world.daemon.socketPath, "device.list", {});
  const primary = devices.find((device) => device.id === world.primary);
  if (primary === undefined) throw new Error("no primary");
  return primary.name;
}

function startOn(world: CopilotWorld, engine: string, id: string, prompt: string, model?: string): Promise<Worker> {
  return callMethod(world.daemon.socketPath, "worker.start", {
    id,
    title: "Worker",
    kind: "local-agent",
    prompt,
    bot: "bot-1",
    engine,
    folder: world.work,
    ...(model === undefined ? {} : { model }),
  });
}

describe.each(ENGINES)("$label Workers over ACP", ({ engine, label, argv, signIn, listedSignIn }) => {
  it(`lists ${label}, starts it from maru worker start --engine ${engine}, streams, steers, stops, and reruns`, async () => {
    const world = await bootCopilotWorld(true, "hang", engine);
    const { agents } = await callMethod(world.daemon.socketPath, "agent.list", { device: world.primary, refresh: true });
    expect(agents.find((agent) => agent.name === engine)).toMatchObject({ version: "1.0.0-test", signedIn: listedSignIn, connected: true });
    const result = await run(
      ["worker", "start", "--bot", "bot-1", "--title", `${label} worker`, "--kind", "local-agent", "--prompt", "TOOL please", "--engine", engine, "--folder", world.work, "--id", "wrk-1"],
      world.cli,
    );
    expect(result.exitCode).toBe(0);
    expect(await readOn(world, "wrk-1")).toMatchObject({ engine, device: world.primary, folder: world.work, tmux: null, capabilities: LIVE });
    expect(readFileSync(join(world.fakeDir, "argv"), "utf8").split("\n")).toContain(argv);
    expect(mark(world, "cwd")).toBe(world.work);
    expect((await settled(world, "wrk-1", (worker) => worker.status === "done", "the first turn to end")).capabilities).toEqual(LIVE);
    const rows = await until(() => transcript(world, "wrk-1"), (messages) => messages.some((message) => message.kind === "assistant"), "the transcript");
    expect(rows.some((message) => message.kind === "assistant")).toBe(true);
    expect(mark(world, "methods")?.split("\n")).not.toContain("authenticate");

    await callMethod(world.daemon.socketPath, "worker.steer", { id: "wrk-1", key: "k-steer-1", text: "SLOW" });
    expect((await readOn(world, "wrk-1")).status).toBe("running");
    await until(() => mark(world, "prompts"), (value) => value === "2", "the steer to reach the agent");

    await callMethod(world.daemon.socketPath, "worker.stop", { id: "wrk-1", key: "k-stop-1" });
    expect((await settled(world, "wrk-1", (worker) => worker.status === "cancelled", "the stop")).capabilities).toEqual(["rerun"]);
    expect(mark(world, "cancel")).toBe("cancel");

    const rerun = await callMethod(world.daemon.socketPath, "worker.rerun", { id: "wrk-1", key: "k-rerun-1" });
    expect(rerun).toMatchObject({ status: "running", capabilities: LIVE, tmux: null });
    await settled(world, "wrk-1", (worker) => worker.status === "done", "the rerun to end its turn");
  }, 60_000);

  it(`lends an env setting named with --env to the ${label} process`, async () => {
    const value = "test-lent-canary-1538";
    const world = await bootCopilotWorld(true, "hang", engine, { ACP_FAKE_ENV: "TEST_TOKEN" });
    expect((await run(["unlock"], { ...world.cli, stdinText: "passphrase-canary-1538" })).exitCode).toBe(0);
    await putEnvSetting(world.services.db, world.services.secrets, "TEST_TOKEN", "bot-1", value, new Date().toISOString());
    const result = await run(
      ["worker", "start", "--bot", "bot-1", "--title", "Lent", "--kind", "local-agent", "--prompt", "hello", "--engine", engine, "--folder", world.work, "--id", "wrk-env", "--env", "TEST_TOKEN"],
      world.cli,
    );
    expect(result.exitCode).toBe(0);
    await until(() => mark(world, "env"), (seen) => seen !== null, "the agent to read its environment");
    expect(mark(world, "env")).toBe(value);
    await settled(world, "wrk-env", (worker) => worker.status === "done", "the turn to end");
  }, 60_000);

  it(`fails a signed-out ${label} Worker with the CLI's own sign-in, which account.signIn names too`, async () => {
    const world = await bootCopilotWorld(true, "hang", engine, { ACP_FAKE_SIGNED_OUT: "1" });
    const device = await primaryName(world);
    await startOn(world, engine, "wrk-out", "hello");
    expect(await settled(world, "wrk-out", (worker) => worker.status === "failed", "the worker to fail")).toMatchObject({
      progress: `${label} is not signed in on the device ${device}; run ${signIn} there`,
    });
    await expect(callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine })).rejects.toThrow(
      `${label} has no sign-in that Classify Server can run; run ${signIn} on ${device}`,
    );
  }, 30_000);

  it(`answers a ${label} sign-in on a device without the CLI with the install step`, async () => {
    const world = await bootCopilotWorld(false, "hang", engine);
    await expect(callMethod(world.daemon.socketPath, "account.signIn", { id: world.primary, engine })).rejects.toThrow(
      new RegExp(`^${label} isn't installed on this device\\.\\nChecked: `),
    );
  }, 30_000);

  it(`refuses a ${label} Worker on a device without the CLI`, async () => {
    const world = await bootCopilotWorld(false, "hang", engine);
    const absent = await startOn(world, engine, "wrk-absent", "hello");
    expect(absent.status).not.toBe("running");
    expect(absent.progress ?? "").toContain(`the agent ${engine} is not installed`);
  }, 30_000);
});

describe("OpenCode models", () => {
  it("chooses a model from the agent's model config option when it lists no models", async () => {
    const world = await bootCopilotWorld(true, "hang", "opencode", { ACP_FAKE_CONFIG_MODELS: "opencode/big-pickle,opencode/other-free" });
    await startOn(world, "opencode", "wrk-default", "hello");
    expect(await settled(world, "wrk-default", (worker) => worker.status === "done", "the turn to end")).toMatchObject({ model: "opencode/big-pickle" });
    expect(mark(world, "model")).toBeNull();

    await startOn(world, "opencode", "wrk-chosen", "hello", "opencode/other-free");
    expect(await settled(world, "wrk-chosen", (worker) => worker.status === "done", "the turn to end")).toMatchObject({ model: "opencode/other-free" });
    expect(mark(world, "model")).toBe("model=opencode/other-free");
  }, 30_000);
});

describe("Pi through pi-acp", () => {
  it("detects Pi by pi --version and names pi-acp when only the adapter is missing", async () => {
    expect(ACP_ENGINES.pi.command).toEqual(["pi-acp"]);
    const world = await bootCopilotWorld(true, "hang", "pi");
    const { agents } = await callMethod(world.daemon.socketPath, "agent.list", { device: world.primary, refresh: true });
    expect(agents.find((agent) => agent.name === "pi")).toMatchObject({ version: "1.0.0-test" });
    rmSync(join(world.box, "bin", "pi-acp"));
    await startOn(world, "pi", "wrk-noadapter", "hello");
    const failed = await settled(world, "wrk-noadapter", (worker) => worker.status === "failed", "the worker to fail");
    expect(failed.progress).toMatch(/^Pi did not start: Pi is not installed on this device\. Checked: .*\/pi-acp/);
  }, 30_000);
});

describe("Qwen Code sign-in status", () => {
  async function qwenSignedIn(world: CopilotWorld): Promise<boolean | null | undefined> {
    const { agents } = await callMethod(world.daemon.socketPath, "agent.list", { device: world.primary, refresh: true });
    return agents.find((agent) => agent.name === "qwen")?.signedIn;
  }

  it("reports Qwen Code signed in when its ACP session starts", async () => {
    const world = await bootCopilotWorld(true, "hang", "qwen");
    expect(await qwenSignedIn(world)).toBe(true);
  }, 30_000);

  it("leaves a signed-out Qwen Code unknown, so a key lent to its Workers still starts them", async () => {
    const world = await bootCopilotWorld(true, "hang", "qwen", { ACP_FAKE_SIGNED_OUT: "1" });
    expect(await qwenSignedIn(world)).toBeNull();
  }, 30_000);
});
