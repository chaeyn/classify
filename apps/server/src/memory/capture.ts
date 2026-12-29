import type { DatabaseSync } from "node:sqlite";
import { FACTS_CAP } from "../bots/budget.js";
import { readMemoryText } from "../bots/files.js";
import { withTransaction } from "../db/database.js";
import { botMemoryFolder } from "../permissions/paths.js";
import { containsSecret } from "../tools/redact.js";
import { sweepExpiredMemory } from "./expiry.js";
import { itemKey, ITEM_TEXT_CAP, type MemoryItem } from "./items.js";
import { mirrorBotMemoryFiles } from "./legacy-sync.js";
import { rank } from "./rank.js";
import {
  insertMemoryRecord,
  listMemoryRecords,
  updateMemoryRecord,
  MEMORY_SUMMARY_CAP,
  type MemoryRecord,
} from "./records.js";

const CAPTURE_LIMIT = 5;
const CAPTURE_SHOWN = 12;

interface CapturedMemory {
  readonly text: string;
  readonly replaces: number | null;
}

interface CaptureOperation {
  readonly summary: string;
  readonly newRecord: boolean;
  readonly replaced: MemoryRecord | null;
}

export interface CaptureSource {
  readonly conversationId?: string | null;
  readonly turnId?: string | null;
}

class CaptureWriteFailed extends Error {
  constructor() {
    super("capture write failed");
    this.name = "CaptureWriteFailed";
  }
}

export const CAPTURE_RULES = [
  "Also list memories: lasting facts and decisions the person stated in this history that are worth knowing months from now, such as preferences, names, dates, choices made, and how things are set up.",
  "Leave out small talk, one-off requests, things that are only true today, rules for how the bot works (those belong in the SOUL), secrets, and another person's private data.",
  `Write each memory as one short sentence that stands on its own, at most ${String(ITEM_TEXT_CAP)} characters, in the language the person used.`,
  "Current memory lists numbered items already stored. Do not repeat one. When a new memory replaces a numbered item, give that number as replaces.",
  `Give at most ${String(CAPTURE_LIMIT)} memories, or none.`,
].join("\n");

export function relatedItems(db: DatabaseSync, botId: string, history: string): MemoryItem[] {
  const nowIso = new Date().toISOString();
  const items = listMemoryRecords(db, { scopeKind: "bot", scopeRef: botId, status: "active" })
    .filter((record) => record.expiresAt === null || record.expiresAt > nowIso)
    .map((record, index) => recordToItem(record, index));
  return rank(
    history,
    items.map((item) => ({ value: item, text: item.text, time: item.date ?? "" })),
  )
    .slice(0, CAPTURE_SHOWN)
    .map((entry) => entry.value);
}

function recordToItem(record: MemoryRecord, index: number): MemoryItem {
  const day = (record.updatedAt || record.createdAt).slice(0, 10);
  const clean = record.summary.replace(/\s+/g, " ").trim();
  const raw = day.length > 0 ? `- ${clean} (as of ${day})` : `- ${clean}`;
  return {
    index,
    text: clean,
    date: day.length > 0 ? day : null,
    superseded: false,
    raw,
    firstLine: 0,
    lastLine: 0,
  };
}

export function memoryPrompt(shown: readonly MemoryItem[]): string {
  if (shown.length === 0) return "Current memory:\n(none)";
  return `Current memory:\n${shown.map((item, index) => `${String(index + 1)}. ${item.text}`).join("\n")}`;
}

export function parseMemories(answer: string): CapturedMemory[] {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(answer.slice(start, end + 1));
  } catch {
    return [];
  }
  if (typeof raw !== "object" || raw === null) return [];
  const list = (raw as Record<string, unknown>)["memories"];
  if (!Array.isArray(list)) return [];
  const out: CapturedMemory[] = [];
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const { text, replaces } = entry as Record<string, unknown>;
    if (typeof text !== "string" || itemKey(text).length === 0 || containsSecret(text)) continue;
    const target = typeof replaces === "number" && Number.isSafeInteger(replaces) && replaces > 0 ? replaces : null;
    out.push({ text: text.replace(/\s+/g, " ").trim().slice(0, ITEM_TEXT_CAP), replaces: target });
    if (out.length === CAPTURE_LIMIT) break;
  }
  return out;
}

export function storeMemories(
  db: DatabaseSync,
  dataDir: string,
  botId: string,
  memories: readonly CapturedMemory[],
  shown: readonly MemoryItem[],
  now: Date,
  source: CaptureSource = {},
): { readonly added: number; readonly retired: number; readonly capped?: number } {
  sweepExpiredMemory(db, now);
  if (memories.length === 0) return { added: 0, retired: 0 };
  const date = now.toISOString().slice(0, 10);
  const nowIso = now.toISOString();
  const folder = botMemoryFolder(dataDir, botId);
  const currentLength = readMemoryText(folder, "facts.md").length;
  try {
    return withTransaction(db, () => {
      const active = listMemoryRecords(db, { scopeKind: "bot", scopeRef: botId, status: "active" });
      const activeByKey = new Map<string, MemoryRecord>();
      for (const record of active) activeByKey.set(itemKey(record.summary), record);
      const plannedKeys = new Set(activeByKey.keys());
      const supersededIds = new Set<string>();
      const ops: CaptureOperation[] = [];

      for (const memory of memories) {
        const summary = memory.text.replace(/\s+/g, " ").trim().slice(0, MEMORY_SUMMARY_CAP);
        const key = itemKey(summary);
        if (key.length === 0 || containsSecret(summary)) continue;
        const oldItem = memory.replaces === null ? undefined : shown[memory.replaces - 1];
        let replacedRecord: MemoryRecord | null = null;
        if (oldItem !== undefined && itemKey(oldItem.text) !== key) {
          const candidate = activeByKey.get(itemKey(oldItem.text));
          if (candidate !== undefined && !supersededIds.has(candidate.id)) {
            replacedRecord = candidate;
            supersededIds.add(candidate.id);
          }
        }
        if (plannedKeys.has(key)) {
          if (replacedRecord !== null) ops.push({ summary, newRecord: false, replaced: replacedRecord });
          continue;
        }
        plannedKeys.add(key);
        ops.push({ summary, newRecord: true, replaced: replacedRecord });
      }

      if (ops.length === 0) return { added: 0, retired: 0 };
      const removed = new Set(ops.flatMap((op) => (op.replaced === null ? [] : [op.replaced.id])));
      const previewLength = previewFactsLength(active, removed, ops.filter((op) => op.newRecord), date);
      if (previewLength > FACTS_CAP && previewLength > currentLength) {
        return { added: 0, retired: 0, capped: previewLength };
      }

      const idByKey = new Map<string, string>();
      for (const record of active) idByKey.set(itemKey(record.summary), record.id);
      const superseded = new Set<string>();
      let added = 0;
      let retired = 0;
      for (const op of ops) {
        const key = itemKey(op.summary);
        let successorId: string;
        if (op.newRecord) {
          const inserted = insertMemoryRecord(db, {
            scopeKind: "bot",
            scopeRef: botId,
            botId,
            kind: "fact",
            summary: op.summary,
            status: "active",
            retention: "durable",
            admission: "compaction",
            sourceConversationId: source.conversationId ?? null,
            sourceTurnId: source.turnId ?? null,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
          successorId = inserted.id;
          idByKey.set(key, inserted.id);
          added += 1;
        } else {
          const existingId = idByKey.get(key);
          if (existingId === undefined) continue;
          successorId = existingId;
        }
        if (op.replaced !== null && !superseded.has(op.replaced.id)) {
          const prior = updateMemoryRecord(db, op.replaced.id, {
            status: "superseded",
            supersededBy: successorId,
            retireReason: "superseded",
            updatedAt: nowIso,
          });
          if (prior !== null) {
            superseded.add(op.replaced.id);
            retired += 1;
          }
        }
      }
      if (added === 0 && retired === 0) return { added: 0, retired: 0 };
      const mirrored = mirrorBotMemoryFiles(db, dataDir, botId);
      if (!mirrored.factsWritten) throw new CaptureWriteFailed();
      return { added, retired };
    });
  } catch (error) {
    if (error instanceof CaptureWriteFailed) return { added: 0, retired: 0 };
    throw error;
  }
}

function previewFactsLength(
  active: readonly MemoryRecord[],
  removed: ReadonlySet<string>,
  additions: readonly CaptureOperation[],
  date: string,
): number {
  const lines: string[] = [];
  for (const record of active) {
    if (removed.has(record.id)) continue;
    lines.push(recordFactsLine(record.summary, (record.updatedAt || record.createdAt).slice(0, 10)));
  }
  for (const addition of additions) lines.push(recordFactsLine(addition.summary, date));
  return lines.length === 0 ? 0 : lines.join("\n").length + 1;
}

function recordFactsLine(summary: string, day: string): string {
  const clean = summary.replace(/\s+/g, " ").trim();
  return day.length > 0 ? `- ${clean} (as of ${day})` : `- ${clean}`;
}
