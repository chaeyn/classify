import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { totalmem } from "node:os";
import { delimiter, join } from "node:path";
import { callMethod } from "../cli/client.js";
import { runEnvOf } from "../daemon/run-env.js";
import { tempHome } from "../daemon/temp-home.test-util.js";
import { applyReport, sweepCapacity } from "../devices/capacity.js";
import { deviceAsks } from "../join/ask.js";
import { startJoinedDaemon, type JoinedDaemon } from "../join/daemon.js";
import { AGENT_SCRIPT, bootTmuxWorld, closeTmuxWorlds, killTestTmux, registerTestTmuxDir, until, type TmuxWorld } from "../workers/tmux-world.test-util.js";
import { systemPath } from "./system-path.test-util.js";

export const WORK_FOLDER = "~/work";

export type JoinedName = "alpha" | "beta";

export interface Phase5Daemon {
  readonly name: JoinedName;
  readonly label: string;
  readonly device: string;
  readonly home: string;
  readonly dataDir: string;
  readonly work: string;
  readonly runEnv: NodeJS.ProcessEnv;
  daemon: JoinedDaemon | null;
}

export interface Phase5World {
  readonly tmux: TmuxWorld;
  readonly socketPath: string;
  readonly primary: string;
  readonly alpha: Phase5Daemon;
  readonly beta: Phase5Daemon;
  stopJoined(name: JoinedName): Promise<void>;
  startJoined(name: JoinedName): Promise<JoinedDaemon>;
}

const worlds: Phase5World[] = [];

export async function bootPhase5World(): Promise<Phase5World> {
  const tmux = await bootTmuxWorld();
  const alpha = await joinDevice(tmux, "alpha", "Alpha");
  const beta = await joinDevice(tmux, "beta", "Beta");
  const world: Phase5World = {
    tmux,
    socketPath: tmux.daemon.socketPath,
    primary: tmux.primary,
    alpha,
    beta,
    stopJoined: (name) => stopJoined(world, name),
    startJoined: (name) => startJoined(world, name),
  };
  worlds.push(world);
  await giveCapacity(world, "alpha");
  await giveCapacity(world, "beta");
  return world;
}

export async function closePhase5Worlds(): Promise<void> {
  for (const world of worlds.splice(0)) {
    for (const record of [world.alpha, world.beta]) {
      const daemon = record.daemon;
      record.daemon = null;
      if (daemon !== null) await daemon.close();
      killTmux(record.runEnv);
    }
  }
  await closeTmuxWorlds();
}

async function giveCapacity(world: Phase5World, name: JoinedName): Promise<void> {
  const record = daemonOf(world, name);
  const freeMemory = totalmem() * (name === "alpha" ? 4 : 2);
  applyReport(
    world.tmux.services.db,
    record.device,
    { cores: 8, load: 0, totalMemory: freeMemory * 2, freeMemory, workers: 0 },
    new Date(),
  );
  await until(
    () => listedDevice(world, record.device),
    (device) => device?.state === "online" && device.capacity?.freeMemory === freeMemory,
    `the primary to store free memory on ${record.label}`,
  );
}

async function stopJoined(world: Phase5World, name: JoinedName): Promise<void> {
  const record = daemonOf(world, name);
  const daemon = record.daemon;
  if (daemon === null) return;
  record.daemon = null;
  await daemon.close();
  await until(
    () => {
      sweepCapacity(world.tmux.services.db, (device) => deviceAsks(world.tmux.services.db).online(device), new Date());
      return listedDevice(world, record.device);
    },
    (device) => device?.state === "offline",
    `the primary to list ${record.label} offline`,
  );
}

async function startJoined(world: Phase5World, name: JoinedName): Promise<JoinedDaemon> {
  const record = daemonOf(world, name);
  const before = (await listedDevice(world, record.device))?.capacity?.reportedAt;
  const daemon = await startJoinedDaemon({
    dataDir: record.dataDir,
    home: record.home,
    port: 0,
    join: `http://127.0.0.1:${String(world.tmux.daemon.port)}`,
    retryMs: 20,
    stderr: () => undefined,
    runEnv: record.runEnv,
    watchTimer: (run) => fastTimer(run),
    reportTimer: () => () => undefined,
  });
  record.daemon = daemon;
  await until(
    () => deviceAsks(world.tmux.services.db).online(record.device),
    (online) => online,
    `the joined device ${record.label} to reconnect`,
  );
  await until(
    () => listedDevice(world, record.device),
    (device) => device?.capacity !== undefined && device.capacity.reportedAt !== before,
    `the joined device ${record.label} to report its capacity again`,
  );
  await giveCapacity(world, name);
  return daemon;
}

function daemonOf(world: Phase5World, name: JoinedName): Phase5Daemon {
  return name === "alpha" ? world.alpha : world.beta;
}

async function listedDevice(world: Phase5World, device: string) {
  const { devices } = await callMethod(world.socketPath, "device.list", {});
  return devices.find((candidate) => candidate.id === device);
}

async function joinDevice(tmux: TmuxWorld, name: JoinedName, label: string): Promise<Phase5Daemon> {
  const { home, dataDir } = tempHome();
  const work = join(home, "work");
  const bin = join(home, "bin");
  const tmuxDir = join(home, "tmux");
  for (const dir of [work, bin, tmuxDir]) mkdirSync(dir, { recursive: true });
  registerTestTmuxDir(tmuxDir);
  writeFileSync(join(bin, "claude"), AGENT_SCRIPT);
  chmodSync(join(bin, "claude"), 0o755);
  const runEnv = runEnvOf({
    ...process.env,
    HOME: home,
    PATH: `${bin}${delimiter}${systemPath()}`,
    TMUX_TMPDIR: tmuxDir,
  });
  const issued = await callMethod(tmux.daemon.socketPath, "device.add", { name: label, kind: "joined", key: randomUUID() });
  if (issued.kind === "ssh") throw new Error("expected a pairing code");
  const daemon = await startJoinedDaemon({
    dataDir,
    home,
    port: 0,
    join: `http://127.0.0.1:${String(tmux.daemon.port)}`,
    code: issued.code,
    retryMs: 20,
    stderr: () => undefined,
    runEnv,
    watchTimer: (run) => fastTimer(run),
    reportTimer: () => () => undefined,
  });
  const device = daemon.status().join?.device;
  if (device === undefined) throw new Error("no device id");
  await until(
    () => deviceAsks(tmux.services.db).online(device),
    (online) => online,
    `the joined device ${label} to connect`,
  );
  await until(
    async () => (await callMethod(tmux.daemon.socketPath, "device.list", {})).devices,
    (devices) => devices.find((candidate) => candidate.id === device)?.capacity !== undefined,
    `the joined device ${label} to report its capacity`,
  );
  await until(
    async () => (await callMethod(tmux.daemon.socketPath, "agent.list", {})).agents,
    (agents) => agents.some((agent) => agent.device === device && agent.name === "claude"),
    `the joined device ${label} to report its agent`,
  );
  await callMethod(tmux.daemon.socketPath, "agent.connect", { device, name: "claude", key: randomUUID() });
  return { name, label, device, home, dataDir, work, runEnv, daemon };
}

function fastTimer(run: () => void): () => void {
  const timer = setInterval(run, 100);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}

function killTmux(env: NodeJS.ProcessEnv): void {
  killTestTmux(env);
}
