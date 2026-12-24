import { open, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { shellQuote } from "@chaeyn/classify-runner";
import type { DeviceParams } from "@chaeyn/classify-protocol";
import type { ExecHost } from "../exec/host.js";
import { MethodError } from "../protocol/errors.js";
import { insideHome, type TransferWorld } from "./transfer.js";

const SECRET_FILE_MODE = 0o600;
const SSH_WRITE_TIMEOUT_MS = 30_000;
const NO_FOLDER = "classify-secret: no such folder";
const OUTSIDE_HOME = "classify-secret: outside the home folder";
const NOT_A_FILE = "classify-secret: not a file";

export function secretFilePathProblem(path: string): string | null {
  if (!path.startsWith("~/") && !path.startsWith("/")) return "a device file path starts with ~/ or /";
  if (path.endsWith("/")) return "a device file path names a file, not a folder";
  if (path.split("/").includes("..")) return "a device file path has no .. part";
  return null;
}

export async function writeSecretFile(
  params: DeviceParams<"device.secret">,
  world: TransferWorld,
): Promise<Record<string, never>> {
  const problem = secretFilePathProblem(params.path);
  if (problem !== null) throw new MethodError("invalid_params", problem);
  const target = insideHome(world, params.path);
  const folder = await stat(dirname(target)).catch(() => null);
  if (folder === null || !folder.isDirectory()) throw new MethodError("not_found", `no folder for ${params.path} on this device`);
  const existing = await stat(target).catch(() => null);
  if (existing !== null && !existing.isFile()) throw new MethodError("invalid_params", `${params.path} is not a file`);
  const temp = join(dirname(target), `.${basename(target)}.${randomUUID()}.part`);
  try {
    const handle = await open(temp, "wx", SECRET_FILE_MODE);
    try {
      await handle.chmod(SECRET_FILE_MODE);
      await handle.writeFile(params.value, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    if (error instanceof MethodError) throw error;
    throw new MethodError("forbidden", `${params.path} cannot be written on this device`);
  }
  return {};
}

export function sshSecretScript(path: string): string {
  const rest = path.startsWith("~/") ? path.slice(2) : path;
  const target = path.startsWith("~/") ? `"$HOME"/${shellQuote(rest)}` : shellQuote(rest);
  return [
    "umask 077",
    `target=${target}`,
    `dir=$(dirname "$target")`,
    `[ -d "$dir" ] || { printf '%s\\n' ${shellQuote(NO_FOLDER)} >&2; exit 1; }`,
    `real=$(cd -P "$dir" && pwd) || exit 1`,
    `home=$(cd -P "$HOME" && pwd) || exit 1`,
    `case "$real/" in "$home"/*) ;; *) printf '%s\\n' ${shellQuote(OUTSIDE_HOME)} >&2; exit 1 ;; esac`,
    `file="$real/$(basename "$target")"`,
    `if [ -e "$file" ] && [ ! -f "$file" ]; then printf '%s\\n' ${shellQuote(NOT_A_FILE)} >&2; exit 1; fi`,
    `tmp=$(mktemp "$real/.classify-secret.XXXXXX") || exit 1`,
    `trap 'rm -f "$tmp"' EXIT`,
    `cat > "$tmp" || exit 1`,
    `chmod 600 "$tmp" || exit 1`,
    `mv -f "$tmp" "$file" || exit 1`,
    `trap - EXIT`,
  ].join("\n");
}

export async function writeSecretFileOverSsh(
  host: ExecHost,
  params: DeviceParams<"device.secret">,
): Promise<Record<string, never>> {
  const problem = secretFilePathProblem(params.path);
  if (problem !== null) throw new MethodError("invalid_params", problem);
  const ran = await host.run(sshSecretScript(params.path), SSH_WRITE_TIMEOUT_MS, undefined, params.value);
  if (ran.timedOut) throw new MethodError("unavailable", "the device did not answer in time");
  if (ran.code === 0) return {};
  if (ran.stderr.includes(NO_FOLDER)) throw new MethodError("not_found", `no folder for ${params.path} on this device`);
  if (ran.stderr.includes(OUTSIDE_HOME)) throw new MethodError("forbidden", `${params.path} is outside the home folder on this device`);
  if (ran.stderr.includes(NOT_A_FILE)) throw new MethodError("invalid_params", `${params.path} is not a file`);
  throw new MethodError("forbidden", `${params.path} cannot be written on this device`);
}
