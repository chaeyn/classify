import { lstatSync } from "node:fs";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { isPlainObject } from "@chaeyn/classify-protocol";
import { errorCode } from "../daemon/errors.js";
import type { Skipped } from "./model.js";

export const AGENT_DATABASE = "openclaw-agent.sqlite";
export const STATE_DATABASE = "openclaw.sqlite";

const AGENT_TABLES = ["session_nodes", "session_windows", "transcript_events", "session_members"] as const;
const STATE_TABLES = ["cron_jobs", "session_state_heads"] as const;
const MAX_EVENT_BYTES = 4_194_304;

type Row = Record<string, SQLOutputValue>;

interface DatabaseSession {
  readonly key: string;
  readonly lines: readonly string[];
  readonly updatedAt: string | null;
  readonly group: boolean;
  readonly title: string | null;
  readonly members: readonly string[];
}

interface StateDatabase {
  readonly jobs: readonly Record<string, unknown>[];
  readonly heads: ReadonlyMap<string, readonly string[]>;
}

export function readAgentDatabase(
  file: string,
  sourceId: string,
  agentId: string,
  skipped: Skipped[],
): readonly DatabaseSession[] {
  const db = openSource(file, sourceId, skipped);
  if (db === null) return [];
  try {
    const tables = presentTables(db, AGENT_TABLES);
    if (!tables.has("session_nodes") || !tables.has("transcript_events")) return [];
    const windows = tables.has("session_windows") ? readWindows(db) : new Map<string, Row>();
    const members = tables.has("session_members") ? readMembers(db) : new Map<string, string[]>();
    const events = db.prepare(
      "SELECT seq, event_json, event_zstd, event_utf8_bytes FROM transcript_events WHERE session_id = ? ORDER BY seq",
    );
    const sessions: DatabaseSession[] = [];
    const nodes = db
      .prepare("SELECT session_key, current_session_id, label, display_name, updated_at FROM session_nodes ORDER BY session_key")
      .all();
    for (const node of nodes) {
      const rawKey = text(node.session_key);
      const sessionId = text(node.current_session_id);
      if (rawKey === null || sessionId === null) continue;
      const key = rawKey.startsWith("agent:") ? rawKey : `agent:${agentId}:${rawKey}`;
      const window = windows.get(sessionId);
      const lines: string[] = [];
      for (const event of events.all(sessionId)) {
        const line = eventText(event);
        if (line === null) {
          skipped.push({ kind: "transcript", sourceId: `${key}:${String(event.seq)}`, reason: "event is not readable" });
          continue;
        }
        lines.push(line);
      }
      const scope = window === undefined ? null : text(window.session_scope);
      const chat = window === undefined ? null : text(window.chat_type);
      sessions.push({
        key,
        lines,
        updatedAt: millis(window?.updated_at ?? node.updated_at),
        group: scope === "group" || chat === "group",
        title: text(node.display_name) ?? text(node.label) ?? (window === undefined ? null : text(window.display_name)),
        members: members.get(rawKey) ?? [],
      });
    }
    return sessions;
  } catch {
    skipped.push({ kind: "transcript", sourceId, reason: "database is not readable" });
    return [];
  } finally {
    db.close();
  }
}

export function readStateDatabase(file: string, sourceId: string, skipped: Skipped[]): StateDatabase {
  const empty: StateDatabase = { jobs: [], heads: new Map() };
  const db = openSource(file, sourceId, skipped);
  if (db === null) return empty;
  try {
    const tables = presentTables(db, STATE_TABLES);
    const jobs: Record<string, unknown>[] = [];
    if (tables.has("cron_jobs")) {
      const rows = db
        .prepare("SELECT job_id, name, enabled, agent_id, owner_agent_id, job_json FROM cron_jobs ORDER BY sort_order, job_id")
        .all();
      for (const row of rows) {
        const job = cronJob(row);
        if (job === null) {
          skipped.push({ kind: "routine", sourceId: text(row.job_id) ?? "cron_jobs", reason: "not JSON" });
          continue;
        }
        jobs.push(job);
      }
    }
    const heads = new Map<string, string[]>();
    if (tables.has("session_state_heads")) {
      for (const row of db.prepare("SELECT session_key, agent_id FROM session_state_heads ORDER BY session_key, agent_id").all()) {
        const key = text(row.session_key);
        const agent = text(row.agent_id);
        if (key === null || agent === null) continue;
        const list = heads.get(key) ?? [];
        if (!list.includes(agent)) list.push(agent);
        heads.set(key, list);
      }
    }
    return { jobs, heads };
  } catch {
    skipped.push({ kind: "routine", sourceId, reason: "database is not readable" });
    return empty;
  } finally {
    db.close();
  }
}

function openSource(file: string, sourceId: string, skipped: Skipped[]): DatabaseSync | null {
  let info;
  try {
    info = lstatSync(file);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
  if (info.isSymbolicLink()) {
    skipped.push({ kind: "symlink", sourceId, reason: "not followed" });
    return null;
  }
  if (!info.isFile()) return null;
  try {
    if (hasWal(file)) return new DatabaseSync(file, { readOnly: true });
    const url = pathToFileURL(file);
    url.searchParams.set("mode", "ro");
    url.searchParams.set("immutable", "1");
    return new DatabaseSync(url.href, { readOnly: true });
  } catch {
    skipped.push({ kind: "transcript", sourceId, reason: "database is not readable" });
    return null;
  }
}

function hasWal(file: string): boolean {
  try {
    return lstatSync(`${file}-wal`).size > 0;
  } catch {
    return false;
  }
}

function presentTables(db: DatabaseSync, wanted: readonly string[]): ReadonlySet<string> {
  const marks = wanted.map(() => "?").join(", ");
  const rows = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${marks})`).all(...wanted);
  return new Set(rows.map((row) => text(row.name)).filter((name): name is string => name !== null));
}

function readWindows(db: DatabaseSync): Map<string, Row> {
  const windows = new Map<string, Row>();
  const rows = db.prepare("SELECT session_id, session_scope, chat_type, display_name, updated_at FROM session_windows").all();
  for (const row of rows) {
    const id = text(row.session_id);
    if (id !== null) windows.set(id, row);
  }
  return windows;
}

function readMembers(db: DatabaseSync): Map<string, string[]> {
  const members = new Map<string, string[]>();
  for (const row of db.prepare("SELECT session_key, identity_id FROM session_members ORDER BY added_at, identity_id").all()) {
    const key = text(row.session_key);
    const identity = text(row.identity_id);
    if (key === null || identity === null) continue;
    const list = members.get(key) ?? [];
    list.push(identity);
    members.set(key, list);
  }
  return members;
}

function eventText(row: Row): string | null {
  const json = text(row.event_json);
  if (json !== null) return json;
  const compressed = row.event_zstd;
  if (!(compressed instanceof Uint8Array)) return null;
  const size = typeof row.event_utf8_bytes === "number" ? row.event_utf8_bytes : MAX_EVENT_BYTES;
  try {
    return zstdDecompressSync(compressed, { maxOutputLength: Math.min(size, MAX_EVENT_BYTES) }).toString("utf8");
  } catch {
    return null;
  }
}

function cronJob(row: Row): Record<string, unknown> | null {
  const raw = text(row.job_json);
  let parsed: unknown;
  try {
    parsed = raw === null ? {} : (JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const jobId = text(row.job_id);
  const agent = text(row.agent_id) ?? text(row.owner_agent_id);
  const name = text(row.name);
  return {
    ...parsed,
    id: typeof parsed.id === "string" && parsed.id.length > 0 ? parsed.id : jobId,
    ...(typeof parsed.name === "string" || name === null ? {} : { name }),
    ...(typeof parsed.agentId === "string" || agent === null ? {} : { agentId: agent }),
    ...(typeof parsed.enabled === "boolean" ? {} : { enabled: row.enabled !== 0 }),
  };
}

function text(value: SQLOutputValue | undefined): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function millis(value: SQLOutputValue | undefined): string | null {
  const number = typeof value === "bigint" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number) || number <= 0) return null;
  const at = new Date(number);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}
