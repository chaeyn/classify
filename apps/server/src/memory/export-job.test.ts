import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { DeviceParams, DeviceRequestName, DeviceResult } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { migrate, openDatabase } from "../db/database.js";
import type { Caller } from "../protocol/dispatch.js";
import { writeMemorySyncSetting } from "../settings/memory.js";
import { finishMemoryExport, putMemoryExportFile } from "./export-device.js";
import type { ExternalWorld } from "./external-scan.js";
import type { ExternalDevicePort, ExternalSyncHost } from "./external-sync.js";
import { startExportJob } from "./export-job.js";
import { insertExportTarget, newExportTargetId } from "./export-store.js";
import { runMemoryExports } from "./export-service.js";
import {
  approveMemory,
  correctMemory,
  retireMemory,
  restoreMemory,
  saveMemory,
  type MemoryHost,
} from "./service.js";
import { insertMemoryRecord } from "./records.js";

const OWNER: Caller = { kind: "local" };
const automated: Caller = {
  kind: "bot",
  botId: "scout",
  conversationId: "conv-main",
  turnId: "missing-turn",
  orchestrator: false,
};
const clock = { now: "2026-12-29T10:00:00.000Z" };
const open: DatabaseSync[] = [];
const running: { stop(): void }[] = [];

afterEach(() => {
  for (const job of running.splice(0)) job.stop();
  for (const db of open.splice(0)) db.close();
  removeTempHomes();
});

interface FakePort extends ExternalDevicePort {
  readonly asks: { readonly name: DeviceRequestName; readonly params: unknown }[];
  ask: <N extends DeviceRequestName>(device: string, name: N, params: DeviceParams<N>) => Promise<DeviceResult<N>>;
}

function makeWorld(): {
  readonly home: string;
  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly port: FakePort;
  readonly localWorld: ExternalWorld;
} {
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
  const deviceHome = tempHome();
  const world: ExternalWorld = { env: {}, home: deviceHome.home };
  const port: FakePort = {
    asks: [],
    online: () => true,
    supports: () => true,
    ask: <N extends DeviceRequestName>(_device: string, name: N, params: DeviceParams<N>): Promise<DeviceResult<N>> => {
      port.asks.push({ name, params });
      if (name === "memory.aside.status") return Promise.resolve({ installed: true, version: "261218" } as DeviceResult<N>);
      if (name === "memory.export.put") return putMemoryExportFile(world, params as DeviceParams<"memory.export.put">) as Promise<DeviceResult<N>>;
      if (name === "memory.export.finish") return finishMemoryExport(world, params as DeviceParams<"memory.export.finish">) as Promise<DeviceResult<N>>;
      throw new Error(`unexpected device request ${name}`);
    },
  };
  return { home, dataDir: home, db, port, localWorld };
}

async function waitFor(check: () => boolean, what: string, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function readIfExists(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

describe("memory export background job", () => {
  it("exports after save, correct, approve, retire, and restore writes", async () => {
    const { home, dataDir, db, localWorld } = makeWorld();
    insertExportTarget(db, {
      id: newExportTargetId(),
      deviceId: "dev-primary",
      rootPath: "~/Aside/Export",
      label: "aside",
      createdAt: clock.now,
    });
    const host: ExternalSyncHost = { db, now: () => new Date(clock.now), runEnv: { HOME: home }, localWorld };
    const memoryHost: MemoryHost = { db, dataDir, now: () => new Date(clock.now) };
    const job = startExportJob({ ...host, intervalMs: 3_600_000, coalesceMs: 15 });
    running.push(job);
    await job.runNow();
    const exportRoot = join(home, "Aside", "Export");
    const targetFile = join(exportRoot, "global", "default.md");
    await waitFor(() => existsSync(join(exportRoot, ".classify-export.json")), "the initial export marker");

    const saved = saveMemory(memoryHost, OWNER, { summary: "Saved active fact." });
    expect(saved.status).toBe("saved");
    await waitFor(() => readIfExists(targetFile).includes("Saved active fact."), "save export");

    const corrected = correctMemory(memoryHost, OWNER, { id: saved.record.id, summary: "Corrected active fact." });
    await waitFor(
      () => {
        const text = readIfExists(targetFile);
        return text.includes("Corrected active fact.") && !text.includes("Saved active fact.");
      },
      "correct export",
    );

    const pending = saveMemory(memoryHost, automated, { summary: "Pending review fact.", scopeKind: "global", scopeRef: "default" });
    expect(pending.status).toBe("pending_review");
    expect(readIfExists(targetFile)).not.toContain("Pending review fact.");
    approveMemory(memoryHost, OWNER, { id: pending.record.id });
    await waitFor(() => readIfExists(targetFile).includes("Pending review fact."), "approve export");

    retireMemory(memoryHost, OWNER, { id: corrected.record.id, reason: "user_asked" });
    await waitFor(() => !readIfExists(targetFile).includes("Corrected active fact."), "retire export");

    restoreMemory(memoryHost, OWNER, { id: corrected.record.id });
    await waitFor(() => readIfExists(targetFile).includes("Corrected active fact."), "restore export");
    job.stop();
    const textAtStop = readIfExists(targetFile);
    saveMemory(memoryHost, OWNER, { summary: "After stop fact." });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(readIfExists(targetFile)).toBe(textAtStop);
  });

  it("coalesces write triggers, skips unchanged background passes, verifies explicit runs, and stops cleanly", async () => {
    const { home, dataDir, db, port, localWorld } = makeWorld();
    const deviceHome = tempHome();
    const world: ExternalWorld = { env: {}, home: deviceHome.home };
    port.ask = <N extends DeviceRequestName>(_device: string, name: N, params: DeviceParams<N>): Promise<DeviceResult<N>> => {
      port.asks.push({ name, params });
      if (name === "memory.aside.status") return Promise.resolve({ installed: true, version: "261218" } as DeviceResult<N>);
      if (name === "memory.export.put") return putMemoryExportFile(world, params as DeviceParams<"memory.export.put">) as Promise<DeviceResult<N>>;
      if (name === "memory.export.finish") return finishMemoryExport(world, params as DeviceParams<"memory.export.finish">) as Promise<DeviceResult<N>>;
      throw new Error(`unexpected device request ${name}`);
    };
    const target = insertExportTarget(db, {
      id: newExportTargetId(),
      deviceId: "dev-join",
      rootPath: "~/Aside/Export",
      label: "aside",
      createdAt: clock.now,
    });
    const host: ExternalSyncHost = {
      db,
      now: () => new Date(clock.now),
      runEnv: { HOME: home },
      port,
      localWorld,
    };
    const memoryHost: MemoryHost = { db, dataDir, now: () => new Date(clock.now) };
    const job = startExportJob({ ...host, intervalMs: 3_600_000, coalesceMs: 30 });
    running.push(job);
    await job.runNow();
    const exportRoot = join(deviceHome.home, "Aside", "Export");
    const targetFile = join(exportRoot, "global", "default.md");
    await waitFor(() => existsSync(join(exportRoot, ".classify-export.json")), "the initial export marker");
    const initialRow = db
      .prepare("SELECT manifest_hash FROM memory_export_targets WHERE id = ?")
      .get(target.id) as { manifest_hash: string | null } | undefined;
    const initialHash = initialRow?.manifest_hash ?? null;
    port.asks.length = 0;

    saveMemory(memoryHost, OWNER, { summary: "First coalesced fact." });
    saveMemory(memoryHost, OWNER, { summary: "Second coalesced fact." });
    await waitFor(
      () => {
        const text = readIfExists(targetFile);
        const row = db
          .prepare("SELECT status, manifest_hash FROM memory_export_targets WHERE id = ?")
          .get(target.id) as { status: string; manifest_hash: string | null } | undefined;
        return (
          text.includes("First coalesced fact.") &&
          text.includes("Second coalesced fact.") &&
          row?.status === "idle" &&
          row.manifest_hash !== initialHash
        );
      },
      "the coalesced export",
    );
    expect(port.asks.map((ask) => ask.name)).toEqual([
      "memory.aside.status",
      "memory.export.put",
      "memory.export.finish",
    ]);
    const markerBefore = readFileSync(join(exportRoot, ".classify-export.json"), "utf8");
    const lastExportAt = "2026-12-29T10:00:00.000Z";

    port.asks.length = 0;
    clock.now = "2026-12-29T10:05:00.000Z";
    await job.runNow();
    expect(port.asks.map((ask) => ask.name)).toEqual(["memory.aside.status"]);
    const unchanged = db.prepare("SELECT last_export_at FROM memory_export_targets WHERE id = ?").get(target.id);
    expect(unchanged).toEqual({ last_export_at: lastExportAt });

    port.asks.length = 0;
    const verified = await runMemoryExports(host, OWNER, {});
    expect(port.asks.map((ask) => ask.name)).toEqual([
      "memory.aside.status",
      "memory.export.put",
      "memory.export.finish",
    ]);
    expect(verified.targets[0]).toMatchObject({ status: "idle", lastExportAt: "2026-12-29T10:05:00.000Z" });
    expect(readFileSync(join(exportRoot, ".classify-export.json"), "utf8")).toBe(markerBefore);

    job.stop();
    job.stop();
    port.asks.length = 0;
    saveMemory(memoryHost, OWNER, { summary: "After stop fact." });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(port.asks).toEqual([]);
    expect(readIfExists(targetFile)).not.toContain("After stop fact.");
  });

  it("runs periodically and stops cleanly", async () => {
    const { home, db, localWorld } = makeWorld();
    insertExportTarget(db, {
      id: newExportTargetId(),
      deviceId: "dev-primary",
      rootPath: "~/Aside/Export",
      label: "aside",
      createdAt: clock.now,
    });
    insertMemoryRecord(db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Initial periodic fact.",
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    const host: ExternalSyncHost = { db, now: () => new Date(clock.now), runEnv: { HOME: home }, localWorld };
    const job = startExportJob({ ...host, intervalMs: 40, coalesceMs: 10 });
    running.push(job);
    const exportRoot = join(home, "Aside", "Export");
    const targetFile = join(exportRoot, "global", "default.md");
    await waitFor(() => readIfExists(targetFile).includes("Initial periodic fact."), "the initial export");

    clock.now = "2026-12-29T10:10:00.000Z";
    insertMemoryRecord(db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Periodic update fact.",
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    await waitFor(() => readIfExists(targetFile).includes("Periodic update fact."), "the periodic export");
    job.stop();
    clock.now = "2026-12-29T10:15:00.000Z";
    insertMemoryRecord(db, {
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "After stop periodic fact.",
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    await new Promise((resolve) => setTimeout(resolve, 140));
    expect(readIfExists(targetFile)).not.toContain("After stop periodic fact.");
    await job.runNow();
    expect(readIfExists(targetFile)).not.toContain("After stop periodic fact.");
  });
});
