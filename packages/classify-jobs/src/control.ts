import {
  workerControlPath,
  type WorkerCapability,
  type WorkerControlChannel,
  type WorkerKind,
  type WorkerLinks,
  type WorkerRecord,
  type WorkerView,
} from "./schema.js";

export type WorkerControlAction = "steer" | "stop" | "release" | "rerun";

export type WorkerControlRequest = {
  readonly version: 1;
  readonly id: string;
  readonly workerId: string;
  readonly action: WorkerControlAction;
  readonly text?: string;
  readonly createdAt: string;
  readonly status: "pending" | "acked" | "done" | "failed";
  readonly error?: string;
};

export type WorkerControlFile = {
  readonly version: 1;
  readonly workerId: string;
  readonly pending: readonly WorkerControlRequest[];
  readonly processed: readonly WorkerControlRequest[];
};

export function defaultWorkerCapabilities(
  kind: WorkerKind,
  options: { readonly stoppable?: boolean; readonly links?: WorkerLinks } = {},
): WorkerCapability[] {
  const caps = new Set<WorkerCapability>();
  switch (kind) {
    case "local-agent":
    case "terminal":
      caps.add("steer");
      caps.add("takeControl");
      caps.add("release");
      caps.add("stop");
      break;
    case "subagent":
      caps.add("steer");
      caps.add("stop");
      break;
    case "cloud-agent":
      caps.add("steer");
      caps.add("stop");
      break;
    case "ci":
      caps.add("rerun");
      caps.add("stop");
      break;
    case "pr":
      caps.add("rerun");
      break;
    case "command":
      caps.add("rerun");
      caps.add("stop");
      caps.add("takeControl");
      caps.add("release");
      break;
    case "cron":
    case "other":
      if (options.stoppable) caps.add("stop");
      break;
  }
  if (options.stoppable === false) caps.delete("stop");
  if (options.stoppable === true) caps.add("stop");
  if (options.links?.url || options.links?.prUrl) caps.add("open");
  return [...caps];
}

function canReach(record: WorkerRecord, cap: WorkerCapability): boolean {
  const channel = record.control ?? defaultControlChannel(record);
  switch (cap) {
    case "steer":
    case "rerun":
      return channel !== undefined;
    case "stop":
      return channel !== undefined || record.nativeRef?.startsWith("process:") === true;
    case "takeControl":
    case "release":
      return record.attach !== undefined;
    case "open":
      return true;
  }
}

export function resolveWorkerCapabilities(record: WorkerRecord): readonly WorkerCapability[] {
  let caps: Iterable<WorkerCapability>;
  if (record.capabilities && record.capabilities.length > 0) {
    const declared = new Set(record.capabilities);
    if (record.stoppable === false) declared.delete("stop");
    if (record.stoppable === true) declared.add("stop");
    if (record.links?.url || record.links?.prUrl) declared.add("open");
    caps = declared;
  } else {
    caps = defaultWorkerCapabilities(record.kind, {
      ...(record.stoppable !== undefined ? { stoppable: record.stoppable } : {}),
      ...(record.links !== undefined ? { links: record.links } : {}),
    });
  }
  return [...caps].filter((cap) => canReach(record, cap));
}

export function defaultControlChannel(record: WorkerRecord): WorkerControlChannel | undefined {
  if (record.control) return record.control;
  switch (record.kind) {
    case "local-agent":
    case "terminal":
      return { kind: "file", path: workerControlPath(record.id) };
    case "subagent":
      if (record.nativeRef?.startsWith("session:")) {
        return { kind: "session", sessionKey: record.nativeRef.slice("session:".length) };
      }
      return undefined;
    case "cloud-agent":
      return undefined;
    default:
      return undefined;
  }
}

export function controlInboxPath(
  workerId: string,
  channel: WorkerControlChannel,
): string | undefined {
  if (channel.kind === "file") return channel.path || workerControlPath(workerId);
  if (channel.kind === "provider") return workerControlPath(workerId);
  return undefined;
}

export function withResolvedControls(
  view: Omit<WorkerView, "capabilities"> & {
    capabilities?: readonly WorkerCapability[];
  },
): WorkerView {
  const record = view as WorkerRecord;
  const control = view.control ?? defaultControlChannel(record);
  return {
    ...view,
    ...(control ? { control } : {}),
    capabilities: resolveWorkerCapabilities(record),
  };
}

export function emptyControlFile(workerId: string): WorkerControlFile {
  return { version: 1, workerId, pending: [], processed: [] };
}

export function parseControlFile(raw: unknown): WorkerControlFile | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (value.version !== 1) return null;
  const workerId = typeof value.workerId === "string" ? value.workerId : "";
  if (!workerId) return null;
  const pending = Array.isArray(value.pending)
    ? value.pending.flatMap((entry) => {
        const req = parseControlRequest(entry);
        return req ? [req] : [];
      })
    : [];
  const processed = Array.isArray(value.processed)
    ? value.processed.flatMap((entry) => {
        const req = parseControlRequest(entry);
        return req ? [req] : [];
      })
    : [];
  return { version: 1, workerId, pending, processed };
}

export function parseControlRequest(raw: unknown): WorkerControlRequest | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (value.version !== 1) return null;
  const id = typeof value.id === "string" ? value.id : "";
  const workerId = typeof value.workerId === "string" ? value.workerId : "";
  const action = value.action;
  if (!id || !workerId) return null;
  if (action !== "steer" && action !== "stop" && action !== "release" && action !== "rerun") {
    return null;
  }
  const status = value.status;
  if (status !== "pending" && status !== "acked" && status !== "done" && status !== "failed") {
    return null;
  }
  const text = typeof value.text === "string" ? value.text : undefined;
  const createdAt = typeof value.createdAt === "string" ? value.createdAt : "";
  if (!createdAt) return null;
  const error = typeof value.error === "string" ? value.error : undefined;
  return {
    version: 1,
    id,
    workerId,
    action,
    ...(text !== undefined ? { text } : {}),
    createdAt,
    status,
    ...(error !== undefined ? { error } : {}),
  };
}

export function serializeControlFile(file: WorkerControlFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

export function enqueueControlRequest(
  file: WorkerControlFile,
  request: WorkerControlRequest,
): WorkerControlFile {
  return {
    ...file,
    pending: [...file.pending, request],
  };
}

export function newControlRequestId(nowMs: number = Date.now()): string {
  return `req-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
