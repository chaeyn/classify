import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { stableJson, type Params, type Result } from "@chaeyn/classify-protocol";
import type * as Y from "yjs";
import { appendEvent } from "../db/database.js";
import { text, textOrNull, type Row } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import { setProp, yToJson } from "./derive-props.js";
import { readDocumentRow } from "./record.js";

const PROPERTY_TYPES = [
  "text",
  "number",
  "select",
  "multi_select",
  "date",
  "checkbox",
  "url",
  "email",
  "phone",
  "relation",
  "files",
  "created",
  "updated",
  "snapshot",
] as const;

type PropertyType = (typeof PROPERTY_TYPES)[number];

const PATH_ID = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

interface OptionDef {
  readonly id: string;
  readonly name: string;
  readonly index: number;
}

interface PropertyDef {
  readonly id: string;
  readonly type: PropertyType;
  readonly name: string;
  readonly options: readonly OptionDef[];
  readonly collection: string | null;
  readonly paired: string | null;
  readonly owner: boolean;
  readonly origin: string;
}

interface ViewDef {
  readonly id: string;
  readonly name: string;
  readonly type: "table" | "board" | "list";
  readonly filters: readonly StoredFilter[];
  readonly sorts: readonly StoredSort[];
  readonly group: string | null;
}

interface StoredFilter {
  readonly property: string;
  readonly operator: string;
  readonly value?: unknown;
}

interface StoredSort {
  readonly property: string;
  readonly direction: "asc" | "desc";
}

export type DocPatch =
  | { readonly id: string; readonly propertyId: string; readonly op: "delete" }
  | { readonly id: string; readonly propertyId: string; readonly op: "set"; readonly value: unknown };

interface LinkSet {
  readonly from: string;
  readonly propertyId: string;
  readonly targets: readonly string[];
}

interface ColumnPatch {
  readonly id: string;
  readonly key: string;
  readonly value: unknown;
}

export interface CollectionPlan {
  readonly props: string;
  readonly fillReverse: boolean;
  readonly links: readonly LinkSet[];
  readonly docPatches: readonly DocPatch[];
  readonly columns: readonly ColumnPatch[];
  readonly affected: readonly string[];
}

interface DocumentRef {
  readonly id: string;
  readonly kind: "page" | "collection";
  readonly parent: string | null;
}

interface Expr {
  readonly sql: string;
  readonly args: readonly SQLInputValue[];
}

interface Part extends Expr {
  readonly dir: "ASC" | "DESC";
}

interface Listed {
  readonly id: string;
  readonly title: string;
  readonly position: string;
  readonly props: unknown;
  readonly created: string;
  readonly updated: string;
}

interface KeySrc {
  readonly part: Part;
  readonly read: (props: unknown, row: Listed) => unknown;
}

export function deriveCollection(doc: Y.Doc): { schema: string | null; views: string | null } {
  const schema = doc.share.has("schema") ? stableJson(yToJson(doc.getMap("schema"))) : null;
  const views = doc.share.has("views") ? stableJson(yToJson(doc.getArray("views"))) : null;
  return { schema, views };
}

export function planCollection(
  db: DatabaseSync,
  row: DocumentRef,
  doc: Y.Doc,
  derivedProps: string,
  readDoc: (id: string) => Y.Doc | null,
): CollectionPlan {
  const empty: CollectionPlan = {
    props: derivedProps,
    fillReverse: false,
    links: [],
    docPatches: [],
    columns: [],
    affected: [],
  };
  if (row.kind === "collection" || row.parent === null) return empty;
  const parent = parentSchema(db, row.parent);
  if (parent === null) return empty;
  return buildPlan(db, row, doc, parent, readDoc);
}

export function applyDocPatch(doc: Y.Doc, patch: DocPatch): void {
  if (patch.op === "delete") {
    if (!doc.share.has("props")) return;
    const map = doc.getMap("props");
    if (map.has(patch.propertyId)) map.delete(patch.propertyId);
    return;
  }
  setProp(doc.getMap("props"), patch.propertyId, patch.value);
}

interface PropsBefore {
  readonly title: string;
  readonly body: string;
  readonly props: string;
}

export function applyCollectionPlan(
  db: DatabaseSync,
  row: { readonly id: string; readonly parent: string | null },
  plan: CollectionPlan,
  at: string,
  withDoc: (id: string, change: (doc: Y.Doc) => void) => void,
  onProps: (id: string, before: PropsBefore) => void,
  options?: { readonly preserveUpdated?: boolean },
): string {
  const preserveUpdated = options?.preserveUpdated === true;
  for (const patch of plan.docPatches) {
    withDoc(patch.id, (doc) => {
      applyDocPatch(doc, patch);
    });
  }
  for (const link of plan.links) replaceEdges(db, link.from, link.propertyId, link.targets);
  for (const column of plan.columns) {
    if (column.id !== row.id) writePropsKey(db, column.id, column.key, column.value, at, onProps, preserveUpdated);
  }
  for (const id of plan.affected) {
    if (id !== row.id) fillReverseRow(db, id, at, onProps, preserveUpdated);
  }
  if (!plan.fillReverse) return plan.props;
  const parsed = JSON.parse(plan.props) as unknown;
  const record = isRecord(parsed) ? { ...parsed } : {};
  return stableJson(fillReverseRecord(db, row.id, row.parent, record));
}

export function queryCollection(db: DatabaseSync, params: Params<"collection.query">): Result<"collection.query"> {
  const row = readDocumentRow(db, params.id);
  if (row === null) throw new MethodError("not_found", `no document ${params.id}`);
  if (row.kind !== "collection") throw new MethodError("invalid_params", "collection.query needs a collection");
  const properties = parseSchema(row.schema);
  const view = params.view === undefined ? null : requireView(parseViews(row.views), params.view);
  const filters = params.filters === undefined ? (view?.filters ?? []) : params.filters;
  const sorts = params.sorts === undefined ? (view?.sorts ?? []) : params.sorts;
  const limit = params.limit ?? 100;
  const sources = sortSources(properties, sorts);
  const parts: Part[] = [...sources.map((source) => source.part), { sql: "id", args: [], dir: "ASC" }];
  const where = [
    { sql: "parent = ?", args: [params.id] },
    { sql: "trashed_at IS NULL", args: [] },
    ...filters.map((filter) => filterExpr(requireProperty(properties, filter.property), filter.operator, filter.value)),
  ];
  if (params.cursor !== undefined) {
    const cursor = decodeCursor(params.cursor, sources.length);
    where.push(keyset(parts, cursor.keys, cursor.id));
  }
  const orderSql = parts.map((part) => `${part.sql} ${part.dir}`).join(", ");
  const sql = `SELECT id, title, position, props, created, updated FROM documents WHERE ${where
    .map((expr) => expr.sql)
    .join(" AND ")} ORDER BY ${orderSql} LIMIT ?`;
  const args = [...where.flatMap((expr) => expr.args), ...parts.flatMap((part) => part.args), limit + 1];
  const listed = db.prepare(sql).all(...args).map((item) => listedRow(item));
  const extra = listed.length > limit;
  const page = extra ? listed.slice(0, limit) : listed;
  const last = page.at(-1);
  const nextCursor = extra && last !== undefined ? encodeCursor(last, sources) : null;
  return { rows: page, groups: groupPage(view, properties, page), nextCursor };
}

function buildPlan(
  db: DatabaseSync,
  row: DocumentRef,
  doc: Y.Doc,
  parent: readonly PropertyDef[],
  readDoc: (id: string) => Y.Doc | null,
): CollectionPlan {
  const source = docProps(doc);
  const known = new Set(parent.map((property) => property.id));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!known.has(key)) out[key] = value;
  }
  const links: LinkSet[] = [];
  const docPatches: DocPatch[] = [];
  const columns: ColumnPatch[] = [];
  const affected = new Set<string>();
  let fillReverse = false;
  for (const property of parent) {
    if (property.type === "created" || property.type === "updated") continue;
    const present = Object.hasOwn(source, property.id);
    const value = source[property.id];
    if (property.type === "relation" && !property.owner) {
      fillReverse = true;
      if (!present) continue;
      const edit = reverseChanges(db, row.id, property, value, readDoc);
      if (!edit.ok) {
        out[property.id] = invalid(value);
        continue;
      }
      for (const change of edit.changes) {
        docPatches.push(change.patch);
        columns.push(change.column);
        links.push(change.links);
      }
      for (const id of edit.owners) affected.add(id);
      docPatches.push({ id: row.id, propertyId: property.id, op: "delete" });
      continue;
    }
    if (!present) {
      if (property.type === "relation" && property.owner) {
        links.push({ from: row.id, propertyId: property.id, targets: [] });
        for (const target of edgeTargets(db, row.id, property.id)) affected.add(target);
      }
      continue;
    }
    const checked = checkValue(property, value);
    if (!checked.ok) {
      out[property.id] = invalid(value);
      continue;
    }
    out[property.id] = checked.value;
    if (property.type === "relation" && property.owner && Array.isArray(checked.value)) {
      const targets = checked.value.filter((item): item is string => typeof item === "string");
      links.push({ from: row.id, propertyId: property.id, targets });
      for (const target of edgeTargets(db, row.id, property.id)) affected.add(target);
      for (const target of targets) affected.add(target);
    }
  }
  return {
    props: stableJson(out),
    fillReverse,
    links,
    docPatches,
    columns,
    affected: [...affected],
  };
}

function reverseChanges(
  db: DatabaseSync,
  rowId: string,
  property: PropertyDef,
  value: unknown,
  readDoc: (id: string) => Y.Doc | null,
): { readonly ok: true; readonly changes: readonly OwnerChange[]; readonly owners: readonly string[] } | { readonly ok: false } {
  if (property.paired === null) return { ok: false };
  const desired = stringIds(value);
  if (desired === null) return { ok: false };
  for (const target of desired) {
    if (!targetOk(db, target, property.collection)) return { ok: false };
  }
  const paired = property.paired;
  const current = ownersOf(db, rowId, paired);
  const desiredSet = new Set(desired);
  const currentSet = new Set(current);
  const changes: OwnerChange[] = [];
  const seen = new Set<string>();
  for (const ownerId of [...current, ...desired]) {
    if (seen.has(ownerId)) continue;
    seen.add(ownerId);
    const shouldHave = desiredSet.has(ownerId);
    if (shouldHave === currentSet.has(ownerId)) continue;
    const owner = readDoc(ownerId);
    if (owner === null) {
      if (!shouldHave) continue;
      return { ok: false };
    }
    const next = shouldHave ? withMember(relationList(owner, paired), rowId) : withoutMember(relationList(owner, paired), rowId);
    changes.push({
      patch: { id: ownerId, propertyId: paired, op: "set", value: next },
      column: { id: ownerId, key: paired, value: next },
      links: { from: ownerId, propertyId: paired, targets: next },
    });
  }
  return { ok: true, changes, owners: [...new Set([...current, ...desired])] };
}

interface OwnerChange {
  readonly patch: DocPatch;
  readonly column: ColumnPatch;
  readonly links: LinkSet;
}

function checkValue(property: PropertyDef, value: unknown): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  switch (property.type) {
    case "text":
    case "url":
    case "email":
    case "phone":
      return typeof value === "string" ? { ok: true, value } : { ok: false };
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? { ok: true, value } : { ok: false };
    case "checkbox":
      return typeof value === "boolean" ? { ok: true, value } : { ok: false };
    case "select":
      return typeof value === "string" && property.options.some((option) => option.id === value)
        ? { ok: true, value }
        : { ok: false };
    case "multi_select": {
      const ids = stringIds(value);
      return ids !== null && knownIds(ids, property.options) ? { ok: true, value: ids } : { ok: false };
    }
    case "files":
    case "relation": {
      const ids = stringIds(value);
      return ids === null ? { ok: false } : { ok: true, value: ids };
    }
    case "date":
      return checkDate(value);
    case "snapshot":
      return { ok: true, value: { readOnly: true, origin: property.origin, value } };
    case "created":
    case "updated":
      return { ok: false };
  }
}

function checkDate(value: unknown): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  if (!isRecord(value) || typeof value.start !== "string" || !isDateText(value.start)) return { ok: false };
  const out: Record<string, unknown> = { start: value.start };
  if (Object.hasOwn(value, "end")) {
    if (typeof value.end !== "string" || !isDateText(value.end)) return { ok: false };
    out.end = value.end;
  }
  if (Object.hasOwn(value, "timeZone")) {
    if (typeof value.timeZone !== "string") return { ok: false };
    out.timeZone = value.timeZone;
  }
  return { ok: true, value: out };
}

function isDateText(value: string): boolean {
  return DAY.test(value) || INSTANT.test(value);
}

function invalid(value: unknown): Record<string, unknown> {
  return { invalid: true, value };
}

function isInvalid(value: unknown): boolean {
  return isRecord(value) && value.invalid === true && Object.hasOwn(value, "value");
}

function stringIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    ids.push(item);
  }
  return ids;
}

function knownIds(ids: readonly string[], options: readonly OptionDef[]): boolean {
  const allowed = new Set(options.map((option) => option.id));
  return ids.every((id) => allowed.has(id));
}

function withMember(list: readonly string[], id: string): string[] {
  return list.includes(id) ? [...list] : [...list, id];
}

function withoutMember(list: readonly string[], id: string): string[] {
  return list.filter((item) => item !== id);
}

function docProps(doc: Y.Doc): Record<string, unknown> {
  if (!doc.share.has("props")) return {};
  const value = yToJson(doc.getMap("props"));
  return isRecord(value) ? value : {};
}

function relationList(doc: Y.Doc, propertyId: string): string[] {
  return stringIds(docProps(doc)[propertyId]) ?? [];
}

function parentSchema(db: DatabaseSync, parentId: string): PropertyDef[] | null {
  const row = db.prepare('SELECT kind, "schema" AS schema_json FROM documents WHERE id = ?').get(parentId);
  if (row === undefined || text(row, "kind") !== "collection") return null;
  const properties = parseSchema(textOrNull(row, "schema_json"));
  return properties.length === 0 ? null : properties;
}

function parseSchema(raw: string | null): PropertyDef[] {
  const parsed = parseJson(raw);
  if (!isRecord(parsed)) return [];
  const properties: PropertyDef[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    const property = parseProperty(key, value);
    if (property !== null) properties.push(property);
  }
  return properties;
}

function parseProperty(id: string, value: unknown): PropertyDef | null {
  if (!isRecord(value) || !isPropertyType(value.type)) return null;
  const origin = typeof value.origin === "string" && value.origin.length > 0 ? value.origin : "snapshot";
  return {
    id,
    type: value.type,
    name: typeof value.name === "string" ? value.name : id,
    options: parseOptions(value.options),
    collection: typeof value.collection === "string" ? value.collection : null,
    paired: typeof value.paired === "string" ? value.paired : null,
    owner: value.owner !== false,
    origin,
  };
}

function parseOptions(value: unknown): OptionDef[] {
  if (!Array.isArray(value)) return [];
  const options: OptionDef[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || item.id.length === 0) continue;
    if (options.some((option) => option.id === item.id)) continue;
    options.push({ id: item.id, name: typeof item.name === "string" ? item.name : item.id, index: options.length });
  }
  return options;
}

function parseViews(raw: string | null): ViewDef[] {
  const parsed = parseJson(raw);
  if (!Array.isArray(parsed)) return [];
  const views: ViewDef[] = [];
  for (const item of parsed) {
    const view = parseView(item);
    if (view !== null) views.push(view);
  }
  return views;
}

function parseView(value: unknown): ViewDef | null {
  if (!isRecord(value) || typeof value.id !== "string" || value.id.length === 0) return null;
  if (typeof value.name !== "string") return null;
  if (value.type !== "table" && value.type !== "board" && value.type !== "list") return null;
  const group = typeof value.group === "string" ? value.group : null;
  return {
    id: value.id,
    name: value.name,
    type: value.type,
    filters: parseFilters(value.filters),
    sorts: parseSorts(value.sorts),
    group,
  };
}

function parseFilters(value: unknown): StoredFilter[] {
  if (!Array.isArray(value)) return [];
  const filters: StoredFilter[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.property !== "string" || typeof item.operator !== "string") continue;
    if (!isOperator(item.operator)) continue;
    if (!Object.hasOwn(item, "value")) {
      filters.push({ property: item.property, operator: item.operator });
      continue;
    }
    filters.push({ property: item.property, operator: item.operator, value: item.value });
  }
  return filters;
}

function parseSorts(value: unknown): StoredSort[] {
  if (!Array.isArray(value)) return [];
  const sorts: StoredSort[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.property !== "string") continue;
    if (item.direction !== "asc" && item.direction !== "desc") continue;
    sorts.push({ property: item.property, direction: item.direction });
  }
  return sorts;
}

function parseJson(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
}

function isPropertyType(value: unknown): value is PropertyType {
  return typeof value === "string" && (PROPERTY_TYPES as readonly string[]).includes(value);
}

function isOperator(value: string): boolean {
  return (
    value === "eq" ||
    value === "ne" ||
    value === "gt" ||
    value === "gte" ||
    value === "lt" ||
    value === "lte" ||
    value === "contains" ||
    value === "is_empty" ||
    value === "is_not_empty"
  );
}

function requireView(views: readonly ViewDef[], id: string): ViewDef {
  const view = views.find((item) => item.id === id);
  if (view === undefined) throw new MethodError("not_found", `no view ${id}`);
  return view;
}

function requireProperty(properties: readonly PropertyDef[], id: string): PropertyDef {
  const property = properties.find((item) => item.id === id);
  if (property === undefined) throw new MethodError("invalid_params", `unknown property ${id}`);
  return property;
}

function replaceEdges(db: DatabaseSync, from: string, propertyId: string, targets: readonly string[]): void {
  const existing = db
    .prepare(
      `SELECT target_text, to_document FROM document_links
       WHERE from_document = ? AND kind = 'relation' AND property_id = ?
       ORDER BY id`,
    )
    .all(from, propertyId)
    .map((row) => ({ target: text(row, "target_text"), to: textOrNull(row, "to_document") }));
  const desired = targets.map((target) => ({ target, to: documentExists(db, target) ? target : null }));
  const same =
    existing.length === desired.length &&
    existing.every((edge, index) => {
      const next = desired[index];
      return next !== undefined && edge.target === next.target && edge.to === next.to;
    });
  if (same) return;
  db.prepare("DELETE FROM document_links WHERE from_document = ? AND kind = 'relation' AND property_id = ?").run(from, propertyId);
  const insert = db.prepare(
    "INSERT INTO document_links (from_document, to_document, target_text, kind, property_id) VALUES (?, ?, ?, 'relation', ?)",
  );
  for (const edge of desired) insert.run(from, edge.to, edge.target, propertyId);
}

function writePropsKey(
  db: DatabaseSync,
  id: string,
  key: string,
  value: unknown,
  at: string,
  onProps: (id: string, before: PropsBefore) => void,
  preserveUpdated: boolean,
): void {
  const row = db.prepare("SELECT title, body, props FROM documents WHERE id = ?").get(id);
  if (row === undefined) return;
  const raw = text(row, "props");
  const parsed = JSON.parse(raw) as unknown;
  const record = isRecord(parsed) ? { ...parsed } : {};
  record[key] = value;
  const next = stableJson(record);
  if (next === raw) return;
  stampProps(db, id, next, at, preserveUpdated);
  appendEvent(db, { type: "document", ref: id, createdAt: at });
  onProps(id, { title: text(row, "title"), body: text(row, "body"), props: raw });
}

function fillReverseRow(
  db: DatabaseSync,
  id: string,
  at: string,
  onProps: (id: string, before: PropsBefore) => void,
  preserveUpdated: boolean,
): void {
  const row = db.prepare("SELECT title, body, parent, props FROM documents WHERE id = ?").get(id);
  if (row === undefined) return;
  const raw = text(row, "props");
  const parsed = JSON.parse(raw) as unknown;
  const record = isRecord(parsed) ? { ...parsed } : {};
  const next = stableJson(fillReverseRecord(db, id, textOrNull(row, "parent"), record));
  if (next === raw) return;
  stampProps(db, id, next, at, preserveUpdated);
  appendEvent(db, { type: "document", ref: id, createdAt: at });
  onProps(id, { title: text(row, "title"), body: text(row, "body"), props: raw });
}

function stampProps(db: DatabaseSync, id: string, props: string, at: string, preserveUpdated: boolean): void {
  if (preserveUpdated) {
    db.prepare("UPDATE documents SET props = ?, derived_at = ? WHERE id = ?").run(props, at, id);
    return;
  }
  db.prepare("UPDATE documents SET props = ?, updated = ?, derived_at = ? WHERE id = ?").run(props, at, at, id);
}

export function propsAfterReverse(db: DatabaseSync, id: string, parent: string | null, props: string): string {
  const parsed = JSON.parse(props) as unknown;
  const record = isRecord(parsed) ? { ...parsed } : {};
  return stableJson(fillReverseRecord(db, id, parent, record));
}

function fillReverseRecord(
  db: DatabaseSync,
  id: string,
  parent: string | null,
  props: Record<string, unknown>,
): Record<string, unknown> {
  if (parent === null) return props;
  const schema = parentSchema(db, parent);
  if (schema === null) return props;
  const out = { ...props };
  for (const property of schema) {
    if (property.type !== "relation" || property.owner || property.paired === null) continue;
    if (isInvalid(out[property.id])) continue;
    out[property.id] = reverseIds(db, id, property.paired);
  }
  return out;
}

function reverseIds(db: DatabaseSync, target: string, propertyId: string): string[] {
  const rows = db
    .prepare(
      `SELECT links.from_document AS id
       FROM document_links AS links
       JOIN documents ON documents.id = links.from_document
       WHERE links.kind = 'relation' AND links.property_id = ?
         AND documents.trashed_at IS NULL
         AND (links.to_document = ? OR (links.to_document IS NULL AND links.target_text = ?))
       ORDER BY documents.position, documents.id`,
    )
    .all(propertyId, target, target);
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = text(row, "id");
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function ownersOf(db: DatabaseSync, target: string, propertyId: string): string[] {
  return db
    .prepare(
      `SELECT DISTINCT links.from_document AS id
       FROM document_links AS links
       WHERE links.kind = 'relation' AND links.property_id = ?
         AND (links.to_document = ? OR (links.to_document IS NULL AND links.target_text = ?))`,
    )
    .all(propertyId, target, target)
    .map((row) => text(row, "id"));
}

function edgeTargets(db: DatabaseSync, from: string, propertyId: string): string[] {
  return db
    .prepare(
      `SELECT target_text FROM document_links
       WHERE from_document = ? AND kind = 'relation' AND property_id = ?
       ORDER BY id`,
    )
    .all(from, propertyId)
    .map((row) => text(row, "target_text"));
}

function documentExists(db: DatabaseSync, id: string): boolean {
  return db.prepare("SELECT 1 AS ok FROM documents WHERE id = ?").get(id) !== undefined;
}

function targetOk(db: DatabaseSync, id: string, collection: string | null): boolean {
  const row = db.prepare("SELECT parent FROM documents WHERE id = ?").get(id);
  if (row === undefined) return false;
  return collection === null || textOrNull(row, "parent") === collection;
}

function filterExpr(property: PropertyDef, operator: string, value: unknown): Expr {
  if (!supports(property.type, operator)) {
    throw new MethodError("invalid_params", `${operator} does not apply to ${property.type}`);
  }
  if (operator === "is_empty") return emptyExpr(property);
  if (operator === "is_not_empty") {
    const empty = emptyExpr(property);
    return { sql: `NOT (${empty.sql})`, args: empty.args };
  }
  if (value === undefined) throw new MethodError("invalid_params", `${operator} needs a value`);
  const bound = bind(property, operator, value);
  const expr = compareExpr(property);
  if (operator === "eq") return { sql: `${expr.sql} = ?`, args: [...expr.args, bound] };
  if (operator === "ne") return { sql: `(${expr.sql} IS NULL OR ${expr.sql} != ?)`, args: [...expr.args, ...expr.args, bound] };
  if (operator === "contains") return containsExpr(property, expr, bound);
  const op = operator === "gt" ? ">" : operator === "gte" ? ">=" : operator === "lt" ? "<" : "<=";
  return { sql: `${expr.sql} ${op} ?`, args: [...expr.args, bound] };
}

function supports(type: PropertyType, operator: string): boolean {
  if (operator === "eq" || operator === "ne" || operator === "is_empty" || operator === "is_not_empty") return true;
  if (operator === "contains") {
    return (
      type === "text" ||
      type === "url" ||
      type === "email" ||
      type === "phone" ||
      type === "multi_select" ||
      type === "relation" ||
      type === "files"
    );
  }
  if (operator === "gt" || operator === "gte" || operator === "lt" || operator === "lte") {
    return (
      type === "number" ||
      type === "date" ||
      type === "text" ||
      type === "url" ||
      type === "email" ||
      type === "phone" ||
      type === "snapshot" ||
      type === "created" ||
      type === "updated"
    );
  }
  return false;
}

function emptyExpr(property: PropertyDef): Expr {
  if (property.type === "created" || property.type === "updated") return { sql: "0", args: [] };
  const expr = compareExpr(property);
  if (property.type === "text" || property.type === "url" || property.type === "email" || property.type === "phone") {
    return { sql: `(${expr.sql} IS NULL OR ${expr.sql} = '')`, args: [...expr.args, ...expr.args] };
  }
  if (property.type === "multi_select" || property.type === "relation" || property.type === "files") {
    return { sql: `(${expr.sql} IS NULL OR ${expr.sql} = '[]')`, args: [...expr.args, ...expr.args] };
  }
  return { sql: `(${expr.sql} IS NULL)`, args: [...expr.args] };
}

function containsExpr(property: PropertyDef, expr: Expr, bound: unknown): Expr {
  if (typeof bound !== "string") throw new MethodError("invalid_params", "contains needs a string");
  if (property.type === "multi_select" || property.type === "relation" || property.type === "files") {
    return {
      sql: `EXISTS (SELECT 1 FROM json_each(${expr.sql}) WHERE json_type(${expr.sql}) = 'array' AND value = ?)`,
      args: [...expr.args, ...expr.args, bound],
    };
  }
  return { sql: `instr(${expr.sql}, ?) > 0`, args: [...expr.args, bound] };
}

function compareExpr(property: PropertyDef): Expr {
  if (property.type === "created") return { sql: "created", args: [] };
  if (property.type === "updated") return { sql: "updated", args: [] };
  if (property.type === "date") return jsonExpr(property.id, "start");
  if (property.type === "snapshot") return jsonExpr(property.id, "value");
  return jsonExpr(property.id);
}

function jsonExpr(propertyId: string, field?: string): Expr {
  if (!PATH_ID.test(propertyId)) throw new MethodError("invalid_params", `property ${propertyId} cannot be queried`);
  const path = field === undefined ? `$."${propertyId}"` : `$."${propertyId}".${field}`;
  return { sql: "json_extract(props, ?)", args: [path] };
}

function bind(property: PropertyDef, operator: string, value: unknown): SQLInputValue {
  if (property.type === "checkbox") {
    if (typeof value !== "boolean") throw new MethodError("invalid_params", `${operator} needs a boolean`);
    return value ? 1 : 0;
  }
  if (property.type === "number" || (property.type === "snapshot" && operator !== "contains")) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (property.type === "snapshot" && typeof value === "string") return value;
    throw new MethodError("invalid_params", `${operator} needs a number`);
  }
  if (property.type === "date") {
    if (typeof value === "string") return value;
    if (isRecord(value) && typeof value.start === "string") return value.start;
    throw new MethodError("invalid_params", `${operator} needs a date`);
  }
  if (property.type === "multi_select" || property.type === "relation" || property.type === "files") {
    if (operator === "contains") {
      if (typeof value !== "string") throw new MethodError("invalid_params", `${operator} needs a string`);
      return value;
    }
    const ids = stringIds(value);
    if (ids === null) throw new MethodError("invalid_params", `${operator} needs a list`);
    return stableJson(ids);
  }
  if (typeof value !== "string") throw new MethodError("invalid_params", `${operator} needs a string`);
  return value;
}

function sortSources(properties: readonly PropertyDef[], sorts: readonly StoredSort[]): KeySrc[] {
  if (sorts.length === 0) {
    return [{ part: { sql: "position", args: [], dir: "ASC" }, read: (_props, row) => row.position }];
  }
  const sources: KeySrc[] = [];
  for (const sort of sorts) {
    const property = requireProperty(properties, sort.property);
    const expr = sortExpr(property);
    const direction = sort.direction === "desc" ? "DESC" : "ASC";
    sources.push(
      {
        part: { sql: `(${expr.sql} IS NULL)`, args: expr.args, dir: "ASC" },
        read: (props, row) => (sortRead(property, props, row) === null ? 1 : 0),
      },
      { part: { ...expr, dir: direction }, read: (props, row) => sortRead(property, props, row) },
    );
  }
  return sources;
}

function sortExpr(property: PropertyDef): Expr {
  if (property.type === "created") return { sql: "created", args: [] };
  if (property.type === "updated") return { sql: "updated", args: [] };
  if (property.type === "select") return selectOrder(property);
  if (property.type === "date") return jsonExpr(property.id, "start");
  if (property.type === "snapshot") return jsonExpr(property.id, "value");
  return jsonExpr(property.id);
}

function selectOrder(property: PropertyDef): Expr {
  if (!PATH_ID.test(property.id)) throw new MethodError("invalid_params", `property ${property.id} cannot be queried`);
  if (property.options.length === 0) return { sql: "NULL", args: [] };
  const whens = property.options.map((_option, index) => `WHEN ? THEN ${String(index)}`).join(" ");
  return {
    sql: `CASE json_extract(props, ?) ${whens} ELSE NULL END`,
    args: [`$."${property.id}"`, ...property.options.map((option) => option.id)],
  };
}

function sortRead(property: PropertyDef, props: unknown, row: Listed): unknown {
  if (property.type === "created") return row.created;
  if (property.type === "updated") return row.updated;
  if (property.type === "select") return selectIndex(property, props);
  if (property.type === "date") return fieldValue(props, property.id, "start");
  if (property.type === "snapshot") return fieldValue(props, property.id, "value");
  return extracted(propValue(props, property.id));
}

function selectIndex(property: PropertyDef, props: unknown): number | null {
  const value = propValue(props, property.id);
  if (typeof value !== "string") return null;
  const option = property.options.find((item) => item.id === value);
  return option === undefined ? null : option.index;
}

function fieldValue(props: unknown, id: string, field: string): unknown {
  const value = propValue(props, id);
  if (!isRecord(value) || !Object.hasOwn(value, field)) return null;
  return extracted(value[field]);
}

function propValue(props: unknown, id: string): unknown {
  if (!isRecord(props) || !Object.hasOwn(props, id)) return null;
  return props[id];
}

function extracted(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return stableJson(value);
}

function keyset(parts: readonly Part[], keys: readonly (string | number | null)[], rowId: string): Expr {
  const groups: string[] = [];
  const args: SQLInputValue[] = [];
  for (let boundary = 0; boundary < parts.length; boundary += 1) {
    const boundaryPart = parts[boundary];
    if (boundaryPart === undefined) throw new MethodError("invalid_params", "cursor is not a page token");
    const last = boundary === parts.length - 1;
    const boundaryValue = last ? rowId : keys[boundary];
    if (!last && (boundaryValue === null || boundaryValue === undefined)) continue;
    const clauses: string[] = [];
    const local: SQLInputValue[] = [];
    for (let index = 0; index < boundary; index += 1) {
      const part = parts[index];
      const value = keys[index];
      if (part === undefined || value === undefined) throw new MethodError("invalid_params", "cursor is not a page token");
      if (value === null) {
        clauses.push(`${part.sql} IS NULL`);
        local.push(...part.args);
      } else {
        clauses.push(`${part.sql} = ?`);
        local.push(...part.args, value);
      }
    }
    if (last) {
      clauses.push("id > ?");
      local.push(rowId);
    } else if (typeof boundaryValue === "string" || typeof boundaryValue === "number") {
      const op = boundaryPart.dir === "DESC" ? "<" : ">";
      clauses.push(`${boundaryPart.sql} ${op} ?`);
      local.push(...boundaryPart.args, boundaryValue);
    } else {
      continue;
    }
    groups.push(`(${clauses.join(" AND ")})`);
    args.push(...local);
  }
  if (groups.length === 0) return { sql: "0", args: [] };
  return { sql: `(${groups.join(" OR ")})`, args };
}

function decodeCursor(token: string, width: number): { readonly keys: readonly (string | number | null)[]; readonly id: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as unknown;
  } catch (error) {
    throw new MethodError("invalid_params", "cursor is not a page token", { cause: error });
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.keys) || typeof parsed.id !== "string" || parsed.id.length === 0) {
    throw new MethodError("invalid_params", "cursor is not a page token");
  }
  if (parsed.keys.length !== width) throw new MethodError("invalid_params", "cursor is not a page token");
  return { keys: parsed.keys.map((key) => cursorScalar(key)), id: parsed.id };
}

function cursorScalar(value: unknown): string | number | null {
  if (value === null || typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw new MethodError("invalid_params", "cursor is not a page token");
}

function encodeCursor(row: Listed, sources: readonly KeySrc[]): string {
  const keys = sources.map((source) => source.read(row.props, row));
  return Buffer.from(JSON.stringify({ keys, id: row.id }), "utf8").toString("base64url");
}

function listedRow(row: Row): Listed {
  return {
    id: text(row, "id"),
    title: text(row, "title"),
    position: text(row, "position"),
    props: JSON.parse(text(row, "props")) as unknown,
    created: text(row, "created"),
    updated: text(row, "updated"),
  };
}

function groupPage(
  view: ViewDef | null,
  properties: readonly PropertyDef[],
  rows: readonly Listed[],
): Result<"collection.query">["groups"] {
  if (view === null || view.type !== "board" || view.group === null) return null;
  const property = properties.find((item) => item.id === view.group);
  if (property === undefined || property.type !== "select") return null;
  const buckets = new Map<string, string[]>();
  const none: string[] = [];
  for (const row of rows) {
    const value = propValue(row.props, property.id);
    const option = typeof value === "string" ? property.options.find((item) => item.id === value) : undefined;
    if (option === undefined) {
      none.push(row.id);
      continue;
    }
    const list = buckets.get(option.id) ?? [];
    list.push(row.id);
    buckets.set(option.id, list);
  }
  const groups: { id: string | null; name: string; rows: string[] }[] = [];
  for (const option of property.options) {
    const listed = buckets.get(option.id);
    if (listed !== undefined && listed.length > 0) groups.push({ id: option.id, name: option.name, rows: listed });
  }
  if (none.length > 0) groups.push({ id: null, name: "", rows: none });
  return groups;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
