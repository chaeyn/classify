import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { MAX_TEAM_ROUTE_LOG_ROWS, type TeamPostRole, type TeamRouteAttemptOutcome, type TeamRouteBackend, type TeamRouteLogAttempt, type TeamRouteLogContext, type TeamRouteLogCorrection, type TeamRouteLogRow } from "@chaeyn/classify-protocol";
import { json, text, type Row } from "../db/rows.js";

export interface RouteLogAttempt {
  readonly backend: "jev" | "leader" | "rules";
  readonly model: string | null;
  readonly response: unknown;
  readonly latencyMs: number;
  readonly outcome: TeamRouteAttemptOutcome;
  readonly at: string;
}

interface RouteLogEntry {
  readonly conversation: string;
  readonly post: string;
  readonly context: TeamRouteLogContext;
  readonly attempts: readonly RouteLogAttempt[];
  readonly backend: TeamRouteBackend;
  readonly roles: readonly { readonly bot: string; readonly role: TeamPostRole }[];
  readonly createdAt: string;
}

const COLUMNS = "id, conversation_id, post_id, context, attempts, backend, roles, corrections, created_at, updated_at";

export function recordTeamRouteLog(db: DatabaseSync, entry: RouteLogEntry): void {
  try {
    db.prepare(
      `INSERT INTO team_route_log (id, conversation_id, post_id, context, attempts, backend, roles, corrections, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)`,
    ).run(
      randomUUID(),
      entry.conversation,
      entry.post,
      JSON.stringify(entry.context),
      JSON.stringify(entry.attempts),
      entry.backend,
      JSON.stringify(entry.roles),
      entry.createdAt,
      entry.createdAt,
    );
  } catch {
    return;
  }
}

export function recordTeamRouteCorrection(
  db: DatabaseSync,
  post: string,
  correction: TeamRouteLogCorrection,
): boolean {
  try {
    const row = db.prepare("SELECT corrections FROM team_route_log WHERE post_id = ?").get(post);
    if (row === undefined) return false;
    const current = json(row, "corrections") as TeamRouteLogCorrection[];
    if (correction.source === "re-mention" && current.at(-1)?.bot === correction.bot) return false;
    const next = [...current, correction].slice(-50);
    db.prepare("UPDATE team_route_log SET corrections = ?, updated_at = ? WHERE post_id = ?").run(
      JSON.stringify(next),
      correction.at,
      post,
    );
    return true;
  } catch {
    return false;
  }
}

export function readTeamRouteLog(db: DatabaseSync, since?: string): TeamRouteLogRow[] {
  const rows =
    since === undefined
      ? db
          .prepare(`SELECT ${COLUMNS} FROM team_route_log ORDER BY created_at DESC, rowid DESC LIMIT ?`)
          .all(MAX_TEAM_ROUTE_LOG_ROWS)
      : db
          .prepare(`SELECT ${COLUMNS} FROM team_route_log WHERE created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT ?`)
          .all(since, MAX_TEAM_ROUTE_LOG_ROWS);
  return rows.reverse().map(toRow);
}

export function readTeamRouteLogPost(db: DatabaseSync, post: string): TeamRouteLogRow | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM team_route_log WHERE post_id = ?`).get(post);
  return row === undefined ? null : toRow(row);
}

export function latestTeamRouteLogRow(
  db: DatabaseSync,
  conversation: string,
  exceptPost: string,
): TeamRouteLogRow | null {
  const row = db
    .prepare(
      `SELECT ${COLUMNS} FROM team_route_log
       WHERE conversation_id = ? AND post_id <> ?
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(conversation, exceptPost);
  return row === undefined ? null : toRow(row);
}

function toRow(row: Row): TeamRouteLogRow {
  return {
    id: text(row, "id"),
    post: text(row, "post_id"),
    conversation: text(row, "conversation_id"),
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at"),
    context: json(row, "context") as TeamRouteLogContext,
    attempts: json(row, "attempts") as TeamRouteLogAttempt[],
    backend: text(row, "backend") as TeamRouteBackend,
    roles: json(row, "roles") as TeamRouteLogRow["roles"],
    corrections: json(row, "corrections") as TeamRouteLogRow["corrections"],
  };
}
