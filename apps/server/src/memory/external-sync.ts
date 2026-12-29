import type { DatabaseSync } from "node:sqlite";
import {
  FeatureMissingError,
  type DeviceParams,
  type DeviceRequestName,
  type DeviceResult,
} from "@chaeyn/classify-protocol";
import { readDevice } from "../devices/devices.js";
import { deviceAsks } from "../join/ask.js";
import { MethodError } from "../protocol/errors.js";
import { asideSyncEnabled } from "../settings/memory.js";
import { containsSecret } from "../tools/redact.js";
import { ASIDE_NOT_INSTALLED_MESSAGE, asideInstallOnDevice } from "./aside-install.js";
import {
  EXTERNAL_MAX_CHUNKS_PER_FILE,
  EXTERNAL_MAX_FILE_BYTES,
  externalDocumentId,
  splitMarkdownChunks,
  sha256Hex,
} from "./external.js";
import { readExternalSourceChunk, scanExternalSource, type ExternalWorld } from "./external-scan.js";
import {
  commitExternalSync,
  ensureExternalFts,
  getExternalSource,
  listExternalDocuments,
  listExternalSources,
  listExternalSourcesForDevice,
  markExternalSourceStatus,
  type ExternalDocumentChunk,
  type ExternalDocumentRow,
  type ExternalSourceRow,
} from "./external-store.js";

const EXTERNAL_SYNC_INTERVAL_MS = 120_000;
const EXTERNAL_DEVICE_TIMEOUT_MS = 120_000;

export interface ExternalDevicePort {
  online(device: string): boolean;
  supports(device: string, name: DeviceRequestName): boolean;
  ask<N extends DeviceRequestName>(
    device: string,
    name: N,
    params: DeviceParams<N>,
    options?: { readonly timeoutMs?: number | null },
  ): Promise<DeviceResult<N>>;
}

export interface ExternalSyncHost {
  readonly db: DatabaseSync;
  readonly now: () => Date;
  readonly runEnv?: NodeJS.ProcessEnv;
  readonly port?: ExternalDevicePort;
  readonly localWorld?: ExternalWorld;
}

export function externalDeviceOnline(host: ExternalSyncHost, source: ExternalSourceRow): boolean {
  const device = readDevice(host.db, source.deviceId);
  if (device === null) return false;
  if (device.kind === "primary") return true;
  if (device.kind !== "joined") return false;
  return (host.port ?? deviceAsks(host.db)).online(source.deviceId);
}

export interface SyncExternalOptions {
  readonly requireInstalled?: boolean;
  readonly skipInstallCheck?: boolean;
}

export async function syncExternalSource(
  host: ExternalSyncHost,
  source: ExternalSourceRow,
  options: SyncExternalOptions = {},
): Promise<ExternalSourceRow> {
  if (!source.enabled) return source;
  if (source.kind === "aside" && !asideSyncEnabled(host.db)) return source;
  const device = readDevice(host.db, source.deviceId);
  if (device === null) {
    markExternalSourceStatus(host.db, source.id, "error", host.now().toISOString(), "the source device is missing");
    throw new MethodError("not_found", "the source device is missing");
  }
  if (device.kind !== "primary" && device.kind !== "joined") {
    markExternalSourceStatus(host.db, source.id, "error", host.now().toISOString(), "the source device must be the main device or a joined device");
    throw new MethodError("invalid_params", "the source device must be the main device or a joined device");
  }
  const port = device.kind === "joined" ? host.port ?? deviceAsks(host.db) : undefined;
  const online = device.kind === "primary" || port?.online(device.id) === true;
  if (!online) return source;
  if (source.kind === "aside" && options.skipInstallCheck !== true) {
    const install = await asideInstallOnDevice(host, device, true);
    if (!install.installed) {
      if (options.requireInstalled === true) throw new MethodError("conflict", ASIDE_NOT_INSTALLED_MESSAGE);
      return getExternalSource(host.db, source.id) ?? source;
    }
  }
  if (device.kind === "primary") {
    return syncWithWorld(host, source, host.localWorld ?? { env: host.runEnv ?? process.env });
  }
  const joinedPort = port ?? (host.port ?? deviceAsks(host.db));
  if (!joinedPort.supports(device.id, "memory.source.scan")) {
    const error = new FeatureMissingError({ side: "device", feature: "memory.source.scan", deviceName: device.name });
    markExternalSourceStatus(host.db, source.id, "error", host.now().toISOString(), error.message);
    throw error;
  }
  if (!joinedPort.supports(device.id, "memory.source.read")) {
    const error = new FeatureMissingError({ side: "device", feature: "memory.source.read", deviceName: device.name });
    markExternalSourceStatus(host.db, source.id, "error", host.now().toISOString(), error.message);
    throw error;
  }
  return syncWithPort(host, source, joinedPort);
}

export async function syncExternalSourcesSafely(host: ExternalSyncHost, sources: readonly ExternalSourceRow[]): Promise<ExternalSourceRow[]> {
  const out: ExternalSourceRow[] = [];
  for (const source of sources) {
    try {
      out.push(await syncExternalSource(host, source));
    } catch (error) {
      if (error instanceof FeatureMissingError) throw error;
      out.push(getExternalSource(host.db, source.id) ?? source);
    }
  }
  return out;
}

export async function syncExternalSourcesForDevice(host: ExternalSyncHost, deviceId: string): Promise<void> {
  for (const source of listExternalSourcesForDevice(host.db, deviceId)) {
    if (!source.enabled) continue;
    if (source.kind === "aside" && !asideSyncEnabled(host.db)) continue;
    try {
      await syncExternalSource(host, source);
    } catch {
      continue;
    }
  }
}

interface SyncInput {
  readonly scan: DeviceResult<"memory.source.scan">;
  readonly read: (path: string, offset: number) => Promise<DeviceResult<"memory.source.read">>;
}

async function syncWithPort(host: ExternalSyncHost, source: ExternalSourceRow, port: ExternalDevicePort): Promise<ExternalSourceRow> {
  const run = async (): Promise<ExternalSourceRow> => {
    const scan = await port.ask(
      source.deviceId,
      "memory.source.scan",
      { ...scanParams(host.db, source) },
      { timeoutMs: EXTERNAL_DEVICE_TIMEOUT_MS },
    );
    return applyExternalSync(host, source, {
      scan,
      read: (path, offset) =>
        port.ask(
          source.deviceId,
          "memory.source.read",
          { sourceId: source.id, root: source.rootPath, path, offset },
          { timeoutMs: EXTERNAL_DEVICE_TIMEOUT_MS },
        ),
    });
  };
  return recordSyncAttempt(host, source, run);
}

async function syncWithWorld(host: ExternalSyncHost, source: ExternalSourceRow, world: ExternalWorld): Promise<ExternalSourceRow> {
  const run = async (): Promise<ExternalSourceRow> => {
    const scan = await scanExternalSource(world, scanParams(host.db, source));
    return applyExternalSync(host, source, {
      scan,
      read: (path, offset) => readExternalSourceChunk(world, { sourceId: source.id, root: source.rootPath, path, offset }),
    });
  };
  return recordSyncAttempt(host, source, run);
}

async function recordSyncAttempt(
  host: ExternalSyncHost,
  source: ExternalSourceRow,
  run: () => Promise<ExternalSourceRow>,
): Promise<ExternalSourceRow> {
  markExternalSourceStatus(host.db, source.id, "syncing", host.now().toISOString(), null);
  try {
    return await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : "external sync failed";
    markExternalSourceStatus(host.db, source.id, "error", host.now().toISOString(), message.slice(0, 2000));
    throw error;
  }
}

function scanParams(db: DatabaseSync, source: ExternalSourceRow): DeviceParams<"memory.source.scan"> {
  const known = new Map<string, { path: string; sha256: string; size: number; mtime: string }>();
  for (const row of listExternalDocuments(db, source.id)) {
    if (!known.has(row.relPath)) {
      known.set(row.relPath, { path: row.relPath, sha256: row.fileHash, size: row.size, mtime: row.mtime });
    }
  }
  return {
    sourceId: source.id,
    root: source.rootPath,
    include: [...source.include],
    exclude: [...source.exclude],
    known: [...known.values()].sort((left, right) => left.path.localeCompare(right.path)),
  };
}

async function applyExternalSync(host: ExternalSyncHost, source: ExternalSourceRow, input: SyncInput): Promise<ExternalSourceRow> {
  const existing = listExternalDocuments(host.db, source.id);
  const existingByPath = groupDocuments(existing);
  const desired: ExternalDocumentChunk[] = [];
  let primarySecretSkipped = 0;

  for (const file of input.scan.files) {
    const previous = existingByPath.get(file.path);
    if (
      previous !== undefined &&
      previous.length > 0 &&
      previous[0] !== undefined &&
      previous[0].fileHash === file.sha256 &&
      previous[0].size === file.size &&
      previous[0].mtime === file.mtime
    ) {
      desired.push(...previous.map(toChunk));
      continue;
    }
    const bytes = await fetchFileBytes(input.read, file);
    if (bytes.length !== file.size || sha256Hex(bytes) !== file.sha256) {
      throw new MethodError("conflict", "the file changed during the sync");
    }
    const content = bytes.toString("utf8");
    if (containsSecret(content)) {
      primarySecretSkipped += 1;
      continue;
    }
    const chunks = splitMarkdownChunks(content);
    if (chunks.length === 0 || chunks.length > EXTERNAL_MAX_CHUNKS_PER_FILE) continue;
    const fileHash = sha256Hex(bytes);
    for (const chunk of chunks) {
      const contentHash = sha256Hex(chunk.content);
      desired.push({
        id: externalDocumentId(source.id, file.path, chunk.ordinal, contentHash),
        relPath: file.path,
        ordinal: chunk.ordinal,
        heading: chunk.heading,
        content: chunk.content,
        contentHash,
        fileHash,
        mtime: file.mtime,
        size: file.size,
      });
    }
  }

  ensureExternalFts(host.db);
  const fileCount = new Set(desired.map((doc) => doc.relPath)).size;
  return commitExternalSync(host.db, source.id, {
    documents: desired,
    fileCount,
    blockedSecretCount: input.scan.skipped.secret + primarySecretSkipped,
    syncedAt: host.now().toISOString(),
  });
}

async function fetchFileBytes(
  read: (path: string, offset: number) => Promise<DeviceResult<"memory.source.read">>,
  file: DeviceResult<"memory.source.scan">["files"][number],
): Promise<Buffer> {
  if (file.size > EXTERNAL_MAX_FILE_BYTES) throw new MethodError("invalid_params", "the file is larger than 1 MiB");
  const pieces: Buffer[] = [];
  let offset = 0;
  let total = 0;
  for (let count = 0; count < 8; count += 1) {
    if (offset >= file.size) break;
    const chunk = await read(file.path, offset);
    if (chunk.size !== file.size) throw new MethodError("conflict", "the file changed during the sync");
    const piece = Buffer.from(chunk.data, "base64");
    pieces.push(piece);
    total += piece.length;
    if (total > EXTERNAL_MAX_FILE_BYTES) throw new MethodError("invalid_params", "the file is larger than 1 MiB");
    if (chunk.nextOffset <= offset) break;
    offset = chunk.nextOffset;
    if (piece.length === 0) break;
  }
  if (offset < file.size || total !== file.size) throw new MethodError("conflict", "the file changed during the sync");
  return Buffer.concat(pieces, total);
}

function groupDocuments(rows: readonly ExternalDocumentRow[]): Map<string, ExternalDocumentRow[]> {
  const grouped = new Map<string, ExternalDocumentRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.relPath);
    if (list === undefined) grouped.set(row.relPath, [row]);
    else list.push(row);
  }
  return grouped;
}

function toChunk(row: ExternalDocumentRow): ExternalDocumentChunk {
  return {
    id: row.id,
    relPath: row.relPath,
    ordinal: row.ordinal,
    heading: row.heading,
    content: row.content,
    contentHash: row.contentHash,
    fileHash: row.fileHash,
    mtime: row.mtime,
    size: row.size,
  };
}

export interface ExternalSyncJobOptions extends ExternalSyncHost {
  readonly intervalMs?: number;
  readonly log?: (message: string) => void;
}

export function startExternalSyncJob(options: ExternalSyncJobOptions): { readonly stop: () => void; readonly runNow: () => Promise<void> } {
  const state: { stopped: boolean } = { stopped: false };
  const isStopped = (): boolean => state.stopped;
  let running = false;
  const run = async (): Promise<void> => {
    if (isStopped() || running) return;
    running = true;
    try {
      for (const source of listExternalSources(options.db)) {
        if (isStopped()) return;
        if (!source.enabled) continue;
        if (source.kind === "aside" && !asideSyncEnabled(options.db)) continue;
        try {
          await syncExternalSource(options, source);
        } catch (error) {
          if (!(error instanceof FeatureMissingError)) {
            options.log?.(error instanceof Error ? error.message : "external sync failed");
          }
        }
      }
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => {
    void run();
  }, options.intervalMs ?? EXTERNAL_SYNC_INTERVAL_MS);
  timer.unref();
  void run();
  return {
    stop: () => {
      state.stopped = true;
      clearInterval(timer);
    },
    runNow: run,
  };
}
