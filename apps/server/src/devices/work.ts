import { spawn, type ChildProcess } from "node:child_process";
import { glob, open, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, resolve } from "node:path";
import {
  DEVICE_READ_MAX_BYTES,
  DEVICE_TEXT_MAX,
  type DeviceParams,
  type DeviceResult,
} from "@chaeyn/classify-protocol";
import { MethodError } from "../protocol/errors.js";
import { redactDeviceText } from "./redact.js";

const EXEC_DEFAULT_SECONDS = 60;
const STDIN_MAX_BYTES = 8 * 1024 * 1024;
const FIND_DEFAULT_LIMIT = 100;
const FIND_BUDGET_MS = 10_000;

const KEEP_BYTES = DEVICE_TEXT_MAX * 4;
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set(["node_modules", ".git"]);

export interface WorkWorld {
  readonly env: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly findBudgetMs?: number;
}

interface Ran {
  readonly code: number | null;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
  readonly cut: boolean;
}

interface RunInput {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly stdin: Buffer | null;
  readonly keepBytes: number;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
}

interface LocalExec {
  readonly command: readonly string[];
  readonly cwd?: string | null;
  readonly timeoutSeconds?: number;
  readonly stdinFrom?: string;
}

interface LocalExecResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
}

export async function execOnDevice(params: LocalExec, world: WorkWorld, signal?: AbortSignal): Promise<LocalExecResult> {
  const cwd = await folderOf(world, params.cwd ?? undefined);
  const seconds = params.timeoutSeconds ?? EXEC_DEFAULT_SECONDS;
  const deadline = Date.now() + seconds * 1000;
  const piped = params.stdinFrom === undefined ? null : await pipedInput(world, cwd, params.stdinFrom, deadline, seconds, signal);
  const [file = "", ...args] = params.command;
  const ran = await runProcess({
    file,
    args,
    cwd,
    env: world.env,
    stdin: piped,
    keepBytes: KEEP_BYTES,
    timeoutMs: Math.max(1, deadline - Date.now()),
    signal,
  }).catch((error: unknown) => {
    throw runFailure(error, file, seconds);
  });
  const literals = piped === null ? [] : [piped.toString("utf8")];
  const stdout = clip(redactDeviceText(ran.stdout.toString("utf8"), literals));
  const stderr = clip(redactDeviceText(ran.stderr.toString("utf8"), literals));
  return { exitCode: ran.code, stdout: stdout.text, stderr: stderr.text, truncated: ran.cut || stdout.cut || stderr.cut };
}

export async function findOnDevice(params: DeviceParams<"device.find">, world: WorkWorld): Promise<DeviceResult<"device.find">> {
  const home = homeOf(world);
  const limit = params.limit ?? FIND_DEFAULT_LIMIT;
  const deadline = Date.now() + (world.findBudgetMs ?? FIND_BUDGET_MS);
  let late = false;
  const exclude = (name: string): boolean => {
    if (Date.now() > deadline) late = true;
    return late || SKIPPED_FOLDERS.has(basename(name));
  };
  const paths: string[] = [];
  let more = false;
  try {
    for await (const entry of glob(expand(home, params.glob), { cwd: home, exclude })) {
      if (paths.length >= limit) {
        more = true;
        break;
      }
      paths.push(resolve(home, entry));
    }
  } catch {
    throw new MethodError("invalid_params", "that glob could not be read on this device");
  }
  return { paths: paths.filter((path) => path.length <= 4096).sort(), truncated: more || late };
}

export async function readOnDevice(params: DeviceParams<"device.read">, world: WorkWorld): Promise<DeviceResult<"device.read">> {
  const path = expand(homeOf(world), params.path);
  const size = await fileSize(path, params.path);
  const wanted = Math.min(size, params.maxBytes ?? DEVICE_READ_MAX_BYTES);
  const bytes = await firstBytes(path, wanted, params.path);
  if (bytes.includes(0)) {
    throw new MethodError("invalid_params", `${params.path} is not a text file; pipe it into a command with --stdin-from instead`);
  }
  const text = clip(redactDeviceText(bytes.toString("utf8")));
  return { text: text.text, bytes: size, truncated: text.cut || size > bytes.length };
}

async function pipedInput(
  world: WorkWorld,
  cwd: string,
  source: string,
  deadline: number,
  seconds: number,
  signal: AbortSignal | undefined,
): Promise<Buffer> {
  const file = expand(homeOf(world), source);
  const size = await stat(file).then(
    (found) => (found.isFile() ? found.size : null),
    () => null,
  );
  if (size !== null) {
    if (size > STDIN_MAX_BYTES) throw new MethodError("invalid_params", "the --stdin-from file is larger than 8 MiB");
    return firstBytes(file, size, source);
  }
  const ran = await runProcess({
    file: "sh",
    args: ["-c", source],
    cwd,
    env: world.env,
    stdin: null,
    keepBytes: STDIN_MAX_BYTES,
    timeoutMs: Math.max(1, deadline - Date.now()),
    signal,
  }).catch((error: unknown) => {
    throw runFailure(error, "sh", seconds);
  });
  if (ran.cut) throw new MethodError("invalid_params", "the --stdin-from command printed more than 8 MiB");
  if (ran.code !== 0) {
    const said = redactDeviceText(ran.stderr.toString("utf8"), [ran.stdout.toString("utf8")]).trim().slice(-500);
    const exit = ran.code === null ? "a signal" : `exit code ${String(ran.code)}`;
    throw new MethodError("unavailable", `the --stdin-from command ended with ${exit}, so the command did not run${said === "" ? "" : `: ${said}`}`);
  }
  return ran.stdout;
}

class TimedOut extends Error {}
class Stopped extends Error {}

function runProcess(input: RunInput): Promise<Ran> {
  return new Promise((settle, reject) => {
    if (input.signal?.aborted === true) {
      reject(new Stopped());
      return;
    }
    const child = spawn(input.file, [...input.args], {
      cwd: input.cwd,
      env: input.env,
      shell: false,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out = keeper(input.keepBytes);
    const err = keeper(input.keepBytes);
    let failure: Error | null = null;
    const stop = (reason: Error): void => {
      failure ??= reason;
      killGroup(child);
    };
    const timer = setTimeout(() => {
      stop(new TimedOut());
    }, input.timeoutMs);
    const onAbort = (): void => {
      stop(new Stopped());
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });
    const done = (): void => {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
    };
    child.stdout.on("data", out.take);
    child.stderr.on("data", err.take);
    child.stdin.on("error", () => undefined);
    child.on("error", (error) => {
      done();
      reject(error);
    });
    child.on("close", (code) => {
      done();
      if (failure !== null) reject(failure);
      else settle({ code, stdout: out.bytes(), stderr: err.bytes(), cut: out.cut() || err.cut() });
    });
    child.stdin.end(input.stdin ?? "");
  });
}

function keeper(max: number): { take: (chunk: Buffer) => void; bytes: () => Buffer; cut: () => boolean } {
  const chunks: Buffer[] = [];
  let kept = 0;
  let cut = false;
  return {
    take: (chunk) => {
      const room = max - kept;
      if (chunk.length > room) cut = true;
      if (room <= 0) return;
      const piece = chunk.length > room ? chunk.subarray(0, room) : chunk;
      chunks.push(piece);
      kept += piece.length;
    },
    bytes: () => Buffer.concat(chunks),
    cut: () => cut,
  };
}

function killGroup(child: ChildProcess): void {
  try {
    if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

function runFailure(error: unknown, file: string, seconds: number): MethodError {
  if (error instanceof MethodError) return error;
  if (error instanceof TimedOut) {
    return new MethodError("unavailable", `the command did not finish in ${String(seconds)} seconds and was stopped; pass a longer --timeout`);
  }
  if (error instanceof Stopped) return new MethodError("unavailable", "the command was stopped");
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ENOENT") return new MethodError("not_found", `the command ${file} was not found on this device`);
  if (code === "EACCES") return new MethodError("forbidden", `the command ${file} cannot be run on this device`);
  return new MethodError("unavailable", `the command ${file} did not start`);
}

async function folderOf(world: WorkWorld, cwd: string | undefined): Promise<string> {
  const home = homeOf(world);
  if (cwd === undefined) return home;
  const folder = expand(home, cwd);
  const found = await stat(folder).catch(() => null);
  if (found === null || !found.isDirectory()) throw new MethodError("not_found", `no folder ${cwd} on this device`);
  return folder;
}

async function fileSize(path: string, shown: string): Promise<number> {
  const found = await stat(path).catch(() => null);
  if (found === null) throw new MethodError("not_found", `no file ${shown} on this device`);
  if (!found.isFile()) throw new MethodError("invalid_params", `${shown} is not a file`);
  return found.size;
}

async function firstBytes(path: string, count: number, shown: string): Promise<Buffer> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, "r");
  } catch {
    throw new MethodError("forbidden", `${shown} cannot be read on this device`);
  }
  try {
    const buffer = Buffer.alloc(count);
    const { bytesRead } = await handle.read(buffer, 0, count, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function clip(text: string): { readonly text: string; readonly cut: boolean } {
  if (text.length <= DEVICE_TEXT_MAX) return { text, cut: false };
  return { text: text.slice(0, DEVICE_TEXT_MAX), cut: true };
}

function homeOf(world: WorkWorld): string {
  const home = world.home ?? world.env["HOME"];
  return home !== undefined && home !== "" ? home : homedir();
}

function expand(home: string, path: string): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return resolve(home, path.slice(2));
  return isAbsolute(path) ? path : resolve(home, path);
}
