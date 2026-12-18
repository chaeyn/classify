import { getHeapSpaceStatistics } from "node:v8";
import type { Logger } from "./log.js";

export interface MemoryCounts {
  readonly liveConversations: number;
  readonly terminalEmulators: number;
  readonly connectSessions: number;
  readonly openDocuments: number;
  readonly poolEntries: number;
  readonly parseCacheEntries: number;
  readonly parseCacheBytes: number;
  readonly sdkSessions: number;
}

export interface MemoryLog {
  start(): void;
  stop(): void;
}

const MEMORY_LOG_MS = 10 * 60 * 1000;

export function memoryFields(
  counts: MemoryCounts,
  memory: ReturnType<typeof process.memoryUsage> = process.memoryUsage(),
  spaces: readonly { readonly space_name: string; readonly space_size: number; readonly space_used_size: number; readonly physical_space_size: number }[] = getHeapSpaceStatistics(),
): Record<string, string | number> {
  return {
    heapSpaces: JSON.stringify(
      spaces.map((space) => ({
        name: space.space_name,
        size: space.space_size,
        used: space.space_used_size,
        physical: space.physical_space_size,
      })),
    ),
    external: memory.external,
    arrayBuffers: memory.arrayBuffers,
    rss: memory.rss,
    heapUsed: memory.heapUsed,
    heapTotal: memory.heapTotal,
    liveConversations: counts.liveConversations,
    terminalEmulators: counts.terminalEmulators,
    connectSessions: counts.connectSessions,
    openDocuments: counts.openDocuments,
    poolEntries: counts.poolEntries,
    parseCacheEntries: counts.parseCacheEntries,
    parseCacheBytes: counts.parseCacheBytes,
    sdkSessions: counts.sdkSessions,
  };
}

export function writeMemoryLine(log: Pick<Logger, "write">, counts: MemoryCounts): void {
  log.write("info", "memory", memoryFields(counts));
}

export function startMemoryLog(options: {
  readonly log: Pick<Logger, "write">;
  readonly counts: () => MemoryCounts;
  readonly intervalMs?: number;
}): MemoryLog {
  let timer: ReturnType<typeof setInterval> | null = null;
  return {
    start(): void {
      if (timer !== null) return;
      timer = setInterval(() => {
        writeMemoryLine(options.log, options.counts());
      }, options.intervalMs ?? MEMORY_LOG_MS);
      timer.unref();
    },
    stop(): void {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    },
  };
}
