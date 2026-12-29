import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  parseRequestFrame,
  parseResult,
  type DeviceParams,
  type DeviceRequestName,
  type DeviceResult,
  type MethodName,
  type Params,
  type Result,
} from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { migrate, openDatabase } from "../db/database.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { dispatch } from "../protocol/dispatch.js";
import { dailyConsolidationEnabled, asideSyncEnabled, writeMemorySyncSetting } from "../settings/memory.js";
import { defaultExternalIncludes } from "./external.js";
import { readExternalSourceChunk, scanExternalSource, type ExternalWorld } from "./external-scan.js";
import { insertExternalSource, listExternalDocuments } from "./external-store.js";
import { finishMemoryExport, putMemoryExportFile } from "./export-device.js";
import { noteActiveMemoryWrite, startExportJob } from "./export-job.js";
import { insertExportTarget, listExportTargets, newExportTargetId } from "./export-store.js";
import { insertMemoryRecord } from "./records.js";
import {
  startExternalSyncJob,
  syncExternalSourcesForDevice,
  type ExternalDevicePort,
  type ExternalSyncHost,
} from "./external-sync.js";
import { runExportTargetsForDevice } from "./export-service.js";

const OWNER: Caller = { kind: "local" };
const clock = { now: "2026-12-29T10:00:00.000Z" };
const SOURCE_ROOT = "~/Aside";
const EXPORT_ROOT = "~/Export";
const open: DatabaseSync[] = [];
const running: { stop(): void }[] = [];

afterEach(() => {
  for (const job of running.splice(0)) job.stop();
  for (const db of open.splice(0)) db.close();
  removeTempHomes();
});

interface FakePort extends ExternalDevicePort {
  onlineFlag: boolean;
  installedFlag: boolean;
  readonly supported: Set<DeviceRequestName>;
  readonly asks: { readonly name: DeviceRequestName; readonly params: unknown }[];
}

interface Harness {
  readonly db: DatabaseSync;
  readonly home: string;
  readonly deviceHome: string;
  readonly port: FakePort;
  readonly services: Services;
  readonly host: ExternalSyncHost;
}

function plistText(version: string): string {
  return `<plist><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>\n`;
}

function installPrimaryAside(h: Harness): void {
  const dir = join(h.home, "Applications", "Aside.app", "Contents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "Info.plist"), plistText("261218"));
}

function makeHarness(): Harness {
  clock.now = "2026-12-29T10:00:00.000Z";
  const { home } = tempHome();
  const db = openDatabase(join(home, "classify.db"));
  open.push(db);
  migrate(db);
  db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-primary', 'primary', 'primary', ?)").run(clock.now);
  db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-join', 'test-box', 'joined', ?)").run(clock.now);
  const deviceHome = tempHome();
  const deviceWorld: ExternalWorld = { env: {}, home: deviceHome.home };
  const primaryAsideInfo = join(home, "Applications", "Aside.app", "Contents", "Info.plist");
  const localWorld: ExternalWorld = { env: {}, home, platform: "darwin", asideInfoPaths: [primaryAsideInfo] };
  const supported = new Set<DeviceRequestName>([
    "memory.aside.status",
    "memory.source.scan",
    "memory.source.read",
    "memory.export.put",
    "memory.export.finish",
  ]);
  const port: FakePort = {
    onlineFlag: true,
    installedFlag: true,
    supported,
    asks: [],
    online: () => port.onlineFlag,
    supports: (_device, name) => port.supported.has(name),
    ask: <N extends DeviceRequestName>(_device: string, name: N, params: DeviceParams<N>): Promise<DeviceResult<N>> => {
      port.asks.push({ name, params });
      if (name === "memory.aside.status") {
        return Promise.resolve(
          (port.installedFlag ? { installed: true, version: "261218" } : { installed: false }) as DeviceResult<N>,
        );
      }
      if (name === "memory.source.scan") {
        return scanExternalSource(deviceWorld, params as DeviceParams<"memory.source.scan">) as Promise<DeviceResult<N>>;
      }
      if (name === "memory.source.read") {
        return readExternalSourceChunk(deviceWorld, params as DeviceParams<"memory.source.read">) as Promise<DeviceResult<N>>;
      }
      if (name === "memory.export.put") {
        return putMemoryExportFile(deviceWorld, params as DeviceParams<"memory.export.put">) as Promise<DeviceResult<N>>;
      }
      if (name === "memory.export.finish") {
        return finishMemoryExport(deviceWorld, params as DeviceParams<"memory.export.finish">) as Promise<DeviceResult<N>>;
      }
      throw new Error(`unexpected device request ${name}`);
    },
  };
  const host: ExternalSyncHost = {
    db,
    now: () => new Date(clock.now),
    runEnv: { HOME: home },
    localWorld,
    port,
  };
  const services = {
    db,
    dataDir: home,
    now: () => new Date(clock.now),
    runEnv: { HOME: home },
    localWorld,
    port,
    move: { assertAllows() {} },
  } as unknown as Services;
  return { db, home, deviceHome: deviceHome.home, port, services, host };
}

async function call<M extends MethodName>(
  h: Harness,
  method: M,
  params: Params<M>,
): Promise<{ readonly ok: true; readonly result: Result<M> } | { readonly ok: false; readonly code: string; readonly message: string }> {
  const parsed = parseRequestFrame({ id: 1, method, params });
  if (!parsed.ok) throw new Error(`${method} params failed: ${JSON.stringify(parsed.issues)}`);
  const response = await dispatch(h.services, OWNER, parsed.value);
  if (!response.ok) return { ok: false, code: response.error.code, message: response.error.message };
  const checked = parseResult(method, response.result, "closed");
  if (!checked.ok) throw new Error(`${method} result failed: ${JSON.stringify(checked.issues)}`);
  return { ok: true, result: checked.value };
}

async function ok<M extends MethodName>(h: Harness, method: M, params: Params<M>): Promise<Result<M>> {
  const response = await call(h, method, params);
  if (!response.ok) throw new Error(`${method} failed with ${response.code}: ${response.message}`);
  return response.result;
}

async function fails<M extends MethodName>(
  h: Harness,
  method: M,
  params: Params<M>,
): Promise<{ readonly code: string; readonly message: string }> {
  const response = await call(h, method, params);
  if (response.ok) throw new Error(`${method} should fail`);
  return response;
}

function seedDeviceFiles(h: Harness): void {
  const root = join(h.deviceHome, "Aside");
  mkdirSync(join(root, "user"), { recursive: true });
  writeFileSync(join(root, "MEMORY.md"), "# Memory\n\nDevice staging host is heron-box.\n");
}

function seedPrimaries(h: Harness): void {
  const root = join(h.home, "Aside");
  mkdirSync(join(root, "user"), { recursive: true });
  writeFileSync(join(root, "MEMORY.md"), "# Memory\n\nPrimary staging host is heron-box.\n");
}

function insertDeviceSource(h: Harness): string {
  const source = insertExternalSource(h.db, {
    id: "src_0123456789abcdef",
    kind: "aside",
    label: "aside",
    deviceId: "dev-join",
    rootPath: SOURCE_ROOT,
    include: defaultExternalIncludes("aside"),
    exclude: [],
    createdAt: clock.now,
  });
  return source.id;
}

function insertDeviceTarget(h: Harness): string {
  const target = insertExportTarget(h.db, {
    id: newExportTargetId(),
    deviceId: "dev-join",
    rootPath: EXPORT_ROOT,
    label: "aside",
    createdAt: clock.now,
  });
  return target.id;
}

function askNames(h: Harness): string[] {
  return h.port.asks.map((ask) => ask.name);
}

describe("Aside sync opt-in gating", () => {
  it("makes zero device requests and leaves state untouched while asideSync is off", async () => {
    const h = makeHarness();
    seedDeviceFiles(h);
    const sourceId = insertDeviceSource(h);
    const targetId = insertDeviceTarget(h);
    insertMemoryRecord(h.db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Gated memory fact.",
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    expect(asideSyncEnabled(h.db)).toBe(false);

    for (const key of ["off-1", "off-2", "off-3", "off-4"]) {
      const refused =
        key === "off-1"
          ? await fails(h, "memory.source.add", { kind: "aside", device: "dev-join", path: "~/Other" })
          : key === "off-2"
            ? await fails(h, "memory.source.sync", {})
            : key === "off-3"
              ? await fails(h, "memory.export.add", { device: "dev-join", path: "~/OtherExport" })
              : await fails(h, "memory.export.run", {});
      expect(refused.code).toBe("conflict");
      expect(refused.message).toContain("classify settings set --memory-aside-sync on");
    }
    expect(h.port.asks).toEqual([]);
    expect(listExternalDocuments(h.db, sourceId)).toEqual([]);
    expect(listExportTargets(h.db)).toEqual([
      expect.objectContaining({
        id: targetId,
        status: "idle",
        lastAttemptAt: null,
        lastExportAt: null,
        lastError: null,
        manifestHash: null,
      }),
    ]);

    const sources = await ok(h, "memory.source.list", {});
    expect(sources.sources).toHaveLength(1);
    expect(sources.sources[0]).toMatchObject({
      id: sourceId,
      status: "idle",
      lastAttemptAt: null,
      lastSyncAt: null,
      lastError: null,
      fileCount: 0,
      chunkCount: 0,
    });
    const exports = await ok(h, "memory.export.list", {});
    expect(exports.targets).toHaveLength(1);
    expect(exports.targets[0]).toMatchObject({ id: targetId, status: "idle", lastExportAt: null });

    const externalSync = startExternalSyncJob({ ...h.host, intervalMs: 10, log: () => undefined });
    const exportJob = startExportJob({ ...h.host, intervalMs: 10, coalesceMs: 5, log: () => undefined });
    running.push(externalSync, exportJob);
    await new Promise((resolve) => setTimeout(resolve, 35));
    await externalSync.runNow();
    await exportJob.runNow();
    await syncExternalSourcesForDevice(h.host, "dev-join");
    await runExportTargetsForDevice(h.host, "dev-join");
    expect(h.port.asks).toEqual([]);
    expect(listExternalDocuments(h.db, sourceId)).toEqual([]);
    expect(listExportTargets(h.db)[0]).toMatchObject({
      status: "idle",
      lastAttemptAt: null,
      lastExportAt: null,
      manifestHash: null,
    });
    externalSync.stop();
    exportJob.stop();

    expect(writeMemorySyncSetting(h.db, { dailyConsolidation: true })).toBe(true);
    expect(dailyConsolidationEnabled(h.db)).toBe(true);
    expect(asideSyncEnabled(h.db)).toBe(false);
    expect((await fails(h, "memory.source.sync", {})).code).toBe("conflict");

    expect(await ok(h, "memory.source.remove", { id: sourceId })).toEqual({ id: sourceId });
    expect(await ok(h, "memory.export.remove", { id: targetId })).toEqual({ id: targetId });
    expect(h.port.asks).toEqual([]);
  });

  it("resumes background loops when asideSync is turned on and stops them when it is turned off", async () => {
    const h = makeHarness();
    seedDeviceFiles(h);
    const sourceId = insertDeviceSource(h);
    const targetId = insertDeviceTarget(h);
    insertMemoryRecord(h.db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "First gated fact.",
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    const externalSync = startExternalSyncJob({ ...h.host, intervalMs: 3_600_000, log: () => undefined });
    const exportJob = startExportJob({ ...h.host, intervalMs: 3_600_000, coalesceMs: 5, log: () => undefined });
    running.push(externalSync, exportJob);
    await externalSync.runNow();
    await exportJob.runNow();
    expect(h.port.asks).toEqual([]);

    expect(writeMemorySyncSetting(h.db, { asideSync: true })).toBe(true);
    await externalSync.runNow();
    expect(askNames(h)).toEqual(["memory.aside.status", "memory.source.scan", "memory.source.read"]);
    const synced = listExternalDocuments(h.db, sourceId);
    expect(synced.some((doc) => doc.content.includes("heron-box"))).toBe(true);
    const syncedRow = h.db.prepare("SELECT status, last_sync_at FROM memory_external_sources WHERE id = ?").get(sourceId) as
      | { status: string; last_sync_at: string | null }
      | undefined;
    expect(syncedRow).toEqual({ status: "idle", last_sync_at: clock.now });

    h.port.asks.length = 0;
    await exportJob.runNow();
    expect(askNames(h)).toEqual(["memory.aside.status", "memory.export.put", "memory.export.finish"]);
    const exportRoot = join(h.deviceHome, "Export");
    const targetFile = join(exportRoot, "global", "default.md");
    expect(readFileSync(targetFile, "utf8")).toContain("First gated fact.");
    const manifestRow = () =>
      h.db.prepare("SELECT last_export_at, manifest_hash FROM memory_export_targets WHERE id = ?").get(targetId) as
        | { last_export_at: string | null; manifest_hash: string | null }
        | undefined;
    const firstManifest = manifestRow();

    expect(writeMemorySyncSetting(h.db, { asideSync: false })).toBe(true);
    h.port.asks.length = 0;
    clock.now = "2026-12-29T10:05:00.000Z";
    writeFileSync(join(h.deviceHome, "Aside", "MEMORY.md"), "# Memory\n\nChanged while off.\n");
    insertMemoryRecord(h.db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Second gated fact while off.",
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    noteActiveMemoryWrite(h.db);
    await new Promise((resolve) => setTimeout(resolve, 35));
    await externalSync.runNow();
    await exportJob.runNow();
    expect(h.port.asks).toEqual([]);
    expect(listExternalDocuments(h.db, sourceId).some((doc) => doc.content.includes("Changed while off"))).toBe(false);
    expect(listExternalDocuments(h.db, sourceId).some((doc) => doc.content.includes("heron-box"))).toBe(true);
    expect(manifestRow()).toEqual(firstManifest);
    expect(readFileSync(targetFile, "utf8")).toContain("First gated fact.");
    expect(readFileSync(targetFile, "utf8")).not.toContain("Second gated fact while off.");
  });

  it("skips an online device without Aside, refuses add, and proceeds once Aside is detected", async () => {
    const h = makeHarness();
    seedDeviceFiles(h);
    expect(writeMemorySyncSetting(h.db, { asideSync: true })).toBe(true);

    h.port.installedFlag = false;
    const missingSource = await fails(h, "memory.source.add", { kind: "aside", device: "dev-join", path: SOURCE_ROOT });
    expect(missingSource).toMatchObject({ code: "invalid_params", message: "Aside is not installed on test-box." });
    expect(askNames(h)).toEqual(["memory.aside.status"]);
    h.port.asks.length = 0;
    const missingExport = await fails(h, "memory.export.add", { device: "dev-join", path: EXPORT_ROOT });
    expect(missingExport).toMatchObject({ code: "conflict", message: "Aside is not installed on this device." });
    expect(askNames(h)).toEqual(["memory.aside.status"]);
    expect((await ok(h, "memory.source.list", {})).sources).toEqual([]);
    expect((await ok(h, "memory.export.list", {})).targets).toEqual([]);

    h.port.asks.length = 0;
    h.port.installedFlag = true;
    const addedSource = await ok(h, "memory.source.add", { kind: "aside", device: "dev-join", path: SOURCE_ROOT });
    const sourceId = addedSource.source.id;
    expect(askNames(h)).toEqual(["memory.aside.status", "memory.source.scan", "memory.source.read"]);
    expect(addedSource.source).toMatchObject({ status: "idle", deviceOnline: true, lastSyncAt: clock.now, fileCount: 1 });
    insertMemoryRecord(h.db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Initial exported fact.",
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    h.port.asks.length = 0;
    const addedExport = await ok(h, "memory.export.add", { device: "dev-join", path: EXPORT_ROOT });
    const targetId = addedExport.target.id;
    expect(askNames(h)).toEqual(["memory.aside.status", "memory.export.put", "memory.export.finish"]);
    expect(addedExport.target).toMatchObject({ status: "idle", deviceOnline: true, lastExportAt: clock.now });
    const targetFile = join(h.deviceHome, "Export", "global", "default.md");
    expect(existsSync(targetFile)).toBe(true);
    expect(readFileSync(targetFile, "utf8")).toContain("Initial exported fact.");

    const baselineSyncAt = addedSource.source.lastSyncAt;
    const baselineExportAt = addedExport.target.lastExportAt;
    const baselineManifestHash = addedExport.target.manifestHash;
    writeFileSync(join(h.deviceHome, "Aside", "MEMORY.md"), "# Memory\n\nChanged while Aside is missing.\n");
    insertMemoryRecord(h.db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Fact while Aside is missing.",
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    h.port.asks.length = 0;
    h.port.installedFlag = false;
    const skippedSync = await ok(h, "memory.source.sync", { id: sourceId });
    expect(askNames(h)).toEqual(["memory.aside.status"]);
    expect(skippedSync.sources[0]).toMatchObject({ status: "idle", deviceOnline: true, lastSyncAt: baselineSyncAt });
    expect(listExternalDocuments(h.db, sourceId).some((doc) => doc.content.includes("Changed while Aside"))).toBe(false);
    h.port.asks.length = 0;
    const skippedExport = await ok(h, "memory.export.run", {});
    expect(askNames(h)).toEqual(["memory.aside.status"]);
    expect(skippedExport.targets[0]).toMatchObject({
      status: "idle",
      deviceOnline: true,
      lastExportAt: baselineExportAt,
      manifestHash: baselineManifestHash,
    });
    expect(readFileSync(targetFile, "utf8")).not.toContain("Fact while Aside is missing.");

    h.port.asks.length = 0;
    h.port.installedFlag = true;
    h.port.supported.delete("memory.aside.status");
    const unsupportedAdd = await fails(h, "memory.source.add", { kind: "aside", device: "dev-join", path: "~/Aside2" });
    expect(unsupportedAdd).toMatchObject({ code: "invalid_params", message: "Aside is not installed on test-box." });
    const unsupportedExport = await fails(h, "memory.export.add", { device: "dev-join", path: "~/Export2" });
    expect(unsupportedExport).toMatchObject({ code: "conflict", message: "Aside is not installed on this device." });
    expect(h.port.asks).toEqual([]);
    const skippedUnsupported = await ok(h, "memory.source.sync", { id: sourceId });
    expect(skippedUnsupported.sources[0]).toMatchObject({ status: "idle", lastSyncAt: baselineSyncAt });
    const skippedUnsupportedExport = await ok(h, "memory.export.run", { id: targetId });
    expect(skippedUnsupportedExport.targets[0]).toMatchObject({ lastExportAt: baselineExportAt });
    expect(h.port.asks).toEqual([]);
  });

  it("checks the primary device locally for an installed Aside and skips it when absent", async () => {
    const h = makeHarness();
    seedPrimaries(h);
    expect(writeMemorySyncSetting(h.db, { asideSync: true })).toBe(true);
    const missing = await fails(h, "memory.source.add", { kind: "aside", device: "dev-primary", path: SOURCE_ROOT });
    expect(missing).toMatchObject({ code: "invalid_params", message: "Aside is not installed on primary." });
    expect(h.port.asks).toEqual([]);
    expect((await ok(h, "memory.source.list", {})).sources).toEqual([]);

    installPrimaryAside(h);
    const added = await ok(h, "memory.source.add", { kind: "aside", device: "dev-primary", path: SOURCE_ROOT });
    expect(added.source).toMatchObject({ status: "idle", deviceOnline: true, fileCount: 1 });
    expect(listExternalDocuments(h.db, added.source.id).some((doc) => doc.content.includes("heron-box"))).toBe(true);
    insertMemoryRecord(h.db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Primary export fact.",
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    const exported = await ok(h, "memory.export.add", { device: "dev-primary", path: EXPORT_ROOT });
    expect(exported.target).toMatchObject({ status: "idle", deviceOnline: true, lastExportAt: clock.now });
    expect(readFileSync(join(h.home, "Export", "global", "default.md"), "utf8")).toContain("Primary export fact.");
    expect(h.port.asks).toEqual([]);
  });
});
