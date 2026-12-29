import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  FeatureMissingError,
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
import { MethodError } from "../protocol/errors.js";
import { writeMemorySyncSetting } from "../settings/memory.js";
import { EXTERNAL_EXPORT_MARKER } from "./external.js";
import { defaultExternalIncludes, newExternalSourceId } from "./external.js";
import { finishMemoryExport, putMemoryExportFile } from "./export-device.js";
import type { ExternalWorld } from "./external-scan.js";
import { addMemoryExport, listMemoryExports, runExportTarget, runMemoryExports } from "./export-service.js";
import { insertExportTarget, listExportTargets, newExportTargetId } from "./export-store.js";
import { insertExternalSource, removeExternalSource } from "./external-store.js";
import type { ExternalDevicePort, ExternalSyncHost } from "./external-sync.js";
import { insertMemoryRecord } from "./records.js";

const OWNER: Caller = { kind: "local" };
const clock = { now: "2026-12-29T10:00:00.000Z" };
const open: DatabaseSync[] = [];

afterEach(() => {
  for (const db of open.splice(0)) db.close();
  removeTempHomes();
});

interface FakePort extends ExternalDevicePort {
  onlineFlag: boolean;
  readonly supported: Set<string>;
  readonly asks: { readonly device: string; readonly name: DeviceRequestName; readonly params: unknown }[];
}

function makeFakePort(world: ExternalWorld): FakePort {
  const port: FakePort = {
    onlineFlag: true,
    supported: new Set(["memory.aside.status", "memory.export.put", "memory.export.finish"]),
    asks: [],
    online: () => port.onlineFlag,
    supports: (_device, name) => port.supported.has(name),
    ask: <N extends DeviceRequestName>(device: string, name: N, params: DeviceParams<N>): Promise<DeviceResult<N>> => {
      port.asks.push({ device, name, params });
      if (name === "memory.aside.status") return Promise.resolve({ installed: true, version: "261218" } as DeviceResult<N>);
      if (name === "memory.export.put") return putMemoryExportFile(world, params as DeviceParams<"memory.export.put">) as Promise<DeviceResult<N>>;
      if (name === "memory.export.finish") return finishMemoryExport(world, params as DeviceParams<"memory.export.finish">) as Promise<DeviceResult<N>>;
      throw new Error(`unexpected device request ${name}`);
    },
  };
  return port;
}

interface Harness {
  readonly db: DatabaseSync;
  readonly home: string;
  readonly services: Services;
  readonly host: ExternalSyncHost;
}

function makeHarness(port?: FakePort): Harness {
  clock.now = "2026-12-29T10:00:00.000Z";
  const { home } = tempHome();
  const db = openDatabase(join(home, "classify.db"));
  open.push(db);
  migrate(db);
  db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-primary', 'primary', 'primary', ?)").run(clock.now);
  db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-join', 'test-box', 'joined', ?)").run(clock.now);
  writeMemorySyncSetting(db, { asideSync: true });
  const asideDir = join(home, "Applications", "Aside.app", "Contents");
  mkdirSync(asideDir, { recursive: true });
  const asideInfo = join(asideDir, "Info.plist");
  writeFileSync(asideInfo, "<plist><dict><key>CFBundleShortVersionString</key><string>261218</string></dict></plist>\n");
  const localWorld: ExternalWorld = { env: {}, home, platform: "darwin", asideInfoPaths: [asideInfo] };
  const services = {
    db,
    dataDir: home,
    now: () => new Date(clock.now),
    runEnv: { HOME: home },
    localWorld,
    move: { assertAllows() {} },
    ...(port === undefined ? {} : { port }),
  } as unknown as Services;
  const host: ExternalSyncHost = {
    db,
    now: () => new Date(clock.now),
    runEnv: { HOME: home },
    localWorld,
    ...(port === undefined ? {} : { port }),
  };
  return { db, home, services, host };
}

async function call<M extends MethodName>(
  h: Harness,
  method: M,
  params: Params<M>,
  caller: Caller = OWNER,
): Promise<{ readonly ok: true; readonly result: Result<M> } | { readonly ok: false; readonly code: string; readonly message: string }> {
  const parsed = parseRequestFrame({ id: 1, method, params });
  if (!parsed.ok) throw new Error(`${method} params failed: ${JSON.stringify(parsed.issues)}`);
  const response = await dispatch(h.services, caller, parsed.value);
  if (!response.ok) return { ok: false, code: response.error.code, message: response.error.message };
  const checked = parseResult(method, response.result, "closed");
  if (!checked.ok) throw new Error(`${method} result failed: ${JSON.stringify(checked.issues)}`);
  return { ok: true, result: checked.value };
}

async function ok<M extends MethodName>(h: Harness, method: M, params: Params<M>, caller: Caller = OWNER): Promise<Result<M>> {
  const response = await call(h, method, params, caller);
  if (!response.ok) throw new Error(`${method} failed with ${response.code}: ${response.message}`);
  return response.result;
}

async function fails<M extends MethodName>(
  h: Harness,
  method: M,
  params: Params<M>,
  caller: Caller = OWNER,
): Promise<{ readonly code: string; readonly message: string }> {
  const response = await call(h, method, params, caller);
  if (response.ok) throw new Error(`${method} should fail`);
  return response;
}

function modeOf(path: string): number {
  return statSync(path).mode & 0o777;
}

function readMarker(path: string): { readonly kind: string; readonly version: number; readonly exportedAt: string; readonly recordCount: number; readonly manifestHash: string } {
  return JSON.parse(readFileSync(path, "utf8")) as {
    readonly kind: string;
    readonly version: number;
    readonly exportedAt: string;
    readonly recordCount: number;
    readonly manifestHash: string;
  };
}

describe("primary memory export targets and RPC", () => {
  it("adds a target, exports active records, runs explicitly, lists, and removes without touching files", async () => {
    const h = makeHarness();
    const record = insertMemoryRecord(h.db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "decision",
      subject: "worker-model",
      summary: "Default worker model is deepseek eco.",
      tags: ["model"],
      detail: "Hard tasks use Antigravity Neon.",
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    const added = await ok(h, "memory.export.add", { device: "dev-primary", path: "~/Aside/Export" });
    expect(added.target.id).toMatch(/^ext_[0-9a-f]{16}$/);
    expect(added.target).toMatchObject({
      label: "aside",
      deviceId: "dev-primary",
      rootPath: "~/Aside/Export",
      status: "idle",
      deviceOnline: true,
      lastAttemptAt: clock.now,
      lastExportAt: clock.now,
      lastError: null,
    });
    expect(added.target.manifestHash).toMatch(/^[0-9a-f]{64}$/);
    const exportRoot = join(h.home, "Aside", "Export");
    const file = join(exportRoot, "global", "default.md");
    const content = readFileSync(file, "utf8");
    expect(content).toContain(`- [${record.id}] (decision, subject: worker-model, tags: model, 2026-12-29) Default worker model is deepseek eco.`);
    expect(content).toContain("  > Hard tasks use Antigravity Neon.");
    expect(content).toContain("The source of truth is Classify.");
    expect(modeOf(file)).toBe(0o444);
    expect(modeOf(join(exportRoot, "global"))).toBe(0o555);
    expect(modeOf(exportRoot)).toBe(0o555);
    const markerAtFirst = readMarker(join(exportRoot, EXTERNAL_EXPORT_MARKER));
    expect(markerAtFirst).toMatchObject({
      kind: "classify-memory-export",
      version: 1,
      exportedAt: clock.now,
      recordCount: 1,
    });
    expect(markerAtFirst.manifestHash).toBe(added.target.manifestHash);

    insertMemoryRecord(h.db, {
      scopeKind: "bot",
      scopeRef: "scout",
      botId: "scout",
      kind: "fact",
      summary: "Scout reports to lead.",
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    clock.now = "2026-12-29T10:05:00.000Z";
    const ran = await ok(h, "memory.export.run", { id: added.target.id });
    expect(ran.targets[0]).toMatchObject({
      id: added.target.id,
      status: "idle",
      lastExportAt: clock.now,
      lastAttemptAt: clock.now,
    });
    expect(ran.targets[0]?.manifestHash).not.toBe(added.target.manifestHash);
    expect(readFileSync(join(exportRoot, "bot", "scout.md"), "utf8")).toContain("Scout reports to lead.");
    expect(readFileSync(file, "utf8")).toBe(content);
    expect(modeOf(join(exportRoot, "bot"))).toBe(0o555);
    const markerAtSecond = readMarker(join(exportRoot, EXTERNAL_EXPORT_MARKER));
    expect(markerAtSecond.exportedAt).toBe(clock.now);
    expect(markerAtSecond.recordCount).toBe(2);

    clock.now = "2026-12-29T10:10:00.000Z";
    const unchangedRun = await ok(h, "memory.export.run", {});
    expect(unchangedRun.targets[0]).toMatchObject({ status: "idle", lastExportAt: clock.now });
    expect(unchangedRun.targets[0]?.manifestHash).toBe(markerAtSecond.manifestHash);
    expect(readMarker(join(exportRoot, EXTERNAL_EXPORT_MARKER))).toEqual(markerAtSecond);
    expect(modeOf(file)).toBe(0o444);
    expect(modeOf(exportRoot)).toBe(0o555);

    const listed = await ok(h, "memory.export.list", {});
    expect(listed.targets.map((target) => target.id)).toEqual([added.target.id]);
    expect(listed.targets[0]?.deviceOnline).toBe(true);

    const removed = await ok(h, "memory.export.remove", { id: added.target.id });
    expect(removed).toEqual({ id: added.target.id });
    expect(listExportTargets(h.db)).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(content);
    expect(existsSync(join(exportRoot, EXTERNAL_EXPORT_MARKER))).toBe(true);
    expect(modeOf(file)).toBe(0o444);
    expect((await fails(h, "memory.export.run", { id: added.target.id })).code).toBe("not_found");
    expect((await fails(h, "memory.export.remove", { id: added.target.id })).code).toBe("not_found");
  });

  it("refuses bots, Workers, and automated callers for export methods", async () => {
    const h = makeHarness();
    const worker: Caller = {
      kind: "bot",
      botId: "scout",
      conversationId: "conv-main",
      turnId: "turn-1",
      orchestrator: false,
      workerId: "w-1",
    };
    const automated: Caller = {
      kind: "bot",
      botId: "scout",
      conversationId: "conv-main",
      turnId: "missing-turn",
      orchestrator: false,
    };
    for (const caller of [worker, automated]) {
      expect((await fails(h, "memory.export.add", { device: "dev-primary", path: "~/Aside/Export" }, caller)).code).toBe("forbidden");
      expect((await fails(h, "memory.export.list", {}, caller)).code).toBe("forbidden");
      expect((await fails(h, "memory.export.run", {}, caller)).code).toBe("forbidden");
      expect((await fails(h, "memory.export.remove", { id: "ext_0123456789abcdef" }, caller)).code).toBe("forbidden");
    }
    expect(() => listMemoryExports(h.host, worker)).toThrow(MethodError);
    await expect(addMemoryExport(h.host, automated, { device: "dev-primary", path: "~/Aside/Export" })).rejects.toThrow(MethodError);
    await expect(runMemoryExports(h.host, worker, {})).rejects.toThrow(MethodError);
    expect(listExportTargets(h.db)).toEqual([]);
  });

  it("refuses overlapping export targets, external sources, and non-empty roots", async () => {
    const h = makeHarness();
    const sourceId = newExternalSourceId();
    insertExternalSource(h.db, {
      id: sourceId,
      kind: "aside",
      label: "aside",
      deviceId: "dev-primary",
      rootPath: "~/Aside",
      include: defaultExternalIncludes("aside"),
      exclude: [],
      createdAt: clock.now,
    });
    for (const path of ["~/Aside", "~/Aside/Export", "~", "~/Aside/Export/deep"]) {
      const refused = await fails(h, "memory.export.add", { device: "dev-primary", path });
      expect(refused.code, path).toBe("conflict");
    }
    expect(listExportTargets(h.db)).toEqual([]);
    expect(removeExternalSource(h.db, sourceId)).toBe(true);

    mkdirSync(join(h.home, "Aside", "Export"), { recursive: true });
    const added = await ok(h, "memory.export.add", { device: "dev-primary", path: "~/Aside/Export" });
    for (const path of ["~/Aside/Export/deeper", "~/Aside"]) {
      const refused = await fails(h, "memory.export.add", { device: "dev-primary", path });
      expect(refused.code, path).toBe("conflict");
    }
    const updated = await ok(h, "memory.export.add", { device: "dev-primary", path: "~/Aside/Export", label: "notes" });
    expect(updated.target.id).toBe(added.target.id);
    expect(updated.target.label).toBe("notes");
    expect(listExportTargets(h.db)).toHaveLength(1);

    for (const path of ["~/Aside", "~/Aside/Export", "~/Aside/Export/sub", join(h.home, "Aside", "Export")]) {
      const refused = await fails(h, "memory.source.add", { kind: "aside", device: "dev-primary", path });
      expect(refused.code, path).toBe("conflict");
    }
    const refusedAbs = await fails(h, "memory.export.add", {
      device: "dev-primary",
      path: join(h.home, "Aside", "Export", "nested"),
    });
    expect(refusedAbs.code).toBe("conflict");

    const userFolder = join(h.home, "UserFolder");
    mkdirSync(userFolder, { recursive: true });
    writeFileSync(join(userFolder, "notes.md"), "User notes.\n");
    const userMode = modeOf(userFolder);
    const refusedRoot = await fails(h, "memory.export.add", { device: "dev-primary", path: "~/UserFolder" });
    expect(refusedRoot.code).toBe("conflict");
    expect(refusedRoot.message).toContain("not empty");
    expect(readFileSync(join(userFolder, "notes.md"), "utf8")).toBe("User notes.\n");
    expect(modeOf(userFolder)).toBe(userMode);
    expect(listExportTargets(h.db).find((target) => target.rootPath === "~/UserFolder")).toBeUndefined();
  });

  it("keeps the previous export intact when the memory record cap is exceeded", async () => {
    const h = makeHarness();
    insertMemoryRecord(h.db, {
      id: "mem_0000000000000001",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "First record.",
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    const added = await ok(h, "memory.export.add", { device: "dev-primary", path: "~/Aside/Export" });
    const exportRoot = join(h.home, "Aside", "Export");
    const file = join(exportRoot, "global", "default.md");
    const contentBefore = readFileSync(file, "utf8");
    const markerBefore = readMarker(join(exportRoot, EXTERNAL_EXPORT_MARKER));

    h.db.exec("BEGIN IMMEDIATE");
    for (let index = 0; index < 5_000; index += 1) {
      insertMemoryRecord(h.db, {
        id: `mem_cap_${String(index).padStart(8, "0")}`,
        scopeKind: "global",
        scopeRef: "default",
        kind: "fact",
        summary: "Filled record.",
        createdAt: clock.now,
        updatedAt: clock.now,
      });
    }
    h.db.exec("COMMIT");
    clock.now = "2026-12-29T10:15:00.000Z";
    const ran = await ok(h, "memory.export.run", { id: added.target.id });
    expect(ran.targets[0]).toMatchObject({
      status: "error",
      lastExportAt: markerBefore.exportedAt,
    });
    expect(ran.targets[0]?.lastError).toContain("5000");
    expect(readFileSync(file, "utf8")).toBe(contentBefore);
    expect(readMarker(join(exportRoot, EXTERNAL_EXPORT_MARKER))).toEqual(markerBefore);
    expect(modeOf(file)).toBe(0o444);
    expect(modeOf(exportRoot)).toBe(0o555);
  });

  it("keeps an offline joined device untouched and gates old devices with a feature error", async () => {
    const deviceHome = tempHome();
    const world: ExternalWorld = { env: {}, home: deviceHome.home };
    const port = makeFakePort(world);
    port.onlineFlag = false;
    const h = makeHarness(port);
    const added = await ok(h, "memory.export.add", { device: "dev-join", path: "~/Aside/Export" });
    expect(added.target).toMatchObject({ status: "idle", deviceOnline: false, lastExportAt: null, lastError: null });
    expect(port.asks).toEqual([]);
    expect(existsSync(join(deviceHome.home, "Aside", "Export"))).toBe(false);

    const offlineRun = await ok(h, "memory.export.run", { id: added.target.id });
    expect(offlineRun.targets[0]).toMatchObject({
      status: "idle",
      deviceOnline: false,
      lastExportAt: null,
      lastAttemptAt: null,
    });
    expect(port.asks).toEqual([]);

    insertMemoryRecord(h.db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Joined export fact.",
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    port.onlineFlag = true;
    clock.now = "2026-12-29T10:05:00.000Z";
    const onlineRun = await ok(h, "memory.export.run", { id: added.target.id });
    expect(onlineRun.targets[0]).toMatchObject({
      status: "idle",
      deviceOnline: true,
      lastExportAt: clock.now,
    });
    expect(port.asks.map((ask) => ask.name)).toEqual(["memory.aside.status", "memory.export.put", "memory.export.finish"]);
    const exportRoot = join(deviceHome.home, "Aside", "Export");
    expect(readFileSync(join(exportRoot, "global", "default.md"), "utf8")).toContain("Joined export fact.");
    expect(modeOf(join(exportRoot, "global", "default.md"))).toBe(0o444);
    expect(modeOf(exportRoot)).toBe(0o555);

    port.asks.length = 0;
    port.onlineFlag = false;
    clock.now = "2026-12-29T10:10:00.000Z";
    const preserved = await ok(h, "memory.export.run", {});
    expect(preserved.targets[0]).toMatchObject({
      status: "idle",
      deviceOnline: false,
      lastExportAt: "2026-12-29T10:05:00.000Z",
    });
    expect(port.asks).toEqual([]);
    expect(readFileSync(join(exportRoot, "global", "default.md"), "utf8")).toContain("Joined export fact.");

    const unsupportedPort = makeFakePort(world);
    unsupportedPort.supported.clear();
    const unsupportedHarness = makeHarness(unsupportedPort);
    await expect(
      addMemoryExport(unsupportedHarness.host, OWNER, { device: "dev-join", path: "~/Aside/Export" }),
    ).rejects.toMatchObject({ code: "conflict", message: "Aside is not installed on this device." });
    expect(listExportTargets(unsupportedHarness.db)).toEqual([]);
    expect(unsupportedPort.asks).toEqual([]);

    const oldPort = makeFakePort(world);
    oldPort.supported.clear();
    oldPort.supported.add("memory.aside.status");
    const oldHarness = makeHarness(oldPort);
    await expect(
      addMemoryExport(oldHarness.host, OWNER, { device: "dev-join", path: "~/Aside/Export" }),
    ).rejects.toBeInstanceOf(FeatureMissingError);
    expect(listExportTargets(oldHarness.db)).toEqual([]);
    const target = insertExportTarget(oldHarness.db, {
      id: newExportTargetId(),
      deviceId: "dev-join",
      rootPath: "~/Aside/Export",
      label: "aside",
      createdAt: clock.now,
    });
    await expect(runExportTarget(oldHarness.host, target)).rejects.toBeInstanceOf(FeatureMissingError);
    await expect(runMemoryExports(oldHarness.host, OWNER, {})).rejects.toBeInstanceOf(FeatureMissingError);
    expect(listExportTargets(oldHarness.db)[0]).toMatchObject({ status: "error" });
    expect(listExportTargets(oldHarness.db)[0]?.lastError).toContain("test-box");
    expect(oldPort.asks.every((ask) => ask.name === "memory.aside.status")).toBe(true);
    oldPort.supported.add("memory.export.put");
    const errored = listExportTargets(oldHarness.db)[0];
    if (errored === undefined) throw new Error("expected an export target");
    const missingFinish = await runExportTarget(oldHarness.host, errored).then(
      () => new Error("expected FeatureMissingError"),
      (error: unknown) => error,
    );
    expect(missingFinish).toBeInstanceOf(FeatureMissingError);
    expect((missingFinish as FeatureMissingError).missing).toEqual({
      side: "device",
      feature: "memory.export.finish",
      deviceName: "test-box",
    });
  });
});
