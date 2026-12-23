import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDataDir } from "../daemon/paths.js";
import { allPermissionsGranted, parsePermissions } from "./mac-permissions.js";
import type { CommandResult, CommandRunner } from "./runner.js";

const CUA_DRIVER_IDENTIFIERS = ["com.chaeyn.classify.cua-driver", "com.chaeyn.maru.cua-driver"] as const;
const CUA_HOST_BUNDLE_ID = "com.chaeyn.maru.server";

const REQUIREMENT = [
  `(${CUA_DRIVER_IDENTIFIERS.map((id) => `identifier "${id}"`).join(" or ")})`,
  "anchor apple generic",
  "certificate 1[field.1.2.840.113635.100.6.2.6]",
  "certificate leaf[field.1.2.840.113635.100.6.1.13]",
].join(" and ");

const EMBEDDED_ENV = { CUA_DRIVER_EMBEDDED: "1", CUA_DRIVER_HOST_BUNDLE_ID: CUA_HOST_BUNDLE_ID } as const;
const EMBEDDED_ARGS = Object.entries(EMBEDDED_ENV).map(([key, value]) => `${key}=${value}`);
const EMBEDDED_SERVE_ARGS = ["serve", "--embedded", "--parent-liveness-stdio", "--no-permissions-gate", "--socket"] as const;
const CHECK_PERMISSIONS_INPUT = JSON.stringify({ prompt: false });
const AX_PROMPT = "ObjC.import('ApplicationServices'); $.AXIsProcessTrustedWithOptions($({AXTrustedCheckOptionPrompt: true}))";
const START_MS = 10_000;
const STOP_MS = 2_000;
const SHUTDOWN_IO_MS = 500;
const STEP_MS = 100;
const STOP_STEP_MS = 50;
const RETRY_MS = 5 * 60 * 1000;

export type CuaDriverSource = { readonly kind: "bundled"; readonly path: string } | { readonly kind: "installed" };

export interface CuaDriverRoute {
  readonly source: () => Promise<CuaDriverSource>;
  readonly socket: (path: string) => Promise<string>;
  readonly running?: () => boolean;
  readonly stop?: () => Promise<void> | void;
}

interface CuaSourceOptions {
  readonly now?: () => number;
  readonly retryMs?: number;
  readonly onBundledChanged?: () => void;
}

export interface DaemonChild {
  readonly stdin?: { end(): unknown } | null;
  kill(): void;
  once(event: "exit" | "error", listener: () => void): unknown;
}

interface EmbeddedDaemonOptions {
  readonly socketPath: string;
  readonly spawnDaemon?: (path: string, socket: string) => DaemonChild;
  readonly startMs?: number;
  readonly stopMs?: number;
}

const INSTALLED: CuaDriverSource = { kind: "installed" };

export function bundledCuaCandidates(home: string): readonly string[] {
  return ["/Applications", join(home, "Applications")].flatMap((dir) =>
    ["Classify.app", "Maru.app"].map((app) => join(dir, app, "Contents", "Resources", "cua-driver", "cua-driver")),
  );
}

export async function findBundledCua(candidates: readonly string[], run: CommandRunner): Promise<CuaDriverSource> {
  for (const candidate of candidates) {
    try {
      await stat(candidate);
    } catch {
      continue;
    }
    const verified = await run("codesign", ["--verify", "--strict", `--test-requirement==${REQUIREMENT}`, candidate]);
    if (verified.code === 0) return { kind: "bundled", path: candidate };
  }
  return INSTALLED;
}

async function fileIdentity(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    return `${String(info.ino)}:${String(info.size)}:${String(info.mtimeMs)}`;
  } catch {
    return null;
  }
}

export function trackedCuaSource(
  candidates: readonly string[],
  run: CommandRunner,
  options: CuaSourceOptions = {},
): () => Promise<CuaDriverSource> {
  const now = options.now ?? Date.now;
  const retryMs = options.retryMs ?? RETRY_MS;
  let last: { readonly key: string; readonly at: number; readonly source: CuaDriverSource } | null = null;
  let inflight: { readonly key: string; readonly promise: Promise<CuaDriverSource> } | null = null;

  return async () => {
    const identities = await Promise.all(candidates.map(fileIdentity));
    const key = identities.map((identity) => identity ?? "-").join("|");
    const unverifiable = identities.some((identity) => identity !== null);
    if (last?.key === key && (last.source.kind === "bundled" || !unverifiable || now() - last.at < retryMs)) return last.source;
    if (inflight?.key === key) return inflight.promise;
    const promise = findBundledCua(candidates, run)
      .then((source) => {
        const previous = last?.source;
        last = { key, at: now(), source };
        if (previous?.kind === "bundled") options.onBundledChanged?.();
        return source;
      })
      .finally(() => {
        if (inflight?.promise === promise) inflight = null;
      });
    inflight = { key, promise };
    return promise;
  };
}

export function cuaRunner(base: CommandRunner, route: CuaDriverRoute): CommandRunner {
  return async (command, args, stdin) => {
    if (command !== "cua-driver") return base(command, args, stdin);
    const source = await route.source();
    if (source.kind === "installed") return base(command, args, stdin);
    const [verb, ...rest] = args;
    if (verb === "permissions" && rest[0] === "grant") return grantAsHost(base, route);
    if (verb === "permissions" && rest[0] === "status") return statusAsEmbedded(base, route, source.path);
    if (verb !== "call") return base("/usr/bin/env", [...EMBEDDED_ARGS, source.path, ...args], stdin);
    return callEmbedded(base, route, source.path, rest, stdin);
  };
}

async function callEmbedded(
  base: CommandRunner,
  route: CuaDriverRoute,
  path: string,
  rest: readonly string[],
  stdin?: string,
): Promise<CommandResult> {
  let socket: string;
  try {
    socket = await route.socket(path);
  } catch (error) {
    return { code: 1, stdout: "", stderr: error instanceof Error ? error.message : String(error) };
  }
  return base("/usr/bin/env", [...EMBEDDED_ARGS, path, "call", "--socket", socket, ...rest], stdin);
}

async function statusAsEmbedded(base: CommandRunner, route: CuaDriverRoute, path: string): Promise<CommandResult> {
  const wasRunning = route.running?.() ?? false;
  let reply = await callEmbedded(base, route, path, ["check_permissions"], CHECK_PERMISSIONS_INPUT);
  let granted = reply.code === 0 && allPermissionsGranted(parsePermissions(reply.stdout));
  if (wasRunning && !granted && route.stop !== undefined) {
    await route.stop();
    reply = await callEmbedded(base, route, path, ["check_permissions"], CHECK_PERMISSIONS_INPUT);
    granted = reply.code === 0 && allPermissionsGranted(parsePermissions(reply.stdout));
  }
  if (!granted) await route.stop?.();
  return reply;
}

async function grantAsHost(base: CommandRunner, route: CuaDriverRoute): Promise<CommandResult> {
  const accessibility = await base("/usr/bin/osascript", ["-l", "JavaScript", "-e", AX_PROMPT]);
  const dir = await mkdtemp(join(tmpdir(), "classify-cua-grant-"));
  try {
    await base("/usr/sbin/screencapture", ["-x", join(dir, "probe.png")]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  await route.stop?.();
  if (accessibility.code !== 0) return { code: accessibility.code, stdout: "", stderr: accessibility.stderr };
  return { code: 0, stdout: JSON.stringify({ guide: "started" }), stderr: "" };
}

type EmbeddedDaemon = ((path: string) => Promise<string>) & {
  readonly running: () => boolean;
  readonly stop: () => Promise<void>;
};

export function embeddedDaemon(options: EmbeddedDaemonOptions): EmbeddedDaemon {
  const spawnDaemon = options.spawnDaemon ?? spawnEmbedded;
  const startMs = options.startMs ?? START_MS;
  const stopMs = options.stopMs ?? STOP_MS;
  let running: { readonly path: string; readonly stamp: string | null; readonly child: DaemonChild } | null = null;
  let starting: Promise<string> | null = null;
  let stopping: Promise<void> | null = null;

  const terminate = async (child: DaemonChild | null): Promise<void> => {
    child?.stdin?.end();
    child?.kill();
    if (await accepts(options.socketPath)) {
      await shutdownSocket(options.socketPath);
      await waitUntilClosed(options.socketPath, stopMs);
    }
    await rm(options.socketPath, { force: true });
  };

  const start = async (path: string): Promise<string> => {
    if (stopping !== null) await stopping;
    const stamp = await fileIdentity(path);
    if (running !== null && running.path === path && running.stamp === stamp && (await accepts(options.socketPath))) {
      return options.socketPath;
    }
    const previous = running;
    running = null;
    if (previous !== null || (await accepts(options.socketPath))) {
      await terminate(previous?.child ?? null);
    } else {
      await rm(options.socketPath, { force: true });
    }
    const child = spawnDaemon(path, options.socketPath);
    const life = { exited: false };
    const gone = (): void => {
      life.exited = true;
      if (running?.child === child) running = null;
    };
    child.once("exit", gone);
    child.once("error", gone);
    running = { path, stamp, child };
    for (let waited = 0; waited < startMs && !life.exited; waited += STEP_MS) {
      if (await accepts(options.socketPath)) return options.socketPath;
      await new Promise((resolve) => setTimeout(resolve, STEP_MS));
    }
    child.stdin?.end();
    child.kill();
    running = null;
    throw new Error("The cua-driver bundled with Classify did not start.");
  };

  const socket = (path: string): Promise<string> => {
    starting ??= start(path).finally(() => {
      starting = null;
    });
    return starting;
  };
  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      if (starting !== null) await starting.catch(() => undefined);
      const current = running;
      running = null;
      await terminate(current?.child ?? null);
    })().finally(() => {
      stopping = null;
    });
    return stopping;
  };
  const isRunning = (): boolean => running !== null;
  return Object.assign(socket, { running: isRunning, stop });
}

function accepts(socket: string): Promise<boolean> {
  return new Promise((resolve) => {
    const client = connect(socket);
    client.once("connect", () => {
      client.destroy();
      resolve(true);
    });
    client.once("error", () => {
      resolve(false);
    });
  });
}

function shutdownSocket(socket: string): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      client.destroy();
      resolve();
    };
    const client = connect(socket);
    const timer = setTimeout(finish, SHUTDOWN_IO_MS);
    client.once("connect", () => {
      client.write('{"method":"shutdown"}\n');
    });
    client.once("data", finish);
    client.once("close", finish);
    client.once("error", finish);
  });
}

async function waitUntilClosed(socket: string, maxMs: number): Promise<void> {
  for (let waited = 0; waited < maxMs; waited += STOP_STEP_MS) {
    if (!(await accepts(socket))) return;
    await new Promise((resolve) => setTimeout(resolve, STOP_STEP_MS));
  }
}

function spawnEmbedded(path: string, socket: string): DaemonChild {
  const child = spawn(path, [...EMBEDDED_SERVE_ARGS, socket], {
    env: { ...process.env, ...EMBEDDED_ENV },
    stdio: ["pipe", "ignore", "ignore"],
  });
  (child.stdin as { unref?: () => void } | null)?.unref?.();
  child.unref();
  return child;
}

const codesignRunner: CommandRunner = (command, args) =>
  new Promise((resolve) => {
    execFile(command, [...args], { timeout: 30_000, encoding: "utf8" }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : 1, stdout, stderr });
    });
  });

const daemon = embeddedDaemon({ socketPath: join(resolveDataDir(process.env), "cua-driver.sock") });
const tracked = trackedCuaSource(bundledCuaCandidates(homedir()), codesignRunner, {
  onBundledChanged: () => {
    void daemon.stop();
  },
});

export const cuaDriverRoute: CuaDriverRoute = {
  source: () => (process.platform === "darwin" ? tracked() : Promise.resolve(INSTALLED)),
  socket: daemon,
  running: daemon.running,
  stop: daemon.stop,
};
