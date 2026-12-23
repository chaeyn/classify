import type { DatabaseSync } from "node:sqlite";
import { propsAfterReverse } from "../collections.js";
import { stableJson } from "@chaeyn/classify-protocol";
import { listDocumentRows, readDocumentRow } from "../record.js";
import { resolveSourceLinks } from "./links.js";
import { importAuthor, isReservedSource, lookupSource, primarySourceId, sourceDocumentMap } from "./sources.js";
import type { ImportKind } from "./types.js";
import { listOf, recordOf, writeImportedDocument, type DocumentDraft } from "./write.js";

interface ImportItem {
  readonly kind: "page" | "collection";
  readonly parentSourceId: string | null;
  readonly props: Record<string, unknown>;
  readonly schema: Record<string, unknown> | null;
}

export function resolveImportedItem<T extends ImportItem>(db: DatabaseSync, kind: ImportKind, item: T): T {
  const map = sourceDocumentMap(db, kind);
  const parent = schemaBySource(db, kind, item.parentSourceId);
  const props = resolveProps(item.props, parent, map);
  const schema = item.kind === "collection" ? resolveSchema(item.schema, map) : item.schema;
  return { ...item, props, schema };
}

export function rewriteImportedRelations(db: DatabaseSync, kind: ImportKind, at: string): string[] {
  const map = sourceDocumentMap(db, kind);
  const author = importAuthor(kind);
  const mine = listDocumentRows(db).filter((row) => {
    const sourceId = primarySourceId(db, kind, row.id);
    return sourceId !== null && !isReservedSource(sourceId);
  });
  const ordered = [...mine.filter((row) => row.kind === "collection"), ...mine.filter((row) => row.kind !== "collection")];
  const touched: string[] = [];
  for (const row of ordered) {
    const parent = schemaById(db, row.parent);
    const props = resolveProps(recordOf(parseJson(row.props)), parent, map);
    const schema = row.kind === "collection" ? resolveSchema(recordOf(parseJson(row.schema)), map) : null;
    const schemaText = schema === null ? null : stableJson(schema);
    const comparable = propsAfterReverse(db, row.id, row.parent, stableJson(props));
    if (comparable === row.props && schemaText === row.schema) continue;
    const draft: DocumentDraft = {
      id: row.id,
      kind: row.kind,
      parent: row.parent,
      position: row.position,
      title: row.title,
      body: row.body,
      props,
      schema,
      views: row.kind === "collection" ? listOf(parseJson(row.views)) : null,
      created: row.created,
      updated: row.updated,
      author,
    };
    writeImportedDocument(db, draft, { revise: false, at });
    touched.push(row.id);
  }
  return touched;
}

function resolveProps(
  props: Record<string, unknown>,
  schema: Record<string, unknown> | null,
  map: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (relationSide(schema, key) === "paired") continue;
    if (relationSide(schema, key) === "owner" && Array.isArray(value)) {
      out[key] = value.map((item: unknown): unknown => (typeof item === "string" ? (map.get(item) ?? item) : item));
      continue;
    }
    out[key] = rewriteValue(value, map);
  }
  return out;
}

function resolveSchema(schema: Record<string, unknown> | null, map: ReadonlyMap<string, string>): Record<string, unknown> | null {
  if (schema === null) return null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (!isRecord(value) || value.type !== "relation" || typeof value.collection !== "string") {
      out[key] = value;
      continue;
    }
    const documentId = map.get(value.collection);
    out[key] = documentId === undefined ? value : { ...value, collection: documentId };
  }
  return out;
}

function rewriteValue(value: unknown, map: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return resolveSourceLinks(value, map);
  if (Array.isArray(value)) return value.map((item) => rewriteValue(item, map));
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) out[key] = rewriteValue(item, map);
  return out;
}

function relationSide(schema: Record<string, unknown> | null, key: string): "owner" | "paired" | "other" {
  if (schema === null) return "other";
  const field = schema[key];
  if (!isRecord(field) || field.type !== "relation") return "other";
  return field.owner === false ? "paired" : "owner";
}

function schemaBySource(db: DatabaseSync, kind: ImportKind, parentSourceId: string | null): Record<string, unknown> | null {
  if (parentSourceId === null) return null;
  return schemaById(db, lookupSource(db, kind, parentSourceId));
}

function schemaById(db: DatabaseSync, id: string | null): Record<string, unknown> | null {
  if (id === null) return null;
  const row = readDocumentRow(db, id);
  if (row?.schema == null) return null;
  return recordOf(parseJson(row.schema));
}

function parseJson(value: string | null): unknown {
  if (value === null) return null;
  return JSON.parse(value) as unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
