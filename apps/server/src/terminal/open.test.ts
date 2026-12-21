import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { DaemonError } from "../daemon/errors.js";
import { runEnvOf } from "../daemon/run-env.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { systemPath } from "../test/system-path.test-util.js";

const PROMPT = "Please say hello now";
const CALL_TIMEOUT_MS = 60_000;
const TTL_TOLERANCE_MS = 10_000;

const running: RunningDaemon[] = [];
const scratch: string[] = [];
const tmuxEnvs: NodeJS.ProcessEnv[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.close();
  for (const env of tmuxEnvs.splice(0)) killTmux(env);
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
  removeTempHomes();
});

describe("terminal open", () => {
  it("opens a watch and a control ticket for a live run", async () => {
    const world = await boot();
    const device = await primaryId(world.daemon.socketPath);
    const started = await callMethod(
      world.daemon.socketPath,
      "run.start",
      { device, folder: world.work, prompt: PROMPT, engine: "claude-code", key: "k-start" },
      CALL_TIMEOUT_MS,
    );

    const watch = await callMethod(
      world.daemon.socketPath,
      "terminal.open",
      { target: { kind: "run", device, id: started.run.id }, mode: "watch" },
      CALL_TIMEOUT_MS,
    );
    const control = await callMethod(
      world.daemon.socketPath,
      "terminal.open",
      { target: { kind: "run", device, id: started.run.id }, mode: "control" },
      CALL_TIMEOUT_MS,
    );

    expect(watch.ticket).not.toBe(control.ticket);
    expect(watch.path).toBe(`/terminal/${watch.ticket}`);
    expect(control.path).toBe(`/terminal/${control.ticket}`);
    const soon = Date.now() + 60_000;
    expect(Math.abs(Date.parse(watch.expiresAt) - soon)).toBeLessThan(TTL_TOLERANCE_MS);
    expect(Math.abs(Date.parse(control.expiresAt) - soon)).toBeLessThan(TTL_TOLERANCE_MS);
  });

  it("answers not_found for a missing run and forbidden for a worker without a terminal", async () => {
    const world = await boot();
    const device = await primaryId(world.daemon.socketPath);

    const missing = await refusal(() =>
      callMethod(
        world.daemon.socketPath,
        "terminal.open",
        { target: { kind: "run", device, id: "missing-run" }, mode: "watch" },
        CALL_TIMEOUT_MS,
      ),
    );
    expect(missing.code).toBe("not_found");

    await callMethod(world.daemon.socketPath, "bot.create", { id: "bot-1", name: "Bot" });
    await callMethod(
      world.daemon.socketPath,
      "worker.start",
      { id: "wrk-cloud", bot: "bot-1", title: "Cloud", kind: "cloud-agent", prompt: PROMPT },
      CALL_TIMEOUT_MS,
    );
    const forbidden = await refusal(() =>
      callMethod(
        world.daemon.socketPath,
        "terminal.open",
        { target: { kind: "worker", id: "wrk-cloud" }, mode: "watch" },
        CALL_TIMEOUT_MS,
      ),
    );
    expect(forbidden.code).toBe("forbidden");
  });

  it("opens a state ticket with terminal.openState and the cli --state flag", async () => {
    const world = await boot();
    const device = await primaryId(world.daemon.socketPath);
    const started = await callMethod(
      world.daemon.socketPath,
      "run.start",
      { device, folder: world.work, prompt: PROMPT, engine: "claude-code", key: "k-state" },
      CALL_TIMEOUT_MS,
    );

    const opened = await callMethod(
      world.daemon.socketPath,
      "terminal.openState",
      { target: { kind: "run", device, id: started.run.id }, mode: "control" },
      CALL_TIMEOUT_MS,
    );
    expect(opened.path).toBe(`/terminal/${opened.ticket}`);

    const version = await callMethod(
      world.daemon.socketPath,
      "app.version",
      { version: "2026.12.14", minServer: "2026.12.14" },
      CALL_TIMEOUT_MS,
    );
    expect(version.features).toContain("terminal.openState");

    const cli = await world.cli([
      "terminal",
      "open",
      "--state",
      "--run",
      started.run.id,
      "--device",
      device,
    ]);
    expect(cli.exitCode).toBe(0);
    const [path, expiresAt] = cli.stdout.trimEnd().split("\n");
    expect(path).toMatch(/^\/terminal\/\S+$/);
    expect(Number.isNaN(Date.parse(expiresAt ?? ""))).toBe(false);
  });

  it("prints the path and the expiry through the cli", async () => {
    const world = await boot();
    const device = await primaryId(world.daemon.socketPath);
    const started = await callMethod(
      world.daemon.socketPath,
      "run.start",
      { device, folder: world.work, prompt: PROMPT, engine: "claude-code", key: "k-start" },
      CALL_TIMEOUT_MS,
    );

    const opened = await world.cli(["terminal", "open", "--run", started.run.id, "--device", device]);
    expect(opened.exitCode).toBe(0);
    const [path, expiresAt] = opened.stdout.trimEnd().split("\n");
    expect(path).toMatch(/^\/terminal\/\S+$/);
    expect(Number.isNaN(Date.parse(expiresAt ?? ""))).toBe(false);

    const usage = await world.cli(["terminal", "open", "--run", started.run.id]);
    expect(usage.exitCode).toBe(2);
    expect(usage.stderr).toContain("usage: classify terminal open");
  });
});

interface World {
  readonly daemon: RunningDaemon;
  readonly work: string;
  readonly cli: (argv: string[]) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

async function boot(): Promise<World> {
  const { home, dataDir } = tempHome();
  const box = mkdtempSync(join(tmpdir(), "test-box-"));
  scratch.push(box);
  const work = join(box, "work");
  const bin = join(box, "bin");
  const tmuxDir = join(box, "tmux");
  mkdirSync(work, { recursive: true });
  mkdirSync(tmuxDir, { recursive: true });
  writeExecutable(join(bin, "claude"), "#!/bin/sh\nsleep 30\n");
  const runEnv = runEnvOf({
    ...process.env,
    HOME: home,
    PATH: `${bin}${delimiter}${systemPath()}`,
    TMUX_TMPDIR: tmuxDir,
  });
  tmuxEnvs.push(runEnv);
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    stderr: () => undefined,
    runEnv,
  });
  running.push(daemon);
  const cli = (argv: string[]) => run(argv, { home, env: { MARU_HOME: dataDir } });
  return { daemon, work, cli };
}

async function primaryId(socketPath: string): Promise<string> {
  const { devices } = await callMethod(socketPath, "device.list", {});
  const primary = devices.find((device) => device.kind === "primary");
  if (primary === undefined) throw new Error("missing primary");
  return primary.id;
}

async function refusal(attempt: () => Promise<unknown>): Promise<DaemonError> {
  try {
    await attempt();
  } catch (error) {
    if (error instanceof DaemonError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

function writeExecutable(file: string, body: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body, { mode: 0o755 });
  chmodSync(file, 0o755);
}

function killTmux(env: NodeJS.ProcessEnv): void {
  try {
    execFileSync("tmux", ["-u", "kill-server"], { env, timeout: 5_000, stdio: "ignore" });
  } catch {
    return;
  }
}
