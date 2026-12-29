import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  parseRequestFrame,
  parseResult,
  type Params,
  type Result,
} from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { removeTempHomes, tempHome } from "../daemon/temp-home.test-util.js";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import { migrate, openDatabase } from "../db/database.js";
import { insertMessage, listStoredMessages } from "../conversations/messages.js";
import { toContents } from "../loop/context.js";
import type { Caller, Services } from "../protocol/dispatch.js";
import { dispatch } from "../protocol/dispatch.js";
import { attachRecall } from "./attach.js";
import { sha256Hex } from "./external.js";
import { insertMemoryRecord } from "./records.js";
import {
  RECALL_EXTERNAL_NOTE_HEADER,
  RECALL_EXTERNAL_LINE_MAX,
  RECALL_NOTE_HEADER,
  selectMemoryRecall,
} from "./selector.js";
import { BOT, openWorld, WORLD_NOW, type World } from "./world.test-util.js";

const NOW = "2026-12-29T12:00:00.000Z";
const GLOBAL_SCOPE = [{ kind: "global" as const, ref: "default" }];
const dbs: DatabaseSync[] = [];
const worlds: World[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const world of worlds.splice(0)) world.db.close();
  removeTempHomes();
  removeTempDirs();
});

function makeDb(): DatabaseSync {
  const { home } = tempHome();
  const db = openDatabase(join(home, "classify.db"));
  dbs.push(db);
  migrate(db);
  db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-primary', 'primary', 'primary', ?)").run(NOW);
  return db;
}

function addSource(db: DatabaseSync, input: { readonly id: string; readonly label: string; readonly lastSyncAt?: string }): void {
  db.prepare(
    `INSERT INTO memory_external_sources (
       id, kind, label, device_id, root_path, include_json, exclude_json, status,
       last_sync_at, file_count, chunk_count, blocked_secret_count, created_at, updated_at
     ) VALUES (?, 'aside', ?, 'dev-primary', ?, '["user/"]', '[]', 'idle', ?, 0, 0, 0, ?, ?)`,
  ).run(input.id, input.label, `~/Aside-${input.id}`, input.lastSyncAt ?? "2026-12-28T00:00:00.000Z", NOW, NOW);
}

function addDocument(
  db: DatabaseSync,
  input: {
    readonly id: string;
    readonly sourceId: string;
    readonly relPath: string;
    readonly ordinal?: number;
    readonly heading?: string;
    readonly content: string;
    readonly mtime: string;
  },
): void {
  db.prepare(
    `INSERT INTO memory_external_documents (
       id, source_id, rel_path, ordinal, heading, content, content_hash, file_hash, mtime, size, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.sourceId,
    input.relPath,
    input.ordinal ?? 0,
    input.heading ?? "Notes",
    input.content,
    sha256Hex(input.content),
    sha256Hex(input.content),
    input.mtime,
    Buffer.byteLength(input.content),
    NOW,
  );
}

describe("external memory recall", () => {
  it("renders native records first and appends at most two external lines under the notice", () => {
    const db = makeDb();
    const native = insertMemoryRecord(db, {
      id: "mem_0123456789abcdef",
      scopeKind: "global",
      scopeRef: "default",
      kind: "fact",
      summary: "Staging deploy uses blue-green rollout.",
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
    });
    addSource(db, { id: "src_0123456789abcdef", label: "aside" });
    addDocument(db, {
      id: "xmd_0000000000000001",
      sourceId: "src_0123456789abcdef",
      relPath: "user/a.md",
      content: "Staging deploy notes in Aside mention the blue-green rollout.",
      mtime: "2026-12-28T10:00:00.000Z",
    });
    addDocument(db, {
      id: "xmd_0000000000000002",
      sourceId: "src_0123456789abcdef",
      relPath: "user/b.md",
      content: "Staging deploy checklist covers rollback.",
      mtime: "2026-12-27T10:00:00.000Z",
    });
    addDocument(db, {
      id: "xmd_0000000000000003",
      sourceId: "src_0123456789abcdef",
      relPath: "user/c.md",
      content: "Staging deploy owner is team alpha.",
      mtime: "2026-12-26T10:00:00.000Z",
    });

    const result = selectMemoryRecall(db, { query: "staging deploy", allowlist: GLOBAL_SCOPE, now: NOW });
    expect(result.selected.map((entry) => entry.record.id)).toEqual([native.id]);
    expect(result.externalSelected.map((entry) => entry.chunk.id)).toEqual([
      "xmd_0000000000000001",
      "xmd_0000000000000002",
      "xmd_0000000000000003",
    ]);
    expect(result.rendered.renderedIds).toEqual([native.id]);
    expect(result.rendered.externalRenderedIds).toEqual(["xmd_0000000000000001", "xmd_0000000000000002"]);
    expect(result.rendered.text.length).toBeLessThanOrEqual(900);
    const lines = result.rendered.text.split("\n");
    expect(lines[0]).toBe(RECALL_NOTE_HEADER);
    expect(lines[1]).toContain(`- [${native.id}]`);
    expect(lines[2]).toBe(RECALL_EXTERNAL_NOTE_HEADER);
    expect(lines[3]).toMatch(/^- \[aside, user\/a\.md, 2026-12-28\] Staging deploy notes/);
    expect(lines[4]).toMatch(/^- \[aside, user\/b\.md, 2026-12-27\] Staging deploy checklist/);
    expect(lines).toHaveLength(5);
    for (const line of lines.slice(3)) expect(line.length).toBeLessThanOrEqual(RECALL_EXTERNAL_LINE_MAX);
    expect(result.rendered.text.indexOf(`[${native.id}]`)).toBeLessThan(
      result.rendered.text.indexOf(RECALL_EXTERNAL_NOTE_HEADER),
    );
  });

  it("renders an external-only note under the notice and passes redactStoredText", () => {
    const db = makeDb();
    addSource(db, { id: "src_0123456789abcdef", label: "aside" });
    addDocument(db, {
      id: "xmd_0000000000000001",
      sourceId: "src_0123456789abcdef",
      relPath: "user/a.md",
      content: "Staging deploy password = hunter2",
      mtime: "2026-12-28T10:00:00.000Z",
    });
    const result = selectMemoryRecall(db, { query: "staging deploy", allowlist: GLOBAL_SCOPE, now: NOW });
    expect(result.selected).toEqual([]);
    expect(result.rendered.text.split("\n")[0]).toBe(RECALL_EXTERNAL_NOTE_HEADER);
    expect(result.rendered.text).toContain("[redacted]");
    expect(result.rendered.text).not.toContain("hunter2");
    expect(result.rendered.text.length).toBeLessThanOrEqual(900);
  });

  it("omits the external header when no room remains in the budget", () => {
    const db = makeDb();
    for (let index = 0; index < 5; index += 1) {
      insertMemoryRecord(db, {
        id: `mem_000000000000000${String(index)}`,
        scopeKind: "global",
        scopeRef: "default",
        kind: "fact",
        summary: `Release plan ${"x".repeat(170)}.`,
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
      });
    }
    addSource(db, { id: "src_0123456789abcdef", label: "aside" });
    addDocument(db, {
      id: "xmd_0000000000000001",
      sourceId: "src_0123456789abcdef",
      relPath: "user/a.md",
      content: "Release plan notes in Aside.",
      mtime: "2026-12-28T10:00:00.000Z",
    });
    const result = selectMemoryRecall(db, { query: "release plan", allowlist: GLOBAL_SCOPE, now: NOW });
    expect(result.selected.length).toBeGreaterThan(0);
    expect(result.externalSelected.map((entry) => entry.chunk.id)).toEqual(["xmd_0000000000000001"]);
    expect(result.rendered.externalRenderedIds).toEqual([]);
    expect(result.rendered.text).not.toContain("[memory-external]");
    expect(result.rendered.text.length).toBeLessThanOrEqual(900);
  });

  it("tie-breaks external chunks by newer mtime, then source label, then path, and keeps thresholds", () => {
    const db = makeDb();
    addSource(db, { id: "src_0123456789abcdef", label: "aside" });
    addSource(db, { id: "src_fedcba9876543210", label: "zeta" });
    const older = { id: "xmd_0000000000000001", sourceId: "src_fedcba9876543210", relPath: "a.md", content: "Staging host is heron-box.", mtime: "2026-12-25T10:00:00.000Z" };
    const asideC = { id: "xmd_0000000000000004", sourceId: "src_0123456789abcdef", relPath: "c.md", content: "Staging host is heron-box.", mtime: "2026-12-26T10:00:00.000Z" };
    const asideB = { id: "xmd_0000000000000003", sourceId: "src_0123456789abcdef", relPath: "b.md", content: "Staging host is heron-box.", mtime: "2026-12-26T10:00:00.000Z" };
    const asideA = { id: "xmd_0000000000000002", sourceId: "src_0123456789abcdef", relPath: "a.md", content: "Staging host is heron-box.", mtime: "2026-12-26T10:00:00.000Z" };
    for (const doc of [older, asideC, asideB, asideA]) addDocument(db, doc);
    const result = selectMemoryRecall(db, { query: "staging host", allowlist: GLOBAL_SCOPE, now: NOW });
    expect(result.externalSelected.map((entry) => entry.chunk.id)).toEqual([
      asideA.id,
      asideB.id,
      asideC.id,
      older.id,
    ]);

    addDocument(db, {
      id: "xmd_0000000000000005",
      sourceId: "src_0123456789abcdef",
      relPath: "user/animal.md",
      content: "Zebra crossing note.",
      mtime: "2026-12-20T00:00:00.000Z",
    });
    addDocument(db, {
      id: "xmd_0000000000000006",
      sourceId: "src_0123456789abcdef",
      relPath: "user/animal-2.md",
      content: "Cat nap.",
      mtime: "2026-12-20T00:00:00.000Z",
    });
    const zebra = selectMemoryRecall(db, { query: "zebra", allowlist: GLOBAL_SCOPE, now: NOW });
    expect(zebra.externalSelected.map((entry) => entry.chunk.id)).toEqual(["xmd_0000000000000005"]);
    const short = selectMemoryRecall(db, { query: "cat", allowlist: GLOBAL_SCOPE, now: NOW });
    expect(short.externalSelected).toEqual([]);
  });

  it("returns optional external hits from memory.recall up to the limit", async () => {
    const db = makeDb();
    addSource(db, { id: "src_0123456789abcdef", label: "aside", lastSyncAt: "2026-12-28T00:00:00.000Z" });
    for (let index = 1; index <= 6; index += 1) {
      addDocument(db, {
        id: `xmd_000000000000000${String(index)}`,
        sourceId: "src_0123456789abcdef",
        relPath: `user/note-${String(index)}.md`,
        heading: "Notes",
        content: `Staging deploy note number ${String(index)} with details.`,
        mtime: `2026-12-2${String(index)}T10:00:00.000Z`,
      });
    }
    const services = {
      db,
      dataDir: "/tmp/test-data",
      now: () => new Date(NOW),
      runEnv: {},
      move: { assertAllows() {} },
    } as unknown as Services;

    const recall = async (params: Params<"memory.recall">, caller: Caller = { kind: "local" }): Promise<Result<"memory.recall">> => {
      const parsed = parseRequestFrame({ id: 1, method: "memory.recall", params });
      if (!parsed.ok) throw new Error("bad request");
      const response = await dispatch(services, caller, parsed.value);
      if (!response.ok) throw new Error(`recall failed: ${response.error.code} ${response.error.message}`);
      const checked = parseResult("memory.recall", response.result, "closed");
      if (!checked.ok) throw new Error(`recall result failed: ${JSON.stringify(checked.issues)}`);
      return checked.value;
    };

    const defaultHits = await recall({ query: "staging deploy" });
    expect(defaultHits.records).toEqual([]);
    expect(defaultHits.external).toHaveLength(5);
    expect(defaultHits.external?.[0]).toMatchObject({
      id: "xmd_0000000000000006",
      sourceId: "src_0123456789abcdef",
      sourceLabel: "aside",
      sourceKind: "aside",
      relPath: "user/note-6.md",
      heading: "Notes",
      mtime: "2026-12-26T10:00:00.000Z",
      excerpt: "Staging deploy note number 6 with details.",
      lastSyncedAt: "2026-12-28T00:00:00.000Z",
    });
    const limited = await recall({ query: "staging deploy", limit: 2 });
    expect(limited.external?.map((hit) => hit.id)).toEqual(["xmd_0000000000000006", "xmd_0000000000000005"]);
    const worker = await recall(
      { query: "staging deploy", limit: 1 },
      { kind: "bot", botId: "scout", conversationId: "conv-main", turnId: "turn-1", orchestrator: false, workerId: "w-1" },
    );
    expect(worker.external).toHaveLength(1);
    const none = await recall({ query: "unmatchedword" });
    expect(none.external).toBeUndefined();
  });

  it("attaches external snippets after native memory and stores external ids in the receipt", async () => {
    const world = await openWorld();
    worlds.push(world);
    world.db.prepare("INSERT INTO devices (id, name, kind, paired_at) VALUES ('dev-primary', 'primary', 'primary', ?)").run(WORLD_NOW);
    addSource(world.db, { id: "src_0123456789abcdef", label: "aside", lastSyncAt: "2026-12-20T00:00:00.000Z" });
    addDocument(world.db, {
      id: "xmd_0123456789abcdef",
      sourceId: "src_0123456789abcdef",
      relPath: "user/staging.md",
      heading: "Staging",
      content: "Staging host aside note: heron-box.",
      mtime: "2026-12-21T10:00:00.000Z",
    });
    const native = insertMemoryRecord(world.db, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "fact",
      summary: "Staging host is heron-box.",
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
    });
    const turnId = randomUUID();
    world.db
      .prepare("INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts) VALUES (?, ?, 'user', 'running', ?, '[]')")
      .run(turnId, world.main, WORLD_NOW);
    insertMessage(world.db, {
      id: randomUUID(),
      conversationId: world.main,
      kind: "user",
      authorBotId: null,
      turnId,
      text: "Where is the staging host?",
      data: { attachments: [] },
      createdAt: WORLD_NOW,
      unread: false,
    });
    const direct = selectMemoryRecall(world.db, {
      query: "Where is the staging host?",
      allowlist: [{ kind: "global", ref: "default" }, { kind: "bot", ref: BOT }],
      now: WORLD_NOW,
    });
    expect(direct.rendered.text).toContain(RECALL_NOTE_HEADER);
    attachRecall(world.db, world.dataDir, { id: turnId, conversationId: world.main, botId: BOT }, WORLD_NOW);

    const stored = listStoredMessages(world.db, world.main).find((row) => row.message.turn === turnId);
    const recall = stored?.recall ?? "";
    expect(recall).toContain(RECALL_NOTE_HEADER);
    expect(recall).toContain(RECALL_EXTERNAL_NOTE_HEADER);
    expect(recall).toContain(`- [${native.id}]`);
    expect(recall).toContain("- [aside, user/staging.md, 2026-12-21] Staging host aside note: heron-box.");
    expect(recall.indexOf(RECALL_NOTE_HEADER)).toBeLessThan(recall.indexOf(RECALL_EXTERNAL_NOTE_HEADER));
    expect(toContents(listStoredMessages(world.db, world.main)).map((item) => item.text).join("\n")).toContain(
      RECALL_EXTERNAL_NOTE_HEADER,
    );

    const row = world.db
      .prepare(
        `SELECT selected_ids_json, rendered_ids_json, external_selected_ids_json, external_rendered_ids_json, query_sha256
         FROM memory_prefetch_receipts WHERE turn_id = ?`,
      )
      .get(turnId);
    expect(row).toBeDefined();
    expect(JSON.parse(String(row?.["selected_ids_json"]))).toEqual([native.id]);
    expect(JSON.parse(String(row?.["rendered_ids_json"]))).toEqual([native.id]);
    expect(JSON.parse(String(row?.["external_selected_ids_json"]))).toEqual(["xmd_0123456789abcdef"]);
    expect(JSON.parse(String(row?.["external_rendered_ids_json"]))).toEqual(["xmd_0123456789abcdef"]);
    const receiptText = JSON.stringify(row);
    expect(receiptText).not.toContain("user/staging.md");
    expect(receiptText).not.toContain("heron-box");
    expect(receiptText).not.toContain("Where is the staging host?");
  });
});
