import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../db/database.js";
import { text, textOrNull, type Row } from "../db/rows.js";

export type ExportTargetStatus = "idle" | "exporting" | "error";

export interface ExportTargetRow {
  readonly id: string;
  readonly deviceId: string;
  readonly rootPath: string;
  readonly label: string;
  readonly status: ExportTargetStatus;
  readonly lastAttemptAt: string | null;
  readonly lastExportAt: string | null;
  readonly lastError: string | null;
  readonly manifestHash: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface NewExportTargetInput {
  readonly id: string;
  readonly deviceId: string;
  readonly rootPath: string;
  readonly label: string;
  readonly createdAt: string;
}

export interface ExportCommit {
  readonly exportedAt: string;
  readonly manifestHash: string;
}

const COLUMNS = `
  id, device_id, root_path, label, status, last_attempt_at, last_export_at,
  last_error, manifest_hash, created_at, updated_at
`;

export function newExportTargetId(): string {
  return `ext_${randomBytes(8).toString("hex")}`;
}

export function insertExportTarget(db: DatabaseSync, input: NewExportTargetInput): ExportTargetRow {
  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO memory_export_targets (
         id, device_id, root_path, label, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'idle', ?, ?)`,
    ).run(input.id, input.deviceId, input.rootPath, input.label, input.createdAt, input.createdAt);
  });
  const row = getExportTarget(db, input.id);
  if (row === null) throw new Error("export target insert did not return a row");
  return row;
}

export function getExportTarget(db: DatabaseSync, id: string): ExportTargetRow | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM memory_export_targets WHERE id = ?`).get(id);
  return row === undefined ? null : rowToExportTarget(row);
}

export function getExportTargetByDeviceRoot(db: DatabaseSync, deviceId: string, rootPath: string): ExportTargetRow | null {
  const row = db
    .prepare(`SELECT ${COLUMNS} FROM memory_export_targets WHERE device_id = ? AND root_path = ?`)
    .get(deviceId, rootPath);
  return row === undefined ? null : rowToExportTarget(row);
}

export function listExportTargets(db: DatabaseSync): ExportTargetRow[] {
  return db
    .prepare(`SELECT ${COLUMNS} FROM memory_export_targets ORDER BY created_at ASC, id ASC`)
    .all()
    .map(rowToExportTarget);
}

export function listExportTargetsForDevice(db: DatabaseSync, deviceId: string): ExportTargetRow[] {
  return db
    .prepare(`SELECT ${COLUMNS} FROM memory_export_targets WHERE device_id = ? ORDER BY created_at ASC, id ASC`)
    .all(deviceId)
    .map(rowToExportTarget);
}

export function updateExportTargetLabel(db: DatabaseSync, id: string, label: string, updatedAt: string): ExportTargetRow {
  withTransaction(db, () => {
    db.prepare("UPDATE memory_export_targets SET label = ?, updated_at = ? WHERE id = ?").run(label, updatedAt, id);
  });
  const row = getExportTarget(db, id);
  if (row === null) throw new Error("export target disappeared");
  return row;
}

export function removeExportTarget(db: DatabaseSync, id: string): boolean {
  const result = db.prepare("DELETE FROM memory_export_targets WHERE id = ?").run(id);
  return Number(result.changes) > 0;
}

export function markExportTargetStatus(
  db: DatabaseSync,
  id: string,
  status: ExportTargetStatus,
  attemptedAt: string,
  error: string | null,
): ExportTargetRow {
  withTransaction(db, () => {
    db.prepare(
      `UPDATE memory_export_targets
       SET status = ?, last_attempt_at = ?, last_error = ?, updated_at = ?
       WHERE id = ?`,
    ).run(status, attemptedAt, error, attemptedAt, id);
  });
  const row = getExportTarget(db, id);
  if (row === null) throw new Error("export target disappeared");
  return row;
}

export function commitExportTargetSuccess(db: DatabaseSync, id: string, commit: ExportCommit): ExportTargetRow {
  return withTransaction(db, () => {
    db.prepare(
      `UPDATE memory_export_targets
       SET status = 'idle', last_attempt_at = ?, last_export_at = ?, last_error = NULL,
           manifest_hash = ?, updated_at = ?
       WHERE id = ?`,
    ).run(commit.exportedAt, commit.exportedAt, commit.manifestHash, commit.exportedAt, id);
    const row = db.prepare(`SELECT ${COLUMNS} FROM memory_export_targets WHERE id = ?`).get(id);
    if (row === undefined) throw new Error("export target disappeared");
    return rowToExportTarget(row);
  });
}

function rowToExportTarget(row: Row): ExportTargetRow {
  return {
    id: text(row, "id"),
    deviceId: text(row, "device_id"),
    rootPath: text(row, "root_path"),
    label: text(row, "label"),
    status: text(row, "status") as ExportTargetStatus,
    lastAttemptAt: textOrNull(row, "last_attempt_at"),
    lastExportAt: textOrNull(row, "last_export_at"),
    lastError: textOrNull(row, "last_error"),
    manifestHash: textOrNull(row, "manifest_hash"),
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at"),
  };
}
