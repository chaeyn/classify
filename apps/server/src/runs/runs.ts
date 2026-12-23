import { execFileSync } from "node:child_process";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Device, Params, Result, Run } from "@chaeyn/classify-protocol";
import {
  createLocalExec,
  createLocalSource,
  createSshExec,
  createSshSource,
  createStopper,
  createTmux,
  discoveryScript,
  launch,
  parseDiscovery,
  parseRunId,
  parseTmuxTarget,
  socketOfSession,
  sshOptions,
  toRunRecord,
  windowKey,
  type Discovery,
  type RunFiles,
  type RunId,
  type RunRecord,
  type RunsSource,
} from "@chaeyn/classify-runner";
import { writeAudit } from "../approvals/audit.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { listDevices, readDevice } from "../devices/devices.js";
import { MethodError } from "../protocol/errors.js";

const RUN_SESSION = "maru-runs";
const SSH_RUNS_ROOT = "~/.maru/runs";
const HEAD_BYTES = 4096;
const TMUX_TIMEOUT_MS = 5_000;
const SSH_TIMEOUT_MS = 15_000;
const KEY_LIMIT = 256;

const startKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const stopKeys = new WeakMap<DatabaseSync, Map<string, string>>();

const stopWindow = createStopper({
  audit: () => Promise.resolve(),
});

export interface RunsContext {
  readonly dataDir: string;
  readonly runEnv: NodeJS.ProcessEnv;
}

interface RunServices {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly runEnv: NodeJS.ProcessEnv;
  readonly now: () => Date;
}

export type Runnable = Extract<Device, { kind: "primary" | "ssh" }>;

interface Opened {
  readonly source: RunsSource;
  readonly place: { readonly session: string; readonly root: string };
}

export async function listRuns(services: RunServices, params: Params<"run.list">): Promise<Result<"run.list">> {
  const devices = params.device === undefined
    ? listDevices(services.db).filter(isListed)
    : [requireRunnable(services.db, params.device)];
  const runs: Run[] = [];
  const problems: { device: string; problem: string }[] = [];
  for (const device of devices) {
    const { source } = openSource(device, services.dataDir, services.runEnv);
    try {
      const listed = await source.list();
      if (listed.problem !== null) problems.push({ device: device.id, problem: listed.problem });
      for (const record of listed.records) runs.push(toRun(device.id, record));
    } catch (error) {
      const problem = error instanceof Error ? error.message : "could not list runs";
      problems.push({ device: device.id, problem });
    }
  }
  return problems.length === 0 ? { runs } : { runs, problems };
}

export async function startRun(services: RunServices, actor: string, params: Params<"run.start">): Promise<Result<"run.start">> {
  const remembered = startKeys.get(services.db)?.get(params.key);
  if (remembered !== undefined) {
    const run = await readRemembered(services, remembered);
    if (run === null) throw new MethodError("not_found", `no run ${params.key}`);
    return { run };
  }
  const device = requireRunnable(services.db, params.device);
  const { source, place } = openSource(device, services.dataDir, services.runEnv);
  const outcome = await launch(source, place, {
    engine: params.engine,
    folder: params.folder,
    prompt: params.prompt,
    notify: params.notify !== false,
  }, services.now());
  if (!outcome.ok) throw launchError(outcome.reason);
  const record = await findRecord(source, outcome.id);
  if (record === null) throw new MethodError("unavailable", "the run started but could not be read");
  const run = toRun(device.id, record);
  const now = services.now().toISOString();
  const ref = runRef(device.id, run.id);
  withTransaction(services.db, () => {
    appendEvent(services.db, { type: "run", ref, createdAt: now });
    writeAudit(services.db, now, actor, "run.start", run.id);
  });
  remember(startKeys, services.db, params.key, ref);
  return { run };
}

export async function stopRun(services: RunServices, actor: string, params: Params<"run.stop">): Promise<Result<"run.stop">> {
  const remembered = stopKeys.get(services.db)?.get(params.key);
  if (remembered !== undefined) {
    const run = await readRemembered(services, remembered);
    if (run === null) throw new MethodError("not_found", `no run ${params.id}`);
    return { run };
  }
  const device = requireRunnable(services.db, params.device);
  const id = parseRunId(params.id);
  if (id === null) throw new MethodError("not_found", `no run ${params.id}`);
  const { source } = openSource(device, services.dataDir, services.runEnv);
  const record = await findRecord(source, id);
  if (record === null) throw new MethodError("not_found", `no run ${params.id}`);
  const before = record.summary.state;
  if (before !== "running") {
    const run = toRun(device.id, record);
    remember(stopKeys, services.db, params.key, runRef(device.id, run.id));
    return { run };
  }
  const stopped = await stopWindow(source, record);
  const after = await findRecord(source, id);
  if (after === null) throw new MethodError("not_found", `no run ${params.id}`);
  const run = toRun(device.id, after);
  const ref = runRef(device.id, run.id);
  if (after.summary.state === before) {
    if (!stopped.ok) throw new MethodError("unavailable", stopped.reason);
    remember(stopKeys, services.db, params.key, ref);
    return { run };
  }
  const now = services.now().toISOString();
  withTransaction(services.db, () => {
    appendEvent(services.db, { type: "run", ref, createdAt: now });
    writeAudit(services.db, now, actor, "run.stop", run.id);
  });
  remember(stopKeys, services.db, params.key, ref);
  return { run };
}

export function readEventRun(db: DatabaseSync, ref: string, runs: RunsContext | null): Run | null {
  if (runs === null) return null;
  try {
    const parts = splitRef(ref);
    if (parts === null) return null;
    const device = readDevice(db, parts.deviceId);
    if (device === null || (device.kind !== "primary" && device.kind !== "ssh")) return null;
    const id = parseRunId(parts.runId);
    if (id === null) return null;
    if (device.kind === "ssh") {
      const found = sshDiscovery(device.sshAlias, runs);
      const record = found?.records.find((item) => item.summary.id === id);
      return record === undefined ? null : toRun(device.id, record);
    }
    const dir = join(runs.dataDir, "runs", id);
    if (!isDirectory(dir)) return null;
    const files = readLocalRunFiles(dir);
    const target = parseTmuxTarget(files.tmuxTarget, id, RUN_SESSION);
    const socket = target === null ? null : socketOfSession(target.session);
    const windows = liveWindowNames(runs.runEnv, socket);
    const record = toRunRecord(
      id,
      dir,
      files,
      RUN_SESSION,
      (candidate) => candidate !== null && windows.has(windowKey(candidate.session, candidate.window)),
    );
    return record === null ? null : toRun(device.id, record);
  } catch {
    return null;
  }
}

export function requireRunnable(db: DatabaseSync, deviceId: string): Runnable {
  const device = readDevice(db, deviceId);
  if (device === null) throw new MethodError("not_found", `no device ${deviceId}`);
  if (device.revoked) throw new MethodError("forbidden", "the device is revoked");
  if (device.kind !== "primary" && device.kind !== "ssh") {
    throw new MethodError("invalid_params", "runs need a main device or ssh device");
  }
  return device;
}

function isListed(device: Device): device is Runnable {
  return !device.revoked && (device.kind === "primary" || device.kind === "ssh");
}

export function openLocalSource(dataDir: string, env: NodeJS.ProcessEnv): Opened {
  const place = { session: RUN_SESSION, root: join(dataDir, "runs") };
  return {
    place,
    source: createLocalSource(place, { tmux: createTmux(env), exec: createLocalExec(env) }),
  };
}

const sshSources = new WeakMap<NodeJS.ProcessEnv, Map<string, Opened>>();

export function openSource(device: Runnable, dataDir: string, env: NodeJS.ProcessEnv): Opened {
  if (device.kind !== "ssh") return openLocalSource(dataDir, env);
  const opened = sshSources.get(env) ?? new Map<string, Opened>();
  sshSources.set(env, opened);
  const key = `${dataDir}\n${device.sshAlias}`;
  const known = opened.get(key);
  if (known !== undefined) return known;
  const place = { session: RUN_SESSION, root: SSH_RUNS_ROOT, host: device.sshAlias };
  const socketDir = join(dataDir, "ssh");
  const created = {
    place,
    source: createSshSource(place, { socketDir }, createSshExec({ host: device.sshAlias, socketDir }, SSH_TIMEOUT_MS, env)),
  };
  opened.set(key, created);
  return created;
}

export async function findRecord(source: RunsSource, id: RunId): Promise<RunRecord | null> {
  try {
    return await source.find(id);
  } catch (error) {
    const message = error instanceof Error ? error.message : "could not read the run";
    throw new MethodError("unavailable", message);
  }
}

async function readRemembered(services: RunServices, ref: string): Promise<Run | null> {
  const parts = splitRef(ref);
  if (parts === null) return null;
  const device = readDevice(services.db, parts.deviceId);
  if (device === null || (device.kind !== "primary" && device.kind !== "ssh")) return null;
  const id = parseRunId(parts.runId);
  if (id === null) return null;
  const { source } = openSource(device, services.dataDir, services.runEnv);
  const record = await findRecord(source, id);
  return record === null ? null : toRun(device.id, record);
}

function launchError(reason: string): MethodError {
  if (reason.includes("does not exist")) return new MethodError("invalid_params", reason);
  return new MethodError("unavailable", reason);
}

function toRun(deviceId: string, record: RunRecord): Run {
  const { summary } = record;
  return {
    id: summary.id,
    device: deviceId,
    name: summary.name,
    state: summary.state,
    engine: summary.engine,
    startedAt: new Date(summary.startedAt).toISOString(),
    endedAt: summary.endedAt === null ? null : new Date(summary.endedAt).toISOString(),
    live: summary.live,
  };
}

function runRef(deviceId: string, runId: string): string {
  return `${deviceId}\t${runId}`;
}

function splitRef(ref: string): { readonly deviceId: string; readonly runId: string } | null {
  const tab = ref.indexOf("\t");
  if (tab <= 0) return null;
  if (ref.indexOf("\t", tab + 1) !== -1) return null;
  const runId = ref.slice(tab + 1);
  if (runId.length === 0) return null;
  return { deviceId: ref.slice(0, tab), runId };
}

function readLocalRunFiles(dir: string): RunFiles {
  const file = (name: string) => join(dir, name);
  const result = file("result.md");
  const tty = file("tty.log");
  return {
    startedAt: readHead(file("started_at")),
    endedAt: readHead(file("ended_at")),
    exitCode: readHead(file("exit_code")),
    tmuxTarget: readHead(file("tmux_target")),
    meta: readHead(file("meta.txt")),
    result: readHead(result),
    resultModifiedAt: modifiedAt(result),
    done: pathExists(file(".done")),
    stopped: pathExists(file(".stopped")),
    reported: pathExists(file(".reported")),
    hasRunScript: pathExists(file("run.sh")),
    ttyModifiedAt: modifiedAt(tty),
    lastLine: null,
  };
}

function readHead(path: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(HEAD_BYTES);
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function pathExists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function modifiedAt(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function liveWindowNames(env: NodeJS.ProcessEnv, socket: string | null = null): Set<string> {
  try {
    const args = ["-u", ...(socket === null ? [] : ["-L", socket]), "list-windows", "-a", "-F", "#{session_name}\t#{window_name}"];
    const stdout = execFileSync("tmux", args, {
      encoding: "utf8",
      timeout: TMUX_TIMEOUT_MS,
      env,
    });
    return new Set(stdout.split("\n").filter((line) => line !== ""));
  } catch {
    return new Set();
  }
}

function sshDiscovery(host: string, runs: RunsContext): Discovery | null {
  const socketDir = join(runs.dataDir, "ssh");
  const config = { root: SSH_RUNS_ROOT, defaultSession: RUN_SESSION };
  try {
    const stdout = execFileSync("ssh", [...sshOptions({ host, socketDir }), host, "sh -s"], {
      encoding: "utf8",
      input: discoveryScript(config),
      timeout: SSH_TIMEOUT_MS,
      env: runs.runEnv,
    });
    return parseDiscovery(stdout, config);
  } catch {
    return null;
  }
}

function remember(map: WeakMap<DatabaseSync, Map<string, string>>, db: DatabaseSync, key: string, ref: string): void {
  const keys = map.get(db) ?? new Map<string, string>();
  if (!map.has(db)) map.set(db, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, ref);
}
