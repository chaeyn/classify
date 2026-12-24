import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { EventFrame, MethodName, ResponseFrame, Result, Worker } from "@chaeyn/classify-protocol";
import type { SpawnPty } from "@chaeyn/classify-runner";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { runEnvOf } from "../daemon/run-env.js";
import { startDaemon, type RunningDaemon, type ServeOptions } from "../daemon/serve.js";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import type { Services } from "../protocol/dispatch.js";
import { newKey, pairOver, TestClient } from "../protocol/test-client.test-util.js";
import { roomyProbe } from "./capacity.test-util.js";
import { systemPath } from "./system-path.test-util.js";
import { killTestTmux, registerTestTmuxDir, tmuxSessions as sessionsIn } from "../workers/tmux-world.test-util.js";

export const SSH_HOST = "test-box";

const WAIT_MS = 20_000;

const CODEX_SCRIPT = `#!/bin/sh
prompt=""
for prompt in "$@"; do :; done
dir=$(printf '%s\\n' "$prompt" | sed -n 's/^Classify run folder: //p')
sessions="$HOME/.codex/sessions/2026/01/01"
mkdir -p "$sessions"
rollout="$sessions/rollout-$$.jsonl"
row() {
  printf '{"type":"response_item","payload":{"type":"message","role":"%s","content":[{"type":"%s","text":"%s"}]}}\\n' "$1" "$2" "$3" >> "$rollout"
}
row user input_text "task $dir/result.md"
row assistant output_text "started"
printf 'ready\\n'
while IFS= read -r line; do
  printf '%s\\n' "$line" >> input.log
  row user input_text "$line"
  row assistant output_text "heard $line"
  case "$line" in
    quit) exit 0 ;;
  esac
done
`;

export interface PtySpawn {
  readonly file: string;
  readonly args: readonly string[];
  readonly written: string[];
}

export interface Phase2World {
  readonly home: string;
  readonly dataDir: string;
  readonly work: string;
  readonly runEnv: NodeJS.ProcessEnv;
  readonly remoteHome: string;
  readonly remoteWork: string;
  readonly remoteEnv: NodeJS.ProcessEnv;
  readonly daemon: RunningDaemon;
  readonly services: Services;
  readonly primary: string;
  readonly sshDevice: string;
  readonly ptySpawns: PtySpawn[];
}

const worlds: Phase2World[] = [];
const boxes: string[] = [];
const clients: TestClient[] = [];

export async function bootPhase2World(options: Partial<ServeOptions> = {}): Promise<Phase2World> {
  const { home, dataDir } = tempHome();
  const box = mkdtempSync(join(tmpdir(), "test-box-"));
  boxes.push(box);
  const work = join(box, "work");
  const bin = join(box, "bin");
  const tmuxDir = join(box, "tmux");
  const remoteHome = join(box, "remote", "home");
  const remoteWork = join(box, "remote", "work");
  const remoteTmux = join(box, "remote", "tmux");
  for (const dir of [work, bin, tmuxDir, remoteHome, remoteWork, remoteTmux]) mkdirSync(dir, { recursive: true });
  registerTestTmuxDir(tmuxDir);
  registerTestTmuxDir(remoteTmux);
  writeFileSync(join(bin, "codex"), CODEX_SCRIPT, { mode: 0o755 });
  writeFileSync(join(bin, "ssh"), sshScript(remoteHome, remoteTmux), { mode: 0o755 });
  const runEnv = runEnvOf({
    ...process.env,
    HOME: home,
    CODEX_HOME: join(home, ".codex"),
    PATH: `${bin}${delimiter}${systemPath()}`,
    TMUX_TMPDIR: tmuxDir,
  });
  const remoteEnv = { ...runEnv, HOME: remoteHome, TMUX_TMPDIR: remoteTmux };
  const ptySpawns: PtySpawn[] = [];
  const held: { services?: Services } = {};
  const daemon = await startDaemon({
    dataDir,
    home,
    port: 0,
    platform: "linux",
    env: {},
    stderr: () => undefined,
    runEnv,
    probeCapacity: roomyProbe,
    workerWatchMs: 100,
    loadPty: () => Promise.resolve(recordingPty(ptySpawns)),
    ...options,
    ready: (services) => {
      held.services = services;
    },
  });
  if (held.services === undefined) {
    await daemon.close();
    throw new Error("the daemon did not hand over its services");
  }
  const base = { home, dataDir, work, runEnv, remoteHome, remoteWork, remoteEnv, daemon, services: held.services, ptySpawns };
  worlds.push({ ...base, primary: "", sshDevice: "" });
  const { devices } = await callMethod(daemon.socketPath, "device.list", {});
  const primary = devices.find((device) => device.kind === "primary");
  if (primary === undefined) throw new Error("missing primary");
  const added = await callMethod(daemon.socketPath, "device.add", { kind: "ssh", name: "Box", host: SSH_HOST, key: "k-ssh-box" });
  if (added.kind !== "ssh") throw new Error("expected an ssh device");
  return { ...base, primary: primary.id, sshDevice: added.device.id };
}

export async function closePhase2Worlds(): Promise<void> {
  for (const client of clients.splice(0)) client.close();
  for (const world of worlds.splice(0)) {
    await world.daemon.close();
    killTmux(world.runEnv);
    killTmux(world.remoteEnv);
  }
  for (const box of boxes.splice(0)) rmSync(box, { recursive: true, force: true });
  removeTempHomes();
}

export async function createBot(world: Phase2World, id: string, name: string): Promise<void> {
  await callMethod(world.daemon.socketPath, "bot.create", { id, name });
}

export async function connectClient(world: Phase2World, name: string): Promise<TestClient> {
  const listed = await run(["device", "pair", name], { env: { MARU_HOME: world.dataDir }, home: world.home });
  const code = /^code: (\S+)$/m.exec(listed.stdout)?.[1];
  if (code === undefined) throw new Error("no pairing code");
  const key = newKey();
  const response = await pairOver(world.daemon.port, code, key);
  const body = (await response.json()) as { device: string };
  const client = await TestClient.connect(world.daemon.port);
  clients.push(client);
  const hello = await client.hello(body.device, key, null);
  if (!hello.ok) throw new Error("hello was refused");
  return client;
}

export function ok<M extends MethodName>(frame: ResponseFrame): Result<M> {
  if (!frame.ok) throw new Error(`${frame.error.code} ${frame.error.message}`);
  return frame.result as Result<M>;
}

export async function mainConversation(client: TestClient, bot: string): Promise<string> {
  const listed = ok<"bot.list">(await client.call("bot.list", {}));
  const found = listed.conversations.find((item) => item.bot === bot && item.kind === "main");
  if (found === undefined) throw new Error("no main conversation");
  return found.id;
}

export async function workerSeen(client: TestClient, id: string, match: (worker: Worker) => boolean): Promise<Worker> {
  const frame = await eventSeen(client, (event) => event.event === "worker" && event.data.id === id && match(event.data), `a worker event for ${id}`);
  if (frame.event !== "worker") throw new Error("not a worker event");
  return frame.data;
}

export async function eventSeen(client: TestClient, match: (event: EventFrame) => boolean, what: string): Promise<EventFrame> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`timed out waiting for ${what}`));
    }, WAIT_MS);
  });
  try {
    return await Promise.race([client.waitFor(match), late]);
  } finally {
    clearTimeout(timer);
  }
}

export async function findWorker(client: TestClient, bot: string, id: string): Promise<Worker> {
  const worker = ok<"worker.list">(await client.call("worker.list", { bot })).workers.find((item) => item.id === id);
  if (worker === undefined) throw new Error(`no worker ${id}`);
  return worker;
}

export function runIdOf(target: string): string {
  return target.slice(target.indexOf(":") + 1);
}

export function readText(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

export function linesOf(file: string): string[] {
  return readText(file).split("\n").filter((line) => line !== "");
}

export function tmuxSessions(env: NodeJS.ProcessEnv): string[] {
  return sessionsIn(env);
}

function sshScript(remoteHome: string, remoteTmux: string): string {
  return `#!/bin/sh
while [ $# -gt 0 ]; do
  case "$1" in
    -o|-S) shift 2 ;;
    -tt) shift ;;
    *) break ;;
  esac
done
[ "$1" = ${SSH_HOST} ] || { echo "ssh: Could not resolve hostname $1" >&2; exit 255; }
HOME='${remoteHome}' TMUX_TMPDIR='${remoteTmux}' exec /bin/sh -c "$2"
`;
}

function recordingPty(spawns: PtySpawn[]): SpawnPty {
  return (file, args) => {
    const spawned: PtySpawn = { file, args: [...args], written: [] };
    spawns.push(spawned);
    return {
      pid: 0,
      onData: () => ({ dispose: () => undefined }),
      onExit: () => ({ dispose: () => undefined }),
      write: (data) => {
        spawned.written.push(data);
      },
      resize: () => undefined,
      kill: () => undefined,
    };
  };
}

function killTmux(env: NodeJS.ProcessEnv): void {
  killTestTmux(env);
}
