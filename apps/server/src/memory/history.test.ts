import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parseRequestFrame, parseResult, type MethodName, type Params, type Result } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { dispatch } from "../protocol/dispatch.js";
import { runMemoryConsolidation, type ConsolidationModel } from "./consolidate.js";
import { insertExtractionRun } from "./history.js";
import { ask, openWorld, WORLD_NOW, type World } from "./world.test-util.js";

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

async function makeHarness(now = "2026-12-02T12:00:00.000Z"): Promise<Harness> {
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
  botId: "scout",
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

function insertConsolidationRun(
  db: DatabaseSync,
  input: {
    readonly id: string;
    readonly localDate: string;
    readonly status: string;
    readonly trigger: string;
    readonly startedAt: string;
    readonly finishedAt: string | null;
    readonly error: string | null;
    readonly undoneAt: string | null;
    readonly logPath: string | null;
  },
): void {
  db.prepare(
    `INSERT INTO memory_consolidation_runs (
       id, local_date, status, trigger, started_at, finished_at, window_start, window_end,
       source_conversation_ids_json, reviewed_record_ids_json, input_tokens, output_tokens,
       error, log_path, undone_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, '[]', '[]', 0, 0, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.localDate,
    input.status,
    input.trigger,
    input.startedAt,
    input.finishedAt,
    input.error,
    input.logPath,
    input.undoneAt,
    input.startedAt,
  );
}

function insertChange(db: DatabaseSync, runId: string, seq: number, op: string, recordId: string): void {
  db.prepare(
    `INSERT INTO memory_consolidation_changes (
       id, run_id, seq, op, record_id, related_record_id, source_turn_ids_json,
       before_json, after_json, applied, undone_at, created_at
     ) VALUES (?, ?, ?, ?, ?, NULL, '[]', NULL, NULL, 1, NULL, ?)`,
  ).run(`mch_${String(seq).padStart(16, "0")}`, runId, seq, op, recordId, WORLD_NOW);
}

function seedHistory(db: DatabaseSync): void {
  insertExtractionRun(db, {
    id: "mer_1111111111111111",
    botId: "scout",
    conversationId: "conv-main",
    turnId: "turn-1",
    status: "completed",
    startedAt: "2026-12-01T10:00:00.000Z",
    finishedAt: "2026-12-01T10:00:05.000Z",
    added: 2,
    retired: 1,
    capped: null,
    error: null,
  });
  insertExtractionRun(db, {
    id: "mer_2222222222222222",
    botId: "scout",
    conversationId: "conv-main",
    turnId: "turn-2",
    status: "failed",
    startedAt: "2026-12-02T08:00:00.000Z",
    finishedAt: "2026-12-02T08:00:01.000Z",
    added: 0,
    retired: 0,
    capped: null,
    error: "rate limited",
  });
  insertConsolidationRun(db, {
    id: "mcr_1111111111111111",
    localDate: "2026-12-02",
    status: "completed",
    trigger: "manual",
    startedAt: "2026-12-02T09:00:00.000Z",
    finishedAt: "2026-12-02T09:00:04.000Z",
    error: null,
    undoneAt: null,
    logPath: "memory/consolidation/2026-12-02.md",
  });
  const changes: readonly (readonly [string, string])[] = [
    ["add", "mem_a1b2c3d4e5f60718"],
    ["add", "mem_a1b2c3d4e5f60718"],
    ["merge", "mem_a1b2c3d4e5f60718"],
    ["supersede", "mem_a1b2c3d4e5f60718"],
    ["normalize_date", "mem_a1b2c3d4e5f60718"],
    ["pending_supersede", "mem_a1b2c3d4e5f60718"],
  ];
  changes.forEach(([op, recordId], index) => {
    insertChange(db, "mcr_1111111111111111", index + 1, op, recordId);
  });
  insertConsolidationRun(db, {
    id: "mcr_2222222222222222",
    localDate: "2026-12-01",
    status: "skipped",
    trigger: "schedule",
    startedAt: "2026-12-01T04:00:00.000Z",
    finishedAt: "2026-12-01T04:00:00.000Z",
    error: null,
    undoneAt: null,
    logPath: null,
  });
  insertConsolidationRun(db, {
    id: "mcr_3333333333333333",
    localDate: "2026-12-01",
    status: "failed",
    trigger: "schedule",
    startedAt: "2026-12-01T05:00:00.000Z",
    finishedAt: "2026-12-01T05:00:01.000Z",
    error: "model failed",
    undoneAt: null,
    logPath: null,
  });
  insertConsolidationRun(db, {
    id: "mcr_4444444444444444",
    localDate: "2026-12-01",
    status: "completed",
    trigger: "manual",
    startedAt: "2026-12-01T06:00:00.000Z",
    finishedAt: "2026-12-01T06:00:02.000Z",
    error: null,
    undoneAt: "2026-12-01T07:00:00.000Z",
    logPath: null,
  });
}

describe("memory history", () => {
  it("merges extraction and consolidation runs with mapped fields and ordering", async () => {
    const h = await makeHarness();
    seedHistory(h.world.db);
    const history = await ok(h, "memory.history", {});
    expect(history.today).toBe("2026-12-02");
    expect(history.runs.map((run) => run.id)).toEqual([
      "mcr_1111111111111111",
      "mer_2222222222222222",
      "mer_1111111111111111",
      "mcr_4444444444444444",
      "mcr_3333333333333333",
      "mcr_2222222222222222",
    ]);
    expect(history.runs[0]).toMatchObject({
      kind: "consolidation",
      trigger: "manual",
      status: "completed",
      durationMs: 4000,
      changes: { added: 2, changed: 3, retired: 0, pending: 1 },
      note: null,
      error: null,
      undoneAt: null,
      undoable: true,
      botId: null,
    });
    const extraction = history.runs.find((run) => run.id === "mer_1111111111111111");
    expect(extraction).toMatchObject({
      kind: "extraction",
      trigger: "automatic",
      status: "completed",
      durationMs: 5000,
      changes: { added: 2, changed: 0, retired: 1, pending: 0 },
      note: null,
      error: null,
      undoneAt: null,
      undoable: false,
      botId: "scout",
    });
    const failedExtraction = history.runs.find((run) => run.id === "mer_2222222222222222");
    expect(failedExtraction).toMatchObject({ status: "failed", error: "rate limited", undoable: false });
    const skipped = history.runs.find((run) => run.id === "mcr_2222222222222222");
    expect(skipped).toMatchObject({ status: "skipped", note: "no new activity", error: null, undoable: false, trigger: "automatic" });
    const failed = history.runs.find((run) => run.id === "mcr_3333333333333333");
    expect(failed).toMatchObject({ status: "failed", note: null, error: "model failed", undoable: false });
    const undone = history.runs.find((run) => run.id === "mcr_4444444444444444");
    expect(undone).toMatchObject({ status: "completed", undoneAt: "2026-12-01T07:00:00.000Z", undoable: false });
  });

  it("filters by kind and date and paginates with an opaque cursor", async () => {
    const h = await makeHarness();
    seedHistory(h.world.db);
    const extractions = await ok(h, "memory.history", { kind: "extraction" });
    expect(extractions.runs.every((run) => run.kind === "extraction")).toBe(true);
    expect(extractions.runs).toHaveLength(2);
    const consolidations = await ok(h, "memory.history", { kind: "consolidation" });
    expect(consolidations.runs.every((run) => run.kind === "consolidation")).toBe(true);
    expect(consolidations.runs).toHaveLength(4);

    const dated = await ok(h, "memory.history", { date: "2026-12-02" });
    expect(dated.runs.map((run) => run.id)).toEqual(["mcr_1111111111111111", "mer_2222222222222222"]);

    const page1 = await ok(h, "memory.history", { limit: 2 });
    expect(page1.runs.map((run) => run.id)).toEqual(["mcr_1111111111111111", "mer_2222222222222222"]);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeDefined();
    const page2 = await ok(h, "memory.history", { limit: 2, cursor: page1.nextCursor ?? "" });
    expect(page2.runs.map((run) => run.id)).toEqual(["mer_1111111111111111", "mcr_4444444444444444"]);
    expect(page2.hasMore).toBe(true);
    const page3 = await ok(h, "memory.history", { limit: 2, cursor: page2.nextCursor ?? "" });
    expect(page3.runs.map((run) => run.id)).toEqual(["mcr_3333333333333333", "mcr_2222222222222222"]);
    expect(page3.hasMore).toBe(false);

    expect((await fails(h, "memory.history", { cursor: "not-a-cursor" })).code).toBe("invalid_params");
    expect((await fails(h, "memory.history", {}, BOT_CALLER)).code).toBe("forbidden");
  });

  it("reads logs by run id or run alias and undoes by id", async () => {
    const h = await makeHarness();
    seedHistory(h.world.db);
    const logDir = join(h.world.dataDir, "memory", "consolidation");
    mkdirSync(logDir, { recursive: true });
    writeFileSync(join(logDir, "2026-12-02.md"), "# Memory consolidation 2026-12-02\n");
    const log = await ok(h, "memory.consolidate.log", { run: "mcr_1111111111111111" });
    expect(log.runId).toBe("mcr_1111111111111111");
    expect(log.text).toBe("# Memory consolidation 2026-12-02\n");
    expect(log.markdown).toBe(log.text);

    const undone = await ok(h, "memory.consolidate.undo", { id: "mcr_1111111111111111" });
    expect(undone).toMatchObject({ runId: "mcr_1111111111111111", reversed: 0, skipped: 1, skippedRecordIds: ["mem_a1b2c3d4e5f60718"] });
    const history = await ok(h, "memory.history", { kind: "consolidation" });
    const run = history.runs.find((entry) => entry.id === "mcr_1111111111111111");
    expect(run?.undoneAt).toBe("2026-12-02T12:00:00.000Z");
    expect(run?.undoable).toBe(false);
  });

  it("reports whether a consolidation lock is running", async () => {
    const h = await makeHarness();
    expect((await ok(h, "memory.consolidate.status", {})).running).toBe(false);
    h.world.db
      .prepare("INSERT INTO memory_consolidation_lock (id, pid, started_at) VALUES (1, 42, ?)")
      .run("2026-12-02T11:59:30.000Z");
    const status = await ok(h, "memory.consolidate.status", {});
    expect(status.running).toBe(true);
    expect(status.fastModel).toBe(false);
    expect(status.nextRunAt).toBeNull();
    expect(status.lastHistoryRun).toBeNull();
  });

  it("returns a failed consolidation run and its history entry instead of throwing", async () => {
    const h = await makeHarness("2026-12-02T12:00:00.000Z");
    ask(h.world, h.world.main, "Remember the release train.", "2026-12-02");
    const failing: ConsolidationModel = () => Promise.reject(new Error("model failed"));
    const result = await runMemoryConsolidation(
      { db: h.world.db, dataDir: h.world.dataDir, now: () => new Date(h.clock.now), model: () => failing },
      { trigger: "manual" },
    );
    expect(result.run?.status).toBe("failed");
    expect(result.run?.trigger).toBe("manual");
    expect(result.changes).toEqual([]);
    expect(result.historyRun).toMatchObject({
      kind: "consolidation",
      status: "failed",
      trigger: "manual",
      error: "model failed",
      undoable: false,
    });
    expect(result.historyRun?.id).toBe(result.run?.id);
  });
});
