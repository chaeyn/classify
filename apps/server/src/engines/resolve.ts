import { execFile } from "node:child_process";
import { constants, realpathSync } from "node:fs";
import { access, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, sep } from "node:path";

export interface EngineBinary {
  readonly label: string;
  readonly bin: string;
  readonly installDirs?: readonly string[];
}

type EngineLocation =
  | { readonly found: true; readonly path: string; readonly checked: readonly string[] }
  | { readonly found: false; readonly checked: readonly string[] };

const COMMON_DIRS = ["~/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", "~/.npm-global/bin"] as const;
const NPM_PREFIX_TIMEOUT_MS = 2_000;
const FULL_LIST_HINT = " … (full list: classify doctor)";

const npmPrefixes = new Map<string, Promise<string | undefined>>();
const npmLookups = new Set<Promise<string | undefined>>();

export const ENGINE_GUARD_ENV = "CLASSIFY_ENGINE_GUARD";

let tempRoots: readonly string[] | undefined;

export function engineGuardActive(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env[ENGINE_GUARD_ENV] !== "1") return false;
  return env["VITEST"] === "true" || env["NODE_ENV"] === "test";
}

function hiddenFromTests(path: string): boolean {
  if (!engineGuardActive()) return false;
  tempRoots ??= temporaryRoots();
  return !tempRoots.some((root) => path === root || path.startsWith(`${root}${sep}`));
}

function temporaryRoots(): readonly string[] {
  const roots = new Set<string>(["/tmp", "/private/tmp", tmpdir()]);
  try {
    roots.add(realpathSync(tmpdir()));
  } catch {
    return [...roots];
  }
  return [...roots];
}

export async function resolveEngine(engine: EngineBinary, env: NodeJS.ProcessEnv): Promise<EngineLocation> {
  if (engine.bin.includes("/")) return locateExact(engine.bin);
  const dirs = await searchDirs(engine, env);
  const checked: string[] = [];
  for (const dir of dirs) {
    const candidate = join(dir, engine.bin);
    if (checked.includes(candidate)) continue;
    checked.push(candidate);
    if (hiddenFromTests(candidate)) continue;
    if (await isExecutableFile(candidate)) return { found: true, path: candidate, checked };
  }
  return { found: false, checked };
}

export function notInstalledText(engine: Pick<EngineBinary, "label">, checked: readonly string[], max = Number.POSITIVE_INFINITY): string {
  const full = `${engine.label} is not installed on this device. Checked: ${checked.join(", ")}`;
  if (full.length <= max) return full;
  return `${full.slice(0, Math.max(0, max - FULL_LIST_HINT.length))}${FULL_LIST_HINT}`;
}

export function notInstalledDetail(engine: Pick<EngineBinary, "label">, checked: readonly string[], home: string | undefined): string {
  const shown = checked.map((path) => (home !== undefined && home.length > 1 && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path));
  return `${engine.label} isn't installed on this device.\nChecked: ${shown.join(", ")}`;
}

export function withBinDir(env: NodeJS.ProcessEnv, path: string): NodeJS.ProcessEnv {
  if (!isAbsolute(path)) return env;
  const dir = dirname(path);
  const current = env["PATH"] ?? "";
  const parts = current.split(delimiter).filter((part) => part.length > 0);
  if (parts.includes(dir)) return env;
  return { ...env, PATH: [dir, ...parts].join(delimiter) };
}

export function clearNpmPrefixCache(): void {
  npmPrefixes.clear();
}

export async function settleEngineLookups(): Promise<void> {
  await Promise.allSettled([...npmLookups]);
}

async function locateExact(path: string): Promise<EngineLocation> {
  if (await isExecutableFile(path)) return { found: true, path, checked: [path] };
  return { found: false, checked: [path] };
}

async function searchDirs(engine: EngineBinary, env: NodeJS.ProcessEnv): Promise<readonly string[]> {
  const home = env["HOME"];
  const pathDirs = (env["PATH"] ?? "").split(delimiter).filter((dir) => isAbsolute(dir));
  const prefix = await npmPrefix(env);
  const expanded = (dir: string): string | null => expandHome(dir, home);
  return [
    ...pathDirs,
    ...COMMON_DIRS.map(expanded),
    prefix === undefined ? null : join(prefix, "bin"),
    ...(engine.installDirs ?? []).map(expanded),
  ].filter((dir): dir is string => dir !== null);
}

function expandHome(dir: string, home: string | undefined): string | null {
  if (!dir.startsWith("~/")) return isAbsolute(dir) ? dir : null;
  if (home === undefined || !isAbsolute(home)) return null;
  return join(home, dir.slice(2));
}

function npmPrefix(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const given = env["npm_config_prefix"] ?? env["NPM_CONFIG_PREFIX"];
  if (given !== undefined && isAbsolute(given)) return Promise.resolve(given);
  const key = `${env["PATH"] ?? ""}\0${env["HOME"] ?? ""}`;
  const cached = npmPrefixes.get(key);
  if (cached !== undefined) return cached;
  const next = askNpmPrefix(env);
  npmPrefixes.set(key, next);
  npmLookups.add(next);
  void next.finally(() => npmLookups.delete(next));
  return next;
}

function askNpmPrefix(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      execFile("npm", ["config", "get", "prefix"], { env, timeout: NPM_PREFIX_TIMEOUT_MS, killSignal: "SIGKILL" }, (error, stdout) => {
        const prefix = stdout.trim();
        resolve(error === null && isAbsolute(prefix) ? prefix : undefined);
      });
    } catch {
      resolve(undefined);
    }
  });
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
