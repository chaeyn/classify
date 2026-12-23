import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type { DocumentRecord } from "@chaeyn/classify-protocol";
import { int, text, textOrNull } from "../db/rows.js";

export interface DocumentRow {
  readonly id: string;
  readonly kind: "page" | "collection";
  readonly parent: string | null;
  readonly position: string;
  readonly title: string;
  readonly body: string;
  readonly props: string;
  readonly schema: string | null;
  readonly views: string | null;
  readonly ystate: Uint8Array;
  readonly updateSeq: number;
  readonly created: string;
  readonly updated: string;
  readonly updatedBy: string;
  readonly trashedAt: string | null;
  readonly derivedAt: string | null;
  readonly conversation: string | null;
  readonly name: string | null;
}

interface StoredUpdate {
  readonly seq: number;
  readonly bytes: Uint8Array;
}

const SELECT_DOCUMENT = `
SELECT id, kind, parent, position, title, body, props, "schema" AS schema_json, views,
  ystate, update_seq, created, updated, updated_by, trashed_at, derived_at, conversation, name
FROM documents
`;

export function readDocumentRow(db: DatabaseSync, id: string): DocumentRow | null {
  const row = db.prepare(`${SELECT_DOCUMENT} WHERE id = ?`).get(id);
  return row === undefined ? null : documentRow(row);
}

export function listDocumentRows(db: DatabaseSync): DocumentRow[] {
  return db.prepare(`${SELECT_DOCUMENT} ORDER BY parent, position, id`).all().map((row) => documentRow(row));
}

export function readDocumentUpdates(db: DatabaseSync, id: string): StoredUpdate[] {
  const rows = db
    .prepare('SELECT seq, "update" AS update_bytes FROM document_updates WHERE document = ? ORDER BY seq')
    .all(id);
  return rows.map((row) => ({ seq: int(row, "seq"), bytes: bytes(row, "update_bytes") }));
}

export function countDocumentUpdates(db: DatabaseSync, id: string): number {
  const row = db.prepare("SELECT count(*) AS n FROM document_updates WHERE document = ?").get(id);
  const n = row?.n;
  if (typeof n !== "number") throw new Error("document update count failed");
  return n;
}

export function toDocumentRecord(row: DocumentRow): DocumentRecord {
  return {
    id: row.id,
    kind: row.kind,
    parent: row.parent,
    position: row.position,
    title: row.title,
    props: jsonValue(row.props),
    schema: row.schema === null ? null : jsonValue(row.schema),
    views: row.views === null ? null : jsonValue(row.views),
    updateSeq: row.updateSeq,
    updated: row.updated,
    trashedAt: row.trashedAt,
    conversation: row.conversation,
    name: row.name,
  };
}

function documentRow(row: Record<string, SQLOutputValue>): DocumentRow {
  return {
    id: text(row, "id"),
    kind: kindOf(text(row, "kind")),
    parent: textOrNull(row, "parent"),
    position: text(row, "position"),
    title: text(row, "title"),
    body: text(row, "body"),
    props: text(row, "props"),
    schema: textOrNull(row, "schema_json"),
    views: textOrNull(row, "views"),
    ystate: bytes(row, "ystate"),
    updateSeq: int(row, "update_seq"),
    created: text(row, "created"),
    updated: text(row, "updated"),
    updatedBy: text(row, "updated_by"),
    trashedAt: textOrNull(row, "trashed_at"),
    derivedAt: textOrNull(row, "derived_at"),
    conversation: textOrNull(row, "conversation"),
    name: textOrNull(row, "name"),
  };
}

function kindOf(value: string): "page" | "collection" {
  if (value === "page" || value === "collection") return value;
  throw new Error("document kind is not page or collection");
}

function bytes(row: Record<string, SQLOutputValue>, key: string): Uint8Array {
  const value = row[key];
  if (value instanceof Uint8Array) return new Uint8Array(value);
  throw new Error(`expected ${key} to be bytes`);
}

function jsonValue(value: string): unknown {
  return JSON.parse(value) as unknown;
}
