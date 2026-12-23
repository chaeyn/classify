import { randomUUID } from "node:crypto";
import { open, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Writable } from "node:stream";
import {
  DEVICE_CHUNK_BYTES,
  DEVICE_COPY_MAX_BYTES,
  DEVICE_FIND_MAX,
  DEVICE_READ_MAX_BYTES,
  DEVICE_WAIT_MAX_SECONDS,
} from "@chaeyn/classify-protocol";
import { DaemonError, UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";
import { deviceIdFor } from "./device-ref.js";

export type DeviceWorkArgs =
  | { readonly action: "find"; readonly device: string; readonly glob: string; readonly limit?: number; readonly waitSeconds?: number }
  | { readonly action: "read"; readonly device: string; readonly path: string; readonly maxBytes?: number; readonly waitSeconds?: number }
  | { readonly action: "pull"; readonly device: string; readonly path: string; readonly out?: string; readonly waitSeconds?: number }
  | { readonly action: "push"; readonly device: string; readonly local: string; readonly path: string; readonly waitSeconds?: number };

export interface DeviceWorkIo {
  readonly cwd?: string;
  readonly signal?: AbortSignal;
  readonly output?: Writable & { readonly isTTY?: boolean };
}

const FIND_USAGE = "usage: classify device find <device> <glob> [--limit <count>] [--wait <seconds>]";
const READ_USAGE = "usage: classify device read <device> <path> [--max-bytes <count>] [--wait <seconds>]";
const PULL_USAGE = "usage: classify device pull <device> <path> [--out <local path>] [--wait <seconds>]";
const PUSH_USAGE = "usage: classify device push <device> <local path> <path> [--wait <seconds>]";

export const DEVICE_WORK_USAGE = `  device find <device> <glob> [--limit <count>] [--wait <seconds>]
                                       list files on a device (~ is its home folder, ** is any depth)
  device read <device> <path> [--max-bytes <count>] [--wait <seconds>]
                                       print a text file from a device, with secrets redacted
  device pull <device> <path> [--out <local path>] [--wait <seconds>]
                                       copy a file of up to 1 GiB from a device, to --out or to stdout
  device push <device> <local path> <path> [--wait <seconds>]
                                       copy a local file of up to 1 GiB to a device
`;

const WAIT_MARGIN_MS = 30_000;
const FIND_WAIT_MS = 45_000;

export function isDeviceWorkAction(action: string | undefined): action is DeviceWorkArgs["action"] {
  return action === "find" || action === "read" || action === "pull" || action === "push";
}

export function parseDeviceWorkArgs(action: DeviceWorkArgs["action"], rest: readonly string[]): DeviceWorkArgs {
  if (action === "find") {
    const { positionals, flags } = split(rest, ["--limit", "--wait"], FIND_USAGE);
    const [device, glob, ...extra] = positionals;
    if (device === undefined || glob === undefined || extra.length > 0) throw new UsageError(FIND_USAGE);
    const limit = count(flags.get("--limit"), DEVICE_FIND_MAX, FIND_USAGE);
    return { action, device, glob, ...(limit === undefined ? {} : { limit }), ...waitOf(flags, FIND_USAGE) };
  }
  if (action === "pull") {
    const { positionals, flags } = split(rest, ["--out", "--wait"], PULL_USAGE);
    const [device, path, ...extra] = positionals;
    if (device === undefined || path === undefined || extra.length > 0) throw new UsageError(PULL_USAGE);
    const out = flags.get("--out");
    return { action, device, path, ...(out === undefined ? {} : { out }), ...waitOf(flags, PULL_USAGE) };
  }
  if (action === "push") {
    const { positionals, flags } = split(rest, ["--wait"], PUSH_USAGE);
    const [device, local, path, ...extra] = positionals;
    if (device === undefined || local === undefined || path === undefined || extra.length > 0) throw new UsageError(PUSH_USAGE);
    return { action, device, local, path, ...waitOf(flags, PUSH_USAGE) };
  }
  const { positionals, flags } = split(rest, ["--max-bytes", "--wait"], READ_USAGE);
  const [device, path, ...extra] = positionals;
  if (device === undefined || path === undefined || extra.length > 0) throw new UsageError(READ_USAGE);
  const maxBytes = count(flags.get("--max-bytes"), DEVICE_READ_MAX_BYTES, READ_USAGE);
  return { action, device, path, ...(maxBytes === undefined ? {} : { maxBytes }), ...waitOf(flags, READ_USAGE) };
}

function waitOf(flags: Map<string, string>, usage: string): { readonly waitSeconds?: number } {
  const waitSeconds = count(flags.get("--wait"), DEVICE_WAIT_MAX_SECONDS, usage);
  return waitSeconds === undefined ? {} : { waitSeconds };
}

function split(
  tokens: readonly string[],
  names: readonly string[],
  usage: string,
): { readonly positionals: string[]; readonly flags: Map<string, string> } {
  const positionals: string[] = [];
  const flags = new Map<string, string>();
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const value = tokens[index + 1];
    if (!names.includes(token) || value === undefined || value.length === 0 || flags.has(token)) throw new UsageError(usage);
    flags.set(token, value);
    index += 1;
  }
  return { positionals, flags };
}

function count(value: string | undefined, max: number, usage: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) throw new UsageError(`${usage}\nthe number must be 1 to ${String(max)}`);
  return parsed;
}

export async function runDeviceWork(
  args: DeviceWorkArgs,
  socketPath: string,
  env?: NodeJS.ProcessEnv,
  io: DeviceWorkIo = {},
): Promise<string> {
  const device = await deviceIdFor(socketPath, env, args.device);
  const waited = args.waitSeconds === undefined ? {} : { waitSeconds: args.waitSeconds };
  const waitMs = (args.waitSeconds ?? 0) * 1000;
  if (args.action === "pull") return pull(args, { socketPath, env, device, waited, waitMs, io });
  if (args.action === "push") return push(args, { socketPath, env, device, waited, waitMs, io });
  if (args.action === "find") {
    const found = await callMethod(
      socketPath,
      "device.find",
      { device, glob: args.glob, ...(args.limit === undefined ? {} : { limit: args.limit }), ...waited },
      FIND_WAIT_MS + waitMs,
      env,
    );
    if (found.paths.length === 0) return found.truncated ? "no files found before the search stopped\n" : "no files\n";
    return `${found.paths.join("\n")}\n${found.truncated ? "(more files match; narrow the glob)\n" : ""}`;
  }
  const read = await callMethod(
    socketPath,
    "device.read",
    { device, path: args.path, ...(args.maxBytes === undefined ? {} : { maxBytes: args.maxBytes }), ...waited },
    WAIT_MARGIN_MS + waitMs,
    env,
  );
  const body = read.text.endsWith("\n") || read.text.length === 0 ? read.text : `${read.text}\n`;
  return read.truncated ? `${body}(the file has ${String(read.bytes)} bytes; this is its start)\n` : body;
}

interface Copy {
  readonly socketPath: string;
  readonly env: NodeJS.ProcessEnv | undefined;
  readonly device: string;
  readonly waited: { readonly waitSeconds?: number };
  readonly waitMs: number;
  readonly io: DeviceWorkIo;
}

async function pull(args: Extract<DeviceWorkArgs, { action: "pull" }>, copy: Copy): Promise<string> {
  if (args.out === undefined) {
    const output = copy.io.output ?? process.stdout;
    if (output.isTTY === true) throw new UsageError(`${PULL_USAGE}\npass --out <local path>, or pipe the output into a file`);
    await pullInto(args.path, copy, (bytes) => written(output, bytes));
    return "";
  }
  const target = resolve(copy.io.cwd ?? process.cwd(), args.out);
  const temp = join(dirname(target), `.${basename(target)}.${randomUUID()}.part`);
  const handle = await open(temp, "wx");
  let bytes: number;
  try {
    bytes = await pullInto(args.path, copy, async (chunk) => {
      await handle.write(chunk);
    });
    await handle.sync();
    await handle.close();
    await rename(temp, target);
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(temp, { force: true });
    throw error;
  }
  return `pulled ${String(bytes)} bytes to ${args.out}\n`;
}

async function pullInto(path: string, copy: Copy, write: (chunk: Buffer) => Promise<void>): Promise<number> {
  let offset = 0;
  let size: number | null = null;
  while (size === null || offset < size) {
    stopIfAsked(copy.io.signal);
    const chunk = await callMethod(
      copy.socketPath,
      "device.pull",
      { device: copy.device, path, offset, ...copy.waited },
      WAIT_MARGIN_MS + copy.waitMs,
      copy.env,
    );
    const data = Buffer.from(chunk.data, "base64");
    if ((size !== null && chunk.size !== size) || (data.length === 0 && offset < chunk.size)) {
      throw new DaemonError("conflict", `${path} changed during the copy; run it again`);
    }
    size = chunk.size;
    await write(data);
    offset += data.length;
  }
  return offset;
}

async function push(args: Extract<DeviceWorkArgs, { action: "push" }>, copy: Copy): Promise<string> {
  const local = resolve(copy.io.cwd ?? process.cwd(), args.local);
  const found = await stat(local).catch(() => null);
  if (found === null || !found.isFile()) throw new UsageError(`${PUSH_USAGE}\nno local file ${args.local}`);
  if (found.size > DEVICE_COPY_MAX_BYTES) throw new UsageError(`${PUSH_USAGE}\na copy is at most 1 GiB`);
  const transfer = randomUUID();
  const handle = await open(local, "r");
  const send = (offset: number, data: Buffer, end: "more" | "last" | "abort") =>
    callMethod(
      copy.socketPath,
      "device.push",
      { device: copy.device, transfer, path: args.path, offset, data: data.toString("base64"), end, ...copy.waited },
      WAIT_MARGIN_MS + copy.waitMs,
      copy.env,
    );
  let offset = 0;
  try {
    const buffer = Buffer.alloc(DEVICE_CHUNK_BYTES);
    for (;;) {
      stopIfAsked(copy.io.signal);
      const { bytesRead } = await handle.read(buffer, 0, DEVICE_CHUNK_BYTES, offset);
      const last = offset + bytesRead >= found.size || bytesRead === 0;
      await send(offset, buffer.subarray(0, bytesRead), last ? "last" : "more");
      offset += bytesRead;
      if (last) break;
    }
  } catch (error) {
    if (offset > 0) await send(offset, Buffer.alloc(0), "abort").catch(() => undefined);
    throw error;
  } finally {
    await handle.close();
  }
  return `pushed ${String(offset)} bytes to ${args.path} on ${args.device}\n`;
}

function stopIfAsked(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new DaemonError("cancelled", "the copy was stopped");
}

function written(output: Writable, bytes: Buffer): Promise<void> {
  return new Promise((settle, reject) => {
    output.write(bytes, (error) => {
      if (error === null || error === undefined) settle();
      else reject(error);
    });
  });
}
