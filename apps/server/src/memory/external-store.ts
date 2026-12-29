import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../db/database.js";
import { int, json, text, textOrNull, type Row } from "../db/rows.js";
import type { ExternalChunk } from "./external.js";

export type ExternalSourceStatus = "idle" | "syncing" | "error";

export interface ExternalSourceRow {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly deviceId: string;
  readonly rootPath: string;
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly enabled: boolean;
  readonly status: ExternalSourceStatus;
  readonly lastAttemptAt: string | null;
  readonly lastSyncAt: string | null;
  readonly lastError: string | null;
  readonly fileCount: number;
  readonly chunkCount: number;
  readonly blockedSecretCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ExternalDocumentRow {
  readonly id: string;
  readonly sourceId: string;
  readonly relPath: string;
  readonly ordinal: number;
  readonly heading: string;
  readonly content: string;
  readonly contentHash: string;
  readonly fileHash: string;
  readonly mtime: string;
  readonly size: number;
  readonly updatedAt: string;
}

export interface ExternalDocumentChunk extends ExternalChunk {
  readonly id: string;
  readonly relPath: string;
  readonly contentHash: string;
  readonly fileHash: string;
  readonly mtime: string;
  readonly size: number;
}

export interface NewExternalSourceInput {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly deviceId: string;
  readonly rootPath: string;
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly createdAt: string;
}

const SOURCE_COLUMNS = `
  id, kind, label, device_id, root_path, include_json, exclude_json, enabled, status,
  last_attempt_at, last_sync_at, last_error, file_count, chunk_count,
  blocked_secret_count, created_at, updated_at
`;

const DOCUMENT_COLUMNS = `
  id, source_id, rel_path, ordinal, heading, content, content_hash,
  file_hash, mtime, size, updated_at
`;

export function insertExternalSource(db: DatabaseSync, input: NewExternalSourceInput): ExternalSourceRow {
  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO memory_external_sources (
         id, kind, label, device_id, root_path, include_json, exclude_json, status,
         file_count, chunk_count, blocked_secret_count, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'idle', 0, 0, 0, ?, ?)`,
    ).run(
      input.id,
      input.kind,
      input.label,
      input.deviceId,
      input.rootPath,
      JSON.stringify(input.include),
      JSON.stringify(input.exclude),
      input.createdAt,
      input.createdAt,
    );
  });
  const row = getExternalSource(db, input.id);
  if (row === null) throw new Error("external source insert did not return a row");
  return row;
}

export function getExternalSource(db: DatabaseSync, id: string): ExternalSourceRow | null {
  const row = db.prepare(`SELECT ${SOURCE_COLUMNS} FROM memory_external_sources WHERE id = ?`).get(id);
  return row === undefined ? null : rowToExternalSource(row);
}

export function listExternalSources(db: DatabaseSync): ExternalSourceRow[] {
  return db
    .prepare(`SELECT ${SOURCE_COLUMNS} FROM memory_external_sources ORDER BY created_at ASC, id ASC`)
    .all()
    .map(rowToExternalSource);
}

export function listExternalSourcesForDevice(db: DatabaseSync, deviceId: string): ExternalSourceRow[] {
  return db
    .prepare(`SELECT ${SOURCE_COLUMNS} FROM memory_external_sources WHERE device_id = ? ORDER BY created_at ASC, id ASC`)
    .all(deviceId)
    .map(rowToExternalSource);
}

export function removeExternalSource(db: DatabaseSync, id: string): boolean {
  ensureExternalFts(db);
  return withTransaction(db, () => {
    const ids = db.prepare("SELECT id FROM memory_external_documents WHERE source_id = ?").all(id);
    deleteExternalFts(db, ids.map((row) => text(row, "id")));
    const result = db.prepare("DELETE FROM memory_external_sources WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  });
}

export function listExternalDocuments(db: DatabaseSync, sourceId: string): ExternalDocumentRow[] {
  return db
    .prepare(`SELECT ${DOCUMENT_COLUMNS} FROM memory_external_documents WHERE source_id = ? ORDER BY rel_path ASC, ordinal ASC`)
    .all(sourceId)
    .map(rowToExternalDocument);
}

export function markExternalSourceStatus(
  db: DatabaseSync,
  id: string,
  status: ExternalSourceStatus,
  attemptedAt: string,
  error: string | null,
): ExternalSourceRow {
  withTransaction(db, () => {
    db.prepare(
      `UPDATE memory_external_sources
       SET status = ?, last_attempt_at = ?, last_error = ?, updated_at = ?
       WHERE id = ?`,
    ).run(status, attemptedAt, error, attemptedAt, id);
  });
  const row = getExternalSource(db, id);
  if (row === null) throw new Error("external source disappeared");
  return row;
}

export interface ExternalSyncCommit {
  readonly documents: readonly ExternalDocumentChunk[];
  readonly fileCount: number;
  readonly blockedSecretCount: number;
  readonly syncedAt: string;
}

export function commitExternalSync(db: DatabaseSync, sourceId: string, commit: ExternalSyncCommit): ExternalSourceRow {
  return withTransaction(db, () => {
    const existing = listExternalDocuments(db, sourceId);
    const existingById = new Map(existing.map((row) => [row.id, row]));
    const desiredIds = new Set(commit.documents.map((doc) => doc.id));
    const removedIds = existing.filter((row) => !desiredIds.has(row.id)).map((row) => row.id);
    deleteExternalFts(db, removedIds);
    const deleteDoc = db.prepare("DELETE FROM memory_external_documents WHERE id = ?");
    for (const id of removedIds) deleteDoc.run(id);

    const upsert = db.prepare(
      `INSERT INTO memory_external_documents (
         id, source_id, rel_path, ordinal, heading, content, content_hash, file_hash, mtime, size, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         rel_path = excluded.rel_path,
         ordinal = excluded.ordinal,
         heading = excluded.heading,
         content = excluded.content,
         content_hash = excluded.content_hash,
         file_hash = excluded.file_hash,
         mtime = excluded.mtime,
         size = excluded.size,
         updated_at = excluded.updated_at`,
    );
    const deleteChunkFts = db.prepare("DELETE FROM memory_external_fts WHERE chunk_id = ?");
    const insertChunkFts = db.prepare("INSERT INTO memory_external_fts (chunk_id, heading, content) VALUES (?, ?, ?)");
    for (const doc of commit.documents) {
      const prior = existingById.get(doc.id);
      if (
        prior !== undefined &&
        prior.relPath === doc.relPath &&
        prior.ordinal === doc.ordinal &&
        prior.heading === doc.heading &&
        prior.content === doc.content &&
        prior.contentHash === doc.contentHash &&
        prior.fileHash === doc.fileHash &&
        prior.mtime === doc.mtime &&
        prior.size === doc.size
      ) {
        continue;
      }
      upsert.run(
        doc.id,
        sourceId,
        doc.relPath,
        doc.ordinal,
        doc.heading,
        doc.content,
        doc.contentHash,
        doc.fileHash,
        doc.mtime,
        doc.size,
        commit.syncedAt,
      );
      deleteChunkFts.run(doc.id);
      insertChunkFts.run(doc.id, doc.heading, doc.content);
    }

    db.prepare(
      `UPDATE memory_external_sources
       SET status = 'idle', last_attempt_at = ?, last_sync_at = ?, last_error = NULL,
           file_count = ?, chunk_count = ?, blocked_secret_count = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      commit.syncedAt,
      commit.syncedAt,
      commit.fileCount,
      commit.documents.length,
      commit.blockedSecretCount,
      commit.syncedAt,
      sourceId,
    );
    const row = db.prepare(`SELECT ${SOURCE_COLUMNS} FROM memory_external_sources WHERE id = ?`).get(sourceId);
    if (row === undefined) throw new Error("external source disappeared");
    return rowToExternalSource(row);
  });
}

export function reindexExternalFts(db: DatabaseSync): number {
  return withTransaction(db, () => {
    ensureExternalFtsTable(db);
    db.exec("DELETE FROM memory_external_fts;");
    const rows = db
      .prepare(
        `SELECT d.id AS id, d.heading AS heading, d.content AS content
         FROM memory_external_documents d
         JOIN memory_external_sources s ON s.id = d.source_id
         WHERE s.enabled = 1
         ORDER BY d.id ASC`,
      )
      .all();
    const insert = db.prepare("INSERT INTO memory_external_fts (chunk_id, heading, content) VALUES (?, ?, ?)");
    for (const row of rows) {
      insert.run(text(row, "id"), text(row, "heading"), text(row, "content"));
    }
    return rows.length;
  });
}

export function setExternalSourceEnabled(
  db: DatabaseSync,
  id: string,
  enabled: boolean,
  updatedAt: string,
): ExternalSourceRow {
  withTransaction(db, () => {
    db.prepare("UPDATE memory_external_sources SET enabled = ?, updated_at = ? WHERE id = ?").run(enabled ? 1 : 0, updatedAt, id);
  });
  const row = getExternalSource(db, id);
  if (row === null) throw new Error("external source disappeared");
  return row;
}

export function clearExternalSourceIndex(db: DatabaseSync, id: string, updatedAt: string): ExternalSourceRow {
  ensureExternalFts(db);
  withTransaction(db, () => {
    const ids = db.prepare("SELECT id FROM memory_external_documents WHERE source_id = ?").all(id);
    deleteExternalFts(db, ids.map((row) => text(row, "id")));
    db.prepare("DELETE FROM memory_external_documents WHERE source_id = ?").run(id);
    db.prepare(
      `UPDATE memory_external_sources
       SET status = 'idle', last_error = NULL, file_count = 0, chunk_count = 0, blocked_secret_count = 0, updated_at = ?
       WHERE id = ?`,
    ).run(updatedAt, id);
  });
  const row = getExternalSource(db, id);
  if (row === null) throw new Error("external source disappeared");
  return row;
}

export function ensureExternalFts(db: DatabaseSync): void {
  const exists = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_external_fts'").get();
  if (exists === undefined) {
    reindexExternalFts(db);
    return;
  }
  const docs = db.prepare("SELECT count(*) AS n FROM memory_external_documents").get();
  const chunks = db.prepare("SELECT count(*) AS n FROM memory_external_fts").get();
  if (docs !== undefined && chunks !== undefined && int(docs, "n") > 0 && int(chunks, "n") === 0) {
    reindexExternalFts(db);
  }
}

function ensureExternalFtsTable(db: DatabaseSync): void {
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS memory_external_fts USING fts5 (
    chunk_id UNINDEXED,
    heading,
    content,
    tokenize = 'unicode61 remove_diacritics 2'
  );`);
}

function deleteExternalFts(db: DatabaseSync, ids: readonly string[]): void {
  if (ids.length === 0) return;
  const del = db.prepare("DELETE FROM memory_external_fts WHERE chunk_id = ?");
  for (const id of ids) del.run(id);
}

function rowToExternalSource(row: Row): ExternalSourceRow {
  return {
    id: text(row, "id"),
    kind: text(row, "kind"),
    label: text(row, "label"),
    deviceId: text(row, "device_id"),
    rootPath: text(row, "root_path"),
    include: parseStringArray(json(row, "include_json")),
    exclude: parseStringArray(json(row, "exclude_json")),
    enabled: int(row, "enabled") === 1,
    status: text(row, "status") as ExternalSourceStatus,
    lastAttemptAt: textOrNull(row, "last_attempt_at"),
    lastSyncAt: textOrNull(row, "last_sync_at"),
    lastError: textOrNull(row, "last_error"),
    fileCount: int(row, "file_count"),
    chunkCount: int(row, "chunk_count"),
    blockedSecretCount: int(row, "blocked_secret_count"),
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at"),
  };
}

function rowToExternalDocument(row: Row): ExternalDocumentRow {
  return {
    id: text(row, "id"),
    sourceId: text(row, "source_id"),
    relPath: text(row, "rel_path"),
    ordinal: int(row, "ordinal"),
    heading: text(row, "heading"),
    content: text(row, "content"),
    contentHash: text(row, "content_hash"),
    fileHash: text(row, "file_hash"),
    mtime: text(row, "mtime"),
    size: int(row, "size"),
    updatedAt: text(row, "updated_at"),
  };
}

function parseStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
