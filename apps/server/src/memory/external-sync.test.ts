import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  FeatureMissingError,
  parseRequestFrame,
  parseResult,
  type DeviceParams,
  type DeviceRequestName,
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
import { defaultExternalIncludes, newExternalSourceId } from "./external.js";
import { readExternalSourceChunk, scanExternalSource, type ExternalWorld } from "./external-scan.js";
import { addMemorySource, listMemorySources } from "./external-service.js";
import { getExternalSource, insertExternalSource, listExternalDocuments } from "./external-store.js";
import { externalDeviceOnline, syncExternalSource, type ExternalDevicePort, type ExternalSyncHost } from "./external-sync.js";

const OWNER: Caller = { kind: "local" };
const clock = { now: "2026-12-29T10:00:00.000Z" };
const open: DatabaseSync[] = [];

afterEach(() => {
  for (const db of open.splice(0)) db.close();
  removeTempHomes();
});

interface Harness {
  readonly db: DatabaseSync;
  readonly home: string;
  readonly services: Services;
}

function makeHarness(): Harness {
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
  } as unknown as Services;
  return { db, home, services };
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

function seedPrimarySource(h: Harness): void {
  const root = join(h.home, "Aside");
  mkdirSync(join(root, "user"), { recursive: true });
  mkdirSync(join(root, "work", "episodic"), { recursive: true });
  writeFileSync(join(root, "MEMORY.md"), "# Memory\n\nStaging host is heron-box.\n");
  writeFileSync(join(root, "user", "notes.md"), "# Notes\n\nRelease train is on Thursday.\n\nSecond note about the release.\n");
  writeFileSync(join(root, "work", "episodic", "old.md"), "Old episodic note.\n");
  writeFileSync(join(root, "user", ".hidden.md"), "Hidden note.\n");
  writeFileSync(join(root, "user", "secret.md"), "password = hunter2\n");
}

describe("external memory source sync and RPC", () => {
  it("adds a primary device source, syncs chunks, updates and deletes, rebuilds FTS, and removes it", async () => {
    const h = makeHarness();
    seedPrimarySource(h);
    const added = await ok(h, "memory.source.add", { kind: "aside", device: "dev-primary", path: "~/Aside" });
    expect(added.source.id).toMatch(/^src_[0-9a-f]{16}$/);
    expect(added.source).toMatchObject({
      kind: "aside",
      label: "aside",
      deviceId: "dev-primary",
      rootPath: "~/Aside",
      include: [...defaultExternalIncludes("aside")],
      exclude: [],
      status: "idle",
      deviceOnline: true,
      lastAttemptAt: clock.now,
      lastSyncAt: clock.now,
      lastError: null,
      fileCount: 2,
      blockedSecretCount: 1,
    });
    expect(added.source.chunkCount).toBeGreaterThanOrEqual(3);
    const sourceId = added.source.id;
    const docs = listExternalDocuments(h.db, sourceId);
    expect(docs.map((doc) => doc.relPath).sort()).toEqual(["MEMORY.md", "user/notes.md", "user/notes.md"]);
    expect(docs.every((doc) => doc.id.startsWith("xmd_"))).toBe(true);
    expect(docs.some((doc) => doc.content.includes("heron-box"))).toBe(true);
    expect(docs.some((doc) => doc.content.includes("hunter2"))).toBe(false);
    expect(docs.some((doc) => doc.relPath.includes("episodic"))).toBe(false);
    expect(docs.some((doc) => doc.relPath.includes(".hidden"))).toBe(false);
    expect(h.db.prepare("SELECT count(*) AS n FROM memory_records").get()).toEqual({ n: 0 });
    const ftsHits = h.db.prepare("SELECT chunk_id FROM memory_external_fts WHERE memory_external_fts MATCH 'heron'").all();
    expect(ftsHits.length).toBe(1);
    expect(JSON.stringify(ftsHits)).not.toContain("hunter2");

    const listed = await ok(h, "memory.source.list", {});
    expect(listed.sources.map((source) => source.id)).toEqual([sourceId]);

    writeFileSync(join(h.home, "Aside", "MEMORY.md"), "# Memory\n\nStaging host is otter-box.\n");
    writeFileSync(join(h.home, "Aside", "user", "extra.md"), "# Extra\n\nRelease checklist lives in docs.\n");
    writeFileSync(join(h.home, "Aside", "user", "notes.md"), "# Notes\n\nRelease train moved to Friday.\n");
    clock.now = "2026-12-29T10:05:00.000Z";
    const synced = await ok(h, "memory.source.sync", { id: sourceId });
    expect(synced.sources[0]).toMatchObject({ status: "idle", lastSyncAt: clock.now, fileCount: 3 });
    const updated = listExternalDocuments(h.db, sourceId);
    expect(updated.some((doc) => doc.content.includes("otter-box"))).toBe(true);
    expect(updated.some((doc) => doc.content.includes("heron-box"))).toBe(false);
    expect(updated.some((doc) => doc.content.includes("Friday"))).toBe(true);
    expect(updated.some((doc) => doc.content.includes("Thursday"))).toBe(false);
    expect(h.db.prepare("SELECT chunk_id FROM memory_external_fts WHERE memory_external_fts MATCH 'heron'").all()).toEqual([]);
    expect(h.db.prepare("SELECT chunk_id FROM memory_external_fts WHERE memory_external_fts MATCH 'otter'").all().length).toBe(1);

    h.db.exec("DELETE FROM memory_external_fts;");
    await ok(h, "memory.reindex", {});
    expect(h.db.prepare("SELECT count(*) AS n FROM memory_external_fts").get()).toEqual({ n: updated.length });
    expect(h.db.prepare("SELECT chunk_id FROM memory_external_fts WHERE memory_external_fts MATCH 'otter'").all().length).toBe(1);

    const removed = await ok(h, "memory.source.remove", { id: sourceId });
    expect(removed).toEqual({ id: sourceId });
    expect(listExternalDocuments(h.db, sourceId)).toEqual([]);
    expect(h.db.prepare("SELECT count(*) AS n FROM memory_external_fts").get()).toEqual({ n: 0 });
    expect(await fails(h, "memory.source.remove", { id: sourceId })).toMatchObject({ code: "not_found" });
  });

  it("refuses bots, Workers, and automated callers for source methods", async () => {
    const h = makeHarness();
    seedPrimarySource(h);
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
      expect((await fails(h, "memory.source.add", { kind: "aside", device: "dev-primary", path: "~/Aside" }, caller)).code).toBe("forbidden");
      expect((await fails(h, "memory.source.list", {}, caller)).code).toBe("forbidden");
      expect((await fails(h, "memory.source.remove", { id: "src_0123456789abcdef" }, caller)).code).toBe("forbidden");
      expect((await fails(h, "memory.source.sync", {}, caller)).code).toBe("forbidden");
    }
    expect(() => listMemorySources(h.services, worker)).toThrow(MethodError);
    expect(() => listMemorySources(h.services, automated)).toThrow(MethodError);
  });

  it("keeps an offline joined device untouched and reports last sync time", async () => {
    const h = makeHarness();
    const deviceHome = tempHome();
    const root = join(deviceHome.home, "Aside");
    mkdirSync(join(root, "user"), { recursive: true });
    writeFileSync(join(root, "MEMORY.md"), "# Memory\n\nStaging host is heron-box.\n");
    const world: ExternalWorld = { env: {}, home: deviceHome.home };
    let online = true;
    const supported = new Set(["memory.aside.status", "memory.source.scan", "memory.source.read"]);
    const asks: string[] = [];
    const port = {
      online: () => online,
      supports: (_device: string, name: DeviceRequestName) => supported.has(name),
      ask: async (_device: string, name: DeviceRequestName, params: unknown) => {
        asks.push(name);
        if (name === "memory.aside.status") return { installed: true, version: "261218" };
        if (name === "memory.source.scan") return scanExternalSource(world, params as DeviceParams<"memory.source.scan">);
        return readExternalSourceChunk(world, params as DeviceParams<"memory.source.read">);
      },
    } as ExternalDevicePort;
    const host: ExternalSyncHost = { db: h.db, now: () => new Date(clock.now), port };
    const source = insertExternalSource(h.db, {
      id: newExternalSourceId(),
      kind: "aside",
      label: "aside",
      deviceId: "dev-join",
      rootPath: "~/Aside",
      include: defaultExternalIncludes("aside"),
      exclude: [],
      createdAt: clock.now,
    });
    const synced = await syncExternalSource(host, source);
    expect(synced.status).toBe("idle");
    expect(synced.fileCount).toBe(1);
    expect(synced.lastSyncAt).toBe(clock.now);
    expect(listExternalDocuments(h.db, source.id).length).toBeGreaterThan(0);
    expect(externalDeviceOnline(host, synced)).toBe(true);
    expect(asks).toEqual(["memory.aside.status", "memory.source.scan", "memory.source.read"]);

    asks.length = 0;
    online = false;
    clock.now = "2026-12-29T10:10:00.000Z";
    const offline = await syncExternalSource(host, getExternalSource(h.db, source.id) ?? synced);
    expect(externalDeviceOnline(host, offline)).toBe(false);
    expect(offline.lastSyncAt).toBe("2026-12-29T10:00:00.000Z");
    expect(listExternalDocuments(h.db, source.id).length).toBeGreaterThan(0);
    expect(asks).toEqual([]);

    asks.length = 0;
    online = true;
    supported.clear();
    const unsupported = await syncExternalSource(host, offline);
    expect(unsupported.status).toBe("idle");
    expect(unsupported.lastSyncAt).toBe("2026-12-29T10:00:00.000Z");
    expect(asks).toEqual([]);

    supported.add("memory.aside.status");
    const missing = await syncExternalSource(host, offline).then(
      () => new Error("expected FeatureMissingError"),
      (reason: unknown) => reason,
    );
    expect(missing).toBeInstanceOf(FeatureMissingError);
    expect((missing as FeatureMissingError).message).toContain("test-box");
    expect(asks).toEqual(["memory.aside.status"]);
    expect(getExternalSource(h.db, source.id)?.status).toBe("error");
    expect(listExternalDocuments(h.db, source.id).length).toBeGreaterThan(0);
  });

  it("refuses a root with an export marker and duplicate source roots", async () => {
    const h = makeHarness();
    const exportRoot = join(h.home, "Export");
    mkdirSync(exportRoot, { recursive: true });
    writeFileSync(join(exportRoot, ".classify-export.json"), "{}\n");
    writeFileSync(join(exportRoot, "MEMORY.md"), "# Memory\n\nNever indexed.\n");
    const refused = await fails(h, "memory.source.add", { kind: "aside", device: "dev-primary", path: "~/Export" });
    expect(refused.code).toBe("conflict");
    expect(refused.message).toContain("export folder");
    expect((await ok(h, "memory.source.list", {})).sources).toEqual([]);

    seedPrimarySource(h);
    await ok(h, "memory.source.add", { kind: "aside", device: "dev-primary", path: "~/Aside" });
    expect((await fails(h, "memory.source.add", { kind: "aside", device: "dev-primary", path: "~/Aside" })).code).toBe("conflict");
    expect((await fails(h, "memory.source.add", { kind: "aside", device: "dev-primary", path: "~/Aside", include: ["../outside"] })).code).toBe("invalid_params");
  });

  it("keeps a changed chunk out of the index when the primary secret screen matches", async () => {
    const h = makeHarness();
    seedPrimarySource(h);
    const added = await ok(h, "memory.source.add", { kind: "aside", device: "dev-primary", path: "~/Aside" });
    expect(added.source.blockedSecretCount).toBe(1);
    writeFileSync(join(h.home, "Aside", "user", "secret.md"), "token = new-secret-value\n");
    clock.now = "2026-12-29T10:20:00.000Z";
    const synced = await ok(h, "memory.source.sync", { id: added.source.id });
    expect(synced.sources[0]?.blockedSecretCount).toBe(1);
    expect(listExternalDocuments(h.db, added.source.id).some((doc) => doc.content.includes("new-secret"))).toBe(false);
    expect(JSON.stringify(await ok(h, "memory.source.list", {})).includes("new-secret")).toBe(false);
  });

  it("rejects source add for unknown devices and non-person callers", async () => {
    const h = makeHarness();
    expect((await fails(h, "memory.source.add", { kind: "aside", device: "missing", path: "~/Aside" })).code).toBe("not_found");
    const automated: Caller = {
      kind: "bot",
      botId: "scout",
      conversationId: "conv-main",
      turnId: "missing-turn",
      orchestrator: false,
    };
    await expect(addMemorySource(h.services, automated, { kind: "aside", device: "dev-primary", path: "~/Aside" })).rejects.toThrow(MethodError);
  });
});
