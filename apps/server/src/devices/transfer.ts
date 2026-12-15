import { open, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DEVICE_CHUNK_BYTES, DEVICE_COPY_MAX_BYTES, type DeviceParams, type DeviceResult } from "@chaeyn/maru-protocol";
import { MethodError } from "../protocol/errors.js";

const PUSH_IDLE_MS = 60_000;

export interface TransferWorld {
  readonly env: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly pushIdleMs?: number;
}

interface Upload {
  readonly target: string;
  readonly temp: string;
  written: number;
  timer: NodeJS.Timeout;
}

const uploads = new Map<string, Upload>();

export interface PulledChunk {
  readonly bytes: Buffer;
  readonly size: number;
}

export async function pullFileChunk(params: DeviceParams<"device.pull">, world: TransferWorld): Promise<PulledChunk> {
  const path = insideHome(world, params.path);
  const found = await stat(path).catch(() => null);
  if (found === null) throw new MethodError("not_found", `no file ${params.path} on this device`);
  if (!found.isFile()) throw new MethodError("invalid_params", `${params.path} is not a file`);
  if (found.size > DEVICE_COPY_MAX_BYTES) throw new MethodError("invalid_params", `${params.path} is larger than 1 GiB`);
  if (params.offset > found.size) throw new MethodError("conflict", `${params.path} changed during the copy`);
  const wanted = Math.min(DEVICE_CHUNK_BYTES, found.size - params.offset);
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, "r");
  } catch {
    throw new MethodError("forbidden", `${params.path} cannot be read on this device`);
  }
  try {
    const buffer = Buffer.alloc(wanted);
    const { bytesRead } = await handle.read(buffer, 0, wanted, params.offset);
    return { bytes: buffer.subarray(0, bytesRead), size: found.size };
  } finally {
    await handle.close();
  }
}

export async function pullChunk(params: DeviceParams<"device.pull">, world: TransferWorld): Promise<DeviceResult<"device.pull">> {
  const chunk = await pullFileChunk(params, world);
  return { data: chunk.bytes.toString("base64"), size: chunk.size };
}

export async function pushChunk(params: DeviceParams<"device.push">, world: TransferWorld): Promise<DeviceResult<"device.push">> {
  return pushBytes(params, Buffer.from(params.data, "base64"), world);
}

export async function pushBytes(
  params: Omit<DeviceParams<"device.push">, "data">,
  data: Buffer,
  world: TransferWorld,
): Promise<DeviceResult<"device.push">> {
  const target = insideHome(world, params.path);
  if (params.end === "abort") {
    await drop(params.transfer);
    return { bytes: 0 };
  }
  try {
    const upload = params.offset === 0 ? await begin(params.transfer, target, params.path, world) : uploads.get(params.transfer);
    if (upload === undefined || upload.target !== target) {
      throw new MethodError("conflict", `the copy to ${params.path} is no longer open on this device; start it again`);
    }
    if (upload.written !== params.offset) throw new MethodError("conflict", `the copy to ${params.path} lost a piece; start it again`);
    if (upload.written + data.length > DEVICE_COPY_MAX_BYTES) throw new MethodError("invalid_params", "a copy is at most 1 GiB");
    const handle = await open(upload.temp, "a");
    try {
      await handle.write(data);
      if (params.end === "last") await handle.sync();
    } finally {
      await handle.close();
    }
    upload.written += data.length;
    if (params.end === "last") {
      await rename(upload.temp, upload.target);
      clearTimeout(upload.timer);
      uploads.delete(params.transfer);
    } else {
      upload.timer.refresh();
    }
    return { bytes: upload.written };
  } catch (error) {
    await drop(params.transfer);
    if (error instanceof MethodError) throw error;
    throw new MethodError("forbidden", `${params.path} cannot be written on this device`);
  }
}

async function begin(transfer: string, target: string, shown: string, world: TransferWorld): Promise<Upload> {
  if (uploads.has(transfer)) throw new MethodError("conflict", `the copy to ${shown} is already open`);
  const folder = await stat(dirname(target)).catch(() => null);
  if (folder === null || !folder.isDirectory()) throw new MethodError("not_found", `no folder for ${shown} on this device`);
  const existing = await stat(target).catch(() => null);
  if (existing !== null && !existing.isFile()) throw new MethodError("invalid_params", `${shown} is not a file`);
  const temp = join(dirname(target), `.${basename(target)}.${transfer}.part`);
  await (await open(temp, "wx")).close();
  const timer = setTimeout(() => void drop(transfer), world.pushIdleMs ?? PUSH_IDLE_MS);
  timer.unref();
  const upload: Upload = { target, temp, written: 0, timer };
  uploads.set(transfer, upload);
  return upload;
}

async function drop(transfer: string): Promise<void> {
  const upload = uploads.get(transfer);
  if (upload === undefined) return;
  uploads.delete(transfer);
  clearTimeout(upload.timer);
  await rm(upload.temp, { force: true });
}

export function insideHome(world: TransferWorld, path: string): string {
  const configured = world.home ?? world.env["HOME"];
  const home = resolve(configured !== undefined && configured !== "" ? configured : homedir());
  const full = path === "~" ? home : path.startsWith("~/") ? resolve(home, path.slice(2)) : isAbsolute(path) ? resolve(path) : resolve(home, path);
  const inside = relative(home, full);
  if (inside === "" || inside.split(sep)[0] === ".." || isAbsolute(inside)) {
    throw new MethodError("forbidden", `${path} is outside the home folder on this device`);
  }
  return full;
}
