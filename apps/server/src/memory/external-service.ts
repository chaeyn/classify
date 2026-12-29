import { homedir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import {
  FeatureMissingError,
  type MemoryExternalKind,
  type Params,
  type Result,
} from "@chaeyn/classify-protocol";
import { readDevice } from "../devices/devices.js";
import { deviceAsks } from "../join/ask.js";
import type { Caller } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { asideSyncEnabled } from "../settings/memory.js";
import { requireAsideSync } from "./aside-install.js";
import {
  defaultExternalIncludes,
  deviceRootsOverlap,
  isExternalMarkdown,
  newExternalSourceId,
  normalizeExternalPathList,
} from "./external.js";
import type { ExternalWorld } from "./external-scan.js";
import {
  clearExternalSourceIndex,
  getExternalSource,
  insertExternalSource,
  listExternalSources,
  removeExternalSource as deleteExternalSource,
  setExternalSourceEnabled,
  type ExternalSourceRow,
} from "./external-store.js";
import { listExportTargetsForDevice } from "./export-store.js";
import { syncExternalSource, syncExternalSourcesSafely, type ExternalSyncHost } from "./external-sync.js";
import { memoryCallerPolicy, requireMemoryManager } from "./policy.js";
import { providersForDevice } from "./providers.js";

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
  if (params.kind === "aside") requireAsideSync(host.db);
  const label = (params.label ?? params.kind).trim();
  if (label.length === 0 || label.length > 128) {
    throw new MethodError("invalid_params", "The source label is at most 128 characters.");
  }
  const rootPath = params.path;
  if (rootPath.length === 0 || rootPath.includes("\0")) {
    throw new MethodError("invalid_params", "The source folder path is invalid.");
  }
  let include: string[];
  let exclude: string[];
  if (params.kind === "file") {
    if (!isExternalMarkdown(rootPath)) {
      throw new MethodError("invalid_params", "The file source path must be a Markdown file.");
    }
    include = [];
    exclude = [];
  } else {
    const extraIncludes = normalizeExternalPathList(params.include ?? []);
    if (extraIncludes === null) throw new MethodError("invalid_params", "Include paths must be relative to the source folder.");
    const normalizedExclude = normalizeExternalPathList(params.exclude ?? []);
    if (normalizedExclude === null) throw new MethodError("invalid_params", "Exclude paths must be relative to the source folder.");
    exclude = normalizedExclude;
    include = defaultExternalIncludes(params.kind);
    for (const value of extraIncludes) {
      if (!include.includes(value)) include.push(value);
    }
  }
  const device = readDevice(host.db, params.device);
  if (device === null) throw new MethodError("not_found", `no device ${params.device}`);
  if (device.revoked) throw new MethodError("conflict", `device ${params.device} is revoked`);
  if (device.kind !== "joined" && device.kind !== "primary") {
    throw new MethodError("invalid_params", "The source device must be the main device or a joined device.");
  }
  if (params.kind === "aside" || params.kind === "obsidian") {
    const providers = await providersForDevice(host, device, { bypassCache: true });
    const provider = providers.kinds.find((entry) => entry.kind === params.kind);
    if (provider === undefined || !provider.available) {
      if (provider?.reason === "device_offline") {
        throw new MethodError("invalid_params", `The device ${device.name} is offline. Bring it online to connect this source.`);
      }
      const name = params.kind === "aside" ? "Aside" : "Obsidian";
      throw new MethodError("invalid_params", `${name} is not installed on ${device.name}.`);
    }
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
    synced = await syncExternalSource(host, source, {
      requireInstalled: params.kind === "aside",
      ...(params.kind === "aside" ? { skipInstallCheck: true } : {}),
    });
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
  if (params.id !== undefined) {
    const source = getExternalSource(host.db, params.id);
    if (source === null) throw new MethodError("not_found", `no memory source ${params.id}`);
    if (!source.enabled) throw new MethodError("conflict", "This memory source is disabled. Enable it before syncing.");
    if (source.kind === "aside") requireAsideSync(host.db);
    const rows = await syncExternalSourcesSafely(host, [source]);
    return { sources: rows.map((row) => toExternalSourceView(host, row)) };
  }
  const all = listExternalSources(host.db);
  if (all.some((source) => source.kind === "aside") && !asideSyncEnabled(host.db)) {
    requireAsideSync(host.db);
  }
  const sources = all.filter(
    (source) => source.enabled && (source.kind !== "aside" || asideSyncEnabled(host.db)),
  );
  const rows = await syncExternalSourcesSafely(host, sources);
  return { sources: rows.map((row) => toExternalSourceView(host, row)) };
}

export async function setMemorySource(
  host: ExternalServiceHost,
  caller: Caller,
  params: Params<"memory.source.set">,
): Promise<Result<"memory.source.set">> {
  requireOwner(host.db, caller);
  const existing = getExternalSource(host.db, params.id);
  if (existing === null) throw new MethodError("not_found", `no memory source ${params.id}`);
  const nowIso = host.now().toISOString();
  if (!params.enabled) {
    const disabled = setExternalSourceEnabled(host.db, existing.id, false, nowIso);
    const cleared = clearExternalSourceIndex(host.db, disabled.id, nowIso);
    return { source: toExternalSourceView(host, cleared) };
  }
  if (existing.enabled) return { source: toExternalSourceView(host, existing) };
  const enabled = setExternalSourceEnabled(host.db, existing.id, true, nowIso);
  let synced: ExternalSourceRow;
  try {
    synced = await syncExternalSource(host, enabled);
  } catch (error) {
    if (
      error instanceof FeatureMissingError ||
      (error instanceof MethodError && (error.code === "conflict" || error.code === "forbidden" || error.code === "invalid_params"))
    ) {
      setExternalSourceEnabled(host.db, existing.id, false, host.now().toISOString());
      throw error;
    }
    synced = getExternalSource(host.db, existing.id) ?? enabled;
  }
  return { source: toExternalSourceView(host, synced) };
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
    kind: row.kind as MemoryExternalKind,
    label: row.label,
    deviceId: row.deviceId,
    rootPath: row.rootPath,
    include: [...row.include],
    exclude: [...row.exclude],
    enabled: row.enabled,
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
