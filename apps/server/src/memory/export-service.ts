import { homedir } from "node:os";
import type { DeviceParams, DeviceResult } from "@chaeyn/classify-protocol";
import { FeatureMissingError, type Params, type Result } from "@chaeyn/classify-protocol";
import { readDevice } from "../devices/devices.js";
import { deviceAsks } from "../join/ask.js";
import type { Caller } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { asideSyncEnabled } from "../settings/memory.js";
import { ASIDE_NOT_INSTALLED_MESSAGE, asideInstallOnDevice, requireAsideSync } from "./aside-install.js";
import { deviceRootsOverlap } from "./external.js";
import { finishMemoryExport, MEMORY_EXPORT_PUT_CHUNK_BYTES, putMemoryExportFile } from "./export-device.js";
import {
  renderMemoryExport,
  type RenderedMemoryExport,
} from "./export-render.js";
import {
  commitExportTargetSuccess,
  getExportTarget,
  getExportTargetByDeviceRoot,
  insertExportTarget,
  listExportTargets,
  listExportTargetsForDevice,
  markExportTargetStatus,
  newExportTargetId,
  removeExportTarget as deleteExportTarget,
  updateExportTargetLabel,
  type ExportTargetRow,
} from "./export-store.js";
import type { ExternalDevicePort, ExternalSyncHost } from "./external-sync.js";
import { listExternalSourcesForDevice } from "./external-store.js";
import { memoryCallerPolicy, requireMemoryManager } from "./policy.js";

const EXPORT_DEVICE_TIMEOUT_MS = 120_000;

const targetLocks = new Map<string, Promise<void>>();

async function withTargetLock<T>(targetId: string, action: () => Promise<T>): Promise<T> {
  const previous = targetLocks.get(targetId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  targetLocks.set(targetId, tail);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (targetLocks.get(targetId) === tail) targetLocks.delete(targetId);
  }
}

interface ExportTransfer {
  put(params: DeviceParams<"memory.export.put">): Promise<DeviceResult<"memory.export.put">>;
  finish(params: DeviceParams<"memory.export.finish">): Promise<DeviceResult<"memory.export.finish">>;
}

export interface RunExportOptions {
  readonly force: boolean;
  readonly requireInstalled?: boolean;
}

export async function runExportTarget(
  host: ExternalSyncHost,
  target: ExportTargetRow,
  options: RunExportOptions = { force: false },
): Promise<ExportTargetRow> {
  return withTargetLock(target.id, async () => {
    const latest = getExportTarget(host.db, target.id);
    if (latest === null) throw new MethodError("not_found", `no memory export ${target.id}`);
    if (!asideSyncEnabled(host.db)) return latest;
    return runExportTargetLocked(host, latest, options);
  });
}

async function runExportTargetLocked(
  host: ExternalSyncHost,
  target: ExportTargetRow,
  options: RunExportOptions,
): Promise<ExportTargetRow> {
  const device = readDevice(host.db, target.deviceId);
  if (device === null) {
    markExportTargetStatus(host.db, target.id, "error", host.now().toISOString(), "the export device is missing");
    throw new MethodError("not_found", "the export device is missing");
  }
  if (device.kind !== "primary" && device.kind !== "joined") {
    markExportTargetStatus(
      host.db,
      target.id,
      "error",
      host.now().toISOString(),
      "the export device must be the main device or a joined device",
    );
    throw new MethodError("invalid_params", "The export device must be the main device or a joined device.");
  }
  const port = host.port ?? deviceAsks(host.db);
  const online = device.kind === "primary" ? true : port.online(device.id);
  if (!online) return target;
  const install = await asideInstallOnDevice(host, device, true);
  if (!install.installed) {
    if (options.requireInstalled === true) throw new MethodError("conflict", ASIDE_NOT_INSTALLED_MESSAGE);
    return target;
  }
  const nowIso = host.now().toISOString();
  if (device.kind === "joined") {
    const missing = !port.supports(device.id, "memory.export.put")
      ? "memory.export.put"
      : !port.supports(device.id, "memory.export.finish")
        ? "memory.export.finish"
        : null;
    if (missing !== null) {
      const error = new FeatureMissingError({ side: "device", feature: missing, deviceName: device.name });
      markExportTargetStatus(host.db, target.id, "error", nowIso, error.message);
      throw error;
    }
  }
  let rendered: RenderedMemoryExport;
  try {
    rendered = renderMemoryExport(host.db, nowIso);
  } catch (error) {
    const message = error instanceof Error ? error.message : "memory export failed";
    markExportTargetStatus(host.db, target.id, "error", nowIso, message.slice(0, 2000));
    throw error;
  }
  if (
    !options.force &&
    target.status === "idle" &&
    target.lastExportAt !== null &&
    target.manifestHash === rendered.manifestHash
  ) {
    return target;
  }
  markExportTargetStatus(host.db, target.id, "exporting", nowIso, null);
  try {
    const transfer =
      device.kind === "primary"
        ? localTransfer(host)
        : portTransfer(port, device.id);
    await pushExport(transfer, target.id, target.rootPath, rendered, nowIso);
    return commitExportTargetSuccess(host.db, target.id, {
      exportedAt: nowIso,
      manifestHash: rendered.manifestHash,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "memory export failed";
    markExportTargetStatus(host.db, target.id, "error", nowIso, message.slice(0, 2000));
    throw error;
  }
}

async function runMemoryExportsSafely(
  host: ExternalSyncHost,
  targets: readonly ExportTargetRow[],
): Promise<ExportTargetRow[]> {
  const out: ExportTargetRow[] = [];
  for (const target of targets) {
    try {
      out.push(await runExportTarget(host, target, { force: true }));
    } catch (error) {
      if (error instanceof FeatureMissingError) throw error;
      out.push(getExportTarget(host.db, target.id) ?? target);
    }
  }
  return out;
}

export async function runExportTargetsForDevice(host: ExternalSyncHost, deviceId: string): Promise<void> {
  if (!asideSyncEnabled(host.db)) return;
  for (const target of listExportTargetsForDevice(host.db, deviceId)) {
    try {
      await runExportTarget(host, target, { force: false });
    } catch {
      continue;
    }
  }
}

export async function addMemoryExport(
  host: ExternalSyncHost,
  caller: Caller,
  params: Params<"memory.export.add">,
): Promise<Result<"memory.export.add">> {
  requireOwner(host.db, caller);
  requireAsideSync(host.db);
  const requestedLabel = params.label === undefined ? undefined : params.label.trim();
  if (requestedLabel !== undefined && (requestedLabel.length === 0 || requestedLabel.length > 128)) {
    throw new MethodError("invalid_params", "The export label is at most 128 characters.");
  }
  const rootPath = params.path;
  if (rootPath.length === 0 || rootPath.includes("\0")) {
    throw new MethodError("invalid_params", "The export folder path is invalid.");
  }
  const device = readDevice(host.db, params.device);
  if (device === null) throw new MethodError("not_found", `no device ${params.device}`);
  if (device.revoked) throw new MethodError("conflict", `device ${params.device} is revoked`);
  if (device.kind !== "joined" && device.kind !== "primary") {
    throw new MethodError("invalid_params", "The export device must be the main device or a joined device.");
  }
  const home = device.kind === "primary" ? primaryHome(host) : undefined;
  for (const source of listExternalSourcesForDevice(host.db, device.id)) {
    if (deviceRootsOverlap(rootPath, source.rootPath, home)) {
      throw new MethodError("conflict", "The export folder overlaps an external memory source on that device.");
    }
  }
  const existing = getExportTargetByDeviceRoot(host.db, device.id, rootPath);
  for (const target of listExportTargetsForDevice(host.db, device.id)) {
    if (target.id === existing?.id) continue;
    if (deviceRootsOverlap(rootPath, target.rootPath, home)) {
      throw new MethodError("conflict", "The export folder overlaps another memory export on that device.");
    }
  }
  const nowIso = host.now().toISOString();
  let target: ExportTargetRow;
  const created = existing === null;
  if (existing === null) {
    target = insertExportTarget(host.db, {
      id: newExportTargetId(),
      deviceId: device.id,
      rootPath,
      label: requestedLabel ?? "aside",
      createdAt: nowIso,
    });
  } else {
    target = requestedLabel === undefined ? existing : updateExportTargetLabel(host.db, existing.id, requestedLabel, nowIso);
  }
  try {
    target = await runExportTarget(host, target, { force: true, requireInstalled: true });
  } catch (error) {
    if (
      created &&
      (error instanceof FeatureMissingError ||
        (error instanceof MethodError &&
          (error.code === "conflict" || error.code === "forbidden" || error.code === "invalid_params")))
    ) {
      deleteExportTarget(host.db, target.id);
    }
    throw error;
  }
  return { target: toExportTargetView(host, target) };
}

export function listMemoryExports(host: ExternalSyncHost, caller: Caller): Result<"memory.export.list"> {
  requireOwner(host.db, caller);
  return { targets: listExportTargets(host.db).map((row) => toExportTargetView(host, row)) };
}

export function removeMemoryExport(
  host: ExternalSyncHost,
  caller: Caller,
  params: Params<"memory.export.remove">,
): Result<"memory.export.remove"> {
  requireOwner(host.db, caller);
  if (!deleteExportTarget(host.db, params.id)) throw new MethodError("not_found", `no memory export ${params.id}`);
  return { id: params.id };
}

export async function runMemoryExports(
  host: ExternalSyncHost,
  caller: Caller,
  params: Params<"memory.export.run">,
): Promise<Result<"memory.export.run">> {
  requireOwner(host.db, caller);
  requireAsideSync(host.db);
  let targets: ExportTargetRow[];
  if (params.id === undefined) {
    targets = listExportTargets(host.db);
  } else {
    const target = getExportTarget(host.db, params.id);
    if (target === null) throw new MethodError("not_found", `no memory export ${params.id}`);
    targets = [target];
  }
  const rows = await runMemoryExportsSafely(host, targets);
  return { targets: rows.map((row) => toExportTargetView(host, row)) };
}

function primaryHome(host: ExternalSyncHost): string {
  const configured = host.localWorld?.home ?? host.localWorld?.env["HOME"] ?? host.runEnv?.["HOME"];
  return configured !== undefined && configured !== "" ? configured : homedir();
}

function localTransfer(host: ExternalSyncHost): ExportTransfer {
  const world = host.localWorld ?? { env: host.runEnv ?? process.env };
  return {
    put: (params) => putMemoryExportFile(world, params),
    finish: (params) => finishMemoryExport(world, params),
  };
}

function portTransfer(port: ExternalDevicePort, deviceId: string): ExportTransfer {
  return {
    put: (params) => port.ask(deviceId, "memory.export.put", params, { timeoutMs: EXPORT_DEVICE_TIMEOUT_MS }),
    finish: (params) => port.ask(deviceId, "memory.export.finish", params, { timeoutMs: EXPORT_DEVICE_TIMEOUT_MS }),
  };
}

async function pushExport(
  transfer: ExportTransfer,
  targetId: string,
  rootPath: string,
  rendered: RenderedMemoryExport,
  exportedAt: string,
): Promise<void> {
  for (const file of rendered.files) {
    const bytes = Buffer.from(file.content, "utf8");
    if (bytes.length === 0) {
      const result = await transfer.put({ targetId, root: rootPath, path: file.path, offset: 0, data: "", end: "last" });
      if (result.bytes !== 0) throw new MethodError("conflict", "the export device accepted the wrong number of bytes");
      continue;
    }
    for (let offset = 0; offset < bytes.length; offset += MEMORY_EXPORT_PUT_CHUNK_BYTES) {
      const piece = bytes.subarray(offset, Math.min(offset + MEMORY_EXPORT_PUT_CHUNK_BYTES, bytes.length));
      const end = offset + piece.length >= bytes.length ? "last" : "more";
      const result = await transfer.put({
        targetId,
        root: rootPath,
        path: file.path,
        offset,
        data: piece.toString("base64"),
        end,
      });
      if (result.bytes !== offset + piece.length) {
        throw new MethodError("conflict", "the export device lost a piece");
      }
    }
  }
  await transfer.finish({
    targetId,
    root: rootPath,
    exportedAt,
    recordCount: rendered.recordCount,
    manifestHash: rendered.manifestHash,
    files: rendered.files.map((file) => ({ path: file.path, sha256: file.sha256, size: file.size })),
  });
}

function toExportTargetView(
  host: ExternalSyncHost,
  row: ExportTargetRow,
): Result<"memory.export.list">["targets"][number] {
  const device = readDevice(host.db, row.deviceId);
  let deviceOnline = false;
  if (device !== null) {
    if (device.kind === "primary") deviceOnline = true;
    else if (device.kind === "joined") deviceOnline = (host.port ?? deviceAsks(host.db)).online(row.deviceId);
  }
  return {
    id: row.id,
    deviceId: row.deviceId,
    rootPath: row.rootPath,
    label: row.label,
    status: row.status,
    lastAttemptAt: row.lastAttemptAt,
    lastExportAt: row.lastExportAt,
    lastError: row.lastError,
    manifestHash: row.manifestHash,
    deviceOnline,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function requireOwner(db: Parameters<typeof memoryCallerPolicy>[0], caller: Caller): void {
  const policy = memoryCallerPolicy(db, caller);
  requireMemoryManager(policy, "manage memory exports");
}
