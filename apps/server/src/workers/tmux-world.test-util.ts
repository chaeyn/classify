import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { SpawnPty } from "@chaeyn/maru-runner";
import { callMethod } from "../cli/client.js";
import { runEnvOf } from "../daemon/run-env.js";
import { startDaemon, type RunningDaemon } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import type { Services } from "../protocol/dispatch.js";
import { roomyProbe } from "../test/capacity.test-util.js";
import { systemPath } from "../test/system-path.test-util.js";

export const AGENT_SCRIPT = `#!/bin/sh
prompt=""
for prompt in "$@"; do :; done
dir=$(printf '%s\\n' "$prompt" | sed -n 's/^Maru run folder: //p')
printf 'ready\\n'
while IFS= read -r line; do
  printf '%s\\n' "$line" >> input.log
  case "$line" in
    finish) printf 'summary\\n' > "$dir/result.md"; : > "$dir/.done" ;;
    quit) exit 0 ;;
    crash) exit 3 ;;
  esac
done
`;

export interface TmuxWorld {
  readonly home: string;
  readonly dataDir: string;
  readonly work: string;
  readonly runEnv: NodeJS.ProcessEnv;
  readonly primary: string;
  readonly logs: string[];
  daemon: RunningDaemon;
  services: Services;
}

const worlds: TmuxWorld[] = [];
const boxes: string[] = [];

export async function bootTmuxWorld(
  engines: readonly string[] = ["claude"],
  watchMs = 100,
  now?: () => Date,
  loadPty?: () => Promise<SpawnPty>,
): Promise<TmuxWorld> {
  const { home, dataDir } = tempHome();
  const box = mkdtempSync(join(tmpdir(), "test-box-"));
  boxes.push(box);
  const work = join(box, "work");
  const bin = join(box, "bin");
  const tmuxDir = join(box, "tmux");
  for (const dir of [work, bin, tmuxDir]) mkdirSync(dir, { recursive: true });
  for (const engine of engines) {
    writeFileSync(join(bin, engine), AGENT_SCRIPT, { mode: 0o755 });
    chmodSync(join(bin, engine), 0o755);
  }
  const runEnv = runEnvOf({
    ...process.env,
    HOME: home,
    PATH: `${bin}${delimiter}${systemPath()}`,
    TMUX_TMPDIR: tmuxDir,
  });
  const logs: string[] = [];
  const world: TmuxWorld = { home, dataDir, work, runEnv, primary: "", logs, ...(await serve(home, dataDir, runEnv, watchMs, now, logs, loadPty)) };
  worlds.push(world);
  const { devices } = await callMethod(world.daemon.socketPath, "device.list", {});
  const primary = devices.find((device) => device.kind === "primary");
  if (primary === undefined) throw new Error("missing primary");
  await callMethod(world.daemon.socketPath, "bot.create", { id: "bot-1", name: "Ada" });
  await callMethod(world.daemon.socketPath, "bot.create", { id: "bot-2", name: "Bea" });
  return Object.assign(world, { primary: primary.id });
}

export async function restartDaemon(world: TmuxWorld): Promise<void> {
  await world.daemon.close();
  Object.assign(world, await serve(world.home, world.dataDir, world.runEnv, 100, undefined, world.logs));
}

export async function closeTmuxWorlds(): Promise<void> {
  for (const world of worlds.splice(0)) {
    await world.daemon.close();
    killTmux(world.runEnv);
  }
  for (const box of boxes.splice(0)) rmSync(box, { recursive: true, force: true });
  removeTempHomes();
}

export function tmuxWindows(env: NodeJS.ProcessEnv): string[] {
  try {
    const stdout = execFileSync("tmux", ["-u", "list-windows", "-a", "-F", "#{session_name}:#{window_name}"], {
      env,
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return stdout.split("\n").filter((line) => line !== "");
  } catch {
    return [];
  }
}

export function killWindow(env: NodeJS.ProcessEnv, target: string): void {
  const [session = "", window = ""] = target.split(":");
  execFileSync("tmux", ["-u", "kill-window", "-t", `=${session}:=${window}`], { env, timeout: 5_000, stdio: "ignore" });
}

export async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean, what: string, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; last: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function serve(
  home: string,
  dataDir: string,
  runEnv: NodeJS.ProcessEnv,
  watchMs = 100,
  now?: () => Date,
  logs: string[] = [],
  loadPty?: () => Promise<SpawnPty>,
): Promise<{ daemon: RunningDaemon; services: Services }> {
  const held: { services?: Services } = {};
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    stderr: (line) => logs.push(line),
    runEnv,
    probeCapacity: roomyProbe,
    workerWatchMs: watchMs,
    ...(now === undefined ? {} : { now }),
    ...(loadPty === undefined ? {} : { loadPty }),
    ready: (services) => {
      held.services = services;
    },
  });
  if (held.services === undefined) throw new Error("the daemon did not hand over its services");
  return { daemon, services: held.services };
}

function killTmux(env: NodeJS.ProcessEnv): void {
  try {
    execFileSync("tmux", ["-u", "kill-server"], { env, timeout: 5_000, stdio: "ignore" });
  } catch {
    return;
  }
}
