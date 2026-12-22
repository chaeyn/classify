import { existsSync } from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { DaemonError } from "./errors.js";

export const DEFAULT_PORT = 8787;

export const DEFAULT_HOST = "127.0.0.1";

export const CONFIG_FILENAME = "config.json";
export const DATABASE_FILENAME = "maru.db";
export const SOCKET_FILENAME = "server.sock";
export const SERVER_KEY_FILENAME = "server.key";
export const SERVER_NOISE_KEY_FILENAME = "server-noise.key";
export const LOG_DIRNAME = "logs";
export const SCRATCH_DIRNAME = "tmp";
const LOG_FILENAME = "daemon.log";

export const SOCKET_MODE = 0o600;
export const FILE_MODE = 0o600;
export const DIRECTORY_MODE = 0o700;

const MAX_SOCKET_PATH_BYTES = 104;

export interface DataPaths {
  readonly root: string;
  readonly configPath: string;
  readonly databasePath: string;
  readonly socketPath: string;
  readonly logDir: string;
  readonly logFile: string;
}

export function resolveDataDir(env: NodeJS.ProcessEnv, home: string = homedir()): string {
  const override = env.CLASSIFY_HOME?.trim() || env.MARU_HOME?.trim();
  if (override !== undefined && override.length > 0) return resolve(override);
  const classify = join(home, ".classify");
  if (existsSync(classify)) return classify;
  return join(home, ".maru");
}

export function scratchRoot(dataDir: string): string {
  return join(resolve(dataDir), SCRATCH_DIRNAME);
}

export function scratchPath(dataDir: string, ...parts: string[]): string {
  return join(scratchRoot(dataDir), ...parts);
}

export function scratchName(value: string): string {
  const cleaned = value.replaceAll(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_");
  return cleaned.length > 0 ? cleaned : "scratch";
}

export async function ensureScratchDir(dataDir: string, ...parts: string[]): Promise<string> {
  const dir = scratchPath(dataDir, ...parts);
  await mkdir(dir, { recursive: true, mode: DIRECTORY_MODE });
  await chmod(dir, DIRECTORY_MODE);
  return dir;
}

export function dataPaths(dataDir: string): DataPaths {
  const root = resolve(dataDir);
  return {
    root,
    configPath: join(root, CONFIG_FILENAME),
    databasePath: join(root, DATABASE_FILENAME),
    socketPath: join(root, SOCKET_FILENAME),
    logDir: join(root, LOG_DIRNAME),
    logFile: join(root, LOG_DIRNAME, LOG_FILENAME),
  };
}

export function assertDataDirAllowed(dataDir: string, home: string = homedir()): void {
  const resolved = resolve(dataDir);
  const openclaw = resolve(home, ".openclaw");
  if (resolved === openclaw || resolved.startsWith(`${openclaw}${sep}`)) {
    throw new DaemonError("refused", "refusing to use the OpenClaw directory as the data directory");
  }
}

export function assertSocketPathLength(socketPath: string): void {
  if (!isAbsolute(socketPath)) {
    throw new DaemonError("refused", "the socket path must be absolute");
  }
  if (Buffer.byteLength(socketPath) > MAX_SOCKET_PATH_BYTES) {
    throw new DaemonError("refused", "the socket path is too long for a Unix socket");
  }
}

export function assertLoopbackHost(host: string): void {
  if (host === "127.0.0.1" || host === "::1") return;
  throw new DaemonError(
    "refused",
    `refusing to bind ${host}: the server listens on loopback only (127.0.0.1 or ::1)`,
  );
}

export function permissionBits(mode: number): number {
  return mode & 0o777;
}
