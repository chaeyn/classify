import { execFile } from "node:child_process";
import { access, statfs } from "node:fs/promises";
import { availableParallelism, loadavg, totalmem } from "node:os";
import { dirname, resolve } from "node:path";
import { MAX_CAPACITY_GPUS, type DeviceCapacity, type DeviceGpu, type DeviceStorage } from "@chaeyn/classify-protocol";
import { resolveDataDir } from "../daemon/paths.js";
import { availableMemory } from "./available-memory.js";

const BYTES_PER_GIGABYTE = 1024 ** 3;
const BYTES_PER_MEBIBYTE = 1024 ** 2;
const GPU_NAME_MAX = 120;
const GPU_TIMEOUT_MS = 1_500;
const GPU_QUERY_ARGS = ["--query-gpu=name,utilization.gpu,memory.total,memory.used", "--format=csv,noheader,nounits"];

export type CapacityReading = Omit<DeviceCapacity, "reportedAt">;

export interface LocalCapacityOptions {
  readonly dataDir?: string;
  readonly smi?: () => string | null | Promise<string | null>;
  readonly statfs?: (path: string) => DeviceStorage | null | Promise<DeviceStorage | null>;
  readonly platformGpus?: () => readonly DeviceGpu[] | null;
  readonly memory?: () => number | Promise<number>;
}

export async function readLocalCapacity(workers: number, options: LocalCapacityOptions = {}): Promise<CapacityReading> {
  const dataDir = resolve(options.dataDir ?? resolveDataDir(process.env));
  const storageTask = (async () => normalizeStorage(await (options.statfs ?? statfsStorage)(dataDir)))();
  const [storage, gpus, freeMemory] = await Promise.all([storageTask, readGpus(options), (options.memory ?? availableMemory)()]);
  return {
    cores: Math.max(1, availableParallelism()),
    load: Math.max(0, loadavg()[0] ?? 0),
    totalMemory: totalmem(),
    freeMemory,
    workers,
    gpus,
    ...(storage === null ? {} : { storage }),
  };
}

export function parseGpuOutput(output: string): DeviceGpu[] | null {
  const gpus: DeviceGpu[] = [];
  for (const line of output.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const gpu = parseGpuCsv(trimmed);
    if (gpu === null) return null;
    gpus.push(gpu);
    if (gpus.length === MAX_CAPACITY_GPUS) break;
  }
  return gpus;
}

export function parseGpuCsv(line: string): DeviceGpu | null {
  const parts = line.split(",");
  if (parts.length < 4) return null;
  const rawUtilization = parts[parts.length - 3]?.trim();
  const rawTotal = parts[parts.length - 2]?.trim();
  const rawUsed = parts[parts.length - 1]?.trim();
  const utilization = finiteNumber(rawUtilization);
  const totalMib = finiteNumber(rawTotal);
  const usedMib = finiteNumber(rawUsed);
  if (utilization === null || totalMib === null || usedMib === null) return null;
  if (utilization < 0 || utilization > 100) return null;
  if (totalMib <= 0 || usedMib < 0 || usedMib > totalMib) return null;
  const memoryTotalBytes = Math.round(totalMib * BYTES_PER_MEBIBYTE);
  const memoryUsedBytes = Math.round(usedMib * BYTES_PER_MEBIBYTE);
  if (!Number.isSafeInteger(memoryTotalBytes) || !Number.isSafeInteger(memoryUsedBytes)) return null;
  const name = parts.slice(0, -3).join(",").trim().slice(0, GPU_NAME_MAX);
  return {
    name: name.length === 0 ? null : name,
    utilizationPct: utilization,
    memoryTotalBytes,
    memoryUsedBytes,
  };
}

export function storageReading(totalBytes: number, freeBytes: number): DeviceStorage | null {
  if (!Number.isFinite(totalBytes) || !Number.isFinite(freeBytes)) return null;
  const total = Math.round(totalBytes);
  const free = Math.round(freeBytes);
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(free)) return null;
  if (total <= 0 || free < 0 || free > total) return null;
  return { totalBytes: total, freeBytes: free };
}

export function describeCapacity(reading: CapacityReading): string {
  const cores =
    reading.cores === 1 ? "1 core" : `${String(reading.cores)} cores`;
  const workers =
    reading.workers === 1 ? "1 worker" : `${String(reading.workers)} workers`;
  return `${cores}  load ${reading.load.toFixed(2)}  free ${gigabytes(reading.freeMemory)} of ${gigabytes(reading.totalMemory)} GB  ${workers}`;
}

async function readGpus(options: LocalCapacityOptions): Promise<DeviceGpu[]> {
  const output = await (options.smi ?? nvidiaSmi)();
  if (output !== null) {
    const parsed = parseGpuOutput(output);
    if (parsed !== null) return parsed;
  }
  const platform = (options.platformGpus ?? (() => null))();
  return platform === null ? [] : [...platform].slice(0, MAX_CAPACITY_GPUS);
}

function nvidiaSmi(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("nvidia-smi", GPU_QUERY_ARGS, { encoding: "utf8", timeout: GPU_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      resolve(error === null ? stdout : null);
    });
  });
}

async function statfsStorage(path: string): Promise<DeviceStorage | null> {
  const target = await existingPath(path);
  if (target === null) return null;
  try {
    const stats = await statfs(target);
    return storageReading(stats.blocks * stats.bsize, stats.bavail * stats.bsize);
  } catch {
    return null;
  }
}

async function existingPath(path: string): Promise<string | null> {
  let current = resolve(path);
  for (;;) {
    try {
      await access(current);
      return current;
    } catch {
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}

function normalizeStorage(value: DeviceStorage | null): DeviceStorage | null {
  return value === null ? null : storageReading(value.totalBytes, value.freeBytes);
}

function finiteNumber(raw: string | undefined): number | null {
  if (raw === undefined || raw.length === 0) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function gigabytes(bytes: number): string {
  return (bytes / BYTES_PER_GIGABYTE).toFixed(1);
}
