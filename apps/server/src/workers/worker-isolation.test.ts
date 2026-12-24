import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Worker } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { DATABASE_FILENAME } from "../daemon/paths.js";
import {
  bootTmuxWorld,
  closeTmuxWorlds,
  restartDaemon,
  tmuxServerAlive,
  tmuxWindows,
  tmuxWindowsOn,
  tmuxWorkerSockets,
  until,
  type TmuxWorld,
} from "./tmux-world.test-util.js";

const LIVE = ["steer", "stop", "rerun", "terminal"];
const SESSION = "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

const CLAUDE_SCRIPT = `#!/bin/sh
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
if [ -n "$resume" ]; then
  printf 'resume %s\\n' "$resume" >> "$HOME/claude-runs.log"
else
  printf 'fresh\\n' >> "$HOME/claude-runs.log"
fi
config=\${CLAUDE_CONFIG_DIR:-$HOME/.claude}
slug=$(pwd -P | tr '/.' '--')
mkdir -p "$config/projects/$slug"
if [ -n "$resume" ]; then
  file="$config/projects/$slug/$resume.jsonl"
else
  file="$config/projects/$slug/session-${SESSION}.jsonl"
fi
body="$prompt"
case "$prompt" in
  /*)
    command="\${prompt%% *}"
    args="\${prompt#* }"
    body="<command-message>\${command#/}</command-message>
<command-name>\${command}</command-name>
<command-args>\${args}</command-args>"
    ;;
esac
if [ "\${CLASSIFY_TEST_NO_SESSION-}" = "" ]; then
  [ -f "$file" ] || ${JSON.stringify(process.execPath)} -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],JSON.stringify({type:"user",message:{role:"user",content:process.argv[2]}})+"\\n")' "$file" "$body"
fi
printf 'ready\\n'
while IFS= read -r line; do
  case "$line" in quit) exit 0 ;; esac
done
`;

const CODEX_SCRIPT = `#!/bin/sh
case " $* " in
  *" --version "*) printf '0.99.0\\n'; exit 0 ;;
  *" login "*) exit 0 ;;
esac
prompt=""
resume=""
previous=""
for arg in "$@"; do
  [ "$previous" = "resume" ] && resume=$arg
  previous=$arg
  prompt=$arg
done
if [ -n "$resume" ]; then
  printf 'resume %s\\n' "$resume" >> "$HOME/codex-runs.log"
else
  printf 'fresh\\n' >> "$HOME/codex-runs.log"
fi
home=\${CODEX_HOME:-$HOME/.codex}
dir="$home/sessions/2026/01/01"
mkdir -p "$dir"
file="$dir/rollout-2026-01-01T00-00-00-${SESSION}.jsonl"
if [ ! -f "$file" ]; then
  ${JSON.stringify(process.execPath)} -e 'const fs=require("fs");const lines=[JSON.stringify({type:"session_meta",payload:{id:process.argv[3]}}),JSON.stringify({type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:process.argv[2]}]}})];fs.writeFileSync(process.argv[1],lines.join("\\n")+"\\n")' "$file" "$prompt" "${SESSION}"
fi
printf 'ready\\n'
while IFS= read -r line; do
  case "$line" in quit) exit 0 ;; esac
done
`;

afterEach(async () => {
  await closeTmuxWorlds();
});

function writeEngine(world: TmuxWorld, name: string, body: string): void {
  const bin = (world.runEnv["PATH"] ?? "").split(delimiter)[0] ?? "";
  writeFileSync(join(bin, name), body, { mode: 0o755 });
}

function readLines(path: string): string[] {
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter((line) => line !== "") : [];
}

function runId(target: string): string {
  return target.slice(target.lastIndexOf(":") + 1);
}

async function ready(world: TmuxWorld, target: string): Promise<void> {
  const dir = join(world.dataDir, "runs", runId(target));
  await until(
    () => (existsSync(join(dir, "tty.log")) ? readFileSync(join(dir, "tty.log"), "utf8") : ""),
    (log) => log.includes("ready"),
    "the agent to be ready",
  );
}

function startParams(folder: string, id: string, engine: string) {
  return {
    id,
    title: "Echo worker",
    kind: "local-agent" as const,
    prompt: "Say hello",
    bot: "bot-1",
    engine,
    folder,
  };
}

function killServer(world: TmuxWorld, target: string): void {
  const session = target.slice(0, target.indexOf(":"));
  const args = session.startsWith("maru-w-") ? ["-u", "-L", session] : ["-u"];
  execFileSync("tmux", [...args, "kill-server"], { env: world.runEnv, timeout: 5_000, stdio: "ignore" });
}

async function startLegacyWorker(world: TmuxWorld, id: string, prompt = "Say hello"): Promise<string> {
  const socket = world.daemon.socketPath;
  await callMethod(socket, "worker.start", {
    id,
    title: "Old",
    kind: "local-agent",
    prompt,
    bot: "bot-1",
    engine: "claude",
    status: "queued",
  });
  const { run } = await callMethod(socket, "run.start", {
    device: world.primary,
    folder: world.work,
    prompt,
    engine: "claude-code",
    key: `k-run-${id}`,
  });
  const target = `maru-runs:${run.id}`;
  expect(tmuxWindows(world.runEnv)).toContain(target);
  world.services.db
    .prepare("UPDATE workers SET device_id = ?, folder = ?, status = 'running', tmux_target = ?, capabilities = ? WHERE id = ?")
    .run(world.primary, world.work, target, JSON.stringify(LIVE), id);
  await ready(world, target);
  return target;
}

function logLine(world: TmuxWorld, id: string, text: string): boolean {
  return world.logs.some((line) => line.includes('"event":"worker-rerun"') && line.includes(`"worker":"${id}"`) && line.includes(text));
}

async function read(world: TmuxWorld, id: string): Promise<Worker> {
  const { workers } = await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" });
  const found = workers.find((worker) => worker.id === id);
  if (found === undefined) throw new Error(`no worker ${id}`);
  return found;
}

describe("one tmux server per Worker", () => {
  it("kills only the Worker whose tmux server dies", async () => {
    const world = await bootTmuxWorld();
    const socket = world.daemon.socketPath;
    const secondFolder = join(world.work, "second");
    mkdirSync(secondFolder);
    const first = await callMethod(socket, "worker.start", startParams(world.work, "wrk-one", "claude"));
    const second = await callMethod(socket, "worker.start", startParams(secondFolder, "wrk-two", "claude"));
    expect(first.tmux).toMatch(/^maru-w-wrk-one:/);
    expect(second.tmux).toMatch(/^maru-w-wrk-two:/);
    if (first.tmux === null || second.tmux === null) throw new Error("no tmux target");
    await ready(world, first.tmux);
    await ready(world, second.tmux);
    expect(new Set(tmuxWorkerSockets(world.runEnv))).toEqual(new Set(["maru-w-wrk-one", "maru-w-wrk-two"]));

    killServer(world, first.tmux);
    const ended = await until(() => read(world, "wrk-one"), (worker) => worker.status === "done", "the killed Worker to end");
    expect(ended).toMatchObject({ capabilities: ["rerun"], tmux: first.tmux });
    expect(await read(world, "wrk-two")).toMatchObject({ status: "running", tmux: second.tmux, capabilities: LIVE });
    expect(tmuxWindows(world.runEnv)).toEqual([second.tmux]);

    await callMethod(socket, "worker.steer", { id: "wrk-two", key: "k-steer", text: "still alive" });
    await until(
      () => (existsSync(join(secondFolder, "input.log")) ? readFileSync(join(secondFolder, "input.log"), "utf8") : ""),
      (log) => log.includes("still alive"),
      "the other Worker to take a steer",
    );
  }, 60_000);

  it("stops the Worker's tmux server when the Worker is stopped", async () => {
    const world = await bootTmuxWorld();
    const socket = world.daemon.socketPath;
    const started = await callMethod(socket, "worker.start", startParams(world.work, "wrk-stop", "claude"));
    if (started.tmux === null) throw new Error("no tmux target");
    await ready(world, started.tmux);
    expect(tmuxWorkerSockets(world.runEnv)).toEqual(["maru-w-wrk-stop"]);

    await callMethod(socket, "worker.stop", { id: "wrk-stop", key: "k-stop" });
    await until(() => read(world, "wrk-stop"), (worker) => worker.status === "cancelled", "the Worker to stop");
    await until(() => tmuxServerAlive(world.runEnv, "maru-w-wrk-stop"), (alive) => !alive, "the Worker server to exit");
    expect(tmuxWindows(world.runEnv)).toEqual([]);
  }, 60_000);

  it("keeps a running Worker across a daemon restart and reaps only its own ended Worker servers", async () => {
    const world = await bootTmuxWorld();
    const socket = world.daemon.socketPath;
    const started = await callMethod(socket, "worker.start", startParams(world.work, "wrk-keep", "claude"));
    if (started.tmux === null) throw new Error("no tmux target");
    await ready(world, started.tmux);
    const oldFolder = join(world.work, "old");
    mkdirSync(oldFolder);
    const old = await callMethod(socket, "worker.start", startParams(oldFolder, "wrk-old", "claude"));
    if (old.tmux === null) throw new Error("no tmux target");
    await ready(world, old.tmux);
    // Another Maru home or a test on the same host: never ours to reap.
    execFileSync("tmux", ["-u", "-L", "maru-w-foreign", "new-session", "-d", "-s", "maru-w-foreign", "-n", "old", "sleep", "600"], {
      env: world.runEnv,
      timeout: 5_000,
      stdio: "ignore",
    });
    const db = new DatabaseSync(join(world.dataDir, DATABASE_FILENAME));
    try {
      db.prepare("UPDATE workers SET status = 'done' WHERE id = 'wrk-old'").run();
    } finally {
      db.close();
    }
    execFileSync("tmux", ["-u", "new-session", "-d", "-s", "maru-runs", "-n", "keep", "sleep", "600"], {
      env: world.runEnv,
      timeout: 5_000,
      stdio: "ignore",
    });

    await restartDaemon(world);
    await until(() => tmuxServerAlive(world.runEnv, "maru-w-wrk-old"), (alive) => !alive, "the ended Worker server to be reaped");
    expect(tmuxServerAlive(world.runEnv, "maru-w-wrk-keep")).toBe(true);
    expect(tmuxServerAlive(world.runEnv, "maru-w-foreign")).toBe(true);
    expect(tmuxWindowsOn(world.runEnv)).toContain("maru-runs:keep");
    execFileSync("tmux", ["-u", "-L", "maru-w-foreign", "kill-server"], { env: world.runEnv, timeout: 5_000, stdio: "ignore" });
    expect(await read(world, "wrk-keep")).toMatchObject({ status: "running", tmux: started.tmux, capabilities: LIVE });

    await callMethod(socket, "worker.steer", { id: "wrk-keep", key: "k-steer", text: "after restart" });
    await until(
      () => (existsSync(join(world.work, "input.log")) ? readFileSync(join(world.work, "input.log"), "utf8") : ""),
      (log) => log.includes("after restart"),
      "the steer after the restart",
    );
  }, 60_000);

  it("still steers and stops an old Worker on the default maru-runs server", async () => {
    const world = await bootTmuxWorld();
    const socket = world.daemon.socketPath;
    const { devices } = await callMethod(socket, "device.list", {});
    const primary = devices.find((device) => device.kind === "primary")?.id;
    if (primary === undefined) throw new Error("missing primary");
    await callMethod(socket, "worker.start", {
      id: "wrk-old",
      title: "Old",
      kind: "local-agent",
      prompt: "Say hello",
      bot: "bot-1",
      engine: "claude",
      status: "queued",
    });
    const { run } = await callMethod(socket, "run.start", {
      device: primary,
      folder: world.work,
      prompt: "Say hello",
      engine: "claude-code",
      key: "k-run",
    });
    const target = `maru-runs:${run.id}`;
    expect(tmuxWindows(world.runEnv)).toContain(target);
    world.services.db
      .prepare("UPDATE workers SET device_id = ?, folder = ?, status = 'running', tmux_target = ?, capabilities = ? WHERE id = 'wrk-old'")
      .run(primary, world.work, target, JSON.stringify(LIVE));
    const dir = join(world.dataDir, "runs", run.id);
    await until(
      () => (existsSync(join(dir, "tty.log")) ? readFileSync(join(dir, "tty.log"), "utf8") : ""),
      (log) => log.includes("ready"),
      "the old run to be ready",
    );
    await callMethod(socket, "worker.steer", { id: "wrk-old", key: "k-steer-old", text: "legacy steer" });
    await until(
      () => (existsSync(join(world.work, "input.log")) ? readFileSync(join(world.work, "input.log"), "utf8") : ""),
      (log) => log.includes("legacy steer"),
      "the old Worker to take a steer",
    );
    await callMethod(socket, "worker.stop", { id: "wrk-old", key: "k-stop-old" });
    const done = await until(() => read(world, "wrk-old"), (worker) => worker.status !== "running", "the old Worker to stop");
    expect(done.status).toBe("cancelled");
  }, 60_000);
});

describe("resuming an interrupted Worker", () => {
  it("reruns an interrupted Claude Code Worker with --resume and its session", async () => {
    const world = await bootTmuxWorld();
    writeEngine(world, "claude", CLAUDE_SCRIPT);
    const socket = world.daemon.socketPath;
    const started = await callMethod(socket, "worker.start", startParams(world.work, "wrk-claude", "claude"));
    if (started.tmux === null) throw new Error("no tmux target");
    await ready(world, started.tmux);
    await until(() => readLines(join(world.home, "claude-runs.log")), (lines) => lines.length === 1, "the first Claude start");
    expect(readLines(join(world.home, "claude-runs.log"))).toEqual(["fresh"]);

    killServer(world, started.tmux);
    const interrupted = await until(() => read(world, "wrk-claude"), (worker) => worker.status === "done", "the interrupted Worker");
    expect(interrupted.capabilities).toEqual(["rerun"]);

    const rerun = await callMethod(socket, "worker.rerun", { id: "wrk-claude", key: "k-rerun" });
    expect(rerun).toMatchObject({ status: "running", capabilities: LIVE });
    if (rerun.tmux === null) throw new Error("no tmux target");
    expect(rerun.tmux).not.toBe(started.tmux);
    await ready(world, rerun.tmux);
    await until(() => readLines(join(world.home, "claude-runs.log")), (lines) => lines.length === 2, "the Claude resume");
    expect(readLines(join(world.home, "claude-runs.log"))).toEqual(["fresh", `resume session-${SESSION}`]);
    expect(readFileSync(join(world.dataDir, "runs", runId(rerun.tmux), "prompt.txt"), "utf8")).toContain("Continue the task where you left off");
  }, 60_000);

  it("reruns an interrupted Codex Worker with codex resume and its session", async () => {
    const world = await bootTmuxWorld([]);
    writeEngine(world, "codex", CODEX_SCRIPT);
    const socket = world.daemon.socketPath;
    const started = await callMethod(socket, "worker.start", startParams(world.work, "wrk-codex", "codex"));
    expect(started.status).toBe("running");
    if (started.tmux === null) throw new Error("no tmux target");
    await ready(world, started.tmux);
    await until(() => readLines(join(world.home, "codex-runs.log")), (lines) => lines.length === 1, "the first Codex start");
    expect(readLines(join(world.home, "codex-runs.log"))).toEqual(["fresh"]);

    killServer(world, started.tmux);
    await until(() => read(world, "wrk-codex"), (worker) => worker.status === "done", "the interrupted Codex Worker");

    const rerun = await callMethod(socket, "worker.rerun", { id: "wrk-codex", key: "k-rerun" });
    expect(rerun).toMatchObject({ status: "running", capabilities: LIVE });
    if (rerun.tmux === null) throw new Error("no tmux target");
    await ready(world, rerun.tmux);
    await until(() => readLines(join(world.home, "codex-runs.log")), (lines) => lines.length === 2, "the Codex resume");
    expect(readLines(join(world.home, "codex-runs.log"))).toEqual(["fresh", `resume ${SESSION}`]);
    expect(readFileSync(join(world.dataDir, "runs", runId(rerun.tmux), "prompt.txt"), "utf8")).toContain("Continue the task where you left off");
  }, 60_000);

  it("reruns an interrupted legacy Worker on maru-runs when its tmux server is gone", async () => {
    const world = await bootTmuxWorld();
    writeEngine(world, "claude", CLAUDE_SCRIPT);
    const socket = world.daemon.socketPath;
    const legacy = await startLegacyWorker(world, "wrk-legacy");
    await until(() => readLines(join(world.home, "claude-runs.log")), (lines) => lines.length === 1, "the legacy start");
    expect(readLines(join(world.home, "claude-runs.log"))).toEqual(["fresh"]);

    killServer(world, legacy);
    const interrupted = await until(() => read(world, "wrk-legacy"), (worker) => worker.status === "done", "the interrupted legacy Worker");
    expect(interrupted.capabilities).toEqual(["rerun"]);

    const rerun = await callMethod(socket, "worker.rerun", { id: "wrk-legacy", key: "k-rerun-legacy" });
    expect(rerun).toMatchObject({ status: "running", capabilities: LIVE });
    if (rerun.tmux === null) throw new Error("no tmux target");
    await ready(world, rerun.tmux);
    await until(() => readLines(join(world.home, "claude-runs.log")), (lines) => lines.length === 2, "the legacy resume");
    expect(readLines(join(world.home, "claude-runs.log"))).toEqual(["fresh", `resume session-${SESSION}`]);
    expect(readFileSync(join(world.dataDir, "runs", runId(rerun.tmux), "prompt.txt"), "utf8")).toContain("Continue the task where you left off");
  }, 60_000);

  it("resumes an interrupted Worker whose prompt starts with a Claude slash command", async () => {
    const world = await bootTmuxWorld();
    writeEngine(world, "claude", CLAUDE_SCRIPT);
    const socket = world.daemon.socketPath;
    const started = await callMethod(socket, "worker.start", {
      ...startParams(world.work, "wrk-slash", "claude"),
      prompt: "/pstack:poteto-mode Say hello",
    });
    if (started.tmux === null) throw new Error("no tmux target");
    await ready(world, started.tmux);
    await until(() => readLines(join(world.home, "claude-runs.log")), (lines) => lines.length === 1, "the first Claude start");
    expect(readLines(join(world.home, "claude-runs.log"))).toEqual(["fresh"]);

    killServer(world, started.tmux);
    await until(() => read(world, "wrk-slash"), (worker) => worker.status === "done", "the interrupted Worker");

    const rerun = await callMethod(socket, "worker.rerun", { id: "wrk-slash", key: "k-rerun-slash" });
    expect(rerun).toMatchObject({ status: "running", capabilities: LIVE });
    if (rerun.tmux === null) throw new Error("no tmux target");
    await ready(world, rerun.tmux);
    await until(() => readLines(join(world.home, "claude-runs.log")), (lines) => lines.length === 2, "the slash resume");
    expect(readLines(join(world.home, "claude-runs.log"))).toEqual(["fresh", `resume session-${SESSION}`]);
  }, 60_000);

  it("adds the missing-session note and logs why when the previous run folder is gone", async () => {
    const world = await bootTmuxWorld();
    writeEngine(world, "claude", CLAUDE_SCRIPT);
    const socket = world.daemon.socketPath;
    const started = await callMethod(socket, "worker.start", startParams(world.work, "wrk-gone-run", "claude"));
    if (started.tmux === null) throw new Error("no tmux target");
    await ready(world, started.tmux);
    await until(() => readLines(join(world.home, "claude-runs.log")), (lines) => lines.length === 1, "the first Claude start");

    killServer(world, started.tmux);
    await until(() => read(world, "wrk-gone-run"), (worker) => worker.status === "done", "the interrupted Worker");
    rmSync(join(world.dataDir, "runs", runId(started.tmux)), { recursive: true, force: true });

    const rerun = await callMethod(socket, "worker.rerun", { id: "wrk-gone-run", key: "k-rerun-gone" });
    if (rerun.tmux === null) throw new Error("no tmux target");
    await ready(world, rerun.tmux);
    await until(() => readLines(join(world.home, "claude-runs.log")), (lines) => lines.length === 2, "the fallback start");
    expect(readLines(join(world.home, "claude-runs.log"))).toEqual(["fresh", "fresh"]);
    const prompt = readFileSync(join(world.dataDir, "runs", runId(rerun.tmux), "prompt.txt"), "utf8");
    expect(prompt).toContain("Say hello");
    expect(prompt).toMatch(/uncommitted/i);
    expect(logLine(world, "wrk-gone-run", "gone")).toBe(true);
  }, 60_000);

  it("falls back to a fresh run with the original prompt and an uncommitted-work note when the session is missing", async () => {
    const world = await bootTmuxWorld();
    writeEngine(world, "claude", CLAUDE_SCRIPT);
    const socket = world.daemon.socketPath;
    const started = await callMethod(socket, "worker.start", startParams(world.work, "wrk-missing", "claude"));
    if (started.tmux === null) throw new Error("no tmux target");
    await ready(world, started.tmux);
    await until(() => readLines(join(world.home, "claude-runs.log")), (lines) => lines.length === 1, "the first Claude start");
    const project = join(world.home, ".claude", "projects");
    const files = execFileSync("find", [project, "-name", `session-${SESSION}.jsonl`], { encoding: "utf8" })
      .trim()
      .split("\n")
      .filter((line) => line !== "");
    for (const file of files) rmSync(file, { force: true });

    killServer(world, started.tmux);
    await until(() => read(world, "wrk-missing"), (worker) => worker.status === "done", "the interrupted Worker");

    const rerun = await callMethod(socket, "worker.rerun", { id: "wrk-missing", key: "k-rerun" });
    if (rerun.tmux === null) throw new Error("no tmux target");
    await ready(world, rerun.tmux);
    await until(() => readLines(join(world.home, "claude-runs.log")), (lines) => lines.length === 2, "the fallback start");
    expect(readLines(join(world.home, "claude-runs.log"))).toEqual(["fresh", "fresh"]);
    const prompt = readFileSync(join(world.dataDir, "runs", runId(rerun.tmux), "prompt.txt"), "utf8");
    expect(prompt).toContain("Say hello");
    expect(prompt).toMatch(/uncommitted/i);
    expect(logLine(world, "wrk-missing", "session not found")).toBe(true);
  }, 60_000);

  it("starts fresh on a rerun after a normal cancellation", async () => {
    const world = await bootTmuxWorld();
    writeEngine(world, "claude", CLAUDE_SCRIPT);
    const socket = world.daemon.socketPath;
    const started = await callMethod(socket, "worker.start", startParams(world.work, "wrk-cancel", "claude"));
    if (started.tmux === null) throw new Error("no tmux target");
    await ready(world, started.tmux);
    await callMethod(socket, "worker.stop", { id: "wrk-cancel", key: "k-stop" });
    await until(() => read(world, "wrk-cancel"), (worker) => worker.status === "cancelled", "the Worker to cancel");
    const rerun = await callMethod(socket, "worker.rerun", { id: "wrk-cancel", key: "k-rerun" });
    if (rerun.tmux === null) throw new Error("no tmux target");
    await ready(world, rerun.tmux);
    await until(() => readLines(join(world.home, "claude-runs.log")), (lines) => lines.length === 2, "the fresh rerun");
    expect(readLines(join(world.home, "claude-runs.log"))).toEqual(["fresh", "fresh"]);
  }, 60_000);
});
