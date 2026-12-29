import { homedir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { FeatureMissingError, type Params, type Result } from "@chaeyn/classify-protocol";
import { readDevice } from "../devices/devices.js";
import { deviceAsks } from "../join/ask.js";
import type { Caller } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { defaultExternalIncludes, deviceRootsOverlap, newExternalSourceId, normalizeExternalPathList } from "./external.js";
import type { ExternalWorld } from "./external-scan.js";
import {
  getExternalSource,
  insertExternalSource,
  listExternalSources,
  removeExternalSource as deleteExternalSource,
  type ExternalSourceRow,
} from "./external-store.js";
import { listExportTargetsForDevice } from "./export-store.js";
import { syncExternalSource, syncExternalSourcesSafely, type ExternalSyncHost } from "./external-sync.js";
import { memoryCallerPolicy, requireMemoryManager } from "./policy.js";

export interface ExternalServiceHost extends ExternalSyncHost {
  readonly runEnv?: NodeJS.ProcessEnv;
  readonly localWorld?: ExternalWorld;
}

export async function addMemorySource(
  host: ExternalServiceHost,
  caller: Caller,
  params: Params<"memory.source.add">,
): Promise<Result<"memory.source.add">> {
  requireOwner(host.db, caller);
  const label = (params.label ?? "aside").trim();
  if (label.length === 0 || label.length > 128) {
    throw new MethodError("invalid_params", "The source label is at most 128 characters.");
  }
  const rootPath = params.path;
  if (rootPath.length === 0 || rootPath.includes("\0")) {
    throw new MethodError("invalid_params", "The source folder path is invalid.");
  }
  const extraIncludes = normalizeExternalPathList(params.include ?? []);
  if (extraIncludes === null) throw new MethodError("invalid_params", "Include paths must be relative to the source folder.");
  const exclude = normalizeExternalPathList(params.exclude ?? []);
  if (exclude === null) throw new MethodError("invalid_params", "Exclude paths must be relative to the source folder.");
  const include = defaultExternalIncludes(params.kind);
  for (const value of extraIncludes) {
    if (!include.includes(value)) include.push(value);
  }
  const device = readDevice(host.db, params.device);
  if (device === null) throw new MethodError("not_found", `no device ${params.device}`);
  if (device.revoked) throw new MethodError("conflict", `device ${params.device} is revoked`);
  if (device.kind !== "joined" && device.kind !== "primary") {
    throw new MethodError("invalid_params", "The source device must be the main device or a joined device.");
  }
  const home =
    device.kind === "primary"
      ? (host.localWorld?.home ?? host.localWorld?.env["HOME"] ?? host.runEnv?.["HOME"] ?? homedir())
      : undefined;
  for (const target of listExportTargetsForDevice(host.db, device.id)) {
    if (deviceRootsOverlap(rootPath, target.rootPath, home)) {
      throw new MethodError("conflict", "A memory source folder cannot overlap a memory export folder on that device.");
    }
  }
  if (device.kind === "joined") {
    const port = host.port ?? deviceAsks(host.db);
    if (port.online(device.id)) {
      const missing = !port.supports(device.id, "memory.source.scan")
        ? "memory.source.scan"
        : !port.supports(device.id, "memory.source.read")
          ? "memory.source.read"
          : null;
      if (missing !== null) throw new FeatureMissingError({ side: "device", feature: missing, deviceName: device.name });
    }
  }
  const existing = host.db
    .prepare("SELECT id FROM memory_external_sources WHERE device_id = ? AND root_path = ?")
    .get(device.id, rootPath);
  if (existing !== undefined) {
    throw new MethodError("conflict", "A memory source already uses that folder on that device.");
  }
  const nowIso = host.now().toISOString();
  const source = insertExternalSource(host.db, {
    id: newExternalSourceId(),
    kind: params.kind,
    label,
    deviceId: device.id,
    rootPath,
    include,
    exclude,
    createdAt: nowIso,
  });
  let synced: ExternalSourceRow;
  try {
    synced = await syncExternalSource(host, source);
  } catch (error) {
    if (error instanceof FeatureMissingError) {
      deleteExternalSource(host.db, source.id);
      throw error;
    }
    if (error instanceof MethodError && (error.code === "conflict" || error.code === "forbidden" || error.code === "invalid_params")) {
      deleteExternalSource(host.db, source.id);
      throw error;
    }
    synced = getExternalSource(host.db, source.id) ?? source;
  }
  return { source: toExternalSourceView(host, synced) };
}

export function listMemorySources(host: ExternalServiceHost, caller: Caller): Result<"memory.source.list"> {
  requireOwner(host.db, caller);
  return { sources: listExternalSources(host.db).map((row) => toExternalSourceView(host, row)) };
}

export function removeMemorySource(
  host: ExternalServiceHost,
  caller: Caller,
  params: Params<"memory.source.remove">,
): Result<"memory.source.remove"> {
  requireOwner(host.db, caller);
  if (!deleteExternalSource(host.db, params.id)) throw new MethodError("not_found", `no memory source ${params.id}`);
  return { id: params.id };
}

export async function syncMemorySources(
  host: ExternalServiceHost,
  caller: Caller,
  params: Params<"memory.source.sync">,
): Promise<Result<"memory.source.sync">> {
  requireOwner(host.db, caller);
  const sources: ExternalSourceRow[] =
    params.id === undefined
      ? listExternalSources(host.db)
      : [getExternalSource(host.db, params.id)].filter((row): row is ExternalSourceRow => row !== null);
  if (params.id !== undefined && sources.length === 0) {
    throw new MethodError("not_found", `no memory source ${params.id}`);
  }
  const rows = await syncExternalSourcesSafely(host, sources);
  return { sources: rows.map((row) => toExternalSourceView(host, row)) };
}

function toExternalSourceView(host: ExternalServiceHost, row: ExternalSourceRow): Result<"memory.source.list">["sources"][number] {
  const device = readDevice(host.db, row.deviceId);
  let deviceOnline = false;
  if (device !== null) {
    if (device.kind === "primary") deviceOnline = true;
    else if (device.kind === "joined") deviceOnline = (host.port ?? deviceAsks(host.db)).online(device.id);
  }
  return {
    id: row.id,
    kind: row.kind as "aside",
    label: row.label,
    deviceId: row.deviceId,
    rootPath: row.rootPath,
    include: [...row.include],
    exclude: [...row.exclude],
    status: row.status,
    lastAttemptAt: row.lastAttemptAt,
    lastSyncAt: row.lastSyncAt,
    lastError: row.lastError,
    fileCount: row.fileCount,
    chunkCount: row.chunkCount,
    blockedSecretCount: row.blockedSecretCount,
    deviceOnline,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function requireOwner(db: DatabaseSync, caller: Caller): void {
  const policy = memoryCallerPolicy(db, caller);
  requireMemoryManager(policy, "manage external memory sources");
}
