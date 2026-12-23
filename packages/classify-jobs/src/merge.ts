import { defaultControlChannel, resolveWorkerCapabilities } from "./control.js";
import {
  DEFAULT_WORKER_STALE_TTL_MS,
  TERMINAL_WORKER_STATUSES,
  type NativeCronRunWorker,
  type NativeSubagentWorker,
  type WorkerRecord,
  type WorkerStatus,
  type WorkerView,
} from "./schema.js";

function toIso(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : fallback;
}

function mapSubagentStatus(status: NativeSubagentWorker["status"]): WorkerStatus {
  switch (status) {
    case "running":
      return "running";
    case "done":
      return "done";
    case "failed":
      return "failed";
    default:
      return "waiting";
  }
}

function mapCronStatus(status: NativeCronRunWorker["status"]): WorkerStatus {
  switch (status) {
    case "queued":
      return "queued";
    case "running":
      return "running";
    case "ok":
      return "done";
    case "error":
      return "failed";
    case "skipped":
      return "cancelled";
    default:
      return "waiting";
  }
}

export function applyStaleStatus(
  record: WorkerRecord,
  nowMs: number,
  staleTtlMs: number = DEFAULT_WORKER_STALE_TTL_MS,
): { record: WorkerRecord; stale: boolean } {
  if (TERMINAL_WORKER_STATUSES.has(record.status) || record.status === "stale") {
    return { record, stale: record.status === "stale" };
  }
  const updatedMs = Date.parse(record.updatedAt);
  if (!Number.isFinite(updatedMs) || nowMs - updatedMs < staleTtlMs) {
    return { record, stale: false };
  }
  return {
    record: {
      ...record,
      status: "stale",
      updatedAt: new Date(nowMs).toISOString(),
      progress: record.progress ?? "No update past stale TTL",
    },
    stale: true,
  };
}

function toView(record: WorkerRecord, source: WorkerView["source"], stale: boolean): WorkerView {
  const control = record.control ?? defaultControlChannel(record);
  const next: WorkerRecord = control && !record.control ? { ...record, control } : record;
  return {
    ...next,
    source,
    stale,
    capabilities: resolveWorkerCapabilities(next),
  };
}

export function workerFromSubagent(native: NativeSubagentWorker): WorkerRecord {
  const startedAt = toIso(native.startedAt, new Date().toISOString());
  return {
    version: 1,
    id: `subagent:${native.sessionKey}`,
    title: native.label || native.sessionKey,
    kind: "subagent",
    where: { kind: "gateway", label: "gateway host" },
    status: mapSubagentStatus(native.status),
    startedAt,
    updatedAt: toIso(native.updatedAt, startedAt),
    ...(native.activity ? { progress: native.activity.slice(0, 500) } : {}),
    parentSessionKey: native.parentSessionKey,
    ...(native.agentId ? { agentId: native.agentId } : {}),
    stoppable: native.status === "running",
    nativeRef: `session:${native.sessionKey}`,
    control: { kind: "session", sessionKey: native.sessionKey },
  };
}

export const jobFromSubagent = workerFromSubagent;

export function workerFromCronRun(native: NativeCronRunWorker): WorkerRecord {
  const startedAt = toIso(native.startedAt, new Date().toISOString());
  return {
    version: 1,
    id: `cron:${native.jobId}:${native.runId}`,
    title: native.name || native.jobId,
    kind: "cron",
    where: { kind: "gateway", label: "gateway host" },
    status: mapCronStatus(native.status),
    startedAt,
    updatedAt: toIso(native.updatedAt, startedAt),
    ...(native.sessionKey ? { parentSessionKey: native.sessionKey } : {}),
    ...(native.agentId ? { agentId: native.agentId } : {}),
    stoppable: false,
    nativeRef: `cron:${native.jobId}:${native.runId}`,
  };
}

export const jobFromCronRun = workerFromCronRun;

function nativeKey(record: WorkerRecord): string | null {
  return record.nativeRef ?? null;
}

export function mergeWorkerSources(input: {
  readonly records: readonly WorkerRecord[];
  readonly subagents?: readonly NativeSubagentWorker[];
  readonly cronRuns?: readonly NativeCronRunWorker[];
  readonly nowMs?: number;
  readonly staleTtlMs?: number;
}): WorkerView[] {
  const nowMs = input.nowMs ?? Date.now();
  const staleTtlMs = input.staleTtlMs ?? DEFAULT_WORKER_STALE_TTL_MS;
  const claimed = new Set<string>();
  const views: WorkerView[] = [];

  for (const raw of input.records) {
    const { record, stale } = applyStaleStatus(raw, nowMs, staleTtlMs);
    const key = nativeKey(record);
    if (key) claimed.add(key);
    claimed.add(record.id);
    if (record.kind === "subagent" && record.control?.kind === "session") {
      claimed.add(`subagent:${record.control.sessionKey}`);
    }
    views.push(toView(record, "record", stale));
  }

  for (const native of input.subagents ?? []) {
    const record = workerFromSubagent(native);
    const key = nativeKey(record);
    if (
      (key && claimed.has(key)) ||
      claimed.has(record.id) ||
      claimed.has(`subagent:${native.sessionKey}`)
    ) {
      continue;
    }
    const applied = applyStaleStatus(record, nowMs, staleTtlMs);
    views.push(toView(applied.record, "subagent", applied.stale));
  }

  for (const native of input.cronRuns ?? []) {
    const record = workerFromCronRun(native);
    const key = nativeKey(record);
    if ((key && claimed.has(key)) || claimed.has(record.id)) continue;
    const applied = applyStaleStatus(record, nowMs, staleTtlMs);
    views.push(toView(applied.record, "cron", applied.stale));
  }

  return views.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export const mergeJobSources = mergeWorkerSources;

export function pickRosterWorker(workers: readonly WorkerView[]): WorkerView | null {
  const priority: Record<WorkerStatus, number> = {
    blocked: 0,
    waiting: 1,
    running: 2,
    queued: 3,
    stale: 4,
    failed: 5,
    cancelled: 6,
    done: 7,
  };
  const active = workers.filter((worker) => !TERMINAL_WORKER_STATUSES.has(worker.status));
  if (active.length === 0) return null;
  return (
    [...active].sort((a, b) => {
      const byStatus = priority[a.status] - priority[b.status];
      if (byStatus !== 0) return byStatus;
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    })[0] ?? null
  );
}

export const pickRosterJob = pickRosterWorker;
