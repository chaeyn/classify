import type { DatabaseSync } from "node:sqlite";
import { parseRequestFrame, parseResult, type MethodName, type Params, type Result } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import { eventsAfter } from "../db/database.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { dispatch } from "../protocol/dispatch.js";
import { writeMemorySyncSetting } from "../settings/memory.js";
import { storeMemories } from "./capture.js";
import { reindexExternalFts } from "./external-store.js";
import { sweepExpiredMemory } from "./expiry.js";
import { consolidationDue } from "./consolidate.js";
import { insertMemoryRecord, getMemoryRecord, listMemoryRecords } from "./records.js";
import { BOT, openWorld, WORLD_NOW, type World } from "./world.test-util.js";

const worlds: World[] = [];

afterEach(() => {
  for (const world of worlds.splice(0)) world.db.close();
  removeTempDirs();
});

interface Harness {
  readonly world: World;
  readonly clock: { now: string };
  readonly services: Services;
}

async function makeHarness(now = WORLD_NOW): Promise<Harness> {
  const world = await openWorld();
  worlds.push(world);
  const clock = { now };
  const services = {
    db: world.db,
    dataDir: world.dataDir,
    now: () => new Date(clock.now),
    move: { assertAllows() {} },
  } as unknown as Services;
  return { world, clock, services };
}

const OWNER: Caller = { kind: "local" };
const BOT_CALLER: Caller = {
  kind: "bot",
  botId: BOT,
  conversationId: "conv-main",
  turnId: "missing-turn",
  orchestrator: false,
};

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

function seedDeviceAndStores(db: DatabaseSync): void {
  db.prepare("INSERT INTO devices (id, name, kind) VALUES ('dev-1', 'test-box', 'joined')").run();
  db.prepare(
    `INSERT INTO memory_external_sources (
      id, kind, label, device_id, root_path, include_json, exclude_json, enabled, status,
      last_sync_at, last_error, file_count, chunk_count, blocked_secret_count, created_at, updated_at
    ) VALUES ('src_0123456789abcdef', 'folder', 'notes', 'dev-1', '~/Notes', '[]', '[]', 1, 'error',
      '2026-12-01T10:00:00.000Z', 'sync failed', 1, 1, 0, ?, ?)`,
  ).run(WORLD_NOW, WORLD_NOW);
  db.prepare(
    `INSERT INTO memory_external_documents (
      id, source_id, rel_path, ordinal, heading, content, content_hash, file_hash, mtime, size, updated_at
    ) VALUES ('xmd_0123456789abcdef', 'src_0123456789abcdef', 'notes.md', 0, 'Notes', 'Release runner is blue.', 'h1', 'f1', ?, 24, ?)`,
  ).run(WORLD_NOW, WORLD_NOW);
  db.prepare(
    `INSERT INTO memory_export_targets (
      id, device_id, root_path, label, status, last_export_at, last_error, created_at, updated_at
    ) VALUES ('ext_0123456789abcdef', 'dev-1', '~/Export', 'aside', 'error', '2026-12-01T11:00:00.000Z', 'export failed', ?, ?)`,
  ).run(WORLD_NOW, WORLD_NOW);
  db.prepare(
    `INSERT INTO memory_consolidation_runs (
      id, local_date, status, trigger, started_at, finished_at, source_conversation_ids_json,
      reviewed_record_ids_json, input_tokens, output_tokens, error, log_path, undone_at, created_at
    ) VALUES ('mcr_0123456789abcdef', '2026-11-30', 'completed', 'schedule', ?, ?, '[]', '[]', 0, 0, NULL, NULL, NULL, ?)`,
  ).run("2026-12-01T07:00:00.000Z", "2026-12-01T08:30:00.000Z", WORLD_NOW);
}

describe("memory status, health, and rebuild", () => {
  it("reports health problems, chunk counts, and update timestamps, and reindex writes lastRebuiltAt", async () => {
    const h = await makeHarness("2026-12-01T12:00:00.000Z");
    seedDeviceAndStores(h.world.db);
    insertMemoryRecord(h.world.db, {
      id: "mem_0123456789abcdef",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Staging host is heron-box.",
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T09:00:00.000Z",
    });
    const status = await ok(h, "memory.status", {});
    expect(status.chunkCount).toBe(1);
    expect(status.lastUpdatedAt).toBe("2026-12-01T11:00:00.000Z");
    expect(status.lastRebuiltAt).toBeNull();
    expect(status.health).toEqual({
      ok: false,
      problems: [
        { code: "index_stale", count: 1 },
        { code: "source_error", count: 1 },
        { code: "export_error", count: 1 },
      ],
    });

    reindexExternalFts(h.world.db);
    h.world.db.prepare("DELETE FROM memory_records_fts").run();
    h.world.db.prepare("UPDATE memory_external_sources SET status = 'idle'").run();
    h.world.db.prepare("UPDATE memory_export_targets SET status = 'idle'").run();
    const healed = await ok(h, "memory.status", {});
    expect(healed.health).toEqual({ ok: false, problems: [{ code: "index_stale", count: 1 }] });

    const reindexed = await ok(h, "memory.reindex", {});
    expect(reindexed.rebuiltAt).toBe("2026-12-01T12:00:00.000Z");
    expect(reindexed.indexed).toBe(1);
    const after = await ok(h, "memory.status", {});
    expect(after.health).toEqual({ ok: true, problems: [] });
    expect(after.lastRebuiltAt).toBe("2026-12-01T12:00:00.000Z");
    expect(after.lastUpdatedAt).toBe("2026-12-01T12:00:00.000Z");
    expect(after.chunkCount).toBe(1);
  });
});

describe("memory tree and search", () => {
  it("counts active, pending, archived, and active kinds per scope", async () => {
    const h = await makeHarness();
    const db = h.world.db;
    insertMemoryRecord(db, { scopeKind: "global", scopeRef: "default", kind: "fact", summary: "Global fact." });
    insertMemoryRecord(db, { scopeKind: "global", scopeRef: "default", kind: "decision", summary: "Global decision." });
    insertMemoryRecord(db, { scopeKind: "global", scopeRef: "default", kind: "fact", summary: "Pending fact.", status: "pending_review" });
    insertMemoryRecord(db, { scopeKind: "global", scopeRef: "default", kind: "fact", summary: "Retired fact.", status: "retired", retireReason: "user_asked" });
    insertMemoryRecord(db, { scopeKind: "global", scopeRef: "default", kind: "fact", summary: "Expired fact.", status: "expired" });
    insertMemoryRecord(db, { scopeKind: "bot", scopeRef: BOT, botId: BOT, kind: "procedure", summary: "Bot procedure." });
    insertMemoryRecord(db, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "fact",
      summary: "Lazily expired fact.",
      expiresAt: "2026-11-01T00:00:00.000Z",
    });
    const tree = await ok(h, "memory.tree", {});
    expect(tree.scopes).toEqual([
      {
        scopeKind: "global",
        scopeRef: "default",
        active: 2,
        pendingReview: 1,
        archived: 2,
        byKind: { fact: 1, decision: 1, preference: 0, procedure: 0, episode: 0 },
      },
      {
        scopeKind: "bot",
        scopeRef: BOT,
        active: 1,
        pendingReview: 0,
        archived: 1,
        byKind: { fact: 0, decision: 0, preference: 0, procedure: 1, episode: 0 },
      },
    ]);
  });

  it("ranks native results first, filters statuses and scopes, searches only enabled sources, and paginates with an opaque cursor", async () => {
    const h = await makeHarness();
    const db = h.world.db;
    seedDeviceAndStores(db);
    db.prepare("UPDATE memory_external_sources SET status = 'idle'").run();
    db.prepare("UPDATE memory_export_targets SET status = 'idle'").run();
    insertMemoryRecord(db, {
      id: "mem_1111111111111111",
      scopeKind: "global",
      scopeRef: "default",
      kind: "decision",
      summary: "Release runner uses the blue cluster.",
      createdAt: WORLD_NOW,
      updatedAt: WORLD_NOW,
    });
    insertMemoryRecord(db, {
      id: "mem_2222222222222222",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Release runner moves on Thursday.",
      createdAt: WORLD_NOW,
      updatedAt: WORLD_NOW,
    });
    insertMemoryRecord(db, {
      id: "mem_3333333333333333",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Release runner notes are short.",
      createdAt: WORLD_NOW,
      updatedAt: WORLD_NOW,
    });
    insertMemoryRecord(db, {
      id: "mem_4444444444444444",
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "fact",
      summary: "Release runner is named comet.",
      createdAt: WORLD_NOW,
      updatedAt: WORLD_NOW,
    });
    insertMemoryRecord(db, {
      id: "mem_5555555555555555",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Old release runner.",
      status: "superseded",
      createdAt: WORLD_NOW,
      updatedAt: WORLD_NOW,
    });
    insertMemoryRecord(db, {
      id: "mem_6666666666666666",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Release runner waits.",
      status: "pending_review",
      createdAt: WORLD_NOW,
      updatedAt: WORLD_NOW,
    });
    insertMemoryRecord(db, {
      id: "mem_7777777777777777",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Expired release runner.",
      expiresAt: "2026-11-01T00:00:00.000Z",
      createdAt: WORLD_NOW,
      updatedAt: WORLD_NOW,
    });
    db.prepare(
      `INSERT INTO memory_external_sources (
        id, kind, label, device_id, root_path, include_json, exclude_json, enabled, status,
        file_count, chunk_count, blocked_secret_count, created_at, updated_at
      ) VALUES ('src_9999999999999999', 'folder', 'disabled', 'dev-1', '~/Disabled', '[]', '[]', 0, 'idle', 1, 1, 0, ?, ?)`,
    ).run(WORLD_NOW, WORLD_NOW);
    db.prepare(
      `INSERT INTO memory_external_documents (
        id, source_id, rel_path, ordinal, heading, content, content_hash, file_hash, mtime, size, updated_at
      ) VALUES ('xmd_9999999999999999', 'src_9999999999999999', 'disabled.md', 0, '', 'Release runner disabled note.', 'h', 'f', ?, 30, ?)`,
    ).run(WORLD_NOW, WORLD_NOW);
    reindexExternalFts(db);

    const native = await ok(h, "memory.search", { query: "release runner", limit: 20 });
    expect(native.records.map((record) => record.id).slice(0, 2)).toEqual(["mem_1111111111111111", "mem_2222222222222222"]);
    expect(native.records.map((record) => record.id)).not.toContain("mem_5555555555555555");
    expect(native.records.map((record) => record.id)).not.toContain("mem_6666666666666666");
    expect(native.records.map((record) => record.id)).not.toContain("mem_7777777777777777");
    expect(native.external.map((hit) => hit.id)).toEqual(["xmd_0123456789abcdef"]);

    const scoped = await ok(h, "memory.search", { query: "release runner", scopeKind: "bot", scopeRef: BOT });
    expect(scoped.records.map((record) => record.id)).toEqual(["mem_4444444444444444"]);

    const archived = await ok(h, "memory.search", { query: "release runner", status: "archived" });
    expect(archived.records.map((record) => record.id).sort()).toEqual(["mem_5555555555555555", "mem_7777777777777777"].sort());
    expect(archived.external).toEqual([]);

    const pending = await ok(h, "memory.search", { query: "release runner", status: "pending_review" });
    expect(pending.records.map((record) => record.id)).toEqual(["mem_6666666666666666"]);
    expect(pending.external).toEqual([]);

    const all = await ok(h, "memory.search", { query: "release runner", status: "all" });
    expect(all.records.map((record) => record.id)).toContain("mem_5555555555555555");
    expect(all.external.map((hit) => hit.id)).toEqual(["xmd_0123456789abcdef"]);

    const page1 = await ok(h, "memory.search", { query: "release runner", limit: 2 });
    expect(page1.records).toHaveLength(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeDefined();
    expect(Buffer.from(page1.nextCursor ?? "", "base64url").toString("utf8")).not.toContain("release");
    const page2 = await ok(h, "memory.search", { query: "release runner", limit: 2, cursor: page1.nextCursor ?? "" });
    const ids = [...page1.records, ...page2.records].map((record) => record.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(["mem_1111111111111111", "mem_2222222222222222", "mem_3333333333333333", "mem_4444444444444444"]));
    const page3 = await ok(h, "memory.search", { query: "release runner", limit: 2, cursor: page2.nextCursor ?? "" });
    expect(page3.hasMore).toBe(false);
    expect(page3.records).toEqual([]);
    expect(page3.external.map((hit) => hit.id)).toEqual(["xmd_0123456789abcdef"]);

    expect((await fails(h, "memory.search", { query: "release" }, BOT_CALLER)).code).toBe("forbidden");
    expect((await fails(h, "memory.tree", {}, BOT_CALLER)).code).toBe("forbidden");
    expect((await fails(h, "memory.search", { query: "release", cursor: "not-a-cursor" })).code).toBe("invalid_params");
  });

  it("reports the agent endpoint with a null HTTP URL when the listener is unknown", async () => {
    const h = await makeHarness();
    expect(await ok(h, "memory.agent.endpoint", {})).toEqual({
      stdio: { command: "classify", args: ["mcp", "serve"] },
      httpUrl: null,
    });
    const withListener = { ...h.services, listener: { host: "::1", port: () => 8787 } } as Services;
    const parsed = parseRequestFrame({ id: 1, method: "memory.agent.endpoint", params: {} });
    if (!parsed.ok) throw new Error("params failed");
    const response = await dispatch(withListener, OWNER, parsed.value);
    expect(response.ok && response.result).toEqual({
      stdio: { command: "classify", args: ["mcp", "serve"] },
      httpUrl: "http://[::1]:8787/mcp",
    });
    expect((await fails(h, "memory.agent.endpoint", {}, BOT_CALLER)).code).toBe("forbidden");
  });
});

describe("memory settings and retention", () => {
  it("reads and updates settings, emits a settings event, and applies keepDays to new records", async () => {
    const h = await makeHarness("2026-12-01T09:00:00.000Z");
    expect(await ok(h, "memory.settings.get", {})).toEqual({ autoGenerate: true, keepDays: null });
    const updated = await ok(h, "memory.settings.update", { autoGenerate: false, keepDays: 30 });
    expect(updated).toEqual({ autoGenerate: false, keepDays: 30 });
    const events = h.world.db.prepare("SELECT type, ref FROM events ORDER BY seq").all();
    expect(events[events.length - 1]).toEqual({ type: "settings", ref: "memory" });
    expect(eventsAfter(h.world.db, 0).some((event) => event.type === "settings" && event.ref === "memory")).toBe(true);

    const standard = await ok(h, "memory.save", { summary: "Standard fact.", kind: "fact", retention: "standard" }, OWNER);
    expect(standard.record.expiresAt).toBe("2026-12-31T09:00:00.000Z");
    expect(standard.record.reviewDueAt).toBeNull();
    const episode = await ok(h, "memory.save", { summary: "An episode.", kind: "episode" }, OWNER);
    expect(episode.record.expiresAt).toBe("2026-12-31T09:00:00.000Z");
    expect(episode.record.reviewDueAt).toBeNull();
    const durable = await ok(h, "memory.save", { summary: "Durable fact.", kind: "fact" }, OWNER);
    expect(durable.record.expiresAt).toBeNull();
    const pinned = await ok(h, "memory.save", { summary: "Pinned standard.", kind: "fact", retention: "standard", pinned: true }, OWNER);
    expect(pinned.record.expiresAt).toBeNull();
    expect((await fails(h, "memory.settings.get", {}, BOT_CALLER)).code).toBe("forbidden");
  });

  it("sweeps older unpinned standard records idempotently without touching durable, volatile, or pinned records", async () => {
    const h = await makeHarness("2026-12-01T09:00:00.000Z");
    const db = h.world.db;
    const old = "2026-10-01T00:00:00.000Z";
    insertMemoryRecord(db, { id: "mem_0101010101010101", scopeKind: "global", scopeRef: "default", kind: "fact", summary: "Old standard.", retention: "standard", createdAt: old, updatedAt: old });
    insertMemoryRecord(db, { id: "mem_0202020202020202", scopeKind: "global", scopeRef: "default", kind: "episode", summary: "Old episode.", retention: "standard", createdAt: old, updatedAt: old });
    insertMemoryRecord(db, { id: "mem_0303030303030303", scopeKind: "global", scopeRef: "default", kind: "fact", summary: "Old durable.", retention: "durable", createdAt: old, updatedAt: old });
    insertMemoryRecord(db, { id: "mem_0404040404040404", scopeKind: "global", scopeRef: "default", kind: "fact", summary: "Old volatile.", retention: "volatile", expiresAt: "2026-10-08T00:00:00.000Z", createdAt: old, updatedAt: old });
    insertMemoryRecord(db, { id: "mem_0505050505050505", scopeKind: "global", scopeRef: "default", kind: "fact", summary: "Old pinned.", retention: "standard", pinned: true, createdAt: old, updatedAt: old });
    insertMemoryRecord(db, { id: "mem_0606060606060606", scopeKind: "global", scopeRef: "default", kind: "fact", summary: "Recent standard.", retention: "standard", expiresAt: "2026-12-31T00:00:00.000Z", createdAt: "2026-11-25T00:00:00.000Z", updatedAt: "2026-11-25T00:00:00.000Z" });

    await ok(h, "memory.settings.update", { keepDays: 30 });
    expect(getMemoryRecord(db, "mem_0101010101010101")?.status).toBe("expired");
    expect(getMemoryRecord(db, "mem_0202020202020202")?.status).toBe("expired");
    expect(getMemoryRecord(db, "mem_0303030303030303")?.status).toBe("active");
    expect(getMemoryRecord(db, "mem_0404040404040404")?.status).toBe("active");
    expect(getMemoryRecord(db, "mem_0505050505050505")?.status).toBe("active");
    expect(getMemoryRecord(db, "mem_0606060606060606")?.status).toBe("active");
    expect(sweepExpiredMemory(db, new Date("2026-12-01T09:00:00.000Z"))).toBe(0);

    insertMemoryRecord(db, { id: "mem_0707070707070707", scopeKind: "global", scopeRef: "default", kind: "fact", summary: "Old standard two.", retention: "standard", createdAt: old, updatedAt: old });
    await ok(h, "memory.list", {});
    expect(getMemoryRecord(db, "mem_0707070707070707")?.status).toBe("expired");
    expect(listMemoryRecords(db, { status: "expired" })).toHaveLength(3);
  });

  it("sweeps before capture and changes status through status lazily without deleting records", async () => {
    const h = await makeHarness("2026-12-01T09:00:00.000Z");
    const db = h.world.db;
    insertMemoryRecord(db, { id: "mem_0808080808080808", scopeKind: "global", scopeRef: "default", kind: "fact", summary: "Old standard.", retention: "standard", createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z" });
    await ok(h, "memory.settings.update", { keepDays: 60 });
    expect(getMemoryRecord(db, "mem_0808080808080808")?.status).toBe("expired");

    insertMemoryRecord(db, { id: "mem_0909090909090909", scopeKind: "global", scopeRef: "default", kind: "fact", summary: "Older capture record.", retention: "standard", createdAt: "2026-09-01T00:00:00.000Z", updatedAt: "2026-09-01T00:00:00.000Z" });
    storeMemories(db, h.world.dataDir, BOT, [], [], new Date("2026-12-01T09:00:00.000Z"));
    expect(getMemoryRecord(db, "mem_0909090909090909")?.status).toBe("expired");
    expect(getMemoryRecord(db, "mem_0808080808080808")).not.toBeNull();
  });
});

describe("autoGenerate gating", () => {
  it("turns off scheduled consolidation but leaves manual runs available", async () => {
    const h = await makeHarness("2026-12-02T05:00:00.000Z");
    writeMemorySyncSetting(h.world.db, { dailyConsolidation: true });
    const afterSlot = new Date(2026, 11, 2, 5, 0, 0, 0);
    expect(consolidationDue(h.world.db, afterSlot)).toBe(true);
    await ok(h, "memory.settings.update", { autoGenerate: false });
    expect(consolidationDue(h.world.db, afterSlot)).toBe(false);
    expect(h.world.db.prepare("SELECT count(*) AS n FROM memory_consolidation_runs").get()).toEqual({ n: 0 });
    h.clock.now = "2026-12-02T05:01:00.000Z";
    const manual = await ok(h, "memory.consolidate.run", {});
    expect(manual.run?.status).toBe("skipped");
    expect(manual.run?.trigger).toBe("manual");
    expect(manual.historyRun?.trigger).toBe("manual");
    const status = await ok(h, "memory.consolidate.status", {});
    expect(status.enabled).toBe(false);
    expect(status.nextRunAt).toBeNull();
    expect(status.nextScheduledAt).toBeNull();
    expect(status.fastModel).toBe(false);
    expect(status.running).toBe(false);
    expect(status.lastHistoryRun?.id).toBe(manual.historyRun?.id);
  });
});
