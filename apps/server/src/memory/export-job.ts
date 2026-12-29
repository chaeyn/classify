import type { DatabaseSync } from "node:sqlite";
import { FeatureMissingError } from "@chaeyn/classify-protocol";
import { asideSyncEnabled } from "../settings/memory.js";
import type { ExternalSyncHost } from "./external-sync.js";
import { runExportTarget } from "./export-service.js";
import { listExportTargets } from "./export-store.js";

const EXPORT_INTERVAL_MS = 120_000;
const EXPORT_WRITE_COALESCE_MS = 100;

interface ExportNotifier {
  schedule(): void;
}

const notifiers = new WeakMap<DatabaseSync, ExportNotifier>();

export function noteActiveMemoryWrite(db: DatabaseSync): void {
  notifiers.get(db)?.schedule();
}

export interface ExportJobOptions extends ExternalSyncHost {
  readonly intervalMs?: number;
  readonly coalesceMs?: number;
  readonly log?: (message: string) => void;
}

export function startExportJob(options: ExportJobOptions): {
  readonly stop: () => void;
  readonly runNow: () => Promise<void>;
} {
  const state = { stopped: false, dirty: false };
  let running: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  const logError = (error: unknown): void => {
    if (error instanceof FeatureMissingError) return;
    options.log?.(error instanceof Error ? error.message : "memory export failed");
  };
  const takeDirty = (): boolean => {
    const wasDirty = state.dirty;
    state.dirty = false;
    return wasDirty;
  };
  const execute = async (): Promise<void> => {
    try {
      takeDirty();
      if (!asideSyncEnabled(options.db)) return;
      do {
        for (const target of listExportTargets(options.db)) {
          if (state.stopped || !asideSyncEnabled(options.db)) return;
          try {
            await runExportTarget(options, target, { force: false });
          } catch (error) {
            logError(error);
          }
        }
      } while (takeDirty() && !state.stopped);
    } finally {
      running = null;
      if (takeDirty() && !state.stopped) arm();
    }
  };
  const runPass = (): Promise<void> => {
    if (state.stopped) return Promise.resolve();
    if (running !== null) {
      state.dirty = true;
      return running;
    }
    const task = Promise.resolve().then(execute);
    running = task;
    return task;
  };
  const arm = (): void => {
    if (state.stopped || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      void runPass();
    }, options.coalesceMs ?? EXPORT_WRITE_COALESCE_MS);
    timer.unref();
  };
  const schedule = (): void => {
    state.dirty = true;
    if (running === null) arm();
  };
  const notifier: ExportNotifier = { schedule };
  notifiers.set(options.db, notifier);
  const interval = setInterval(() => {
    state.dirty = true;
    void runPass();
  }, options.intervalMs ?? EXPORT_INTERVAL_MS);
  interval.unref();
  void runPass();
  return {
    stop: () => {
      if (state.stopped) return;
      state.stopped = true;
      clearInterval(interval);
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (notifiers.get(options.db) === notifier) notifiers.delete(options.db);
    },
    runNow: () => {
      state.dirty = true;
      return runPass();
    },
  };
}
