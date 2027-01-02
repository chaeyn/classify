import { execFile } from "node:child_process";
import { freemem, totalmem } from "node:os";

const CACHE_MS = 5_000;
const VM_STAT_TIMEOUT_MS = 1_000;
const AVAILABLE_PAGES = ["free", "inactive", "purgeable", "speculative"] as const;

export interface AvailableMemoryOptions {
  readonly platform?: NodeJS.Platform;
  readonly run?: () => Promise<string | null>;
  readonly now?: () => number;
  readonly total?: () => number;
  readonly fallback?: () => number;
}

interface MemoryCache {
  at: number | null;
  bytes: number | null;
  pending: Promise<number> | null;
}

const caches = new WeakMap<() => Promise<string | null>, MemoryCache>();

export async function availableMemory(options: AvailableMemoryOptions = {}): Promise<number> {
  const fallback = options.fallback ?? freemem;
  if ((options.platform ?? process.platform) !== "darwin") return fallback();
  const run = options.run ?? readVmStat;
  const cache = cacheOf(run);
  if (cache.pending !== null) return cache.pending;
  const now = options.now ?? Date.now;
  const at = now();
  if (cache.at !== null && cache.bytes !== null && at >= cache.at && at - cache.at < CACHE_MS) return cache.bytes;
  const total = options.total ?? totalmem;
  const pending = run().then(
    (output) => darwinAvailableMemory(output, total(), fallback()),
    () => fallback(),
  );
  cache.pending = pending;
  try {
    const bytes = await pending;
    cache.at = now();
    cache.bytes = bytes;
    return bytes;
  } finally {
    cache.pending = null;
  }
}

export function darwinAvailableMemory(vmStat: string | null, total: number, fallback: number): number {
  const parsed = vmStat === null ? null : parseVmStat(vmStat);
  if (parsed === null) return fallback;
  return Math.min(parsed, total);
}

export function parseVmStat(output: string): number | null {
  const pageSize = /page size of (\d+) bytes/.exec(output)?.[1];
  if (pageSize === undefined) return null;
  let pages = 0;
  for (const name of AVAILABLE_PAGES) {
    const count = new RegExp(`^Pages ${name}:\\s+(\\d+)\\.?\\s*$`, "m").exec(output)?.[1];
    if (count === undefined) return null;
    pages += Number(count);
  }
  return pages * Number(pageSize);
}

function cacheOf(run: () => Promise<string | null>): MemoryCache {
  const known = caches.get(run);
  if (known !== undefined) return known;
  const fresh: MemoryCache = { at: null, bytes: null, pending: null };
  caches.set(run, fresh);
  return fresh;
}

function readVmStat(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("vm_stat", { encoding: "utf8", timeout: VM_STAT_TIMEOUT_MS }, (error, stdout) => {
      resolve(error === null ? stdout : null);
    });
  });
}
