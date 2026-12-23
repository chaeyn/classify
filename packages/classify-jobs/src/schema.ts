export const WORKER_RECORD_VERSION = 1 as const;

export const JOB_RECORD_VERSION = WORKER_RECORD_VERSION;
export const WORKERS_DIR = "work/jobs";

export const JOBS_DIR = WORKERS_DIR;
export const DEFAULT_WORKER_STALE_TTL_MS = 15 * 60 * 1000;

export const DEFAULT_JOB_STALE_TTL_MS = DEFAULT_WORKER_STALE_TTL_MS;
export const DEFAULT_WORKER_RETENTION_DAYS = 14;

export const DEFAULT_JOB_RETENTION_DAYS = DEFAULT_WORKER_RETENTION_DAYS;

export const MAX_WORKER_INSTRUCTION_CHARS = 8000;
export const MAX_WORKER_OUTPUT_CHARS = 8000;
export const MAX_WORKER_TRANSCRIPT_TURNS = 200;
export const MAX_WORKER_TURN_CHARS = 2000;

export const WORKER_KINDS = [
  "terminal",
  "subagent",
  "local-agent",
  "cloud-agent",
  "ci",
  "pr",
  "command",
  "cron",
  "other",
] as const;

export type WorkerKind = (typeof WORKER_KINDS)[number];

export type JobKind = WorkerKind;

export const JOB_KINDS = WORKER_KINDS;

export const WORKER_STATUSES = [
  "queued",
  "running",
  "waiting",
  "blocked",
  "done",
  "failed",
  "cancelled",
  "stale",
] as const;

export type WorkerStatus = (typeof WORKER_STATUSES)[number];

export type JobStatus = WorkerStatus;

export const JOB_STATUSES = WORKER_STATUSES;

export const WORKER_SOURCES = ["record", "subagent", "cron"] as const;

export type WorkerSource = (typeof WORKER_SOURCES)[number];

export type JobSource = WorkerSource;

export const JOB_SOURCES = WORKER_SOURCES;

export const TERMINAL_WORKER_STATUSES: ReadonlySet<WorkerStatus> = new Set([
  "done",
  "failed",
  "cancelled",
]);

export const TERMINAL_JOB_STATUSES = TERMINAL_WORKER_STATUSES;

export type WorkerWhere = {
  readonly kind: "gateway" | "node" | "cloud" | "unknown";
  readonly label: string;
};

export type JobWhere = WorkerWhere;

export type WorkerLinks = {
  readonly url?: string;
  readonly prUrl?: string;
  readonly logPath?: string;
};

export type JobLinks = WorkerLinks;
export const WORKER_CAPABILITIES = [
  "steer",
  "stop",
  "takeControl",
  "release",
  "open",
  "rerun",
] as const;

export type WorkerCapability = (typeof WORKER_CAPABILITIES)[number];

export type WorkerControlChannel =
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "session"; readonly sessionKey: string }
  | {
      readonly kind: "provider";
      readonly provider: "cursor-cloud" | "github";
      readonly remoteId: string;
    };

export type WorkerTurn =
  | { readonly kind: "user" | "assistant"; readonly text: string }
  | {
      readonly kind: "tool";
      readonly tool: string;
      readonly title: string;
      readonly status?: "done" | "error";
    };

export type WorkerAttach = { readonly kind: "tmux"; readonly target: string };

export type WorkerRecord = {
  readonly version: typeof WORKER_RECORD_VERSION;
  readonly id: string;
  readonly title: string;
  readonly kind: WorkerKind;
  readonly where: WorkerWhere;
  readonly status: WorkerStatus;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly progress?: string;
  readonly instruction?: string;
  readonly engine?: string;
  readonly output?: string;
  readonly transcript?: readonly WorkerTurn[];
  readonly attach?: WorkerAttach;
  readonly links?: WorkerLinks;
  readonly parentSessionKey?: string;
  readonly agentId?: string;
  readonly stoppable?: boolean;
  readonly nativeRef?: string;
  readonly capabilities?: readonly WorkerCapability[];
  readonly control?: WorkerControlChannel;
};

export type JobRecord = WorkerRecord;

export type WorkerView = WorkerRecord & {
  readonly source: WorkerSource;
  readonly stale: boolean;
  readonly capabilities: readonly WorkerCapability[];
  readonly seen?: boolean;
  readonly stopRequested?: boolean;
};

export type JobView = WorkerView;

export type NativeSubagentWorker = {
  readonly sessionKey: string;
  readonly label: string;
  readonly status: "running" | "done" | "failed" | "unknown";
  readonly startedAt: string;
  readonly updatedAt?: string;
  readonly activity?: string;
  readonly parentSessionKey: string;
  readonly agentId?: string;
};

export type NativeSubagentJob = NativeSubagentWorker;

export type NativeCronRunWorker = {
  readonly runId: string;
  readonly jobId: string;
  readonly name: string;
  readonly status: "queued" | "running" | "ok" | "error" | "skipped" | "unknown";
  readonly startedAt: string;
  readonly updatedAt?: string;
  readonly agentId?: string;
  readonly sessionKey?: string;
};

export type NativeCronRunJob = NativeCronRunWorker;

export function workerRecordPath(id: string): string {
  return `${WORKERS_DIR}/${id}.json`;
}

export function jobRecordPath(id: string): string {
  return workerRecordPath(id);
}
export function workerControlPath(id: string): string {
  return `${WORKERS_DIR}/${id}.control.json`;
}

export function isWorkerRecordFileName(name: string): boolean {
  return (
    /^[A-Za-z0-9._-]+\.json$/.test(name) &&
    !name.startsWith("-") &&
    !name.startsWith(".") &&
    !name.endsWith(".control.json")
  );
}

export function isJobRecordFileName(name: string): boolean {
  return isWorkerRecordFileName(name);
}

export function workerIdFromFileName(name: string): string | null {
  if (!isWorkerRecordFileName(name)) return null;
  return name.slice(0, -".json".length);
}

export function jobIdFromFileName(name: string): string | null {
  return workerIdFromFileName(name);
}
