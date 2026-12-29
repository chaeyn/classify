import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import { writeMemorySyncSetting } from "../settings/memory.js";
import {
  consolidationDue,
  consolidationStatus,
  localDateOf,
  nextConsolidationAt,
  readConsolidationLog,
  runMemoryConsolidation,
  undoConsolidationRun,
  type ConsolidationHost,
  type ConsolidationModel,
} from "./consolidate.js";
import { getMemoryRecord, insertMemoryRecord, listMemoryRecords, updateMemoryRecord } from "./records.js";
import { approveMemory, rejectMemory, type MemoryHost } from "./service.js";
import { ask, openWorld, type World } from "./world.test-util.js";

const open: DatabaseSync[] = [];
const OWNER = { kind: "local" } as const;

afterEach(() => {
  for (const db of open.splice(0)) db.close();
  removeTempDirs();
});

interface Harness {
  readonly world: World;
  readonly clock: { now: string };
  readonly calls: { readonly system: string; readonly prompt: string }[];
  readonly state: { answer: string | Error; model: boolean };
  readonly host: ConsolidationHost;
}

async function setup(now = "2026-12-01T11:00:00.000Z"): Promise<Harness> {
  const world = await openWorld();
  open.push(world.db);
  const clock = { now };
  const calls: { readonly system: string; readonly prompt: string }[] = [];
  const state: { answer: string | Error; model: boolean } = { answer: '{"operations":[]}', model: true };
  const model: ConsolidationModel = (system, prompt) => {
    calls.push({ system, prompt });
    if (state.answer instanceof Error) return Promise.reject(state.answer);
    return Promise.resolve({ text: state.answer, inputTokens: 11, outputTokens: 7, model: "fake-fast" });
  };
  const host: ConsolidationHost = {
    db: world.db,
    dataDir: world.dataDir,
    now: () => new Date(clock.now),
    model: () => (state.model ? model : null),
  };
  return { world, clock, calls, state, host };
}

function memoryHost(harness: Harness): MemoryHost {
  return { db: harness.world.db, dataDir: harness.world.dataDir, now: () => new Date(harness.clock.now) };
}

function addRecord(
  harness: Harness,
  input: {
    readonly id?: string;
    readonly scopeKind?: "global" | "bot" | "team" | "project";
    readonly scopeRef?: string;
    readonly kind?: "fact" | "decision" | "preference" | "procedure" | "episode";
    readonly subject?: string | null;
    readonly summary: string;
    readonly detail?: string | null;
    readonly tags?: readonly string[];
    readonly pinned?: boolean;
    readonly createdAt?: string;
    readonly updatedAt?: string;
  },
) {
  const at = input.createdAt ?? "2026-11-29T12:00:00.000Z";
  return insertMemoryRecord(harness.world.db, {
    ...(input.id === undefined ? {} : { id: input.id }),
    scopeKind: input.scopeKind ?? "global",
    scopeRef: input.scopeRef ?? "default",
    kind: input.kind ?? "decision",
    subject: input.subject ?? null,
    summary: input.summary,
    detail: input.detail ?? null,
    tags: input.tags ?? [],
    status: "active",
    retention: "durable",
    admission: "auto_safe",
    pinned: input.pinned ?? false,
    createdAt: at,
    updatedAt: input.updatedAt ?? at,
  });
}

function addConversationMessages(
  harness: Harness,
  count: number,
  build: (index: number) => { readonly id?: string; readonly text: string; readonly at: string },
): string[] {
  const ids: string[] = [];
  const insertTurn = harness.world.db.prepare(
    `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts)
     VALUES (?, ?, 'user', 'done', ?, '[]')`,
  );
  const insertMessage = harness.world.db.prepare(
    `INSERT INTO messages (id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, created_at)
     VALUES (?, ?, ?, 'user', NULL, ?, '{}', ?, ?)`,
  );
  for (let index = 0; index < count; index += 1) {
    const built = build(index);
    const id = built.id ?? `msg-cap-${String(index)}`;
    const turnId = `turn-cap-${String(index)}`;
    insertTurn.run(turnId, harness.world.main, built.at);
    insertMessage.run(id, harness.world.main, index + 1, built.text, turnId, built.at);
    ids.push(id);
  }
  return ids;
}

describe("daily memory consolidation", () => {
  it("records a skipped run with zero tokens and no model call when there is no work", async () => {
    const h = await setup("2026-12-10T05:00:00.000Z");
    const result = await runMemoryConsolidation(h.host);
    expect(result.dryRun).toBe(false);
    expect(result.run?.status).toBe("skipped");
    expect(result.run?.error).toBeNull();
    expect(result.run?.inputTokens).toBe(0);
    expect(result.run?.outputTokens).toBe(0);
    expect(result.changes).toEqual([]);
    expect(h.calls).toHaveLength(0);
    const logFile = join(h.world.dataDir, "memory", "consolidation", `${localDateOf(new Date(h.clock.now))}.md`);
    expect(existsSync(logFile)).toBe(false);
  });

  it("adds an active consolidation record from a person message, redacts the prompt, writes a log, and undoes", async () => {
    const h = await setup();
    const message = ask(h.world, h.world.main, "Deploy freeze starts tomorrow.\npassword: hunter2", "2026-12-01");
    h.state.answer = JSON.stringify({
      operations: [
        {
          op: "add",
          scopeKind: "bot",
          scopeRef: "scout",
          kind: "decision",
          summary: "Deploy freeze starts 2026-12-02.",
          detail: "Runs through launch.",
          tags: ["deploy"],
          sourceTurnIds: [message.messageId],
        },
      ],
    });
    const result = await runMemoryConsolidation(h.host);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.prompt).toContain(message.messageId);
    expect(h.calls[0]?.prompt).toContain("Deploy freeze starts tomorrow.");
    expect(h.calls[0]?.prompt).not.toContain("hunter2");
    expect(result.run?.status).toBe("completed");
    expect(result.run?.inputTokens).toBe(11);
    expect(result.run?.outputTokens).toBe(7);
    expect(result.run?.windowStart).toBe("2026-11-30T11:00:00.000Z");
    expect(result.run?.windowEnd).toBe("2026-12-01T11:00:00.000Z");
    expect(result.run?.sourceConversationIds).toEqual([h.world.main]);
    expect(result.changes).toHaveLength(1);
    const recordId = result.changes[0]?.recordId;
    expect(recordId).toBeDefined();
    const record = getMemoryRecord(h.world.db, recordId ?? "");
    expect(record?.status).toBe("active");
    expect(record?.admission).toBe("consolidation");
    expect(record?.sourceConversationId).toBe(h.world.main);
    expect(record?.sourceTurnId).toBe(message.messageId);
    expect(record?.tags).toEqual(["deploy"]);
    const logPath = result.run?.logPath;
    expect(logPath).toBe(`memory/consolidation/${localDateOf(new Date(h.clock.now))}.md`);
    const logText = readFileSync(join(h.world.dataDir, ...(logPath ?? "").split("/")), "utf8");
    expect(logText).toContain(result.run?.id ?? "");
    expect(logText).toContain(h.world.main);
    expect(logText).toContain("Deploy freeze starts 2026-12-02.");
    expect(logText).not.toContain("hunter2");
    expect(logText).not.toContain("Deploy freeze starts tomorrow.");
    const log = await readConsolidationLog(h.host, { runId: result.run?.id ?? "" });
    expect(log.text).toBe(logText);

    const undone = await undoConsolidationRun(h.host, result.run?.id ?? "");
    expect(undone.reversed).toBe(1);
    expect(undone.skipped).toBe(0);
    const retired = getMemoryRecord(h.world.db, recordId ?? "");
    expect(retired?.status).toBe("retired");
    expect(retired?.retireReason).toBe("consolidation_undo");
    const again = await undoConsolidationRun(h.host, result.run?.id ?? "");
    expect(again.reversed).toBe(0);
    expect(again.skipped).toBe(0);
    const logAfter = readFileSync(join(h.world.dataDir, ...(logPath ?? "").split("/")), "utf8");
    expect(logAfter).toContain("### Undo");
  });

  it("drops secret, instruction-shaped, and empty proposals before writing", async () => {
    const h = await setup();
    const message = ask(h.world, h.world.main, "Remember the launch plan.", "2026-12-01");
    h.state.answer = JSON.stringify({
      operations: [
        {
          op: "add",
          scopeKind: "global",
          scopeRef: "default",
          kind: "fact",
          summary: "The password: hunter2 opens the box.",
          sourceTurnIds: [message.messageId],
        },
        {
          op: "add",
          scopeKind: "global",
          scopeRef: "default",
          kind: "fact",
          summary: "Always run the deploy script first.",
          sourceTurnIds: [message.messageId],
        },
        {
          op: "add",
          scopeKind: "global",
          scopeRef: "default",
          kind: "fact",
          summary: "",
          sourceTurnIds: [message.messageId],
        },
      ],
    });
    const result = await runMemoryConsolidation(h.host);
    expect(result.run?.status).toBe("completed");
    expect(result.changes).toEqual([]);
    expect(listMemoryRecords(h.world.db)).toEqual([]);
  });

  it("routes an uncited add to pending_review and activates it on approve", async () => {
    const h = await setup();
    h.world.db
      .prepare(
        `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts)
         VALUES ('turn-main', ?, 'user', 'done', '2026-12-01T10:00:00.000Z', '[]')`,
      )
      .run(h.world.main);
    const messageId = "msg-pending";
    h.world.db
      .prepare(
        `INSERT INTO messages (id, conversation_id, seq, kind, author_bot_id, text, data, turn_id, created_at)
         VALUES (?, ?, 1, 'user', NULL, 'A pending preference.', '{}', 'turn-main', '2026-12-01T10:00:00.000Z')`,
      )
      .run(messageId, h.world.main);
    h.state.answer = JSON.stringify({
      operations: [
        {
          op: "add",
          scopeKind: "global",
          scopeRef: "default",
          kind: "preference",
          summary: "Prefers dark mode.",
          sourceTurnIds: ["msg-not-in-window"],
        },
      ],
    });
    const result = await runMemoryConsolidation(h.host);
    expect(result.run?.status).toBe("completed");
    expect(result.changes[0]?.applied).toBe(false);
    const pendingId = result.changes[0]?.recordId ?? "";
    expect(getMemoryRecord(h.world.db, pendingId)?.status).toBe("pending_review");
    const approved = approveMemory(memoryHost(h), OWNER, { id: pendingId });
    expect(approved.record.status).toBe("active");
    expect(approved.record.admission).toBe("manual_approved");
  });

  it("merges duplicates into the pinned survivor and undo restores both records", async () => {
    const h = await setup();
    const survivor = addRecord(h, {
      id: "mem_survivor",
      summary: "Default worker model is deepseek eco.",
      tags: ["worker"],
      pinned: true,
      updatedAt: "2026-12-01T10:30:00.000Z",
    });
    const duplicate = addRecord(h, {
      id: "mem_duplicate",
      summary: "Default worker model is DeepSeek Eco.",
      detail: "Hard tasks use Antigravity Neon.",
      tags: ["model"],
      updatedAt: "2026-12-01T10:31:00.000Z",
    });
    h.state.answer = JSON.stringify({
      operations: [
        {
          op: "merge",
          recordId: survivor.id,
          duplicateIds: [duplicate.id],
          tags: ["worker", "model"],
          detail: "Hard tasks use Antigravity Neon.",
        },
      ],
    });
    const result = await runMemoryConsolidation(h.host);
    expect(result.changes.map((change) => [change.op, change.recordId, change.relatedRecordId])).toEqual([
      ["merge", survivor.id, null],
      ["merge", duplicate.id, survivor.id],
    ]);
    const merged = getMemoryRecord(h.world.db, survivor.id);
    expect(merged?.tags).toEqual(["worker", "model"]);
    expect(merged?.detail).toBe("Hard tasks use Antigravity Neon.");
    const retired = getMemoryRecord(h.world.db, duplicate.id);
    expect(retired?.status).toBe("superseded");
    expect(retired?.supersededBy).toBe(survivor.id);
    expect(retired?.retireReason).toBe("superseded");
    const undone = await undoConsolidationRun(h.host, result.run?.id ?? "");
    expect(undone.reversed).toBe(2);
    expect(undone.skipped).toBe(0);
    expect(getMemoryRecord(h.world.db, survivor.id)?.tags).toEqual(["worker"]);
    expect(getMemoryRecord(h.world.db, survivor.id)?.detail).toBeNull();
    expect(getMemoryRecord(h.world.db, duplicate.id)?.status).toBe("active");
    expect(getMemoryRecord(h.world.db, duplicate.id)?.supersededBy).toBeNull();
  });

  it("normalizes a relative date as a correction and sends other edits to pending_review", async () => {
    const h = await setup();
    const old = addRecord(h, {
      id: "mem_relative",
      summary: "Deploy freeze starts tomorrow.",
      updatedAt: "2026-12-01T10:30:00.000Z",
    });
    const message = ask(h.world, h.world.main, "Deploy freeze starts tomorrow.", "2026-12-01");
    h.state.answer = JSON.stringify({
      operations: [
        {
          op: "normalize_date",
          recordId: old.id,
          summary: "Deploy freeze starts 2026-12-02.",
          sourceTurnIds: [message.messageId],
        },
      ],
    });
    const result = await runMemoryConsolidation(h.host);
    expect(result.changes).toHaveLength(2);
    const successorId = result.changes[0]?.recordId ?? "";
    const successor = getMemoryRecord(h.world.db, successorId);
    expect(successor?.status).toBe("active");
    expect(successor?.summary).toBe("Deploy freeze starts 2026-12-02.");
    expect(successor?.admission).toBe("consolidation");
    const superseded = getMemoryRecord(h.world.db, old.id);
    expect(superseded?.status).toBe("superseded");
    expect(superseded?.supersededBy).toBe(successorId);

    const other = addRecord(h, {
      id: "mem_relative_other",
      summary: "Review freeze starts tomorrow.",
      updatedAt: "2026-12-01T10:35:00.000Z",
    });
    h.clock.now = "2026-12-02T11:00:00.000Z";
    const message2 = ask(h.world, h.world.main, "Review freeze starts tomorrow.", "2026-12-02");
    h.state.answer = JSON.stringify({
      operations: [
        {
          op: "normalize_date",
          recordId: other.id,
          summary: "Review freeze starts 2026-12-03 and is longer.",
          sourceTurnIds: [message2.messageId],
        },
      ],
    });
    const pendingResult = await runMemoryConsolidation(h.host);
    expect(pendingResult.changes).toHaveLength(1);
    expect(pendingResult.changes[0]?.applied).toBe(false);
    expect(getMemoryRecord(h.world.db, other.id)?.status).toBe("active");
  });

  it("approves a pending_supersede by activating it and superseding the linked record, while reject leaves it", async () => {
    const h = await setup();
    const old = addRecord(h, {
      id: "mem_old",
      summary: "Worker model is old-model.",
      updatedAt: "2026-12-01T10:30:00.000Z",
    });
    const message = ask(h.world, h.world.main, "Use the new worker model.", "2026-12-01");
    h.state.answer = JSON.stringify({
      operations: [
        {
          op: "pending_supersede",
          recordId: old.id,
          kind: "decision",
          summary: "Worker model is new-model.",
          sourceTurnIds: [message.messageId],
        },
      ],
    });
    const result = await runMemoryConsolidation(h.host);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.applied).toBe(false);
    expect(result.changes[0]?.relatedRecordId).toBe(old.id);
    const pendingId = result.changes[0]?.recordId ?? "";
    expect(getMemoryRecord(h.world.db, old.id)?.status).toBe("active");
    const approved = approveMemory(memoryHost(h), OWNER, { id: pendingId });
    expect(approved.record.status).toBe("active");
    expect(getMemoryRecord(h.world.db, old.id)?.status).toBe("superseded");
    expect(getMemoryRecord(h.world.db, old.id)?.supersededBy).toBe(pendingId);
    expect(getMemoryRecord(h.world.db, old.id)?.retireReason).toBe("superseded");
    const row = h.world.db
      .prepare("SELECT applied FROM memory_consolidation_changes WHERE record_id = ?")
      .get(pendingId);
    expect(row).toEqual({ applied: 1 });
    const undone = await undoConsolidationRun(h.host, result.run?.id ?? "");
    expect(undone.reversed).toBe(0);
    expect(undone.skippedRecordIds).toContain(pendingId);
    expect(getMemoryRecord(h.world.db, old.id)?.status).toBe("superseded");

    const oldReject = addRecord(h, {
      id: "mem_reject_old",
      summary: "Reject target value.",
      updatedAt: "2026-12-01T10:40:00.000Z",
    });
    h.clock.now = "2026-12-02T11:00:00.000Z";
    const message2 = ask(h.world, h.world.main, "Maybe change it.", "2026-12-02");
    h.state.answer = JSON.stringify({
      operations: [
        {
          op: "pending_supersede",
          recordId: oldReject.id,
          kind: "fact",
          summary: "Reject target new value.",
          sourceTurnIds: [message2.messageId],
        },
      ],
    });
    const second = await runMemoryConsolidation(h.host);
    const rejectedId = second.changes[0]?.recordId ?? "";
    rejectMemory(memoryHost(h), OWNER, { id: rejectedId });
    expect(getMemoryRecord(h.world.db, oldReject.id)?.status).toBe("active");
    expect(getMemoryRecord(h.world.db, rejectedId)?.status).toBe("retired");
  });

  it("supersedes an old record with an existing active successor", async () => {
    const h = await setup();
    const old = addRecord(h, {
      id: "mem_stale",
      summary: "Staging host is old-box.",
      updatedAt: "2026-12-01T10:30:00.000Z",
    });
    const successor = addRecord(h, {
      id: "mem_fresh",
      summary: "Staging host is heron-box.",
      updatedAt: "2026-12-01T10:31:00.000Z",
    });
    const message = ask(h.world, h.world.main, "Staging host is heron-box now.", "2026-12-01");
    h.state.answer = JSON.stringify({
      operations: [
        {
          op: "supersede",
          recordId: old.id,
          relatedRecordId: successor.id,
          sourceTurnIds: [message.messageId],
        },
      ],
    });
    const result = await runMemoryConsolidation(h.host);
    expect(result.changes).toHaveLength(1);
    expect(getMemoryRecord(h.world.db, old.id)?.supersededBy).toBe(successor.id);
    expect(getMemoryRecord(h.world.db, old.id)?.retireReason).toBe("superseded");
    const undone = await undoConsolidationRun(h.host, result.run?.id ?? "");
    expect(undone.reversed).toBe(1);
    expect(getMemoryRecord(h.world.db, old.id)?.status).toBe("active");
    expect(getMemoryRecord(h.world.db, old.id)?.supersededBy).toBeNull();
  });

  it("undo skips a record edited after the run and reports it", async () => {
    const h = await setup();
    const message = ask(h.world, h.world.main, "Save the launch code name.", "2026-12-01");
    h.state.answer = JSON.stringify({
      operations: [
        {
          op: "add",
          scopeKind: "global",
          scopeRef: "default",
          kind: "fact",
          summary: "Launch code name is Helios.",
          sourceTurnIds: [message.messageId],
        },
      ],
    });
    const result = await runMemoryConsolidation(h.host);
    const recordId = result.changes[0]?.recordId ?? "";
    updateMemoryRecord(h.world.db, recordId, {
      summary: "Launch code name is Selene.",
      updatedAt: "2026-12-01T12:00:00.000Z",
    });
    const undone = await undoConsolidationRun(h.host, result.run?.id ?? "");
    expect(undone.reversed).toBe(0);
    expect(undone.skipped).toBe(1);
    expect(undone.skippedRecordIds).toEqual([recordId]);
    expect(getMemoryRecord(h.world.db, recordId)?.summary).toBe("Launch code name is Selene.");
    expect(getMemoryRecord(h.world.db, recordId)?.status).toBe("active");
  });

  it("skips with no-fast-model without advancing the window and fails without same-day retry", async () => {
    const h = await setup();
    ask(h.world, h.world.main, "Remember this fact.", "2026-12-01");
    h.state.model = false;
    const skipped = await runMemoryConsolidation(h.host);
    expect(skipped.run?.status).toBe("skipped");
    expect(skipped.run?.error).toBe("no-fast-model");
    expect(skipped.run?.windowStart).toBe("2026-11-30T11:00:00.000Z");
    expect(skipped.run?.windowEnd).toBeNull();
    expect(skipped.run?.inputTokens).toBe(0);
    expect(skipped.run?.outputTokens).toBe(0);
    expect(h.calls).toHaveLength(0);

    h.state.model = true;
    h.state.answer = new Error("the model failed");
    const failed = await runMemoryConsolidation(h.host);
    expect(failed.run?.status).toBe("failed");
    expect(failed.run?.error).toBe("the model failed");
    expect(failed.run?.windowEnd).toBeNull();
    expect(consolidationDue(h.world.db, new Date(h.clock.now))).toBe(false);
  });

  it("returns proposed changes in a dry run without writing records, logs, or run rows", async () => {
    const h = await setup();
    const message = ask(h.world, h.world.main, "Dry run fact.", "2026-12-01");
    h.state.answer = JSON.stringify({
      operations: [
        {
          op: "add",
          scopeKind: "global",
          scopeRef: "default",
          kind: "fact",
          summary: "Dry run fact summary.",
          sourceTurnIds: [message.messageId],
        },
      ],
    });
    const result = await runMemoryConsolidation(h.host, { dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(result.run).toBeNull();
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.afterSummary).toBe("Dry run fact summary.");
    expect(listMemoryRecords(h.world.db)).toEqual([]);
    const runs = h.world.db.prepare("SELECT count(*) AS n FROM memory_consolidation_runs").get();
    expect(runs).toEqual({ n: 0 });
    const changes = h.world.db.prepare("SELECT count(*) AS n FROM memory_consolidation_changes").get();
    expect(changes).toEqual({ n: 0 });
    const lock = h.world.db.prepare("SELECT count(*) AS n FROM memory_consolidation_lock").get();
    expect(lock).toEqual({ n: 0 });
    const logFile = join(h.world.dataDir, "memory", "consolidation", `${localDateOf(new Date(h.clock.now))}.md`);
    expect(existsSync(logFile)).toBe(false);
  });

  it("bounds the prompt and ends the window at the last included message when the cap is hit", async () => {
    const h = await setup("2026-12-01T11:00:00.000Z");
    const ids = addConversationMessages(h, 30, (index) => ({
      id: `msg-cap-${String(index)}`,
      text: `fact ${String(index)} ${"x".repeat(1000)}`,
      at: new Date(Date.parse("2026-12-01T10:00:00.000Z") + index * 60_000).toISOString(),
    }));
    const result = await runMemoryConsolidation(h.host);
    expect(h.calls).toHaveLength(1);
    const prompt = h.calls[0]?.prompt ?? "";
    expect(prompt.length).toBeLessThanOrEqual(24_000);
    expect(prompt).toContain(ids[0] ?? "");
    expect(prompt).not.toContain(ids.at(-1) ?? "");
    expect(result.run?.status).toBe("completed");
    expect(result.run?.windowEnd).not.toBe("2026-12-01T11:00:00.000Z");
    expect(result.run?.windowEnd).not.toBeNull();
  });

  it("ignores external tables as work and status reports counts and schedule", async () => {
    const h = await setup();
    h.world.db.prepare("INSERT INTO devices (id, name, kind) VALUES ('dev-1', 'test-box', 'joined')").run();
    h.world.db
      .prepare(
        `INSERT INTO memory_external_sources (
          id, kind, label, device_id, root_path, include_json, exclude_json, status, created_at, updated_at
        ) VALUES ('src_0123456789abcdef', 'aside', 'aside', 'dev-1', '/home/test/Aside', '[]', '[]', 'idle',
          '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')`,
      )
      .run();
    h.world.db
      .prepare(
        `INSERT INTO memory_external_documents (
          id, source_id, rel_path, ordinal, heading, content, content_hash, file_hash, mtime, size, updated_at
        ) VALUES ('xmd_0123456789abcdef', 'src_0123456789abcdef', 'user/notes.md', 0, 'Notes',
          'External only fact.', 'h1', 'h2', '2026-12-01T10:00:00.000Z', 19, '2026-12-01T10:00:00.000Z')`,
      )
      .run();
    const result = await runMemoryConsolidation(h.host);
    expect(result.run?.status).toBe("skipped");
    expect(h.calls).toHaveLength(0);
    const status = consolidationStatus(h.host);
    expect(status.enabled).toBe(false);
    expect(status.nextScheduledAt).toBeNull();
    expect(status.lastRun?.id).toBe(result.run?.id);
    expect(status.fastModelConfigured).toBe(true);
    expect(status.lastChangeCount).toBe(0);
    expect(status.pendingCount).toBe(0);
    const localBefore = new Date(2026, 11, 1, 3, 0, 0, 0);
    const localAfter = new Date(2026, 11, 1, 5, 0, 0, 0);
    expect(nextConsolidationAt(localBefore).getTime()).toBe(new Date(2026, 11, 1, 4, 0, 0, 0).getTime());
    expect(nextConsolidationAt(localAfter).getTime()).toBe(new Date(2026, 11, 2, 4, 0, 0, 0).getTime());
  });

  it("keeps scheduled daily consolidation off by default until opted in via settings", async () => {
    const h = await setup();
    const afterSlot = new Date(2026, 11, 2, 5, 0, 0, 0);
    expect(consolidationDue(h.world.db, afterSlot)).toBe(false);
    expect(consolidationStatus(h.host)).toMatchObject({ enabled: false, nextScheduledAt: null });

    expect(writeMemorySyncSetting(h.world.db, { dailyConsolidation: true })).toBe(true);
    expect(consolidationDue(h.world.db, afterSlot)).toBe(true);
    expect(consolidationStatus(h.host)).toMatchObject({
      enabled: true,
      nextScheduledAt: nextConsolidationAt(h.host.now()).toISOString(),
    });
  });
});
