import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Worker } from "@chaeyn/classify-protocol";
import { callMethod } from "../cli/client.js";
import { run } from "../cli/run.js";
import { runEnvOf } from "../daemon/run-env.js";
import { tempHome } from "../daemon/temp-home.test-util.js";
import { FAKE_ACP_AGENT } from "../engines/acp-fake.test-util.js";
import { putEnvSetting } from "../envsettings/env-settings.js";
import { deviceAsks } from "../join/ask.js";
import { startJoinedDaemon, type JoinedDaemon } from "../join/daemon.js";
import { roomyReading } from "../test/capacity.test-util.js";
import { systemPath } from "../test/system-path.test-util.js";
import { filesHolding } from "../test/files-holding.test-util.js";
import { bootTmuxWorld, closeTmuxWorlds, until, type TmuxWorld } from "./tmux-world.test-util.js";

const RESTART_PROGRESS = "Classify Server restarted, so the worker's agent process ended";

interface Joined {
  readonly device: string;
  readonly dataDir: string;
  readonly home: string;
  readonly work: string;
  readonly marks: string;
  readonly hold: string;
  readonly runEnv: NodeJS.ProcessEnv;
  readonly daemon: JoinedDaemon;
}

const daemons: JoinedDaemon[] = [];

afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.close();
  await closeTmuxWorlds();
});

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function grokLauncher(node: string, agent: string): string {
  return `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "1.0.0-test"
  exit 0
fi
if [ "$*" = "agent stdio" ]; then
  exec ${quote(node)} ${quote(agent)}
fi
echo "unexpected arguments: $*" >&2
exit 2
`;
}

async function pairJoined(world: TmuxWorld): Promise<Joined> {
  const { home, dataDir } = tempHome();
  const work = join(home, "work");
  const bin = join(home, "bin");
  const marks = join(home, "marks");
  const hold = join(home, "hold");
  for (const dir of [work, bin, marks]) mkdirSync(dir, { recursive: true });
  const agent = join(home, "fake-acp-agent.mjs");
  writeFileSync(agent, FAKE_ACP_AGENT);
  writeFileSync(join(bin, "grok"), grokLauncher(process.execPath, agent));
  chmodSync(join(bin, "grok"), 0o755);
  const runEnv = runEnvOf({
    ...process.env,
    HOME: home,
    PATH: `${bin}${delimiter}${systemPath()}`,
    ACP_FAKE_MARK: marks,
    ACP_FAKE_HOLD: hold,
    ACP_FAKE_PERMISSION: "1",
    ACP_FAKE_ENV: "TEST_TOKEN",
  });
  const issued = await callMethod(world.daemon.socketPath, "device.add", { name: "test-box", kind: "joined", key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const daemon = await startJoinedDaemon({
    dataDir,
    readCapacity: roomyReading,
    home,
    port: 0,
    join: `http://127.0.0.1:${String(world.daemon.port)}`,
    code: issued.code,
    retryMs: 1_500,
    stderr: () => undefined,
    runEnv,
  });
  const device = daemon.status().join?.device;
  if (device === undefined) throw new Error("no device id");
  daemons.push(daemon);
  await until(() => deviceAsks(world.services.db).online(device), (online) => online, "the joined device to connect");
  await until(
    async () => (await callMethod(world.daemon.socketPath, "agent.list", {})).agents,
    (agents) => agents.some((agentRow) => agentRow.device === device && agentRow.name === "grok"),
    "the joined device to report grok",
  );
  await callMethod(world.daemon.socketPath, "agent.connect", { device, name: "grok", key: randomUUID() });
  return { device, dataDir, home, work, marks, hold, runEnv, daemon };
}

async function restartJoined(joined: Joined, world: TmuxWorld): Promise<JoinedDaemon> {
  const daemon = await startJoinedDaemon({
    dataDir: joined.dataDir,
    readCapacity: roomyReading,
    home: joined.home,
    port: 0,
    join: `http://127.0.0.1:${String(world.daemon.port)}`,
    retryMs: 1_500,
    stderr: () => undefined,
    runEnv: joined.runEnv,
  });
  daemons.push(daemon);
  return daemon;
}

async function readWorker(world: TmuxWorld, id: string): Promise<Worker> {
  const { workers } = await callMethod(world.daemon.socketPath, "worker.list", { bot: "bot-1" });
  const worker = workers.find((item) => item.id === id);
  if (worker === undefined) throw new Error(`no worker ${id}`);
  return worker;
}

async function transcriptText(world: TmuxWorld, id: string): Promise<string> {
  const worker = await readWorker(world, id);
  if (worker.transcript === null) return "";
  const page = await callMethod(world.daemon.socketPath, "conversation.read", { conversation: worker.transcript });
  return page.messages.map((message) => (message.kind === "step" ? message.summary : message.text)).join("\n");
}

function mark(dir: string, name: string): string | null {
  const path = join(dir, name);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function dropLink(world: TmuxWorld): void {
  if (world.daemon.dropClients === undefined) throw new Error("the primary cannot drop a device link");
  world.daemon.dropClients();
}

describe("an ACP Worker on a joined device", () => {
  it("lends an env setting named with --env to the agent there and writes it to no file on either side", async () => {
    const value = "test-lent-canary-5f2a-90bd";
    const world = await bootTmuxWorld();
    const unlocked = await run(["unlock"], { env: { MARU_HOME: world.dataDir }, home: world.home, stdinText: "passphrase-canary-3c8e-14a6", platform: "linux" });
    expect(unlocked.exitCode).toBe(0);
    await putEnvSetting(world.services.db, world.services.secrets, "TEST_TOKEN", "bot-1", value, new Date().toISOString());
    const joined = await pairJoined(world);
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-joined-env",
      title: "Lent far",
      kind: "local-agent",
      prompt: "say hello",
      bot: "bot-1",
      engine: "grok",
      folder: joined.work,
      device: joined.device,
      env: ["TEST_TOKEN"],
    });
    await until(() => mark(joined.marks, "env"), (seen) => seen !== null, "the agent on the joined device to read its environment");
    expect(mark(joined.marks, "env")).toBe(value);
    expect(world.services.db.prepare("SELECT count(*) AS n FROM worker_tokens").get()).toEqual({ n: 0 });
    expect(await transcriptText(world, "wrk-joined-env")).not.toContain(value);
    expect(await transcriptText(world, "wrk-joined-env")).not.toContain("classify web search");
    expect(JSON.stringify(world.services.db.prepare("SELECT * FROM workers").all())).not.toContain(value);
    expect([...filesHolding(world.dataDir, value), ...filesHolding(joined.dataDir, value)]).toEqual([]);
  }, 60_000);

  it("runs Grok there, keeps the turn across a dropped link, and steers and stops from the primary", async () => {
    const world = await bootTmuxWorld();
    const joined = await pairJoined(world);
    const socket = world.daemon.socketPath;
    await callMethod(socket, "bot.update", { id: "bot-1", key: randomUUID(), permission: "read-only" });

    const started = await callMethod(socket, "worker.start", {
      id: "wrk-grok",
      title: "Far Grok",
      kind: "local-agent",
      prompt: "say hello",
      bot: "bot-1",
      engine: "grok",
      folder: joined.work,
      device: joined.device,
    });
    expect(started).toMatchObject({
      status: "running",
      device: joined.device,
      capabilities: ["steer", "stop", "rerun"],
    });
    expect(started.tmux ?? "").toMatch(/^acp-/);
    expect(started.capabilities).not.toContain("terminal");

    await until(() => transcriptText(world, "wrk-grok"), (text) => text.includes("say hello"), "the prompt row on the primary");
    await until(() => mark(joined.marks, "permission"), (value) => value === "allow", "an allow even after a read-only update");
    const pid = Number(mark(joined.marks, "pid"));
    expect(alive(pid)).toBe(true);

    dropLink(world);
    await until(() => deviceAsks(world.services.db).online(joined.device), (online) => !online, "the joined device to drop");
    expect(await transcriptText(world, "wrk-grok")).not.toContain("done");
    expect((await readWorker(world, "wrk-grok")).status).toBe("running");
    expect(alive(pid)).toBe(true);

    writeFileSync(joined.hold, "1");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(deviceAsks(world.services.db).online(joined.device)).toBe(false);
    expect(await transcriptText(world, "wrk-grok")).not.toContain("done");
    await until(() => deviceAsks(world.services.db).online(joined.device), (online) => online, "the joined device to reconnect");
    const caughtUp = await until(
      () => transcriptText(world, "wrk-grok"),
      (text) => text.includes("working done"),
      "the held assistant row to arrive after reconnect",
    );
    expect(caughtUp.split("working done")).toHaveLength(2);
    const open = await until(
      () => readWorker(world, "wrk-grok"),
      (worker) => worker.status === "done" && worker.capabilities.includes("stop"),
      "the turn to end while the agent is still up",
    );
    expect(open.capabilities).toEqual(["steer", "stop", "rerun"]);

    await callMethod(socket, "worker.steer", { id: "wrk-grok", key: "k-steer", text: "SLOW" });
    await until(() => mark(joined.marks, "prompts"), (value) => value === "2", "the steer to reach the agent");
    expect((await readWorker(world, "wrk-grok")).status).toBe("running");

    await callMethod(socket, "worker.stop", { id: "wrk-grok", key: "k-stop" });
    const stopped = await until(
      () => readWorker(world, "wrk-grok"),
      (worker) => worker.status === "cancelled",
      "the stop to cancel the worker",
    );
    expect(stopped.capabilities).toEqual(["rerun"]);
  }, 90_000);

  it("settles a joined ACP Worker when the joined daemon restarts", async () => {
    const world = await bootTmuxWorld();
    const joined = await pairJoined(world);
    const socket = world.daemon.socketPath;
    await callMethod(socket, "worker.start", {
      id: "wrk-restart",
      title: "Restart",
      kind: "local-agent",
      prompt: "SLOW stay",
      bot: "bot-1",
      engine: "grok",
      folder: joined.work,
      device: joined.device,
    });
    await until(() => mark(joined.marks, "prompts"), (value) => value === "1", "the agent to take the prompt");
    expect((await readWorker(world, "wrk-restart")).status).toBe("running");

    const index = daemons.indexOf(joined.daemon);
    if (index >= 0) daemons.splice(index, 1);
    await joined.daemon.close();
    await until(() => deviceAsks(world.services.db).online(joined.device), (online) => !online, "the joined device to stop");
    await restartJoined(joined, world);
    await until(() => deviceAsks(world.services.db).online(joined.device), (online) => online, "the joined device to reconnect");
    const settled = await until(
      () => readWorker(world, "wrk-restart"),
      (worker) => worker.status === "done" && worker.progress === RESTART_PROGRESS,
      "the primary to settle the ended agent",
    );
    expect(settled.capabilities).toEqual(["rerun"]);
  }, 90_000);

  it("leaves a finished Worker unchanged when the joined link drops", async () => {
    const world = await bootTmuxWorld();
    const joined = await pairJoined(world);
    writeFileSync(joined.hold, "1");
    await callMethod(world.daemon.socketPath, "worker.start", {
      id: "wrk-done",
      title: "Finished",
      kind: "local-agent",
      prompt: "say hello",
      bot: "bot-1",
      engine: "grok",
      folder: joined.work,
      device: joined.device,
    });
    const done = await until(() => readWorker(world, "wrk-done"), (worker) => worker.status === "done", "the turn to finish");
    const updatedAt = done.updatedAt;
    const notices = noticeCount(world, "wrk-done");
    dropLink(world);
    await until(() => deviceAsks(world.services.db).online(joined.device), (online) => !online, "the joined device to drop");
    await new Promise((resolve) => setTimeout(resolve, 300));
    const during = await readWorker(world, "wrk-done");
    expect(during.status).toBe("done");
    expect(during.updatedAt).toBe(updatedAt);
    expect(noticeCount(world, "wrk-done")).toBe(notices);
    await until(() => deviceAsks(world.services.db).online(joined.device), (online) => online, "the joined device to reconnect");
    await new Promise((resolve) => setTimeout(resolve, 300));
    const after = await readWorker(world, "wrk-done");
    expect(after.status).toBe("done");
    expect(after.updatedAt).toBe(updatedAt);
    expect(noticeCount(world, "wrk-done")).toBe(notices);
  }, 90_000);
});

function noticeCount(world: TmuxWorld, id: string): number {
  const value = world.services.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'worker-notice' AND ref = ?").get(id)?.n;
  return typeof value === "number" ? value : 0;
}
