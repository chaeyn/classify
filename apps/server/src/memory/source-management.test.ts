import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  parseRequestFrame,
  parseResult,
  type DeviceParams,
  type DeviceRequestName,
  type DeviceResult,
  type MemoryProviderKind,
  type MethodName,
  type Params,
  type Result,
} from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { migrate, openDatabase } from "../db/database.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { dispatch } from "../protocol/dispatch.js";
import { writeMemorySyncSetting } from "../settings/memory.js";
import type { ExternalWorld } from "./external-scan.js";
import { readExternalSourceChunk, scanExternalSource } from "./external-scan.js";
import { listExternalDocuments } from "./external-store.js";
import type { ExternalDevicePort } from "./external-sync.js";

const OWNER: Caller = { kind: "local" };
const BOT_CALLER: Caller = {
  kind: "bot",
  botId: "scout",
  conversationId: "conv-main",
  turnId: "missing-turn",
  orchestrator: false,
};
const clock = { now: "2026-12-29T10:00:00.000Z" };
const open: DatabaseSync[] = [];

afterEach(() => {
  for (const db of open.splice(0)) db.close();
  removeTempHomes();
});

interface FakePort extends ExternalDevicePort {
  onlineFlag: boolean;
  installedFlag: boolean;
  probeKinds: readonly MemoryProviderKind[];
  readonly supported: Set<DeviceRequestName>;
  readonly asks: { readonly name: DeviceRequestName; readonly params: unknown }[];
}

interface Harness {
  readonly db: DatabaseSync;
  readonly home: string;
  readonly deviceHome: string;
  readonly port: FakePort;
  readonly services: Services;
}

const DEFAULT_KINDS: readonly MemoryProviderKind[] = [
  { kind: "aside", available: true, version: "261218", reason: null },
  { kind: "obsidian", available: true, version: "1.6.7", reason: null },
  { kind: "folder", available: true, version: null, reason: null },
  { kind: "file", available: true, version: null, reason: null },
];

function makeHarness(options: { readonly asideSync?: boolean; readonly supported?: readonly DeviceRequestName[] } = {}): Harness {
  clock.now = "2026-12-29T10:00:00.000Z";
  const { home } = tempHome();
  const device = tempHome();
  const db = openDatabase(join(home, "classify.db"));
  open.push(db);
  migrate(db);
  db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-primary', 'primary', 'primary', ?)").run(clock.now);
  db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-join', 'test-box', 'joined', ?)").run(clock.now);
  if (options.asideSync === true) writeMemorySyncSetting(db, { asideSync: true });
  const deviceWorld: ExternalWorld = { env: { HOME: device.home, PATH: "" }, home: device.home, platform: "linux" };
  const port: FakePort = {
    onlineFlag: true,
    installedFlag: true,
    probeKinds: DEFAULT_KINDS,
    supported: new Set<DeviceRequestName>(
      options.supported ?? ["memory.aside.status", "memory.source.scan", "memory.source.read"],
    ),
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
      if (name === "memory.source.probe") {
        return Promise.resolve({ kinds: port.probeKinds } as unknown as DeviceResult<N>);
      }
      if (name === "memory.source.scan") {
        return scanExternalSource(deviceWorld, params as DeviceParams<"memory.source.scan">) as Promise<DeviceResult<N>>;
      }
      if (name === "memory.source.read") {
        return readExternalSourceChunk(deviceWorld, params as DeviceParams<"memory.source.read">) as Promise<DeviceResult<N>>;
      }
      throw new Error(`unexpected device request ${name}`);
    },
  };
  const localWorld: ExternalWorld = { env: { HOME: home, PATH: "" }, home, platform: "linux" };
  const services = {
    db,
    dataDir: home,
    now: () => new Date(clock.now),
    runEnv: { HOME: home, PATH: "" },
    localWorld,
    port,
    move: { assertAllows() {} },
  } as unknown as Services;
  return { db, home, deviceHome: device.home, port, services };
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

async function fails<M extends MethodName>(h: Harness, method: M, params: Params<M>, caller: Caller = OWNER) {
  const response = await call(h, method, params, caller);
  if (response.ok) throw new Error(`${method} should fail`);
  return response;
}

describe("multi-kind external sources and enable toggle", () => {
  it("adds folder, obsidian, and file sources without Aside opt-in, browses indexed files, and clears the index when disabled", async () => {
    const h = makeHarness({ asideSync: false });
    const notes = join(h.home, "Notes");
    mkdirSync(join(notes, ".obsidian"), { recursive: true });
    mkdirSync(join(notes, "sub"), { recursive: true });
    writeFileSync(join(notes, "a.md"), "# A\n\nFirst paragraph.\n\nSecond paragraph.\n");
    writeFileSync(join(notes, "sub", "b.markdown"), "Release train is on Thursday.\n");
    writeFileSync(join(notes, ".obsidian", "workspace.md"), "Hidden by hard exclusion.\n");

    const folder = await ok(h, "memory.source.add", { kind: "folder", device: "dev-primary", path: "~/Notes" });
    expect(folder.source).toMatchObject({
      kind: "folder",
      label: "folder",
      include: [],
      exclude: [],
      enabled: true,
      status: "idle",
      fileCount: 2,
    });
    expect(folder.source.chunkCount).toBe(3);
    const files = await ok(h, "memory.source.tree", { sourceId: folder.source.id });
    expect(files.files).toEqual([
      expect.objectContaining({ path: "a.md", chunkCount: 2 }),
      expect.objectContaining({ path: "sub/b.markdown", chunkCount: 1 }),
    ]);
    const read = await ok(h, "memory.source.read", { sourceId: folder.source.id, path: "a.md" });
    expect(read).toMatchObject({ path: "a.md", markdown: "First paragraph.\n\nSecond paragraph.", truncated: false });
    expect(read.mtime).toBeTruthy();
    expect((await fails(h, "memory.source.read", { sourceId: folder.source.id, path: "missing.md" })).code).toBe("not_found");

    writeFileSync(join(h.home, ".config-obsidian-marker"), "");
    mkdirSync(join(h.home, ".config", "obsidian"), { recursive: true });
    writeFileSync(join(h.home, ".config", "obsidian", "obsidian.json"), "{}\n");
    const obsidianDir = join(h.home, "Vault");
    mkdirSync(obsidianDir, { recursive: true });
    writeFileSync(join(obsidianDir, "note.md"), "Vault note.\n");
    const obsidian = await ok(h, "memory.source.add", { kind: "obsidian", device: "dev-primary", path: "~/Vault" });
    expect(obsidian.source).toMatchObject({ kind: "obsidian", label: "obsidian", enabled: true, fileCount: 1 });

    const docsDir = join(h.home, "Docs");
    mkdirSync(docsDir, { recursive: true });
    const single = join(docsDir, "single.md");
    writeFileSync(single, "Release runner is blue.\n");
    const file = await ok(h, "memory.source.add", {
      kind: "file",
      device: "dev-primary",
      path: "~/Docs/single.md",
      include: ["ignored.md"],
      exclude: ["ignored/"],
    });
    expect(file.source).toMatchObject({ kind: "file", label: "file", include: [], exclude: [], enabled: true, fileCount: 1 });
    expect(listExternalDocuments(h.db, file.source.id).map((doc) => doc.relPath)).toEqual(["single.md"]);
    expect((await ok(h, "memory.source.tree", { sourceId: file.source.id })).files.map((entry) => entry.path)).toEqual(["single.md"]);
    expect((await fails(h, "memory.source.add", { kind: "file", device: "dev-primary", path: "~/Docs/notes.txt" })).code).toBe("invalid_params");

    const folderRecalled = await ok(h, "memory.recall", { query: "release train" }, OWNER);
    expect(folderRecalled.external?.map((hit) => hit.sourceId)).toContain(folder.source.id);
    const recalled = await ok(h, "memory.recall", { query: "release runner blue" }, OWNER);
    expect(recalled.external?.map((hit) => hit.sourceId)).toContain(file.source.id);

    const disabled = await ok(h, "memory.source.set", { id: file.source.id, enabled: false });
    expect(disabled.source).toMatchObject({ enabled: false, status: "idle", fileCount: 0, chunkCount: 0, lastError: null });
    expect(existsSync(single)).toBe(true);
    expect(listExternalDocuments(h.db, file.source.id)).toEqual([]);
    expect(h.db.prepare("SELECT count(*) AS n FROM memory_external_fts WHERE chunk_id IN (SELECT id FROM memory_external_documents WHERE source_id = ?)").get(file.source.id)).toEqual({ n: 0 });
    expect((await fails(h, "memory.source.tree", { sourceId: file.source.id })).code).toBe("not_found");
    expect((await fails(h, "memory.source.read", { sourceId: file.source.id, path: "single.md" })).code).toBe("not_found");
    expect((await fails(h, "memory.source.sync", { id: file.source.id })).code).toBe("conflict");
    expect((await ok(h, "memory.recall", { query: "release runner blue" }, OWNER)).external ?? []).toEqual([]);
    const syncAll = await ok(h, "memory.source.sync", {});
    expect(syncAll.sources.map((source) => source.id)).not.toContain(file.source.id);

    const enabled = await ok(h, "memory.source.set", { id: file.source.id, enabled: true });
    expect(enabled.source).toMatchObject({ enabled: true, fileCount: 1, chunkCount: 1 });
    expect((await ok(h, "memory.recall", { query: "release runner blue" }, OWNER)).external?.some((hit) => hit.sourceId === file.source.id)).toBe(true);
    expect((await fails(h, "memory.source.set", { id: file.source.id, enabled: false }, BOT_CALLER)).code).toBe("forbidden");
    expect((await fails(h, "memory.source.set", { id: "missing", enabled: false })).code).toBe("not_found");
  });

  it("rejects a missing Obsidian install on the primary device", async () => {
    const h = makeHarness();
    const vault = join(h.home, "Vault");
    mkdirSync(vault, { recursive: true });
    const refused = await fails(h, "memory.source.add", { kind: "obsidian", device: "dev-primary", path: "~/Vault" });
    expect(refused).toMatchObject({ code: "invalid_params", message: "Obsidian is not installed on primary." });
  });
});

describe("source provider detection, cache, and fallbacks", () => {
  it("calls the device probe once per cache window and refreshes after 60 seconds", async () => {
    const h = makeHarness({ supported: ["memory.source.probe", "memory.source.scan", "memory.source.read"] });
    const first = await ok(h, "memory.source.providers", { device: "dev-join" });
    expect(first.deviceId).toBe("dev-join");
    expect(first.checkedAt).toBe(clock.now);
    expect(first.kinds).toEqual(DEFAULT_KINDS);
    expect(h.port.asks.map((ask) => ask.name)).toEqual(["memory.source.probe"]);
    const second = await ok(h, "memory.source.providers", { device: "dev-join" });
    expect(second.kinds).toEqual(DEFAULT_KINDS);
    expect(h.port.asks).toHaveLength(1);

    clock.now = "2026-12-29T10:01:01.000Z";
    const refreshed = await ok(h, "memory.source.providers", { device: "dev-join" });
    expect(refreshed.checkedAt).toBe(clock.now);
    expect(h.port.asks).toHaveLength(2);
    expect((await fails(h, "memory.source.providers", { device: "dev-join" }, BOT_CALLER)).code).toBe("forbidden");

    mkdirSync(join(h.deviceHome, "Vault"), { recursive: true });
    writeFileSync(join(h.deviceHome, "Vault", "note.md"), "Joined vault note.\n");
    const obsidian = await ok(h, "memory.source.add", { kind: "obsidian", device: "dev-join", path: "~/Vault" });
    expect(obsidian.source).toMatchObject({ kind: "obsidian", enabled: true, fileCount: 1, lastSyncAt: clock.now });
    mkdirSync(join(h.deviceHome, "Docs"), { recursive: true });
    writeFileSync(join(h.deviceHome, "Docs", "single.md"), "Joined single file.\n");
    const file = await ok(h, "memory.source.add", { kind: "file", device: "dev-join", path: "~/Docs/single.md" });
    expect(file.source).toMatchObject({ kind: "file", enabled: true, fileCount: 1 });
    expect(listExternalDocuments(h.db, file.source.id).map((doc) => doc.relPath)).toEqual(["single.md"]);
  });

  it("refuses unavailable Aside or Obsidian on a joined device and accepts folder and file", async () => {
    const h = makeHarness({ asideSync: true, supported: ["memory.source.probe", "memory.source.scan", "memory.source.read"] });
    h.port.probeKinds = [
      { kind: "aside", available: false, version: null, reason: "not_installed" },
      { kind: "obsidian", available: false, version: null, reason: "not_installed" },
      { kind: "folder", available: true, version: null, reason: null },
      { kind: "file", available: true, version: null, reason: null },
    ];
    const aside = await fails(h, "memory.source.add", { kind: "aside", device: "dev-join", path: "~/Aside" });
    expect(aside).toMatchObject({ code: "invalid_params", message: "Aside is not installed on test-box." });
    const obsidian = await fails(h, "memory.source.add", { kind: "obsidian", device: "dev-join", path: "~/Vault" });
    expect(obsidian).toMatchObject({ code: "invalid_params", message: "Obsidian is not installed on test-box." });

    mkdirSync(join(h.deviceHome, "Notes"), { recursive: true });
    writeFileSync(join(h.deviceHome, "Notes", "note.md"), "Device note.\n");
    const folder = await ok(h, "memory.source.add", { kind: "folder", device: "dev-join", path: "~/Notes" });
    expect(folder.source).toMatchObject({ kind: "folder", enabled: true, fileCount: 1, lastSyncAt: clock.now });
  });

  it("falls back for an old online device to memory.aside.status or agent.report and marks obsidian unsupported", async () => {
    const h = makeHarness({ asideSync: true, supported: ["memory.aside.status", "memory.source.scan", "memory.source.read"] });
    const old = await ok(h, "memory.source.providers", { device: "dev-join" });
    expect(old.kinds).toEqual([
      { kind: "aside", available: true, version: "261218", reason: null },
      { kind: "obsidian", available: false, version: null, reason: "device_unsupported" },
      { kind: "folder", available: true, version: null, reason: null },
      { kind: "file", available: true, version: null, reason: null },
    ]);

    const noStatus = makeHarness({ asideSync: true, supported: ["memory.source.scan", "memory.source.read"] });
    noStatus.db
      .prepare("INSERT INTO agents (device_id, name, version, signed_in, connected, checked_at) VALUES ('dev-join', 'aside', '261218', 0, 1, ?)")
      .run(clock.now);
    const agentFallback = await ok(noStatus, "memory.source.providers", { device: "dev-join" });
    expect(agentFallback.kinds.find((kind) => kind.kind === "aside")).toEqual({
      kind: "aside",
      available: true,
      version: "261218",
      reason: null,
    });
    expect(noStatus.port.asks).toEqual([]);
  });

  it("reports device_offline for probing kinds when the joined device is offline", async () => {
    const h = makeHarness({ asideSync: true, supported: ["memory.source.probe", "memory.source.scan", "memory.source.read"] });
    h.port.onlineFlag = false;
    const providers = await ok(h, "memory.source.providers", { device: "dev-join" });
    expect(providers.kinds).toEqual([
      { kind: "aside", available: false, version: null, reason: "device_offline" },
      { kind: "obsidian", available: false, version: null, reason: "device_offline" },
      { kind: "folder", available: true, version: null, reason: null },
      { kind: "file", available: true, version: null, reason: null },
    ]);
    expect(h.port.asks).toEqual([]);
    const aside = await fails(h, "memory.source.add", { kind: "aside", device: "dev-join", path: "~/Aside" });
    expect(aside.code).toBe("invalid_params");
    expect(aside.message).toContain("offline");
    expect(aside.message).toContain("test-box");
    mkdirSync(join(h.deviceHome, "Notes"), { recursive: true });
    writeFileSync(join(h.deviceHome, "Notes", "note.md"), "Offline note.\n");
    const folder = await ok(h, "memory.source.add", { kind: "folder", device: "dev-join", path: "~/Notes" });
    expect(folder.source).toMatchObject({ status: "idle", deviceOnline: false, lastSyncAt: null });
  });
});
