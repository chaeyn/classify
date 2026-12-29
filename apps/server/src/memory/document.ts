import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  MEMORY_KINDS,
  MEMORY_RETENTIONS,
  MEMORY_SUBJECT_RE,
  MEMORY_TAG_CAP,
  isPlainObject,
  type MemoryKind,
  type MemoryRetention,
  type Params,
  type Result,
} from "@chaeyn/classify-protocol";
import { withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import type { Caller } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { memoryKeepDays } from "../settings/memory.js";
import {
  expiryFor,
  findMemoryHints,
  guardMemoryText,
  normalizeMemorySummary,
  relativeTimeWarning,
} from "./admission.js";
import { noteActiveMemoryWrite } from "./export-job.js";
import { mirrorBotMemoryFiles } from "./legacy-sync.js";
import { memoryCallerPolicy, requireMemoryManager } from "./policy.js";
import {
  getMemoryRecord,
  insertMemoryRecord,
  listMemoryRecords,
  updateMemoryRecord,
  MEMORY_DETAIL_CAP,
  MEMORY_SUMMARY_CAP,
  MEMORY_TAGS_CAP,
  type MemoryRecord,
  type MemoryScopeEntry,
  type MemoryScopeKind,
} from "./records.js";
import type { MemoryHost } from "./service.js";

const DOCUMENT_MAX_RECORDS = 500;
const DOCUMENT_MAX_CHARS = 100_000;
const KINDS_ORDER: readonly MemoryKind[] = MEMORY_KINDS;
const KIND_PLURALS: Readonly<Record<MemoryKind, string>> = {
  fact: "Facts",
  decision: "Decisions",
  preference: "Preferences",
  procedure: "Procedures",
  episode: "Episodes",
};

interface DocCounts {
  active: number;
  pendingReview: number;
  archived: number;
}

interface RawMeta {
  readonly kind?: MemoryKind;
  readonly subject?: string | null;
  readonly tags?: readonly string[];
  readonly retention?: MemoryRetention;
  readonly pinned?: boolean;
}

interface EffectiveMeta {
  readonly kind: MemoryKind;
  readonly subject: string | null;
  readonly tags: readonly string[];
  readonly retention: MemoryRetention;
  readonly pinned: boolean;
}

interface ParsedEntry {
  readonly line: number;
  readonly id: string | null;
  readonly summary: string;
  readonly meta: RawMeta | null;
  readonly detailLines: readonly string[];
}

function requireDocumentCaller(db: DatabaseSync, caller: Caller, action: string): void {
  const policy = memoryCallerPolicy(db, caller);
  requireMemoryManager(policy, action);
}

export function getMemoryDocument(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.document.get">,
): Result<"memory.document.get"> {
  requireDocumentCaller(host.db, caller, "view memory documents");
  const scope = resolveDocumentScope(host.db, params.scopeKind, params.scopeRef);
  const nowIso = host.now().toISOString();
  const rendered = renderDocument(host.db, scope, params.kind ?? null, nowIso);
  return {
    scopeKind: scope.kind,
    scopeRef: scope.ref,
    kind: params.kind ?? null,
    markdown: rendered.markdown,
    version: rendered.version,
    counts: rendered.counts,
  };
}

export function saveMemoryDocument(
  host: MemoryHost,
  caller: Caller,
  params: Params<"memory.document.save">,
): Result<"memory.document.save"> {
  requireDocumentCaller(host.db, caller, "edit memory documents");
  const { db, dataDir } = host;
  const scope = resolveDocumentScope(db, params.scopeKind, params.scopeRef);
  const kindFilter = params.kind ?? null;
  const nowDate = host.now();
  const nowIso = nowDate.toISOString();
  const keepDays = memoryKeepDays(db);
  const applied = { added: 0, updated: 0, retired: 0 };
  const warnings: string[] = [];

  const result = withTransaction(db, () => {
    const current = loadActiveDocumentRecords(db, scope, kindFilter, nowIso);
    const currentVersion = documentVersion(scope, kindFilter, current);
    if (params.version !== currentVersion) {
      throw new MethodError("conflict", "This memory document changed since it was loaded. Reload and edit it again.");
    }
    const parsed = parseDocument(params.markdown);
    const existingById = new Map(current.map((record) => [record.id, record]));
    const seenIds = new Set<string>();
    for (const entry of parsed) {
      if (entry.id === null) continue;
      if (seenIds.has(entry.id)) {
        throw invalidAt(entry.line, `record ${entry.id} appears more than once`);
      }
      seenIds.add(entry.id);
      if (!existingById.has(entry.id)) {
        throw invalidAt(entry.line, `record ${entry.id} is not an active record in this document`);
      }
    }

    const removed = current.filter((record) => !seenIds.has(record.id));
    for (const record of removed) {
      updateMemoryRecord(db, record.id, {
        status: "retired",
        retireReason: "user_asked",
        updatedAt: nowIso,
      });
      applied.retired += 1;
    }

    for (const entry of parsed) {
      const summary = normalizeMemorySummary(entry.summary);
      if (summary.length === 0) throw invalidAt(entry.line, "the summary is empty");
      if (summary.length > MEMORY_SUMMARY_CAP) {
        throw invalidAt(entry.line, `the summary is at most ${String(MEMORY_SUMMARY_CAP)} characters`);
      }
      const detail = resolveDetail(entry);
      const existing = entry.id === null ? null : (getMemoryRecord(db, entry.id) ?? null);
      const effective = resolveMeta(entry, existing, kindFilter);
      if (existing !== null) {
        const unchanged =
          summary === normalizeMemorySummary(existing.summary) &&
          detail === existing.detail &&
          effective.kind === existing.kind &&
          effective.subject === existing.subject &&
          sameTags(effective.tags, existing.tags) &&
          effective.retention === existing.retention &&
          effective.pinned === existing.pinned;
        if (unchanged) continue;
        guardMemoryText({
          summary,
          detail,
          kind: effective.kind,
          untrustedSources: [],
          checkInstruction: summary !== normalizeMemorySummary(existing.summary) || effective.kind !== existing.kind,
        });
        const oldExpired = existing.status === "expired" || (existing.expiresAt !== null && existing.expiresAt <= nowIso);
        const expiry =
          effective.retention !== existing.retention || oldExpired
            ? expiryFor({ retention: effective.retention, kind: effective.kind, now: nowDate, keepDays, pinned: effective.pinned })
            : { expiresAt: existing.expiresAt, reviewDueAt: existing.reviewDueAt };
        const successor = insertMemoryRecord(db, {
          scopeKind: existing.scopeKind,
          scopeRef: existing.scopeRef,
          botId: existing.botId,
          kind: effective.kind,
          subject: effective.subject,
          summary,
          detail,
          tags: effective.tags,
          status: "active",
          retention: effective.retention,
          admission: "auto_safe",
          sourceConversationId: existing.sourceConversationId,
          sourceTurnId: existing.sourceTurnId,
          pinned: effective.pinned,
          expiresAt: expiry.expiresAt,
          reviewDueAt: expiry.reviewDueAt,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        updateMemoryRecord(db, existing.id, {
          status: "superseded",
          supersededBy: successor.id,
          retireReason: "superseded",
          updatedAt: nowIso,
        });
        applied.updated += 1;
        pushWarning(warnings, relativeTimeWarning([summary, detail]));
        continue;
      }
      guardMemoryText({
        summary,
        detail,
        kind: effective.kind,
        untrustedSources: [],
        checkInstruction: true,
      });
      const active = listMemoryRecords(db, { scopeKind: scope.kind, scopeRef: scope.ref, status: "active" }).filter(
        (record) => record.expiresAt === null || record.expiresAt > nowIso,
      );
      const hints = findMemoryHints(active, { summary, subject: effective.subject });
      if (hints.duplicate !== null) {
        pushWarning(warnings, `Line ${String(entry.line)}: already remembered as ${hints.duplicate.id}.`);
        continue;
      }
      const expiry = expiryFor({ retention: effective.retention, kind: effective.kind, now: nowDate, keepDays, pinned: effective.pinned });
      insertMemoryRecord(db, {
        scopeKind: scope.kind,
        scopeRef: scope.ref,
        botId: scope.kind === "bot" ? scope.ref : null,
        kind: effective.kind,
        subject: effective.subject,
        summary,
        detail,
        tags: effective.tags,
        status: "active",
        retention: effective.retention,
        admission: "auto_safe",
        sourceConversationId: null,
        sourceTurnId: null,
        pinned: effective.pinned,
        expiresAt: expiry.expiresAt,
        reviewDueAt: expiry.reviewDueAt,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      applied.added += 1;
      pushWarning(warnings, relativeTimeWarning([summary, detail]));
    }

    const rendered = renderDocument(db, scope, kindFilter, nowIso);
    return {
      markdown: rendered.markdown,
      version: rendered.version,
      applied,
      warnings: warnings.slice(0, 8),
    };
  });

  if (scope.kind === "bot") mirrorBotMemoryFiles(db, dataDir, scope.ref);
  if (applied.added > 0 || applied.updated > 0) noteActiveMemoryWrite(db);
  return result;
}

function pushWarning(warnings: string[], warning: string | null): void {
  if (warning !== null && warnings.length < 8) warnings.push(warning);
}

function resolveDetail(entry: ParsedEntry): string | null {
  if (entry.detailLines.length === 0) return null;
  const joined = entry.detailLines.join("\n");
  if (joined.length === 0) return null;
  if (joined.trim().length === 0) throw invalidAt(entry.line, "the detail is empty");
  if (joined.length > MEMORY_DETAIL_CAP) {
    throw invalidAt(entry.line, `the detail is at most ${String(MEMORY_DETAIL_CAP)} characters`);
  }
  return joined;
}

function resolveMeta(entry: ParsedEntry, existing: MemoryRecord | null, kindFilter: MemoryKind | null): EffectiveMeta {
  const raw = entry.meta;
  const base: EffectiveMeta =
    existing === null
      ? {
          kind: kindFilter ?? "fact",
          subject: null,
          tags: [],
          retention: "durable",
          pinned: false,
        }
      : {
          kind: existing.kind,
          subject: existing.subject,
          tags: existing.tags,
          retention: existing.retention,
          pinned: existing.pinned,
        };
  const tags = raw?.tags === undefined ? base.tags : raw.tags;
  return {
    kind: raw?.kind ?? base.kind,
    subject: raw?.subject === undefined ? base.subject : raw.subject,
    tags: normalizeTags(tags),
    retention: raw?.retention ?? base.retention,
    pinned: raw?.pinned ?? base.pinned,
  };
}

function sameTags(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((tag, index) => tag === right[index]);
}

function normalizeTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    const clean = tag.replace(/\s+/g, " ").trim();
    if (clean.length === 0) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length === MEMORY_TAGS_CAP) break;
  }
  return out;
}

function parseDocument(markdown: string): ParsedEntry[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const entries: ParsedEntry[] = [];
  let current: ParsedEntry | null = null;
  let currentDetail: string[] = [];
  let currentMeta: RawMeta | null = null;
  let currentHasMeta = false;
  const pushCurrent = (): void => {
    if (current === null) return;
    entries.push({
      line: current.line,
      id: current.id,
      summary: current.summary,
      meta: currentHasMeta ? currentMeta : null,
      detailLines: currentDetail,
    });
    current = null;
    currentDetail = [];
    currentMeta = null;
    currentHasMeta = false;
  };
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? "";
    const lineNumber = index + 1;
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.startsWith("#")) continue;
    if (raw.startsWith("- ")) {
      pushCurrent();
      current = parseBullet(raw.slice(2), lineNumber);
      continue;
    }
    if (raw.startsWith("  ")) {
      if (current === null) throw invalidAt(lineNumber, "an indented line must follow a bullet");
      const body = raw.slice(2);
      if (body.startsWith(">")) {
        currentDetail.push(body === ">" ? "" : body.startsWith("> ") ? body.slice(2) : body.slice(1));
        continue;
      }
      if (body.trimStart().startsWith("{")) {
        if (currentHasMeta) throw invalidAt(lineNumber, "a bullet has more than one metadata line");
        currentMeta = parseMeta(body.trim(), lineNumber);
        currentHasMeta = true;
        continue;
      }
      throw invalidAt(lineNumber, "unsupported line");
    }
    throw invalidAt(lineNumber, "unsupported line");
  }
  pushCurrent();
  return entries;
}

function parseBullet(rest: string, line: number): ParsedEntry {
  if (rest.startsWith("`")) {
    const close = rest.indexOf("`", 1);
    if (close <= 1) throw invalidAt(line, "a record id must be wrapped in backticks");
    const id = rest.slice(1, close);
    let summary = rest.slice(close + 1);
    if (summary.startsWith(" ")) summary = summary.slice(1);
    return { line, id, summary: summary.trim(), meta: null, detailLines: [] };
  }
  return { line, id: null, summary: rest.trim(), meta: null, detailLines: [] };
}

function parseMeta(raw: string, line: number): RawMeta {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw invalidAt(line, "the metadata line is not valid JSON");
  }
  if (!isPlainObject(parsed)) throw invalidAt(line, "the metadata line must be a JSON object");
  const known = new Set(["kind", "subject", "tags", "retention", "pinned"]);
  for (const key of Object.keys(parsed)) {
    if (!known.has(key)) throw invalidAt(line, `unknown metadata field ${key}`);
  }
  const kind = parsed["kind"];
  if (kind !== undefined && (!isString(kind) || !KINDS_ORDER.includes(kind as MemoryKind))) {
    throw invalidAt(line, "metadata kind is invalid");
  }
  const subject = parsed["subject"];
  if (subject !== undefined && subject !== null && (!isString(subject) || subject.length === 0 || subject.length > 48 || !MEMORY_SUBJECT_RE.test(subject))) {
    throw invalidAt(line, "metadata subject is invalid");
  }
  const tags = parsed["tags"];
  if (tags !== undefined) {
    if (!Array.isArray(tags) || tags.length > MEMORY_TAGS_CAP) throw invalidAt(line, "metadata tags are invalid");
    for (const tag of tags) {
      if (!isString(tag) || tag.length === 0 || tag.length > MEMORY_TAG_CAP) {
        throw invalidAt(line, "metadata tags are invalid");
      }
    }
  }
  const retention = parsed["retention"];
  if (retention !== undefined && (!isString(retention) || !(MEMORY_RETENTIONS as readonly string[]).includes(retention))) {
    throw invalidAt(line, "metadata retention is invalid");
  }
  const pinned = parsed["pinned"];
  if (pinned !== undefined && typeof pinned !== "boolean") throw invalidAt(line, "metadata pinned is invalid");
  return {
    ...(kind === undefined ? {} : { kind: kind as MemoryKind }),
    ...(subject === undefined ? {} : { subject }),
    ...(tags === undefined ? {} : { tags: tags as string[] }),
    ...(retention === undefined ? {} : { retention: retention as MemoryRetention }),
    ...(pinned === undefined ? {} : { pinned }),
  };
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function invalidAt(line: number, message: string): MethodError {
  return new MethodError("invalid_params", `Line ${String(line)}: ${message}.`);
}

function resolveDocumentScope(db: DatabaseSync, scopeKind: MemoryScopeKind, scopeRef: string): MemoryScopeEntry {
  if (scopeKind === "global") {
    if (scopeRef !== "default") throw new MethodError("invalid_params", "Global memory uses scopeRef default.");
    return { kind: "global", ref: scopeRef };
  }
  if (scopeKind === "bot") {
    const row = db.prepare("SELECT id FROM bots WHERE id = ?").get(scopeRef);
    if (row === undefined) throw new MethodError("not_found", `no bot ${scopeRef}`);
    return { kind: "bot", ref: scopeRef };
  }
  if (scopeKind === "team") {
    const row = db.prepare("SELECT id FROM conversations WHERE id = ? AND kind = 'team'").get(scopeRef);
    if (row === undefined) throw new MethodError("not_found", `no team ${scopeRef}`);
    return { kind: "team", ref: scopeRef };
  }
  if (!/^(?:repo|prj):[0-9a-f]{32}$/.test(scopeRef)) {
    throw new MethodError("invalid_params", "Project scopeRef must be repo:<32 hex> or prj:<32 hex>.");
  }
  return { kind: "project", ref: scopeRef };
}

function loadActiveDocumentRecords(
  db: DatabaseSync,
  scope: MemoryScopeEntry,
  kind: MemoryKind | null,
  nowIso: string,
): MemoryRecord[] {
  const records = listMemoryRecords(db, {
    scopeKind: scope.kind,
    scopeRef: scope.ref,
    status: "active",
    ...(kind === null ? {} : { kind }),
  }).filter((record) => record.expiresAt === null || record.expiresAt > nowIso);
  records.sort(compareDocumentOrder);
  return records;
}

function compareDocumentOrder(left: MemoryRecord, right: MemoryRecord): number {
  const kindDiff = KINDS_ORDER.indexOf(left.kind) - KINDS_ORDER.indexOf(right.kind);
  if (kindDiff !== 0) return kindDiff;
  if (left.updatedAt !== right.updatedAt) return left.updatedAt < right.updatedAt ? 1 : -1;
  return left.id.localeCompare(right.id);
}

function documentVersion(scope: MemoryScopeEntry, kind: MemoryKind | null, records: readonly MemoryRecord[]): string {
  const payload = JSON.stringify({
    scopeKind: scope.kind,
    scopeRef: scope.ref,
    kind,
    records: records.map((record) => [record.id, record.updatedAt]),
  });
  return createHash("sha256").update(payload).digest("hex").slice(0, 32);
}

function renderDocument(
  db: DatabaseSync,
  scope: MemoryScopeEntry,
  kind: MemoryKind | null,
  nowIso: string,
): { readonly markdown: string; readonly version: string; readonly counts: DocCounts } {
  const records = loadActiveDocumentRecords(db, scope, kind, nowIso);
  if (records.length > DOCUMENT_MAX_RECORDS) {
    throw new MethodError(
      "conflict",
      `This memory view has more than ${String(DOCUMENT_MAX_RECORDS)} active records. Filter by kind or scope to edit it.`,
    );
  }
  const counts = documentCounts(db, scope, kind, nowIso);
  const lines: string[] = [`# ${scopeTitle(db, scope)} memory`];
  let currentKind: MemoryKind | null = null;
  for (const record of records) {
    if (record.kind !== currentKind) {
      currentKind = record.kind;
      lines.push("", `## ${KIND_PLURALS[record.kind]}`, "");
    } else {
      lines.push("");
    }
    lines.push(formatRecordLine(record));
  }
  const markdown = `${lines.join("\n")}\n`;
  if (markdown.length > DOCUMENT_MAX_CHARS) {
    throw new MethodError(
      "conflict",
      `This memory document is longer than ${String(DOCUMENT_MAX_CHARS)} characters. Filter by kind or scope to edit it.`,
    );
  }
  const version = documentVersion(scope, kind, records);
  return { markdown, version, counts };
}

function formatRecordLine(record: MemoryRecord): string {
  const meta: Record<string, unknown> = { kind: record.kind };
  if (record.subject !== null) meta["subject"] = record.subject;
  meta["tags"] = [...record.tags];
  meta["retention"] = record.retention;
  meta["pinned"] = record.pinned;
  const lines = [`- \`${record.id}\` ${record.summary.replace(/\s+/g, " ").trim()}`, `  ${JSON.stringify(meta)}`];
  if (record.detail !== null && record.detail.length > 0) {
    for (const line of record.detail.replace(/\r\n?/g, "\n").split("\n")) {
      lines.push(line.length === 0 ? "  >" : `  > ${line}`);
    }
  }
  return lines.join("\n");
}

function documentCounts(db: DatabaseSync, scope: MemoryScopeEntry, kind: MemoryKind | null, nowIso: string): DocCounts {
  const rows = db
    .prepare(
      `SELECT status, expires_at FROM memory_records
       WHERE scope_kind = ? AND scope_ref = ?${kind === null ? "" : " AND kind = ?"}`,
    )
    .all(...(kind === null ? [scope.kind, scope.ref] : [scope.kind, scope.ref, kind]));
  let active = 0;
  let pendingReview = 0;
  let archived = 0;
  for (const row of rows) {
    const status = text(row, "status");
    const expiresAt = textOrNull(row, "expires_at");
    if (status === "active") {
      if (expiresAt === null || expiresAt > nowIso) active += 1;
      else archived += 1;
    } else if (status === "pending_review") {
      pendingReview += 1;
    } else {
      archived += 1;
    }
  }
  return { active, pendingReview, archived };
}

function scopeTitle(db: DatabaseSync, scope: MemoryScopeEntry): string {
  if (scope.kind === "global") return "Global";
  if (scope.kind === "bot") {
    const row = db.prepare("SELECT name FROM bots WHERE id = ?").get(scope.ref);
    const name = row === undefined ? null : textOrNull(row, "name");
    return name === null || name.length === 0 ? `Bot ${scope.ref}` : `Bot ${name}`;
  }
  if (scope.kind === "team") {
    const row = db.prepare("SELECT title FROM conversations WHERE id = ?").get(scope.ref);
    const title = row === undefined ? null : textOrNull(row, "title");
    return title === null || title.length === 0 ? `Team ${scope.ref}` : `Team ${title}`;
  }
  return `Project ${scope.ref}`;
}
