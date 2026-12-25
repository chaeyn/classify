import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { insertMessage, listStoredMessages } from "../conversations/messages.js";
import { removeTempDirs } from "../db/temp-database.test-util.js";
import { text, type Row } from "../db/rows.js";
import { toContents } from "../loop/context.js";
import { attachRecall, prefetchEligible } from "./attach.js";
import { sha256Hex } from "./diagnose.js";
import { insertMemoryRecord } from "./records.js";
import { PREFETCH_RECEIPT_CAP, prunePrefetchReceipts, savePrefetchReceipt } from "./receipts.js";
import { RECALL_NOTE_HEADER } from "./selector.js";
import { ask, BOT, openWorld, WORLD_NOW, type World } from "./world.test-util.js";

const worlds: World[] = [];

afterEach(() => {
  for (const world of worlds.splice(0)) world.db.close();
  removeTempDirs();
});

async function world(): Promise<World> {
  const made = await openWorld();
  worlds.push(made);
  return made;
}

function addTurn(
  made: World,
  input: {
    readonly id?: string;
    readonly conversationId: string;
    readonly trigger: string;
    readonly team?: Record<string, unknown>;
  },
): string {
  const id = input.id ?? randomUUID();
  made.db
    .prepare(
      `INSERT INTO turns (id, conversation_id, trigger, status, started_at, attempts, team)
       VALUES (?, ?, ?, 'running', ?, '[]', ?)`,
    )
    .run(id, input.conversationId, input.trigger, WORLD_NOW, input.team === undefined ? null : JSON.stringify(input.team));
  return id;
}

function receipt(made: World, turnId: string): Row {
  const row = made.db.prepare("SELECT * FROM memory_prefetch_receipts WHERE turn_id = ?").get(turnId);
  if (row === undefined) throw new Error(`no receipt for ${turnId}`);
  return row;
}

describe("prefetchEligible", () => {
  it("allows user, bot, team answer, and team work turns and excludes quick, retry, routine, and passive read", async () => {
    const made = await world();
    const user = addTurn(made, { conversationId: made.main, trigger: "user" });
    const bot = addTurn(made, { conversationId: made.main, trigger: "bot" });
    const retry = addTurn(made, { conversationId: made.main, trigger: "retry" });
    const routine = addTurn(made, { conversationId: made.main, trigger: "routine" });
    const answer = addTurn(made, { conversationId: made.seat, trigger: "user", team: { conversation: "team-1", post: "p1" } });
    const work = addTurn(made, { conversationId: made.seat, trigger: "user", team: { conversation: "team-1", post: "p1", role: "work" } });
    const read = addTurn(made, { conversationId: made.seat, trigger: "user", team: { conversation: "team-1", post: "p1", role: "read" } });
    expect(prefetchEligible(made.db, { id: user, trigger: "user" }, false)).toBe(true);
    expect(prefetchEligible(made.db, { id: user, trigger: "user" }, true)).toBe(false);
    expect(prefetchEligible(made.db, { id: bot, trigger: "bot" }, false)).toBe(true);
    expect(prefetchEligible(made.db, { id: retry, trigger: "retry" }, false)).toBe(false);
    expect(prefetchEligible(made.db, { id: routine, trigger: "routine" }, false)).toBe(false);
    expect(prefetchEligible(made.db, { id: answer, trigger: "user" }, false)).toBe(true);
    expect(prefetchEligible(made.db, { id: work, trigger: "user" }, false)).toBe(true);
    expect(prefetchEligible(made.db, { id: read, trigger: "user" }, false)).toBe(false);
  });
});

describe("structured prefetch and receipts", () => {
  it("renders the canonical note, stores it once, and writes a metadata-only receipt", async () => {
    const made = await world();
    const record = insertMemoryRecord(made.db, {
      id: "mem_0000000000000001",
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "decision",
      subject: "worker-model",
      summary: "Default worker model is deepseek eco.",
      tags: ["worker", "model"],
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
    });
    insertMemoryRecord(made.db, {
      scopeKind: "bot",
      scopeRef: "other",
      botId: "other",
      kind: "fact",
      summary: "Other bot note should never be selected.",
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
    });
    const query = "What is our worker model?";
    const asked = ask(made, made.main, query);
    attachRecall(made.db, made.dataDir, { id: asked.turnId, conversationId: made.main, botId: BOT });
    const stored = made.db.prepare("SELECT data FROM messages WHERE id = ?").get(asked.messageId);
    const data = JSON.parse(text(stored ?? {}, "data")) as { recall?: string };
    expect(data.recall).toContain(RECALL_NOTE_HEADER);
    expect(data.recall).toContain(`[${record.id}] (bot, decision, 2026-12-20, subject:worker-model) Default worker model is deepseek eco.`);
    expect(data.recall?.length ?? 0).toBeLessThanOrEqual(900);

    const row = receipt(made, asked.turnId);
    expect(row["id"]).toMatch(/^rcp_[0-9a-f]{16}$/);
    expect(row).toMatchObject({
      turn_id: asked.turnId,
      conversation_id: made.main,
      bot_id: BOT,
      trigger: "user",
      query_sha256: sha256Hex(query),
      project_status: "outside_repo",
    });
    const allowlist = JSON.parse(text(row, "allowlist_json")) as readonly Record<string, string>[];
    expect(allowlist[0]).toEqual({ scopeKind: "global", scopeRef: "default" });
    expect(allowlist[1]).toEqual({ scopeKind: "bot", scopeRef: BOT });
    expect(JSON.parse(text(row, "selected_ids_json"))).toEqual([record.id]);
    expect(JSON.parse(text(row, "rendered_ids_json"))).toEqual([record.id]);
    const exclusions = JSON.parse(text(row, "exclusions_json")) as Record<string, number>;
    expect(exclusions["scope_mismatch"]).toBe(1);
    const serialized = JSON.stringify(row);
    expect(serialized).not.toContain(query);
    expect(serialized).not.toContain("deepseek eco");
    expect(serialized).not.toContain("Other bot note");

    attachRecall(made.db, made.dataDir, { id: asked.turnId, conversationId: made.main, botId: BOT });
    expect(made.db.prepare("SELECT count(*) AS n FROM memory_prefetch_receipts WHERE turn_id = ?").get(asked.turnId)?.["n"]).toBe(1);
  });

  it("writes a receipt for an empty evaluation and attaches the note to a bot turn prompt row", async () => {
    const made = await world();
    const empty = ask(made, made.main, "Write a haiku about rain.");
    attachRecall(made.db, made.dataDir, { id: empty.turnId, conversationId: made.main, botId: BOT });
    const emptyRow = receipt(made, empty.turnId);
    expect(JSON.parse(text(emptyRow, "selected_ids_json"))).toEqual([]);
    expect(JSON.parse(text(emptyRow, "rendered_ids_json"))).toEqual([]);
    expect(made.db.prepare("SELECT json_extract(data, '$.recall') AS recall FROM messages WHERE id = ?").get(empty.messageId)).toEqual({ recall: "" });

    const deploy = insertMemoryRecord(made.db, {
      scopeKind: "bot",
      scopeRef: BOT,
      botId: BOT,
      kind: "procedure",
      summary: "Deploy uses staging canary first.",
      tags: ["deploy", "canary"],
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
    });
    const turnId = addTurn(made, { conversationId: made.main, trigger: "bot" });
    const promptId = randomUUID();
    insertMessage(made.db, {
      id: promptId,
      conversationId: made.main,
      kind: "event",
      authorBotId: null,
      turnId,
      text: "Message from Lead\nRun the deploy now.",
      data: { type: "turn-prompt", turnPrompt: true },
      createdAt: WORLD_NOW,
      unread: false,
    });
    attachRecall(made.db, made.dataDir, { id: turnId, conversationId: made.main, botId: BOT });
    const promptRow = receipt(made, turnId);
    expect(promptRow["trigger"]).toBe("bot");
    expect(JSON.parse(text(promptRow, "rendered_ids_json"))).toHaveLength(1);
    const first = toContents(listStoredMessages(made.db, made.main)).at(-1);
    expect(first?.role).toBe("user");
    expect(first && "text" in first ? first.text : "").toBe(
      `Message from Lead\nRun the deploy now.\n\n${RECALL_NOTE_HEADER}\n- [${deploy.id}] (bot, procedure, 2026-12-20) Deploy uses staging canary first.`,
    );
  });

  it("recalls team scope records on team work turns and resolves project scope from the bot folder", async () => {
    const made = await world();
    insertMemoryRecord(made.db, {
      scopeKind: "team",
      scopeRef: "team-1",
      kind: "procedure",
      summary: "Standup notes stay to one line.",
      tags: ["standup", "notes"],
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
    });
    const work = ask(made, made.seat, "Keep standup notes short.");
    made.db.prepare("UPDATE turns SET team = ? WHERE id = ?").run(JSON.stringify({ conversation: "team-1", post: "p1", role: "work" }), work.turnId);
    attachRecall(made.db, made.dataDir, { id: work.turnId, conversationId: made.seat, botId: BOT });
    const workReceipt = receipt(made, work.turnId);
    expect(JSON.parse(text(workReceipt, "rendered_ids_json"))).toHaveLength(1);
    expect((JSON.parse(text(workReceipt, "allowlist_json")) as readonly { scopeKind: string; scopeRef: string }[]).some(
      (entry) => entry.scopeKind === "team" && entry.scopeRef === "team-1",
    )).toBe(true);

    const projectId = "prj:0123456789abcdef0123456789abcdef";
    const folder = join(made.dataDir, "bots", BOT, ".classify");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "project-id"), `${projectId}\n`);
    const projectRecord = insertMemoryRecord(made.db, {
      scopeKind: "project",
      scopeRef: projectId,
      kind: "procedure",
      subject: "deploy-checklist",
      summary: "Verify smoke tests before deploy cuts over traffic.",
      tags: ["deploy", "smoke"],
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
    });
    const asked = ask(made, made.main, "Please run deploy now.");
    attachRecall(made.db, made.dataDir, { id: asked.turnId, conversationId: made.main, botId: BOT });
    const row = receipt(made, asked.turnId);
    expect(row["project_status"]).toBe("resolved");
    expect(JSON.parse(text(row, "allowlist_json"))).toContainEqual({ scopeKind: "project", scopeRef: projectId });
    expect(JSON.parse(text(row, "rendered_ids_json"))).toEqual([projectRecord.id]);
  });

  it("keeps one receipt per turn and prunes to the newest 500 rows", async () => {
    const made = await world();
    const turnId = addTurn(made, { conversationId: made.main, trigger: "user" });
    const base = {
      turnId,
      conversationId: made.main,
      botId: BOT,
      trigger: "user",
      querySha256: sha256Hex("query"),
      allowlist: [{ kind: "global" as const, ref: "default" }],
      projectStatus: "outside_repo" as const,
      selectedIds: [],
      renderedIds: [],
      exclusions: {},
      createdAt: WORLD_NOW,
    };
    const first = savePrefetchReceipt(made.db, base);
    const second = savePrefetchReceipt(made.db, { ...base, renderedIds: ["mem_0000000000000001"] });
    expect(second).not.toBe(first);
    expect(made.db.prepare("SELECT count(*) AS n FROM memory_prefetch_receipts WHERE turn_id = ?").get(turnId)?.["n"]).toBe(1);
    expect(made.db.prepare("SELECT id FROM memory_prefetch_receipts WHERE turn_id = ?").get(turnId)?.["id"]).toBe(second);

    made.db.prepare("DELETE FROM memory_prefetch_receipts").run();
    const insert = made.db.prepare(
      `INSERT INTO memory_prefetch_receipts (
         id, turn_id, conversation_id, bot_id, trigger, query_sha256, allowlist_json, project_status,
         selected_ids_json, rendered_ids_json, exclusions_json, created_at
       ) VALUES (?, ?, ?, ?, 'user', ?, '[]', 'outside_repo', '[]', '[]', '{}', ?)`,
    );
    for (let index = 0; index < PREFETCH_RECEIPT_CAP + 5; index += 1) {
      insert.run(
        `rcp_${String(index).padStart(16, "0")}`,
        `turn-${String(index)}`,
        made.main,
        BOT,
        sha256Hex(String(index)),
        new Date(Date.parse(WORLD_NOW) + index * 1000).toISOString(),
      );
    }
    expect(prunePrefetchReceipts(made.db)).toBe(5);
    expect(made.db.prepare("SELECT count(*) AS n FROM memory_prefetch_receipts").get()?.["n"]).toBe(PREFETCH_RECEIPT_CAP);
    expect(made.db.prepare("SELECT 1 FROM memory_prefetch_receipts WHERE turn_id = 'turn-0'").get()).toBeUndefined();
    expect(made.db.prepare("SELECT 1 FROM memory_prefetch_receipts WHERE turn_id = ?").get(`turn-${String(PREFETCH_RECEIPT_CAP + 4)}`)).toBeDefined();
  });
});
