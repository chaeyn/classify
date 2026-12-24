import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Worker } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { DaemonError } from "../daemon/errors.js";
import { runEnvOf } from "../daemon/run-env.js";
import { tempHome } from "../daemon/temp-home.test-util.js";
import { deviceAsks } from "../join/ask.js";
import { startJoinedDaemon, type JoinedDaemon } from "../join/daemon.js";
import { AGENT_SCRIPT, bootTmuxWorld, closeTmuxWorlds, killTestTmux, registerTestTmuxDir, tmuxWindows, until, type TmuxWorld } from "./tmux-world.test-util.js";
import { roomyReading } from "../test/capacity.test-util.js";
import { systemPath } from "../test/system-path.test-util.js";

interface Joined {
  readonly device: string;
  readonly work: string;
  readonly runEnv: NodeJS.ProcessEnv;
  readonly daemon: JoinedDaemon;
}

const daemons: JoinedDaemon[] = [];
const tmuxEnvs: NodeJS.ProcessEnv[] = [];

afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.close();
  for (const env of tmuxEnvs.splice(0)) killTestTmux(env);
  await closeTmuxWorlds();
});

async function pairJoined(world: TmuxWorld, engineScript = AGENT_SCRIPT): Promise<Joined> {
  const { home, dataDir } = tempHome();
  const work = join(home, "work");
  const bin = join(home, "bin");
  const tmuxDir = join(home, "tmux");
  for (const dir of [work, bin, tmuxDir]) mkdirSync(dir, { recursive: true });
  registerTestTmuxDir(tmuxDir);
  writeFileSync(join(bin, "claude"), engineScript);
  chmodSync(join(bin, "claude"), 0o755);
  const runEnv = runEnvOf({ ...process.env, HOME: home, PATH: `${bin}${delimiter}${systemPath()}`, TMUX_TMPDIR: tmuxDir });
  const issued = await callMethod(world.daemon.socketPath, "device.add", { name: "test-box", kind: "joined", key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const daemon = await startJoinedDaemon({
    dataDir,
    readCapacity: roomyReading,
    home,
    port: 0,
    join: `http://127.0.0.1:${String(world.daemon.port)}`,
    code: issued.code,
    retryMs: 20,
    stderr: () => undefined,
    runEnv,
  });
  const device = daemon.status().join?.device;
  if (device === undefined) throw new Error("no device id");
  daemons.push(daemon);
  tmuxEnvs.push(runEnv);
  const joined = { device, work, runEnv, daemon };
  await until(() => deviceAsks(world.services.db).online(device), (online) => online, "the joined device to connect");
  await until(
    async () => (await callMethod(world.daemon.socketPath, "agent.list", {})).agents,
    (agents) => agents.some((agent) => agent.device === device && agent.name === "claude"),
    "the joined device to report its agent",
  );
  await callMethod(world.daemon.socketPath, "agent.connect", { device, name: "claude", key: randomUUID() });
  return joined;
}

async function refusal(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();
  } catch (error) {
    if (error instanceof DaemonError) return error.code;
    throw error;
  }
  throw new Error("expected a refusal");
}

async function rowOf(socket: string, id: string): Promise<Worker | undefined> {
  return (await callMethod(socket, "worker.list", { bot: "bot-1" })).workers.find((worker) => worker.id === id);
}

function inputOf(joined: Joined): string {
  const path = join(joined.work, "input.log");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

const RESUME_SCRIPT = `#!/bin/sh
prompt=""
resume=""
previous=""
for arg in "$@"; do
  [ "$previous" = "--resume" ] && resume=$arg
  previous=$arg
  prompt=$arg
done
case "$prompt" in
  *"Classify run folder: "*) ;;
  *) printf '2.1.0 (Claude Code)\\n'; exit 0 ;;
esac
config=\${CLAUDE_CONFIG_DIR:-$HOME/.claude}
slug=$(pwd -P | tr '/.' '--')
mkdir -p "$config/projects/$slug"
file="$config/projects/$slug/session-joined.jsonl"
[ -f "$file" ] || ${JSON.stringify(process.execPath)} -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],JSON.stringify({type:"user",message:{role:"user",content:process.argv[2]}})+"\\n")' "$file" "$prompt"
if [ -n "$resume" ]; then printf 'resume %s\\n' "$resume" >> "$HOME/joined-runs.log"; else printf 'fresh\\n' >> "$HOME/joined-runs.log"; fi
printf 'ready\\n'
while IFS= read -r line; do
  case "$line" in quit) exit 0 ;; esac
done
`;

function joinedLines(joined: Joined): string[] {
  const path = join(joined.runEnv["HOME"] ?? "", "joined-runs.log");
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter((line) => line !== "") : [];
}

describe("a Worker on a joined device", () => {
  it("starts, steers and stops there, and waits when the device is offline", async () => {
    const world = await bootTmuxWorld();
    const joined = await pairJoined(world);
    const socket = world.daemon.socketPath;
    const params = { title: "Far", kind: "local-agent", prompt: "Say hello", bot: "bot-1", engine: "claude", folder: joined.work } as const;

    const started = await callMethod(socket, "worker.start", { ...params, id: "wrk-far", device: joined.device });
    expect(started).toMatchObject({
      status: "running",
      bot: "bot-1",
      device: joined.device,
      folder: joined.work,
      capabilities: ["steer", "stop", "rerun", "terminal"],
    });
    const tmux = started.tmux ?? "";
    expect(tmux).toMatch(/^maru-w-wrk-far:/);
    expect(tmuxWindows(joined.runEnv)).toContain(tmux);
    expect(tmuxWindows(world.runEnv)).toEqual([]);
    expect(world.services.db.prepare("SELECT count(*) AS n FROM worker_tokens").get()).toEqual({ n: 0 });

    await callMethod(socket, "worker.steer", { id: "wrk-far", key: "k-steer", text: "keep going" });
    await until(() => inputOf(joined), (log) => log.includes("keep going"), "the steer text to reach the agent");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await rowOf(socket, "wrk-far")).toMatchObject({ status: "running", tmux, bot: "bot-1" });

    await callMethod(socket, "worker.stop", { id: "wrk-far", key: "k-stop" });
    await until(() => tmuxWindows(joined.runEnv), (list) => !list.includes(tmux), "the window on the joined device to close");
    expect(await rowOf(socket, "wrk-far")).toMatchObject({
      status: "cancelled",
      device: joined.device,
      capabilities: ["rerun"],
    });
    await callMethod(socket, "worker.stop", { id: "wrk-far", key: "k-stop" });

    const second = await callMethod(socket, "worker.start", { ...params, id: "wrk-drop", device: joined.device });
    expect(second.status).toBe("running");
    daemons.splice(daemons.indexOf(joined.daemon), 1);
    await joined.daemon.close();
    await until(() => deviceAsks(world.services.db).online(joined.device), (online) => !online, "the joined device to drop");
    expect(await refusal(() => callMethod(socket, "worker.steer", { id: "wrk-drop", key: "k-steer-2", text: "hello" }))).toBe("unavailable");
    expect(await refusal(() => callMethod(socket, "worker.stop", { id: "wrk-drop", key: "k-stop-2" }))).toBe("unavailable");
    expect(await rowOf(socket, "wrk-drop")).toMatchObject({ status: "running", stopRequested: false });

    const waitingFolder = join(joined.work, "wait");
    mkdirSync(waitingFolder);
    const waiting = await callMethod(socket, "worker.start", { ...params, id: "wrk-wait", folder: waitingFolder, device: joined.device });
    expect(waiting).toMatchObject({
      status: "needs-input",
      progress: "the device test-box is offline",
      device: joined.device,
      bot: "bot-1",
      tmux: null,
      capabilities: [],
    });
  }, 60_000);

  it("resumes an interrupted Worker on the joined device through worker.resume", async () => {
    const world = await bootTmuxWorld();
    const joined = await pairJoined(world, RESUME_SCRIPT);
    const socket = world.daemon.socketPath;
    const params = { title: "Far", kind: "local-agent", prompt: "Say hello", bot: "bot-1", engine: "claude", folder: joined.work } as const;
    const started = await callMethod(socket, "worker.start", { ...params, id: "wrk-joined-resume", device: joined.device });
    expect(started.status).toBe("running");
    const target = started.tmux ?? "";
    if (target === "") throw new Error("no tmux target");
    await until(() => joinedLines(joined), (lines) => lines.length === 1, "the joined Worker to start");
    const session = target.slice(0, target.indexOf(":"));
    execFileSync("tmux", ["-u", "-L", session, "kill-server"], { env: joined.runEnv, timeout: 5_000, stdio: "ignore" });
    await until(() => rowOf(socket, "wrk-joined-resume"), (worker) => worker?.status === "done", "the joined Worker to settle as done");

    const rerun = await callMethod(socket, "worker.rerun", { id: "wrk-joined-resume", key: "k-rerun" });
    expect(rerun).toMatchObject({ status: "running", device: joined.device });
    await until(() => joinedLines(joined), (lines) => lines.length === 2, "the joined Worker to resume");
    expect(joinedLines(joined)).toEqual(["fresh", "resume session-joined"]);
  }, 60_000);
});
