import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  MEMORY_KINDS,
  type MemoryConsolidationChange as MemoryConsolidationChangeView,
  type MemoryConsolidationRun as MemoryConsolidationRunView,
  type MemoryConsolidationOperation,
  type MemoryConsolidationRunStatus,
  type MemoryKind,
  type Params,
  type Result,
  isPlainObject,
} from "@chaeyn/classify-protocol";
import { providerAccountFor } from "../accounts/accounts.js";
import { untrustedText } from "../bots/soul.js";
import { withTransaction } from "../db/database.js";
import { int, json, text, textOrNull, type Row } from "../db/rows.js";
import type { ProviderSource } from "../loop/engine.js";
import { backgroundTarget } from "../models/tasks.js";
import type { FetchLike } from "../providers/types.js";
import type { SecretStore } from "../secrets/store.js";
import { dailyConsolidationEnabled, memoryAutoGenerate, memoryKeepDays } from "../settings/memory.js";
import { sweepExpiredMemory } from "./expiry.js";
import { consolidationHistoryRun } from "./history.js";
import { MethodError } from "../protocol/errors.js";
import { containsSecret, redactStoredText } from "../tools/redact.js";
import { meteredStream } from "../usage/model-usage.js";
import {
  defaultRetention,
  expiryFor,
  findMemoryHints,
  guardMemoryText,
  hasRelativeTimePhrase,
  normalizeMemorySummary,
  relativeDateCandidates,
  stripRelativeTimePhrases,
} from "./admission.js";
import { noteActiveMemoryWrite } from "./export-job.js";
import { mirrorBotMemoryFiles } from "./legacy-sync.js";
import {
  getMemoryRecord,
  insertMemoryRecord,
  isValidMemorySubject,
  listMemoryRecords,
  newMemoryRecordId,
  rowToMemoryRecord,
  updateMemoryRecord,
  MEMORY_DETAIL_CAP,
  MEMORY_SUMMARY_CAP,
  MEMORY_TAGS_CAP,
  type MemoryRecord,
  type MemoryScopeEntry,
  type MemoryScopeKind,
  type MemoryRetention,
} from "./records.js";

const CONSOLIDATION_HOUR = 4;
const CONSOLIDATION_TICK_MS = 60_000;
const CONSOLIDATION_LOG_DIR = "memory/consolidation";

const LOCK_STALE_MS = 30 * 60 * 1000;
const WINDOW_MS = 24 * 60 * 60 * 1000;
const PROMPT_CHAR_CAP = 24_000;
const MAX_PROMPT_RECORDS = 300;
const MAX_EXCERPT_TEXT = 1200;
const MAX_RECORD_DETAIL = 600;
const MAX_OUTPUT_TOKENS = 4000;
const MODEL_TIMEOUT_MS = 60_000;
const ERROR_LIMIT = 2000;
const DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/gu;

type ConsolidationModelAnswer = {
  readonly text: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly model?: string;
};

export type ConsolidationModel = (system: string, prompt: string) => Promise<ConsolidationModelAnswer>;

export interface ConsolidationHost {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly now: () => Date;
  readonly secrets?: SecretStore;
  readonly fetch?: FetchLike;
  readonly loadProvider?: ProviderSource;
  readonly model?: () => ConsolidationModel | null;
  readonly pid?: number;
}

interface WindowMessage {
  readonly id: string;
  readonly turnId: string | null;
  readonly conversationId: string;
  readonly conversationKind: string;
  readonly botId: string;
  readonly role: "person" | "assistant";
  readonly text: string;
  readonly createdAt: string;
  readonly seq: number;
}

interface PlannedChange {
  readonly id: string;
  readonly op: MemoryConsolidationOperation;
  readonly recordId: string;
  readonly relatedRecordId: string | null;
  readonly sourceTurnIds: readonly string[];
  readonly before: MemoryRecord | null;
  readonly after: MemoryRecord;
  readonly applied: boolean;
}

interface PromptResult {
  readonly system: string;
  readonly prompt: string;
  readonly includedMessages: readonly WindowMessage[];
  readonly includedRecords: readonly MemoryRecord[];
  readonly truncated: boolean;
}

const SYSTEM_PROMPT = [
  "You consolidate a person's structured memory.",
  "Read the conversation excerpts and existing memory records, then return proposed changes as one JSON object.",
  'Return only: {"operations":[...]} with no other text.',
  "Each operation is an object with fields:",
  '{"op":"add","scopeKind":"global|bot|team|project","scopeRef":"default|<id>","kind":"fact|decision|preference|procedure|episode","subject":"<lowercase slug or null>","summary":"...","detail":"...","tags":["..."],"sourceTurnIds":["<excerpt id>"],"confidence":"high|medium|low"}',
  '{"op":"merge","recordId":"<survivorid>","duplicateIds":["<duplicateid>"],"tags":["..."],"detail":"...","sourceTurnIds":["<excerpt id>"]}',
  '{"op":"supersede","recordId":"<old active id>","summary":"...","detail":"...","kind":"...","subject":"...","tags":["..."],"sourceTurnIds":["<excerpt id>"]}',
  '{"op":"supersede","recordId":"<old active id>","relatedRecordId":"<existing active successor id>","sourceTurnIds":["<excerpt id>"]}',
  '{"op":"normalize_date","recordId":"<old active id>","summary":"...","detail":"...","sourceTurnIds":["<in-window excerpt id>"]}',
  '{"op":"pending_supersede","recordId":"<old active id>","summary":"...","detail":"...","kind":"...","subject":"...","tags":["..."],"sourceTurnIds":["<excerpt id>"]}',
  "Rules: never invent facts. Cite at least one source id from the excerpts for any content change. Never include secrets. Never use external documents. Never delete records. Use absolute YYYY-MM-DD dates. Send uncertain or conflicting updates to pending_supersede or use confidence low. Only use existing record ids and existing scopes. Keep summaries at most 300 characters and details at most 4000 characters. Write in the language of the source.",
].join("\n");

function newRunId(): string {
  return `mcr_${randomBytes(8).toString("hex")}`;
}

function newChangeId(): string {
  return `mch_${randomBytes(8).toString("hex")}`;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function localDateOf(now: Date): string {
  return `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function nextConsolidationAt(now: Date): Date {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), CONSOLIDATION_HOUR, 0, 0, 0);
  if (today.getTime() > now.getTime()) return today;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, CONSOLIDATION_HOUR, 0, 0, 0);
}

function todaySlot(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), CONSOLIDATION_HOUR, 0, 0, 0);
}

export function consolidationDue(db: DatabaseSync, now: Date): boolean {
  if (!dailyConsolidationEnabled(db) || !memoryAutoGenerate(db)) return false;
  if (now.getTime() < todaySlot(now).getTime()) return false;
  const row = db
    .prepare("SELECT 1 AS ok FROM memory_consolidation_runs WHERE local_date = ? LIMIT 1")
    .get(localDateOf(now));
  return row === undefined;
}

function acquireLock(host: ConsolidationHost, now: Date): boolean {
  const pid = host.pid ?? process.pid;
  const startedAt = now.toISOString();
  return withTransaction(host.db, () => {
    const held = host.db.prepare("SELECT started_at FROM memory_consolidation_lock WHERE id = 1").get();
    if (held !== undefined) {
      const heldAt = text(held, "started_at");
      if (now.getTime() - Date.parse(heldAt) < LOCK_STALE_MS) return false;
      host.db.prepare("DELETE FROM memory_consolidation_lock WHERE id = 1").run();
    }
    host.db
      .prepare(
        `INSERT INTO memory_consolidation_lock (id, pid, started_at) VALUES (1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET pid = excluded.pid, started_at = excluded.started_at`,
      )
      .run(pid, startedAt);
    return true;
  });
}

function releaseLock(db: DatabaseSync): void {
  db.prepare("DELETE FROM memory_consolidation_lock WHERE id = 1").run();
}

function makeDefaultModel(host: ConsolidationHost): ConsolidationModel | null {
  const target = backgroundTarget(host.db, host.now());
  if (target === null) return null;
  const { secrets, fetch } = host;
  if (secrets === undefined || fetch === undefined) return null;
  const load =
    host.loadProvider ??
    ((db: DatabaseSync, store: SecretStore, account: string) =>
      providerAccountFor(db, store, account, { fetch, now: host.now() }));
  return async (system, prompt) => {
    const loaded = await load(host.db, secrets, target.account);
    const signal = AbortSignal.timeout(MODEL_TIMEOUT_MS);
    let answer = "";
    let inputTokens = 0;
    let outputTokens = 0;
    for await (const event of meteredStream(
      { kind: "memory-consolidate", bot: null, conversation: null, db: host.db, now: host.now },
      loaded,
      {
        model: target.model,
        system,
        messages: [{ role: "user", text: prompt }],
        maxTokens: MAX_OUTPUT_TOKENS,
        cacheTtl: "5m",
        signal,
        ...(target.effort === null || target.effort.length === 0 ? {} : { effort: target.effort }),
      },
      { fetch },
    )) {
      if (event.type === "text") answer += event.text;
      if (event.type === "text_taken") answer = "";
      if (event.type === "usage") {
        inputTokens += event.input;
        outputTokens += event.output;
      }
      if (event.type === "done" && event.stop !== "end" && event.stop !== "max_tokens") {
        throw new Error(event.error?.message ?? `the model stopped with ${event.stop}`);
      }
    }
    if (signal.aborted) throw new Error("the model timed out");
    return { text: answer, inputTokens, outputTokens, model: target.model };
  };
}

function resolveModel(host: ConsolidationHost): ConsolidationModel | null {
  if (host.model !== undefined) return host.model();
  return makeDefaultModel(host);
}

const PERSON_OR_REPLY = `m.replaced_by IS NULL
  AND (json_extract(m.data, '$.teamPost') IS NULL OR json_extract(m.data, '$.leaderRead') = 1)
  AND json_extract(m.data, '$.planInput') IS NULL
  AND ((m.kind = 'user' AND m.author_bot_id IS NULL)
    OR (m.kind = 'assistant' AND coalesce(json_extract(m.data, '$.post'), 'reply') NOT IN ('progress', 'file')))`;

function loadWindowMessages(db: DatabaseSync, fromIso: string, toIso: string): WindowMessage[] {
  const rows = db
    .prepare(
      `SELECT m.id AS id, m.turn_id AS turn_id, m.conversation_id AS conversation_id,
              c.kind AS conversation_kind, c.bot_id AS bot_id, m.kind AS kind,
              coalesce(m.text, '') AS body, m.created_at AS created_at, m.seq AS seq
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       LEFT JOIN turns t ON t.id = m.turn_id
       WHERE c.kind IN ('main', 'briefing', 'team')
         AND (t.id IS NULL OR (t.trigger = 'user' AND t.plan_step IS NULL))
         AND ${PERSON_OR_REPLY}
         AND m.created_at > ? AND m.created_at <= ?
       ORDER BY m.created_at ASC, m.seq ASC`,
    )
    .all(fromIso, toIso);
  const out: WindowMessage[] = [];
  for (const row of rows) {
    out.push({
      id: text(row, "id"),
      turnId: textOrNull(row, "turn_id"),
      conversationId: text(row, "conversation_id"),
      conversationKind: text(row, "conversation_kind"),
      botId: text(row, "bot_id"),
      role: text(row, "kind") === "user" ? "person" : "assistant",
      text: text(row, "body"),
      createdAt: text(row, "created_at"),
      seq: int(row, "seq"),
    });
  }
  return out;
}

function loadRecordWork(db: DatabaseSync, fromIso: string): MemoryRecord[] {
  const rows = db
    .prepare(
      `SELECT id, scope_kind, scope_ref, bot_id, kind, subject, summary, detail, tags_json,
              status, retention, admission, source_conversation_id, source_turn_id,
              superseded_by, retire_reason, pinned, recall_count, last_recalled_at,
              expires_at, review_due_at, created_at, updated_at
       FROM memory_records
       WHERE created_at > ? OR updated_at > ?
       ORDER BY updated_at DESC, id ASC`,
    )
    .all(fromIso, fromIso);
  return rows.map((row) => rowToMemoryRecord(row));
}

function lastCompletedWindowEnd(db: DatabaseSync): string | null {
  const row = db
    .prepare(
      "SELECT max(window_end) AS window_end FROM memory_consolidation_runs WHERE status = 'completed' AND window_end IS NOT NULL",
    )
    .get();
  return row === undefined ? null : textOrNull(row, "window_end");
}

function scopeKey(scope: { readonly scopeKind: MemoryScopeKind; readonly scopeRef: string }): string {
  return `${scope.scopeKind}\0${scope.scopeRef}`;
}

function scopeFromRecord(record: MemoryRecord): MemoryScopeEntry {
  return { kind: record.scopeKind, ref: record.scopeRef };
}

function affectedScopes(
  db: DatabaseSync,
  messages: readonly WindowMessage[],
  recordWork: readonly MemoryRecord[],
): MemoryScopeEntry[] {
  const out: MemoryScopeEntry[] = [];
  const seen = new Set<string>();
  const add = (scope: MemoryScopeEntry): void => {
    const key = scopeKey({ scopeKind: scope.kind, scopeRef: scope.ref });
    if (seen.has(key)) return;
    seen.add(key);
    out.push(scope);
  };
  add({ kind: "global", ref: "default" });
  for (const message of messages) {
    if (message.conversationKind === "team") add({ kind: "team", ref: message.conversationId });
    else add({ kind: "bot", ref: message.botId });
  }
  for (const record of recordWork) {
    add({ kind: record.scopeKind, ref: record.scopeRef });
    if (record.scopeKind === "bot") add({ kind: "bot", ref: record.scopeRef });
  }
  return out;
}

function loadPromptRecords(db: DatabaseSync, scopes: readonly MemoryScopeEntry[]): MemoryRecord[] {
  const clauses: string[] = [];
  const params: string[] = [];
  for (const scope of scopes) {
    clauses.push("(scope_kind = ? AND scope_ref = ?)");
    params.push(scope.kind, scope.ref);
  }
  if (clauses.length === 0) return [];
  const rows = db
    .prepare(
      `SELECT id, scope_kind, scope_ref, bot_id, kind, subject, summary, detail, tags_json,
              status, retention, admission, source_conversation_id, source_turn_id,
              superseded_by, retire_reason, pinned, recall_count, last_recalled_at,
              expires_at, review_due_at, created_at, updated_at
       FROM memory_records
       WHERE status IN ('active', 'pending_review') AND (${clauses.join(" OR ")})
       ORDER BY pinned DESC, updated_at DESC, id ASC
       LIMIT ?`,
    )
    .all(...params, MAX_PROMPT_RECORDS);
  return rows.map((row) => rowToMemoryRecord(row));
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function buildPrompt(input: {
  readonly messages: readonly WindowMessage[];
  readonly records: readonly MemoryRecord[];
  readonly windowStart: string;
  readonly windowEnd: string;
}): PromptResult {
  const budget = PROMPT_CHAR_CAP - SYSTEM_PROMPT.length;
  const lines: string[] = [
    "Consolidate the person's structured memory for this window.",
    `Window: ${input.windowStart} to ${input.windowEnd}.`,
    "",
    "Conversation excerpts (oldest first; cite the excerpt id or turn id):",
  ];
  let used = lines.join("\n").length;
  const includedMessages: WindowMessage[] = [];
  let truncated = false;
  for (const message of input.messages) {
    const role = message.role === "person" ? "person" : "assistant";
    const turn = message.turnId === null ? "" : ` turn=${message.turnId}`;
    const base = `- [${message.id}] at=${message.createdAt} role=${role} conv=${message.conversationId} kind=${message.conversationKind}${turn}: `;
    const fullBody = oneLine(redactStoredText(message.text));
    const body = fullBody.slice(0, MAX_EXCERPT_TEXT);
    let line = redactStoredText(`${base}${body}`);
    const remaining = budget - used - 1;
    if (line.length > remaining) {
      if (includedMessages.length === 0) {
        line = line.slice(0, Math.max(0, remaining));
        truncated = true;
      } else {
        truncated = true;
        break;
      }
    }
    if (used + line.length + 1 > budget) {
      truncated = true;
      break;
    }
    lines.push(line);
    used += line.length + 1;
    includedMessages.push(message);
  }
  const includedRecords: MemoryRecord[] = [];
  const recordHeader = "Existing memory records (reviewed; pinned and recently updated first):";
  if (input.records.length > 0 && used + recordHeader.length + 2 <= budget) {
    lines.push("", recordHeader);
    used += recordHeader.length + 2;
    for (const record of input.records) {
      const subject = record.subject === null ? "-" : record.subject;
      const tags = record.tags.length === 0 ? "-" : record.tags.join(",");
      const detail =
        record.detail === null ? "" : ` detail="${oneLine(redactStoredText(record.detail)).slice(0, MAX_RECORD_DETAIL)}"`;
      const line = redactStoredText(
        `- [${record.id}] scope=${record.scopeKind}:${record.scopeRef} kind=${record.kind} status=${record.status}${record.pinned ? " pinned" : ""} subject=${subject} tags=${tags} updated=${record.updatedAt} summary="${oneLine(redactStoredText(record.summary))}"${detail}`,
      );
      if (used + line.length + 1 > budget) {
        truncated = true;
        break;
      }
      lines.push(line);
      used += line.length + 1;
      includedRecords.push(record);
    }
    if (includedRecords.length < input.records.length) truncated = true;
  } else if (input.records.length > 0) {
    truncated = true;
  }
  return {
    system: SYSTEM_PROMPT,
    prompt: lines.join("\n"),
    includedMessages,
    includedRecords,
    truncated,
  };
}

function untrustedSourcesFor(db: DatabaseSync, messages: readonly WindowMessage[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    if (message.turnId === null) continue;
    const key = `${message.botId}\0${message.turnId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const value of untrustedText(db, message.botId, message.turnId)) out.push(value);
    if (seen.size >= 100) break;
  }
  return out;
}

function parseModelAnswer(raw: string): readonly unknown[] | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const operations = parsed["operations"] ?? parsed["changes"];
  if (Array.isArray(operations)) return [...(operations as unknown[])];
  if (typeof parsed["op"] === "string") return [parsed];
  return null;
}

interface CitationIndex {
  readonly messages: readonly WindowMessage[];
  readonly byId: ReadonlyMap<string, WindowMessage>;
  readonly byTurn: ReadonlyMap<string, WindowMessage>;
}

function buildCitationIndex(messages: readonly WindowMessage[]): CitationIndex {
  const byId = new Map<string, WindowMessage>();
  const byTurn = new Map<string, WindowMessage>();
  for (const message of messages) {
    byId.set(message.id, message);
    if (message.turnId !== null) {
      const existing = byTurn.get(message.turnId);
      if (existing === undefined || (existing.role !== "person" && message.role === "person")) {
        byTurn.set(message.turnId, message);
      }
    }
  }
  return { messages, byId, byTurn };
}

interface ResolvedCitations {
  readonly ids: readonly string[];
  readonly messages: readonly WindowMessage[];
  readonly person: WindowMessage | null;
}

function citationValues(raw: Record<string, unknown>): string[] {
  const keys = ["sourceTurnIds", "source_turn_ids", "turnIds", "turn_ids", "citations", "sourceIds", "source_ids"];
  const out: string[] = [];
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === "string") out.push(value);
    if (Array.isArray(value)) {
      for (const item of value) if (typeof item === "string") out.push(item);
    }
  }
  return out;
}

function resolveCitations(raw: Record<string, unknown>, index: CitationIndex): ResolvedCitations {
  const ids: string[] = [];
  const messages: WindowMessage[] = [];
  const seenIds = new Set<string>();
  const seenMessages = new Set<string>();
  for (const id of citationValues(raw)) {
    const message = index.byId.get(id) ?? index.byTurn.get(id);
    if (message === undefined) continue;
    if (!seenIds.has(id)) {
      seenIds.add(id);
      ids.push(id);
    }
    if (!seenMessages.has(message.id)) {
      seenMessages.add(message.id);
      messages.push(message);
    }
  }
  const person = messages.find((message) => message.role === "person") ?? null;
  return { ids, messages, person };
}

function lowConfidence(raw: Record<string, unknown>): boolean {
  if (raw["uncertain"] === true || raw["needsReview"] === true || raw["needs_review"] === true) return true;
  const confidence = raw["confidence"];
  if (typeof confidence === "string") {
    const normalized = confidence.trim().toLowerCase();
    if (normalized === "low" || normalized === "uncertain") return true;
  }
  if (typeof confidence === "number" && confidence < 0.5) return true;
  return false;
}

function parseKind(value: unknown, fallback: MemoryKind): MemoryKind | null {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string") return null;
  return (MEMORY_KINDS as readonly string[]).includes(value) ? (value as MemoryKind) : null;
}

function parseSummaryValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const summary = normalizeMemorySummary(value);
  if (summary.length === 0 || summary.length > MEMORY_SUMMARY_CAP) return null;
  return summary;
}

function rawSummary(raw: Record<string, unknown>): string | null {
  const value = raw["summary"] ?? raw["newSummary"] ?? raw["new_summary"];
  return parseSummaryValue(value);
}

function parseDetailValue(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  if (value.trim().length === 0) return null;
  if (value.length > MEMORY_DETAIL_CAP) return undefined;
  return value;
}

function hasDetailKey(raw: Record<string, unknown>): boolean {
  return "detail" in raw || "newDetail" in raw || "new_detail" in raw;
}

function rawDetail(raw: Record<string, unknown>): string | null | undefined {
  if ("detail" in raw) return parseDetailValue(raw["detail"]);
  if ("newDetail" in raw) return parseDetailValue(raw["newDetail"]);
  if ("new_detail" in raw) return parseDetailValue(raw["new_detail"]);
  return undefined;
}

function parseSubjectValue(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  if (value.length === 0) return null;
  return isValidMemorySubject(value) ? value : undefined;
}

function normalizeTagsValue(tags: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    const clean = tag.replace(/\s+/g, " ").trim();
    if (clean.length === 0 || clean.length > 32) continue;
    if (containsSecret(clean)) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length === MEMORY_TAGS_CAP) break;
  }
  return out;
}

function parseTags(raw: Record<string, unknown>): string[] | undefined {
  if (!("tags" in raw)) return undefined;
  const value = raw["tags"];
  if (value === null) return [];
  if (!Array.isArray(value)) return undefined;
  const tags: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return undefined;
    tags.push(item);
  }
  return normalizeTagsValue(tags);
}

function scopeInput(raw: Record<string, unknown>): { scopeKind?: string; scopeRef?: string } {
  const kindValue = raw["scopeKind"] ?? raw["scope_kind"] ?? raw["scope"] ?? raw["scope_kind"];
  const refValue = raw["scopeRef"] ?? raw["scope_ref"];
  return {
    ...(typeof kindValue === "string" ? { scopeKind: kindValue } : {}),
    ...(typeof refValue === "string" ? { scopeRef: refValue } : {}),
  };
}

function resolveScope(db: DatabaseSync, raw: Record<string, unknown>): MemoryScopeEntry | null {
  const input = scopeInput(raw);
  const scopeKind = input.scopeKind ?? "global";
  const scopeRef = input.scopeRef ?? (scopeKind === "global" ? "default" : undefined);
  if (scopeRef === undefined || scopeRef.length === 0) return null;
  if (!["global", "bot", "team", "project"].includes(scopeKind)) return null;
  if (scopeKind === "global") {
    return scopeRef === "default" ? { kind: "global", ref: "default" } : null;
  }
  if (scopeKind === "bot") {
    const row = db.prepare("SELECT 1 AS ok FROM bots WHERE id = ?").get(scopeRef);
    return row === undefined ? null : { kind: "bot", ref: scopeRef };
  }
  if (scopeKind === "team") {
    const row = db.prepare("SELECT 1 AS ok FROM conversations WHERE id = ? AND kind = 'team'").get(scopeRef);
    return row === undefined ? null : { kind: "team", ref: scopeRef };
  }
  if (!/^(?:repo|prj):[0-9a-f]{32}$/.test(scopeRef)) return null;
  const row = db
    .prepare("SELECT 1 AS ok FROM memory_records WHERE scope_kind = 'project' AND scope_ref = ? LIMIT 1")
    .get(scopeRef);
  return row === undefined ? null : { kind: "project", ref: scopeRef };
}

function guardsPass(input: {
  readonly summary: string;
  readonly detail: string | null;
  readonly kind: MemoryKind;
  readonly untrustedSources: readonly string[];
}): boolean {
  try {
    guardMemoryText({
      summary: input.summary,
      detail: input.detail,
      kind: input.kind,
      untrustedSources: input.untrustedSources,
      checkInstruction: true,
    });
    return true;
  } catch {
    return false;
  }
}

class OverlayState {
  private readonly map = new Map<string, MemoryRecord>();
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  get(id: string): MemoryRecord | null {
    const overlay = this.map.get(id);
    if (overlay !== undefined) return overlay;
    return getMemoryRecord(this.db, id);
  }

  set(record: MemoryRecord): void {
    this.map.set(record.id, record);
  }

  values(): MemoryRecord[] {
    return [...this.map.values()];
  }
}

function activeInScope(
  db: DatabaseSync,
  state: OverlayState,
  scope: MemoryScopeEntry,
  nowIso: string,
): MemoryRecord[] {
  const out = new Map<string, MemoryRecord>();
  for (const record of listMemoryRecords(db, {
    scopeKind: scope.kind,
    scopeRef: scope.ref,
    status: "active",
  })) {
    const current = state.get(record.id) ?? record;
    if (current.status === "active") out.set(current.id, current);
  }
  for (const record of state.values()) {
    if (
      record.scopeKind === scope.kind &&
      record.scopeRef === scope.ref &&
      record.status === "active"
    ) {
      out.set(record.id, record);
    }
  }
  return [...out.values()].filter((record) => record.expiresAt === null || record.expiresAt > nowIso);
}

function makeRecord(input: {
  readonly id?: string;
  readonly scope: MemoryScopeEntry;
  readonly kind: MemoryKind;
  readonly subject: string | null;
  readonly summary: string;
  readonly detail: string | null;
  readonly tags: readonly string[];
  readonly status: MemoryRecord["status"];
  readonly admission: MemoryRecord["admission"];
  readonly sourceConversationId: string | null;
  readonly sourceTurnId: string | null;
  readonly pinned: boolean;
  readonly retention: MemoryRetention;
  readonly expiresAt: string | null;
  readonly reviewDueAt: string | null;
  readonly nowIso: string;
}): MemoryRecord {
  return {
    id: input.id ?? newMemoryRecordId(),
    scopeKind: input.scope.kind,
    scopeRef: input.scope.ref,
    botId: input.scope.kind === "bot" ? input.scope.ref : null,
    kind: input.kind,
    subject: input.subject,
    summary: input.summary,
    detail: input.detail,
    tags: normalizeTagsValue(input.tags),
    status: input.status,
    retention: input.retention,
    admission: input.admission,
    sourceConversationId: input.sourceConversationId,
    sourceTurnId: input.sourceTurnId,
    supersededBy: null,
    retireReason: null,
    pinned: input.pinned,
    recallCount: 0,
    lastRecalledAt: null,
    expiresAt: input.expiresAt,
    reviewDueAt: input.reviewDueAt,
    createdAt: input.nowIso,
    updatedAt: input.nowIso,
  };
}

function updateSnapshot(record: MemoryRecord, patch: Partial<MemoryRecord>, nowIso: string): MemoryRecord {
  return {
    ...record,
    ...patch,
    id: record.id,
    createdAt: record.createdAt,
    updatedAt: nowIso,
  };
}

function citationProvenance(citations: ResolvedCitations): {
  readonly sourceConversationId: string | null;
  readonly sourceTurnId: string | null;
} {
  const firstMessage = citations.person ?? citations.messages[0];
  if (firstMessage === undefined) return { sourceConversationId: null, sourceTurnId: null };
  const cited = citations.ids.find((id) => {
    const message = citations.messages.find((item) => item.id === id || item.turnId === id);
    return message === firstMessage;
  });
  return {
    sourceConversationId: firstMessage.conversationId,
    sourceTurnId: cited ?? citations.ids[0] ?? null,
  };
}

function normalizeOp(value: unknown): MemoryConsolidationOperation | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase().replace(/-/gu, "_");
  if (normalized === "add" || normalized === "merge" || normalized === "supersede" || normalized === "normalize_date" || normalized === "pending_supersede") {
    return normalized;
  }
  if (normalized === "normalizedate") return "normalize_date";
  if (normalized === "pendingsupersede") return "pending_supersede";
  return null;
}

function recordIdValue(raw: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

function idListValue(raw: Record<string, unknown>, keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === "string") out.push(value);
    if (Array.isArray(value)) {
      for (const item of value) if (typeof item === "string" && item.length > 0) out.push(item);
    }
  }
  return [...new Set(out)];
}

function planOperations(input: {
  readonly db: DatabaseSync;
  readonly rawOps: readonly unknown[];
  readonly citations: CitationIndex;
  readonly untrustedSources: readonly string[];
  readonly nowIso: string;
  readonly now: Date;
  readonly keepDays?: number | null;
}): PlannedChange[] {
  const { db, citations, untrustedSources, nowIso, now } = input;
  const state = new OverlayState(db);
  const changes: PlannedChange[] = [];
  const pushChange = (change: PlannedChange): void => {
    changes.push(change);
  };
  const activeRecord = (id: string): MemoryRecord | null => {
    const record = state.get(id);
    return record !== null && record.status === "active" ? record : null;
  };

  for (const rawOp of input.rawOps) {
    if (!isPlainObject(rawOp)) continue;
    const op = normalizeOp(rawOp["op"]);
    if (op === null) continue;
    const resolved = resolveCitations(rawOp, citations);

    if (op === "add") {
      const summary = rawSummary(rawOp);
      if (summary === null) continue;
      const kind = parseKind(rawOp["kind"], "fact");
      if (kind === null) continue;
      let detail: string | null = null;
      if (hasDetailKey(rawOp)) {
        const parsedDetail = rawDetail(rawOp);
        if (parsedDetail === undefined) continue;
        detail = parsedDetail;
      }
      const subject = parseSubjectValue(rawOp["subject"]);
      if (subject === undefined && "subject" in rawOp) continue;
      const tags = parseTags(rawOp);
      if (tags === undefined && "tags" in rawOp) continue;
      const scope = resolveScope(db, rawOp);
      if (scope === null) continue;
      if (!guardsPass({ summary, detail, kind, untrustedSources })) continue;
      const active = activeInScope(db, state, scope, nowIso);
      const hints = findMemoryHints(active, { summary, subject: subject ?? null });
      const weak = resolved.person === null || lowConfidence(rawOp) || hints.duplicate !== null;
      const retention = defaultRetention(kind);
      const expiry = expiryFor({ retention, kind, now, keepDays: input.keepDays ?? null, pinned: false });
      const provenance = citationProvenance(resolved);
      const record = makeRecord({
        scope,
        kind,
        subject: subject ?? null,
        summary,
        detail,
        tags: tags ?? [],
        status: weak ? "pending_review" : "active",
        admission: "consolidation",
        sourceConversationId: provenance.sourceConversationId,
        sourceTurnId: provenance.sourceTurnId,
        pinned: false,
        retention,
        expiresAt: expiry.expiresAt,
        reviewDueAt: expiry.reviewDueAt,
        nowIso,
      });
      pushChange({
        id: newChangeId(),
        op: "add",
        recordId: record.id,
        relatedRecordId: null,
        sourceTurnIds: resolved.ids,
        before: null,
        after: record,
        applied: !weak,
      });
      state.set(record);
      continue;
    }

    if (op === "merge") {
      if (citationValues(rawOp).length > 0 && resolved.messages.length === 0) continue;
      const explicitSurvivor = recordIdValue(rawOp, ["recordId", "record_id", "survivorId", "survivor_id"]);
      const related = recordIdValue(rawOp, ["relatedRecordId", "related_record_id"]);
      const ids = idListValue(rawOp, [
        "duplicateIds",
        "duplicate_ids",
        "duplicateRecordIds",
        "duplicate_record_ids",
        "duplicates",
        "recordIds",
        "record_ids",
        "records",
      ]);
      if (explicitSurvivor !== null && !ids.includes(explicitSurvivor) && related === null) ids.push(explicitSurvivor);
      if (related !== null && !ids.includes(related)) ids.push(related);
      const uniqueIds = [...new Set([...ids, ...(explicitSurvivor === null ? [] : [explicitSurvivor])])];
      if (uniqueIds.length < 2) continue;
      const records = uniqueIds.map((id) => state.get(id));
      if (records.some((record) => record === null || record.status !== "active")) continue;
      const targets = records as MemoryRecord[];
      const first = targets[0];
      if (first === undefined) continue;
      if (targets.some((record) => record.scopeKind !== first.scopeKind || record.scopeRef !== first.scopeRef)) continue;
      const survivorId =
        explicitSurvivor ?? related ?? defaultSurvivor(targets);
      if (survivorId === null) continue;
      const survivor = targets.find((record) => record.id === survivorId);
      if (survivor === undefined) continue;
      const duplicates = targets.filter((record) => record.id !== survivor.id);
      if (duplicates.length === 0) continue;
      const modelTags = parseTags(rawOp);
      const tagPool = [
        ...survivor.tags,
        ...duplicates.flatMap((record) => record.tags),
        ...(modelTags ?? []),
      ];
      const mergedTags = normalizeTagsValue(tagPool);
      const modelDetailValue = hasDetailKey(rawOp) ? rawDetail(rawOp) : undefined;
      const detailCandidates = [
        survivor.detail,
        ...duplicates.map((record) => record.detail),
        modelDetailValue === undefined ? null : modelDetailValue,
      ].filter((value): value is string => value !== null && value.length > 0);
      detailCandidates.sort((left, right) => right.length - left.length);
      let mergedDetail = survivor.detail;
      for (const candidate of detailCandidates) {
        if (
          guardsPass({
            summary: survivor.summary,
            detail: candidate,
            kind: survivor.kind,
            untrustedSources,
          })
        ) {
          mergedDetail = candidate;
          break;
        }
      }
      const survivorAfter = updateSnapshot(
        survivor,
        { tags: mergedTags, detail: mergedDetail },
        nowIso,
      );
      state.set(survivorAfter);
      if (
        mergedDetail !== survivor.detail ||
        mergedTags.length !== survivor.tags.length ||
        mergedTags.some((tag, index) => tag !== survivor.tags[index])
      ) {
        pushChange({
          id: newChangeId(),
          op: "merge",
          recordId: survivor.id,
          relatedRecordId: null,
          sourceTurnIds: resolved.ids,
          before: survivor,
          after: survivorAfter,
          applied: true,
        });
      }
      for (const duplicate of duplicates) {
        const before = state.get(duplicate.id) ?? duplicate;
        const after = updateSnapshot(
          before,
          { status: "superseded", supersededBy: survivor.id, retireReason: "superseded" },
          nowIso,
        );
        state.set(after);
        pushChange({
          id: newChangeId(),
          op: "merge",
          recordId: duplicate.id,
          relatedRecordId: survivor.id,
          sourceTurnIds: resolved.ids,
          before,
          after,
          applied: true,
        });
      }
      continue;
    }

    if (op === "supersede" || op === "pending_supersede") {
      const oldId = recordIdValue(rawOp, ["recordId", "record_id", "oldRecordId", "old_record_id", "targetId", "target_id"]);
      if (oldId === null) continue;
      const old = activeRecord(oldId);
      if (old === null) continue;
      const relatedId = recordIdValue(rawOp, [
        "relatedRecordId",
        "related_record_id",
        "successorId",
        "successor_id",
        "relatedId",
        "related_id",
      ]);
      const hasContent = rawSummary(rawOp) !== null || hasDetailKey(rawOp);
      if (op === "supersede" && relatedId !== null && !hasContent) {
        const successor = activeRecord(relatedId);
        if (successor === null || successor.id === old.id) continue;
        if (successor.scopeKind !== old.scopeKind || successor.scopeRef !== old.scopeRef) continue;
        if (resolved.person === null || lowConfidence(rawOp)) {
          const provenance = citationProvenance(resolved);
          const pending = makeRecord({
            scope: scopeFromRecord(old),
            kind: successor.kind,
            subject: successor.subject,
            summary: successor.summary,
            detail: successor.detail,
            tags: successor.tags,
            status: "pending_review",
            admission: "consolidation",
            sourceConversationId: provenance.sourceConversationId,
            sourceTurnId: provenance.sourceTurnId,
            pinned: old.pinned,
            retention: successor.retention,
            expiresAt: successor.expiresAt,
            reviewDueAt: successor.reviewDueAt,
            nowIso,
          });
          pushChange({
            id: newChangeId(),
            op: "pending_supersede",
            recordId: pending.id,
            relatedRecordId: old.id,
            sourceTurnIds: resolved.ids,
            before: null,
            after: pending,
            applied: false,
          });
          state.set(pending);
          continue;
        }
        const after = updateSnapshot(
          old,
          { status: "superseded", supersededBy: successor.id, retireReason: "superseded" },
          nowIso,
        );
        state.set(after);
        pushChange({
          id: newChangeId(),
          op: "supersede",
          recordId: old.id,
          relatedRecordId: successor.id,
          sourceTurnIds: resolved.ids,
          before: old,
          after,
          applied: true,
        });
        continue;
      }
      const existingRelated = relatedId === null ? null : activeRecord(relatedId);
      let summary = rawSummary(rawOp);
      let detail: string | null | undefined = hasDetailKey(rawOp) ? rawDetail(rawOp) : undefined;
      let kind = parseKind(rawOp["kind"], existingRelated?.kind ?? old.kind);
      let subject = "subject" in rawOp ? parseSubjectValue(rawOp["subject"]) : (existingRelated?.subject ?? old.subject);
      let tags: readonly string[] | undefined = parseTags(rawOp);
      if (summary === null && existingRelated !== null && existingRelated.id !== old.id) {
        summary = existingRelated.summary;
        detail = detail ?? existingRelated.detail;
        kind = parseKind(rawOp["kind"], existingRelated.kind);
        subject = "subject" in rawOp ? parseSubjectValue(rawOp["subject"]) : existingRelated.subject;
        tags = tags ?? existingRelated.tags;
      }
      if (summary === null) continue;
      if (kind === null) continue;
      if (detail === undefined) detail = existingRelated?.detail ?? old.detail;
      if (subject === undefined) continue;
      if (tags === undefined) {
        if ("tags" in rawOp) continue;
        tags = existingRelated?.tags ?? old.tags;
      }
      const resolvedDetail = detail ?? null;
      if (!guardsPass({ summary, detail: resolvedDetail, kind, untrustedSources })) continue;
      const provenance = citationProvenance(resolved);
      const replacementScope = scopeFromRecord(old);
      const active = activeInScope(db, state, replacementScope, nowIso).filter((record) => record.id !== old.id);
      const duplicate = findMemoryHints(active, { summary, subject: subject ?? null }).duplicate;
      const weak =
        op === "pending_supersede" ||
        resolved.person === null ||
        lowConfidence(rawOp) ||
        duplicate !== null ||
        (relatedId !== null && (existingRelated === null || existingRelated.id === old.id || existingRelated.status !== "active"));
      if (weak) {
        const pending = makeRecord({
          scope: replacementScope,
          kind,
          subject: subject ?? null,
          summary,
          detail: resolvedDetail,
          tags,
          status: "pending_review",
          admission: "consolidation",
          sourceConversationId: provenance.sourceConversationId,
          sourceTurnId: provenance.sourceTurnId,
          pinned: old.pinned,
          retention: old.retention,
          expiresAt: old.expiresAt,
          reviewDueAt: old.reviewDueAt,
          nowIso,
        });
        pushChange({
          id: newChangeId(),
          op: "pending_supersede",
          recordId: pending.id,
          relatedRecordId: old.id,
          sourceTurnIds: resolved.ids,
          before: null,
          after: pending,
          applied: false,
        });
        state.set(pending);
        continue;
      }
      const successor = makeRecord({
        scope: replacementScope,
        kind,
        subject: subject ?? null,
        summary,
        detail: resolvedDetail,
        tags,
        status: "active",
        admission: "consolidation",
        sourceConversationId: provenance.sourceConversationId,
        sourceTurnId: provenance.sourceTurnId,
        pinned: old.pinned,
        retention: old.retention,
        expiresAt: old.expiresAt,
        reviewDueAt: old.reviewDueAt,
        nowIso,
      });
      const oldAfter = updateSnapshot(
        old,
        { status: "superseded", supersededBy: successor.id, retireReason: "superseded" },
        nowIso,
      );
      state.set(successor);
      state.set(oldAfter);
      pushChange({
        id: newChangeId(),
        op: "supersede",
        recordId: successor.id,
        relatedRecordId: old.id,
        sourceTurnIds: resolved.ids,
        before: null,
        after: successor,
        applied: true,
      });
      pushChange({
        id: newChangeId(),
        op: "supersede",
        recordId: old.id,
        relatedRecordId: successor.id,
        sourceTurnIds: resolved.ids,
        before: old,
        after: oldAfter,
        applied: true,
      });
      continue;
    }

    {
      const oldId = recordIdValue(rawOp, ["recordId", "record_id", "oldRecordId", "old_record_id", "targetId", "target_id"]);
      if (oldId === null) continue;
      const old = activeRecord(oldId);
      if (old === null) continue;
      const proposedSummaryRaw = rawOp["summary"] ?? rawOp["newSummary"] ?? rawOp["new_summary"];
      const summary = proposedSummaryRaw === undefined ? old.summary : parseSummaryValue(proposedSummaryRaw);
      if (summary === null) continue;
      let detail: string | null | undefined = old.detail;
      if (hasDetailKey(rawOp)) {
        const parsedDetail = rawDetail(rawOp);
        if (parsedDetail === undefined) continue;
        detail = parsedDetail;
      }
      if (!guardsPass({ summary, detail: detail ?? null, kind: old.kind, untrustedSources })) continue;
      if (summary === old.summary && detail === old.detail) continue;
      const resolvedDetail = detail ?? null;
      const citationMessage = resolved.person ?? resolved.messages[0] ?? null;
      const provenance = citationProvenance(resolved);
      const dateOnly = dateOnlyNormalization(old, summary, resolvedDetail, citationMessage);
      const active = activeInScope(db, state, scopeFromRecord(old), nowIso).filter((record) => record.id !== old.id);
      const duplicate = findMemoryHints(active, { summary, subject: old.subject }).duplicate;
      const weak = resolved.messages.length === 0 || lowConfidence(rawOp) || duplicate !== null || !dateOnly;
      if (weak) {
        const pending = makeRecord({
          scope: scopeFromRecord(old),
          kind: old.kind,
          subject: old.subject,
          summary,
          detail: resolvedDetail,
          tags: old.tags,
          status: "pending_review",
          admission: "consolidation",
          sourceConversationId: provenance.sourceConversationId,
          sourceTurnId: provenance.sourceTurnId,
          pinned: old.pinned,
          retention: old.retention,
          expiresAt: old.expiresAt,
          reviewDueAt: old.reviewDueAt,
          nowIso,
        });
        pushChange({
          id: newChangeId(),
          op: "normalize_date",
          recordId: pending.id,
          relatedRecordId: old.id,
          sourceTurnIds: resolved.ids,
          before: null,
          after: pending,
          applied: false,
        });
        state.set(pending);
        continue;
      }
      const successor = makeRecord({
        scope: scopeFromRecord(old),
        kind: old.kind,
        subject: old.subject,
        summary,
        detail: resolvedDetail,
        tags: old.tags,
        status: "active",
        admission: "consolidation",
        sourceConversationId: provenance.sourceConversationId,
        sourceTurnId: provenance.sourceTurnId,
        pinned: old.pinned,
        retention: old.retention,
        expiresAt: old.expiresAt,
        reviewDueAt: old.reviewDueAt,
        nowIso,
      });
      const oldAfter = updateSnapshot(
        old,
        { status: "superseded", supersededBy: successor.id, retireReason: "superseded" },
        nowIso,
      );
      state.set(successor);
      state.set(oldAfter);
      pushChange({
        id: newChangeId(),
        op: "normalize_date",
        recordId: successor.id,
        relatedRecordId: old.id,
        sourceTurnIds: resolved.ids,
        before: null,
        after: successor,
        applied: true,
      });
      pushChange({
        id: newChangeId(),
        op: "normalize_date",
        recordId: old.id,
        relatedRecordId: successor.id,
        sourceTurnIds: resolved.ids,
        before: old,
        after: oldAfter,
        applied: true,
      });
      continue;
    }
  }
  return changes;
}

function defaultSurvivor(records: readonly MemoryRecord[]): string | null {
  const sorted = [...records].sort((left, right) => {
    if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
    if (left.updatedAt !== right.updatedAt) return left.updatedAt < right.updatedAt ? 1 : -1;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
  return sorted[0]?.id ?? null;
}

function stripRelativeAndDates(value: string): string {
  return stripRelativeTimePhrases(value)
    .replace(DATE_RE, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

function dateOnlyNormalization(
  old: MemoryRecord,
  summary: string,
  detail: string | null,
  citationMessage: WindowMessage | null,
): boolean {
  if (citationMessage === null) return false;
  const oldHasRelative = hasRelativeTimePhrase(old.summary) || (old.detail !== null && hasRelativeTimePhrase(old.detail));
  if (!oldHasRelative) return false;
  const baseDate = new Date(citationMessage.createdAt);
  const candidates = relativeDateCandidates(`${old.summary}\n${old.detail ?? ""}`, baseDate);
  if (candidates.length === 0) return false;
  const combinedNew = `${summary}\n${detail ?? ""}`;
  const dates = combinedNew.match(DATE_RE);
  if (dates === null || dates.length === 0) return false;
  for (const date of dates) if (!candidates.includes(date)) return false;
  for (const candidate of candidates) if (!dates.includes(candidate)) return false;
  if (stripRelativeAndDates(old.summary) !== stripRelativeAndDates(summary)) return false;
  if (stripRelativeAndDates(old.detail ?? "") !== stripRelativeAndDates(detail ?? "")) return false;
  return true;
}

function rowToRun(row: Row): MemoryConsolidationRunView {
  const source = json(row, "source_conversation_ids_json");
  const reviewed = json(row, "reviewed_record_ids_json");
  return {
    id: text(row, "id"),
    localDate: text(row, "local_date"),
    status: text(row, "status") as MemoryConsolidationRunView["status"],
    trigger: text(row, "trigger") === "manual" ? "manual" : "schedule",
    startedAt: text(row, "started_at"),
    finishedAt: textOrNull(row, "finished_at"),
    windowStart: textOrNull(row, "window_start"),
    windowEnd: textOrNull(row, "window_end"),
    sourceConversationIds: Array.isArray(source) ? source.filter((item): item is string => typeof item === "string") : [],
    reviewedRecordIds: Array.isArray(reviewed) ? reviewed.filter((item): item is string => typeof item === "string") : [],
    inputTokens: int(row, "input_tokens"),
    outputTokens: int(row, "output_tokens"),
    error: textOrNull(row, "error"),
    logPath: textOrNull(row, "log_path"),
    undoneAt: textOrNull(row, "undone_at"),
    createdAt: text(row, "created_at"),
  };
}

function readRun(db: DatabaseSync, id: string): MemoryConsolidationRunView | null {
  const row = db
    .prepare(
      `SELECT id, local_date, status, trigger, started_at, finished_at, window_start, window_end,
              source_conversation_ids_json, reviewed_record_ids_json, input_tokens, output_tokens,
              error, log_path, undone_at, created_at
       FROM memory_consolidation_runs WHERE id = ?`,
    )
    .get(id);
  return row === undefined ? null : rowToRun(row);
}

function latestRun(db: DatabaseSync): MemoryConsolidationRunView | null {
  const row = db
    .prepare(
      `SELECT id, local_date, status, trigger, started_at, finished_at, window_start, window_end,
              source_conversation_ids_json, reviewed_record_ids_json, input_tokens, output_tokens,
              error, log_path, undone_at, created_at
       FROM memory_consolidation_runs ORDER BY started_at DESC, created_at DESC, id DESC LIMIT 1`,
    )
    .get();
  return row === undefined ? null : rowToRun(row);
}

function insertRun(
  db: DatabaseSync,
  input: {
    readonly id: string;
    readonly localDate: string;
    readonly status: MemoryConsolidationRunStatus;
    readonly trigger?: "schedule" | "manual";
    readonly startedAt: string;
    readonly finishedAt: string | null;
    readonly windowStart: string | null;
    readonly windowEnd: string | null;
    readonly sourceConversationIds: readonly string[];
    readonly reviewedRecordIds: readonly string[];
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly error: string | null;
    readonly logPath: string | null;
  },
): void {
  db.prepare(
    `INSERT INTO memory_consolidation_runs (
      id, local_date, status, trigger, started_at, finished_at, window_start, window_end,
      source_conversation_ids_json, reviewed_record_ids_json, input_tokens, output_tokens,
      error, log_path, undone_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).run(
    input.id,
    input.localDate,
    input.status,
    input.trigger ?? "schedule",
    input.startedAt,
    input.finishedAt,
    input.windowStart,
    input.windowEnd,
    JSON.stringify(input.sourceConversationIds),
    JSON.stringify(input.reviewedRecordIds),
    input.inputTokens,
    input.outputTokens,
    input.error,
    input.logPath,
    input.startedAt,
  );
}

function toChangeView(
  change: PlannedChange,
  input: { readonly runId: string | null; readonly seq: number; readonly undoneAt: string | null },
): MemoryConsolidationChangeView {
  return {
    id: change.id,
    runId: input.runId,
    seq: input.seq,
    op: change.op,
    recordId: change.recordId,
    relatedRecordId: change.relatedRecordId,
    sourceTurnIds: [...change.sourceTurnIds],
    applied: change.applied,
    beforeSummary: change.before?.summary ?? null,
    afterSummary: change.after.summary,
    undoneAt: input.undoneAt,
  };
}

function patchFromRecord(record: MemoryRecord): {
  readonly scopeKind: MemoryScopeKind;
  readonly scopeRef: string;
  readonly botId: string | null;
  readonly kind: MemoryKind;
  readonly subject: string | null;
  readonly summary: string;
  readonly detail: string | null;
  readonly tags: readonly string[];
  readonly status: MemoryRecord["status"];
  readonly retention: MemoryRetention;
  readonly admission: MemoryRecord["admission"];
  readonly sourceConversationId: string | null;
  readonly sourceTurnId: string | null;
  readonly supersededBy: string | null;
  readonly retireReason: MemoryRecord["retireReason"];
  readonly pinned: boolean;
  readonly recallCount: number;
  readonly lastRecalledAt: string | null;
  readonly expiresAt: string | null;
  readonly reviewDueAt: string | null;
  readonly updatedAt: string;
} {
  return {
    scopeKind: record.scopeKind,
    scopeRef: record.scopeRef,
    botId: record.botId,
    kind: record.kind,
    subject: record.subject,
    summary: record.summary,
    detail: record.detail,
    tags: record.tags,
    status: record.status,
    retention: record.retention,
    admission: record.admission,
    sourceConversationId: record.sourceConversationId,
    sourceTurnId: record.sourceTurnId,
    supersededBy: record.supersededBy,
    retireReason: record.retireReason,
    pinned: record.pinned,
    recallCount: record.recallCount,
    lastRecalledAt: record.lastRecalledAt,
    expiresAt: record.expiresAt,
    reviewDueAt: record.reviewDueAt,
    updatedAt: record.updatedAt,
  };
}

function insertChangeRow(
  db: DatabaseSync,
  input: {
    readonly id: string;
    readonly runId: string;
    readonly seq: number;
    readonly change: PlannedChange;
    readonly createdAt: string;
  },
): void {
  db.prepare(
    `INSERT INTO memory_consolidation_changes (
      id, run_id, seq, op, record_id, related_record_id, source_turn_ids_json,
      before_json, after_json, applied, undone_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).run(
    input.id,
    input.runId,
    input.seq,
    input.change.op,
    input.change.recordId,
    input.change.relatedRecordId,
    JSON.stringify(input.change.sourceTurnIds),
    input.change.before === null ? null : JSON.stringify(input.change.before),
    JSON.stringify(input.change.after),
    input.change.applied ? 1 : 0,
    input.createdAt,
  );
}

function conversationDates(messages: readonly WindowMessage[]): string {
  const byConversation = new Map<string, { min: string; max: string }>();
  for (const message of messages) {
    const date = localDateOf(new Date(message.createdAt));
    const existing = byConversation.get(message.conversationId);
    if (existing === undefined) byConversation.set(message.conversationId, { min: date, max: date });
    else {
      if (date < existing.min) existing.min = date;
      if (date > existing.max) existing.max = date;
    }
  }
  if (byConversation.size === 0) return "none";
  return [...byConversation.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([id, range]) => (range.min === range.max ? `${id} (${range.min})` : `${id} (${range.min}..${range.max})`))
    .join(", ");
}

function formatChangeLogLine(
  seq: number,
  change: Pick<MemoryConsolidationChangeView, "op" | "recordId" | "relatedRecordId" | "sourceTurnIds" | "beforeSummary" | "afterSummary">,
): string {
  const before = change.beforeSummary === null ? "none" : oneLine(redactStoredText(change.beforeSummary));
  const after = change.afterSummary === null ? "none" : oneLine(redactStoredText(change.afterSummary));
  const related = change.relatedRecordId === null ? "" : ` related=${change.relatedRecordId}`;
  const sources = change.sourceTurnIds.length === 0 ? "none" : change.sourceTurnIds.join(",");
  return `- seq ${String(seq)}: ${change.op} record=${change.recordId}${related} source=${sources} before="${before}" after="${after}"`;
}

function logPathFor(localDate: string): string {
  return `${CONSOLIDATION_LOG_DIR}/${localDate}.md`;
}

function logFilePath(dataDir: string, logPath: string): string {
  return join(dataDir, ...logPath.split("/"));
}

async function ensureLogHeader(path: string, localDate: string): Promise<void> {
  try {
    await readFile(path, "utf8");
  } catch {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, `# Memory consolidation ${localDate}\n`, "utf8");
  }
}

async function appendLogSection(
  dataDir: string,
  logPath: string,
  localDate: string,
  text: string,
): Promise<void> {
  const path = logFilePath(dataDir, logPath);
  await mkdir(dirname(path), { recursive: true });
  await ensureLogHeader(path, localDate);
  await appendFile(path, `\n${redactStoredText(text)}`, "utf8");
}

function buildRunLog(input: {
  readonly run: MemoryConsolidationRunView;
  readonly changes: readonly MemoryConsolidationChangeView[];
  readonly modelName: string;
  readonly messages: readonly WindowMessage[];
}): string {
  const { run } = input;
  const appliedCount = input.changes.filter((change) => change.applied).length;
  const pending = input.changes.filter((change) => !change.applied);
  const lines = [
    `## Run ${run.id}`,
    "",
    `- date: ${run.localDate}`,
    `- status: ${run.status}`,
    `- window: ${run.windowStart ?? "none"} to ${run.windowEnd ?? "none"}`,
    `- model: ${input.modelName} (input ${String(run.inputTokens)} tokens, output ${String(run.outputTokens)} tokens)`,
    `- source conversations: ${conversationDates(input.messages)}`,
    `- reviewed records: ${run.reviewedRecordIds.length === 0 ? "none" : run.reviewedRecordIds.join(", ")}`,
    "",
    `### Applied changes (${String(appliedCount)})`,
  ];
  const applied = input.changes.filter((change) => change.applied);
  if (applied.length === 0) lines.push("- none");
  else for (const change of applied) lines.push(formatChangeLogLine(change.seq, change));
  lines.push("", `### Pending items (${String(pending.length)})`);
  if (pending.length === 0) lines.push("- none");
  else for (const change of pending) lines.push(formatChangeLogLine(change.seq, change));
  lines.push("", "### Undo", "- not undone");
  return `${lines.join("\n")}\n`;
}

function botScopesForChanges(changes: readonly PlannedChange[]): string[] {
  const out = new Set<string>();
  for (const change of changes) {
    for (const record of [change.before, change.after]) {
      if (record !== null && record.scopeKind === "bot") out.add(record.scopeRef);
    }
  }
  return [...out];
}

function sanitizeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const redacted = redactStoredText(raw.trim().length === 0 ? "memory consolidation failed" : raw.trim());
  return redacted.length > ERROR_LIMIT ? redacted.slice(0, ERROR_LIMIT) : redacted;
}

function historyRunOf(db: DatabaseSync, run: MemoryConsolidationRunView | null): ReturnType<typeof consolidationHistoryRun> | null {
  return run === null ? null : consolidationHistoryRun(db, run);
}

function emptyRunResult(db: DatabaseSync, runId: string): Result<"memory.consolidate.run"> {
  const run = readRun(db, runId);
  return { dryRun: false, run, changes: [], historyRun: historyRunOf(db, run) };
}

export async function runMemoryConsolidation(
  host: ConsolidationHost,
  options: { readonly dryRun?: boolean; readonly trigger?: "schedule" | "manual" } = {},
): Promise<Result<"memory.consolidate.run">> {
  const dryRun = options.dryRun === true;
  const trigger = options.trigger ?? "schedule";
  const startedDate = host.now();
  if (!acquireLock(host, startedDate)) {
    throw new MethodError("conflict", "Memory consolidation is already running.");
  }
  try {
    const startedIso = startedDate.toISOString();
    const localDate = localDateOf(startedDate);
    const runId = newRunId();
    if (!dryRun) sweepExpiredMemory(host.db, startedDate);
    const previousEnd = lastCompletedWindowEnd(host.db);
    const windowStart = previousEnd ?? new Date(startedDate.getTime() - WINDOW_MS).toISOString();
    const windowEndCandidate = startedIso;
    const messages = loadWindowMessages(host.db, windowStart, windowEndCandidate);
    const recordWork = loadRecordWork(host.db, windowStart);

    if (messages.length === 0 && recordWork.length === 0) {
      if (dryRun) return { dryRun: true, run: null, changes: [], historyRun: null };
      const finishedAt = host.now().toISOString();
      withTransaction(host.db, () => {
        insertRun(host.db, {
          id: runId,
          localDate,
          trigger,
          status: "skipped",
          startedAt: startedIso,
          finishedAt,
          windowStart: null,
          windowEnd: null,
          sourceConversationIds: [],
          reviewedRecordIds: [],
          inputTokens: 0,
          outputTokens: 0,
          error: null,
          logPath: null,
        });
      });
      return emptyRunResult(host.db, runId);
    }

    const model = resolveModel(host);
    if (model === null) {
      if (dryRun) return { dryRun: true, run: null, changes: [], historyRun: null };
      const finishedAt = host.now().toISOString();
      withTransaction(host.db, () => {
        insertRun(host.db, {
          id: runId,
          localDate,
          trigger,
          status: "skipped",
          startedAt: startedIso,
          finishedAt,
          windowStart,
          windowEnd: null,
          sourceConversationIds: [],
          reviewedRecordIds: [],
          inputTokens: 0,
          outputTokens: 0,
          error: "no-fast-model",
          logPath: null,
        });
      });
      return emptyRunResult(host.db, runId);
    }

    const scopes = affectedScopes(host.db, messages, recordWork);
    const promptRecords = loadPromptRecords(host.db, scopes);
    const prompt = buildPrompt({
      messages,
      records: promptRecords,
      windowStart,
      windowEnd: windowEndCandidate,
    });
    const citationIndex = buildCitationIndex(prompt.includedMessages);
    const untrustedSources = untrustedSourcesFor(host.db, prompt.includedMessages);
    const sourceConversationIds = [...new Set(prompt.includedMessages.map((message) => message.conversationId))].sort();
    const reviewedRecordIds = prompt.includedRecords.map((record) => record.id);

    let answer: ConsolidationModelAnswer;
    try {
      answer = await model(prompt.system, prompt.prompt);
    } catch (error) {
      if (dryRun) throw error;
      const finishedAt = host.now().toISOString();
      withTransaction(host.db, () => {
        insertRun(host.db, {
          id: runId,
          localDate,
          trigger,
          status: "failed",
          startedAt: startedIso,
          finishedAt,
          windowStart,
          windowEnd: null,
          sourceConversationIds,
          reviewedRecordIds,
          inputTokens: 0,
          outputTokens: 0,
          error: sanitizeError(error),
          logPath: null,
        });
      });
      return emptyRunResult(host.db, runId);
    }

    const rawOps = parseModelAnswer(answer.text);
    if (rawOps === null) {
      if (dryRun) throw new Error("the consolidation answer did not parse");
      const finishedAt = host.now().toISOString();
      withTransaction(host.db, () => {
        insertRun(host.db, {
          id: runId,
          localDate,
          trigger,
          status: "failed",
          startedAt: startedIso,
          finishedAt,
          windowStart,
          windowEnd: null,
          sourceConversationIds,
          reviewedRecordIds,
          inputTokens: answer.inputTokens,
          outputTokens: answer.outputTokens,
          error: "the consolidation answer did not parse",
          logPath: null,
        });
      });
      return emptyRunResult(host.db, runId);
    }

    const planned = planOperations({
      db: host.db,
      rawOps,
      citations: citationIndex,
      untrustedSources,
      nowIso: startedIso,
      now: startedDate,
      keepDays: memoryKeepDays(host.db),
    });

    const lastIncluded = prompt.includedMessages.at(-1);
    const finalWindowEnd =
      prompt.truncated && lastIncluded !== undefined ? lastIncluded.createdAt : windowEndCandidate;

    if (dryRun) {
      return {
        dryRun: true,
        run: null,
        changes: planned.map((change, index) =>
          toChangeView(change, { runId: null, seq: index + 1, undoneAt: null }),
        ),
        historyRun: null,
      };
    }

    const finishedAt = host.now().toISOString();
    const logPath = logPathFor(localDate);
    const modelName = answer.model ?? "fast";
    const changeViews: MemoryConsolidationChangeView[] = [];
    withTransaction(host.db, () => {
      insertRun(host.db, {
        id: runId,
        localDate,
        status: "completed",
        trigger,
        startedAt: startedIso,
        finishedAt,
        windowStart,
        windowEnd: finalWindowEnd,
        sourceConversationIds,
        reviewedRecordIds,
        inputTokens: answer.inputTokens,
        outputTokens: answer.outputTokens,
        error: null,
        logPath,
      });
      planned.forEach((change, index) => {
        const seq = index + 1;
        if (change.before === null) {
          insertMemoryRecord(host.db, {
            id: change.after.id,
            scopeKind: change.after.scopeKind,
            scopeRef: change.after.scopeRef,
            botId: change.after.botId,
            kind: change.after.kind,
            subject: change.after.subject,
            summary: change.after.summary,
            detail: change.after.detail,
            tags: change.after.tags,
            status: change.after.status,
            retention: change.after.retention,
            admission: change.after.admission,
            sourceConversationId: change.after.sourceConversationId,
            sourceTurnId: change.after.sourceTurnId,
            supersededBy: change.after.supersededBy,
            retireReason: change.after.retireReason,
            pinned: change.after.pinned,
            recallCount: change.after.recallCount,
            lastRecalledAt: change.after.lastRecalledAt,
            expiresAt: change.after.expiresAt,
            reviewDueAt: change.after.reviewDueAt,
            createdAt: change.after.createdAt,
            updatedAt: change.after.updatedAt,
          });
        } else {
          updateMemoryRecord(host.db, change.recordId, patchFromRecord(change.after));
        }
        insertChangeRow(host.db, { id: change.id, runId, seq, change, createdAt: startedIso });
        changeViews.push(toChangeView(change, { runId, seq, undoneAt: null }));
      });
    });
    const finalRun = readRun(host.db, runId);
    for (const botId of botScopesForChanges(planned)) {
      mirrorBotMemoryFiles(host.db, host.dataDir, botId);
    }
    if (planned.some((change) => change.applied)) noteActiveMemoryWrite(host.db);
    if (finalRun !== null) {
      const logText = buildRunLog({
        run: finalRun,
        changes: changeViews,
        modelName,
        messages: prompt.includedMessages,
      });
      await appendLogSection(host.dataDir, logPath, localDate, logText);
    }
    return {
      dryRun: false,
      run: finalRun,
      changes: changeViews,
      historyRun: finalRun === null ? null : consolidationHistoryRun(host.db, finalRun),
    };
  } finally {
    releaseLock(host.db);
  }
}

function sameRecordState(current: MemoryRecord, snapshot: MemoryRecord): boolean {
  return (
    current.id === snapshot.id &&
    current.scopeKind === snapshot.scopeKind &&
    current.scopeRef === snapshot.scopeRef &&
    current.botId === snapshot.botId &&
    current.kind === snapshot.kind &&
    current.subject === snapshot.subject &&
    current.summary === snapshot.summary &&
    current.detail === snapshot.detail &&
    current.tags.length === snapshot.tags.length &&
    current.tags.every((tag, index) => tag === snapshot.tags[index]) &&
    current.status === snapshot.status &&
    current.retention === snapshot.retention &&
    current.admission === snapshot.admission &&
    current.sourceConversationId === snapshot.sourceConversationId &&
    current.sourceTurnId === snapshot.sourceTurnId &&
    current.supersededBy === snapshot.supersededBy &&
    current.retireReason === snapshot.retireReason &&
    current.pinned === snapshot.pinned &&
    current.expiresAt === snapshot.expiresAt &&
    current.reviewDueAt === snapshot.reviewDueAt &&
    current.createdAt === snapshot.createdAt &&
    current.updatedAt === snapshot.updatedAt
  );
}

function parseRecordSnapshot(value: string | null): MemoryRecord | null {
  if (value === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const raw = parsed;
  if (typeof raw["id"] !== "string" || typeof raw["summary"] !== "string") return null;
  return raw as unknown as MemoryRecord;
}

export async function undoConsolidationRun(
  host: ConsolidationHost,
  runId: string,
): Promise<Result<"memory.consolidate.undo">> {
  const run = readRun(host.db, runId);
  if (run === null) throw new MethodError("not_found", `no memory consolidation run ${runId}`);
  const nowDate = host.now();
  const nowIso = nowDate.toISOString();
  if (run.undoneAt !== null) {
    return { runId, reversed: 0, skipped: 0, skippedRecordIds: [], undoneAt: run.undoneAt };
  }
  const skipped: string[] = [];
  let reversed = 0;
  const affectedBots = new Set<string>();
  withTransaction(host.db, () => {
    const rows = host.db
      .prepare(
        `SELECT id, seq, op, record_id, related_record_id, before_json, after_json, applied
         FROM memory_consolidation_changes
         WHERE run_id = ? AND undone_at IS NULL
         ORDER BY seq DESC`,
      )
      .all(runId);
    for (const row of rows) {
      const changeId = text(row, "id");
      const recordId = text(row, "record_id");
      const before = parseRecordSnapshot(textOrNull(row, "before_json"));
      const after = parseRecordSnapshot(textOrNull(row, "after_json"));
      const current = getMemoryRecord(host.db, recordId);
      if (after === null || current === null || !sameRecordState(current, after)) {
        if (!skipped.includes(recordId)) skipped.push(recordId);
        continue;
      }
      if (current.scopeKind === "bot") affectedBots.add(current.scopeRef);
      if (before === null) {
        const pendingCreation = after.status === "pending_review";
        updateMemoryRecord(host.db, recordId, {
          status: "retired",
          retireReason: pendingCreation ? "user_asked" : "consolidation_undo",
          supersededBy: null,
          updatedAt: nowIso,
        });
      } else {
        if (before.scopeKind === "bot") affectedBots.add(before.scopeRef);
        if (after.scopeKind === "bot") affectedBots.add(after.scopeRef);
        updateMemoryRecord(host.db, recordId, patchFromRecord(before));
      }
      host.db
        .prepare("UPDATE memory_consolidation_changes SET undone_at = ? WHERE id = ?")
        .run(nowIso, changeId);
      reversed += 1;
    }
    host.db
      .prepare("UPDATE memory_consolidation_runs SET undone_at = ? WHERE id = ?")
      .run(nowIso, runId);
  });
  for (const botId of affectedBots) mirrorBotMemoryFiles(host.db, host.dataDir, botId);
  if (reversed > 0) noteActiveMemoryWrite(host.db);
  const logPath = run.logPath ?? logPathFor(run.localDate);
  const noteLines = [
    `### Undo ${nowIso}`,
    "",
    `- run: ${run.id}`,
    `- undone at: ${nowIso}`,
    `- reversed: ${String(reversed)}`,
    `- skipped: ${String(skipped.length)}${skipped.length === 0 ? "" : ` (${skipped.join(", ")})`}`,
  ].join("\n");
  await appendLogSection(host.dataDir, logPath, run.localDate, `${noteLines}\n`);
  return {
    runId,
    reversed,
    skipped: skipped.length,
    skippedRecordIds: skipped,
    undoneAt: nowIso,
  };
}

export function consolidationStatus(
  host: Pick<ConsolidationHost, "db" | "now"> & { readonly model?: () => ConsolidationModel | null },
): Result<"memory.consolidate.status"> {
  const now = host.now();
  const lastRun = latestRun(host.db);
  const fastModelConfigured = host.model !== undefined ? host.model() !== null : backgroundTarget(host.db, now) !== null;
  const lastChangeCount =
    lastRun === null
      ? 0
      : int(
          host.db
            .prepare("SELECT count(*) AS n FROM memory_consolidation_changes WHERE run_id = ? AND applied = 1")
            .get(lastRun.id) ?? {},
          "n",
        );
  const pendingRow = host.db
    .prepare(
      `SELECT count(*) AS n FROM memory_consolidation_changes c
       JOIN memory_records r ON r.id = c.record_id
       WHERE c.applied = 0 AND c.undone_at IS NULL AND r.status = 'pending_review'`,
    )
    .get();
  const enabled = dailyConsolidationEnabled(host.db) && memoryAutoGenerate(host.db);
  const nextRunAt = enabled ? nextConsolidationAt(now).toISOString() : null;
  const lockRow = host.db.prepare("SELECT started_at FROM memory_consolidation_lock WHERE id = 1").get();
  const running =
    lockRow !== undefined &&
    now.getTime() - Date.parse(text(lockRow, "started_at")) < LOCK_STALE_MS;
  return {
    enabled,
    lastRun,
    nextScheduledAt: nextRunAt,
    fastModelConfigured,
    lastChangeCount,
    pendingCount: pendingRow === undefined ? 0 : int(pendingRow, "n"),
    nextRunAt,
    fastModel: fastModelConfigured,
    running,
    lastHistoryRun: lastRun === null ? null : consolidationHistoryRun(host.db, lastRun),
  };
}

export async function readConsolidationLog(
  host: Pick<ConsolidationHost, "db" | "dataDir" | "now">,
  params: Params<"memory.consolidate.log">,
): Promise<Result<"memory.consolidate.log">> {
  let runId: string | null = null;
  let date: string;
  let logPath: string | null;
  const requestedRun = params.run ?? params.runId;
  if (requestedRun !== undefined) {
    const run = readRun(host.db, requestedRun);
    if (run === null) throw new MethodError("not_found", `no memory consolidation run ${requestedRun}`);
    date = run.localDate;
    runId = run.id;
    logPath = run.logPath;
  } else if (params.date !== undefined) {
    date = params.date;
    const row = host.db
      .prepare(
        `SELECT id, log_path FROM memory_consolidation_runs
         WHERE local_date = ?
         ORDER BY (log_path IS NOT NULL) DESC, started_at DESC, id DESC LIMIT 1`,
      )
      .get(date);
    runId = row === undefined ? null : text(row, "id");
    logPath = row === undefined ? logPathFor(date) : (textOrNull(row, "log_path") ?? logPathFor(date));
  } else {
    const logged = host.db
      .prepare(
        `SELECT id, local_date, log_path FROM memory_consolidation_runs
         WHERE log_path IS NOT NULL
         ORDER BY started_at DESC, created_at DESC, id DESC LIMIT 1`,
      )
      .get();
    if (logged !== undefined) {
      date = text(logged, "local_date");
      runId = text(logged, "id");
      logPath = textOrNull(logged, "log_path");
    } else {
      const latest = latestRun(host.db);
      if (latest !== null) {
        date = latest.localDate;
        runId = latest.id;
        logPath = latest.logPath;
      } else {
        date = localDateOf(host.now());
        logPath = logPathFor(date);
      }
    }
  }
  if (logPath === null) return { date, runId, logPath: null, text: "", markdown: "" };
  let logText: string;
  try {
    logText = await readFile(logFilePath(host.dataDir, logPath), "utf8");
  } catch {
    return { date, runId, logPath: null, text: "", markdown: "" };
  }
  return { date, runId, logPath, text: logText, markdown: logText };
}

async function runConsolidationIfDue(
  host: ConsolidationHost,
  log?: (message: string) => void,
): Promise<Result<"memory.consolidate.run"> | null> {
  if (!consolidationDue(host.db, host.now())) return null;
  try {
    const result = await runMemoryConsolidation(host);
    const summary = result.run;
    log?.(
      `memory consolidation: ${summary === null ? "none" : `${summary.id} ${summary.status} ${String(result.changes.length)} changes, ${String(summary.inputTokens + summary.outputTokens)} tokens`}`,
    );
    return result;
  } catch (error) {
    if (error instanceof MethodError && error.code === "conflict") return null;
    log?.(`memory consolidation failed: ${sanitizeError(error)}`);
    return null;
  }
}

export function startMemoryConsolidationJob(
  options: ConsolidationHost & {
    readonly log?: (message: string) => void;
    readonly intervalMs?: number;
  },
): { stop(): void } {
  let stopped = false;
  let running: Promise<void> = Promise.resolve();
  const tick = (): void => {
    if (stopped) return;
    running = running
      .then(async () => {
        if (stopped) return;
        await runConsolidationIfDue(options, options.log);
      })
      .catch((error: unknown) => {
        options.log?.(`memory consolidation failed: ${sanitizeError(error)}`);
      });
  };
  const interval = setInterval(tick, options.intervalMs ?? CONSOLIDATION_TICK_MS);
  interval.unref();
  tick();
  return {
    stop(): void {
      stopped = true;
      clearInterval(interval);
    },
  };
}
