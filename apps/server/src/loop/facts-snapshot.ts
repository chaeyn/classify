import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { PROMPT_FACTS_CHARS, RECALL_ROOM } from "../bots/budget.js";
import { readTurnSources } from "../bots/files.js";
import { itemKey } from "../memory/items.js";
import { memoryTurnScope } from "../memory/policy.js";
import { listMemoryRecords, type MemoryRecord, type MemoryScopeEntry } from "../memory/records.js";
import { teamMemoryChangeNote, teamMemoryPromptFor, type TeamMemoryPrompt } from "../memory/team-prompt.js";
import { botFolder } from "../permissions/paths.js";
import { connectionLines } from "../tools/connector.js";
import { NOTES_CONNECTOR } from "../vault/effects.js";
import { readHome } from "../vault/home.js";
import { readCompaction } from "./compact.js";
import type { ModelContent } from "../providers/types.js";
import type { TurnSources } from "./context.js";

interface SnapshotMemoryRecord {
  readonly id: string;
  readonly summary: string;
}

interface Snapshot {
  readonly through: number | null;
  work?: { digest: string; index: number };
  botReply?: { digest: string; index: number };
  readonly botId: string;
  readonly facts: string;
  readonly truncated: boolean;
  readonly notes: boolean;
  readonly vault: string;
  readonly teamMemory: TeamMemoryPrompt | null;
  readonly memoryScope: readonly MemoryScopeEntry[];
  readonly memoryRecords: readonly SnapshotMemoryRecord[];
}

interface DeltaEntry {
  readonly action: "added" | "corrected" | "retired";
  readonly id: string;
  readonly summary: string;
  readonly updatedAt: string;
}

const MAX_SNAPSHOTS = 1000;
const FACTS_SNAPSHOT_CAP = PROMPT_FACTS_CHARS - RECALL_ROOM;
export const MEMORY_DELTA_HEADER = "[memory-delta] Memory changed since session start:";
export const MEMORY_DELTA_CAP = 400;
const snapshots = new WeakMap<DatabaseSync, Map<string, Snapshot>>();

export function sessionSources(
  db: DatabaseSync,
  dataDir: string,
  botId: string,
  conversationId: string,
  person: string | null = null,
): TurnSources {
  const sources = readTurnSources(dataDir, botId, person);
  const through = readCompaction(db, conversationId).throughSeq;
  const held = snapshots.get(db) ?? new Map<string, Snapshot>();
  if (!snapshots.has(db)) snapshots.set(db, held);
  let snapshot = held.get(conversationId);
  if (snapshot === undefined || snapshot.through !== through || snapshot.botId !== botId) {
    const notes = connectionLines(db).some((line) => line.address.startsWith(`${NOTES_CONNECTOR}/`));
    const takenAt = new Date().toISOString();
    const memoryScope = memoryTurnScope(
      db,
      { botId, conversationId, turnId: "" },
      { folder: botFolder(dataDir, botId) },
    ).allowlist;
    snapshot = {
      through,
      botId,
      facts: factsSnapshotText(db, botId, sources.facts, takenAt),
      truncated: sources.unread?.facts === true,
      notes,
      vault: notes ? readHome(db) : "",
      teamMemory: teamMemoryPromptFor(db, dataDir, conversationId),
      memoryScope,
      memoryRecords: activeRecordSnapshots(db, memoryScope, takenAt),
    };
    held.delete(conversationId);
    held.set(conversationId, snapshot);
    const oldest = held.keys().next();
    if (held.size > MAX_SNAPSHOTS && !oldest.done) held.delete(oldest.value);
  }
  return {
    ...sources,
    facts: snapshot.facts,
    ...(snapshot.teamMemory === null ? {} : { teamMemory: snapshot.teamMemory.body }),
    notes: snapshot.notes,
    vault: snapshot.vault,
    unread: { ...sources.unread, facts: snapshot.truncated },
  };
}

export function sessionNotePosition(
  db: DatabaseSync,
  conversationId: string,
  kind: "work" | "botReply",
  note: string,
  messages: readonly ModelContent[],
): number | undefined {
  const snapshot = snapshots.get(db)?.get(conversationId);
  if (snapshot === undefined) return undefined;
  if (note.length === 0) {
    if (kind === "work") delete snapshot.work;
    else delete snapshot.botReply;
    return undefined;
  }
  const current = messages.findLastIndex((m) => m.role === "user");
  if (current < 0) return undefined;
  const digest = (index: number): string => createHash("sha256").update(JSON.stringify([note, messages[index]?.text])).digest("hex");
  const held = snapshot[kind];
  if (held !== undefined && held.index <= current && messages[held.index]?.role === "user" && digest(held.index) === held.digest) {
    return held.index + 1;
  }
  snapshot[kind] = { index: current, digest: digest(current) };
  return current + 1;
}

export function teamMemoryNote(db: DatabaseSync, dataDir: string, conversationId: string): string {
  const snapshot = snapshots.get(db)?.get(conversationId);
  if (snapshot === undefined || snapshot.teamMemory === null) return "";
  const current = teamMemoryPromptFor(db, dataDir, conversationId);
  if (current === null || current.body === snapshot.teamMemory.body) return "";
  return teamMemoryChangeNote(snapshot.teamMemory.lines, current);
}

export function memoryDeltaNote(db: DatabaseSync, conversationId: string): string {
  const snapshot = snapshots.get(db)?.get(conversationId);
  if (snapshot === undefined) return "";
  const nowIso = new Date().toISOString();
  const all = listMemoryRecords(db).filter((record) => scopeAllowed(record, snapshot.memoryScope));
  const active = all.filter((record) => record.status === "active" && isActiveAt(record, nowIso));
  const snapById = new Map(snapshot.memoryRecords.map((record) => [record.id, record.summary] as const));
  const activeIds = new Set(active.map((record) => record.id));
  const predecessorOf = new Map<string, string>();
  const successorOf = new Map<string, string>();
  for (const record of all) {
    if (record.supersededBy === null || !snapById.has(record.id)) continue;
    predecessorOf.set(record.supersededBy, record.id);
    if (activeIds.has(record.supersededBy)) successorOf.set(record.id, record.supersededBy);
  }

  const changed: DeltaEntry[] = [];
  for (const record of active) {
    const before = snapById.get(record.id);
    if (before === undefined) {
      changed.push({
        action: predecessorOf.has(record.id) ? "corrected" : "added",
        id: record.id,
        summary: record.summary,
        updatedAt: record.updatedAt,
      });
    } else if (before !== record.summary) {
      changed.push({ action: "corrected", id: record.id, summary: record.summary, updatedAt: record.updatedAt });
    }
  }
  changed.sort((left, right) => compareTimeDesc(left.updatedAt, right.updatedAt) || left.id.localeCompare(right.id));

  const retired: DeltaEntry[] = [];
  for (const entry of snapshot.memoryRecords) {
    if (activeIds.has(entry.id)) continue;
    if (successorOf.has(entry.id)) continue;
    retired.push({ action: "retired", id: entry.id, summary: entry.summary, updatedAt: "" });
  }

  const entries = [...changed, ...retired];
  if (entries.length === 0) return "";
  const lines: string[] = [];
  let used = MEMORY_DELTA_HEADER.length;
  for (const entry of entries) {
    const raw = deltaLine(entry);
    const room = MEMORY_DELTA_CAP - used - 1;
    if (room < 2) break;
    if (raw.length <= room) {
      lines.push(raw);
      used += 1 + raw.length;
      continue;
    }
    if (lines.length === 0) lines.push(clipLine(raw, room));
    break;
  }
  return lines.length === 0 ? "" : `${MEMORY_DELTA_HEADER}\n${lines.join("\n")}`;
}

function factsSnapshotText(db: DatabaseSync, botId: string, legacyFacts: string, nowIso: string): string {
  const botRecords = activeRecords(db, { kind: "bot", ref: botId }, nowIso);
  const globalRecords = activeRecords(db, { kind: "global", ref: "default" }, nowIso);
  if (botRecords.length === 0 && globalRecords.length === 0) return legacyFacts;
  if (botRecords.length === 0 && legacyFacts.length > 0) {
    const room = FACTS_SNAPSHOT_CAP - legacyFacts.length - 1;
    const appended = renderFactsLines(sortFacts(globalRecords), room);
    return appended.length === 0 ? legacyFacts : `${legacyFacts}\n${appended}`;
  }
  return renderFactsLines(sortFacts([...botRecords, ...globalRecords]), FACTS_SNAPSHOT_CAP);
}

function activeRecordSnapshots(
  db: DatabaseSync,
  allowlist: readonly MemoryScopeEntry[],
  nowIso: string,
): SnapshotMemoryRecord[] {
  return listMemoryRecords(db, { status: "active" })
    .filter((record) => scopeAllowed(record, allowlist) && isActiveAt(record, nowIso))
    .sort(compareFactsOrder)
    .map((record) => ({ id: record.id, summary: record.summary }));
}

function activeRecords(db: DatabaseSync, scope: MemoryScopeEntry, nowIso: string): MemoryRecord[] {
  return listMemoryRecords(db, { scopeKind: scope.kind, scopeRef: scope.ref, status: "active" }).filter((record) =>
    isActiveAt(record, nowIso),
  );
}

function isActiveAt(record: MemoryRecord, nowIso: string): boolean {
  return record.expiresAt === null || record.expiresAt > nowIso;
}

function scopeAllowed(record: MemoryRecord, allowlist: readonly MemoryScopeEntry[]): boolean {
  return allowlist.some((entry) => entry.kind === record.scopeKind && entry.ref === record.scopeRef);
}

function sortFacts(records: readonly MemoryRecord[]): MemoryRecord[] {
  return [...records].sort(compareFactsOrder);
}

function compareFactsOrder(left: MemoryRecord, right: MemoryRecord): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
  const time = compareTimeDesc(updatedAt(left), updatedAt(right));
  if (time !== 0) return time;
  return left.id.localeCompare(right.id);
}

function updatedAt(record: MemoryRecord): string {
  return record.updatedAt.length > 0 ? record.updatedAt : record.createdAt;
}

function renderFactsLines(records: readonly MemoryRecord[], cap: number): string {
  if (cap <= 0) return "";
  const lines: string[] = [];
  const seen = new Set<string>();
  let used = 0;
  for (const record of records) {
    const key = itemKey(record.summary);
    if (key.length > 0 && seen.has(key)) continue;
    const line = recordFactsLine(record);
    const cost = line.length + (lines.length === 0 ? 0 : 1);
    if (used + cost > cap) break;
    if (key.length > 0) seen.add(key);
    lines.push(line);
    used += cost;
  }
  return lines.join("\n");
}

function recordFactsLine(record: MemoryRecord): string {
  const day = updatedAt(record).slice(0, 10);
  const clean = record.summary.replace(/\s+/g, " ").trim();
  return day.length > 0 ? `- ${clean} (as of ${day})` : `- ${clean}`;
}

function deltaLine(entry: DeltaEntry): string {
  const marker = entry.action === "added" ? "+ added" : entry.action === "corrected" ? "~ corrected" : "- retired";
  const clean = entry.summary.replace(/\s+/g, " ").trim();
  return `${marker} [${entry.id}] ${clean}`;
}

function clipLine(line: string, room: number): string {
  if (line.length <= room) return line;
  return `${line.slice(0, Math.max(0, room - 1))}…`;
}

function compareTimeDesc(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? 1 : -1;
}
