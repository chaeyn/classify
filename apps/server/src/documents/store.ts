import type { DatabaseSync } from "node:sqlite";
import { applyTextDiff, type EventFrame, type Params, type Result } from "@chaeyn/classify-protocol";
import type * as Y from "yjs";
import { yjs } from "../lazy/yjs.js";
import { readBackupState } from "../backup/schedule.js";
import { appendEvent, newestSeq, withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import type { Hub, Subscriber } from "../protocol/hub.js";
import type { Caller } from "../protocol/dispatch.js";
import { DocumentAudience } from "./audience.js";
import { decodeBase64Url, encodeBase64Url } from "./bytes.js";
import { compactDocument } from "./compact.js";
import { readDataId } from "./data-id.js";
import { applyCollectionPlan, applyDocPatch, planCollection } from "./collections.js";
import { deriveDocument } from "./derive.js";
import { replaceProps } from "./derive-props.js";
import { recordDerivedRows } from "./links.js";
import { DOC_SWEEP_MS, DocCache, loadDocumentDoc } from "./docs.js";
import { BODY_LIMIT_BYTES, BODY_LIMIT_REASON, COMPACT_AT, DERIVE_MAX_WAIT_MS, DERIVE_QUIET_MS, PUSH_LIMIT_BYTES, PUSH_LIMIT_REASON, SYNC_LIMIT_BYTES } from "./limits.js";
import { connectionOf, originOf } from "./origin.js";
import { countDocumentUpdates, listDocumentRows, readDocumentRow, readDocumentUpdates, toDocumentRecord, type DocumentRow } from "./record.js";
import { bodyAfterWrite, listDocumentRevisions, readDocumentRevision, storeDocumentRevision, textAfterRevert } from "./revisions.js";
import { moveDocument, restoreSubtree, trashSubtree } from "./tree.js";

interface Dirty {
  readonly since: number;
  timer: ReturnType<typeof setTimeout>;
}

const stores = new WeakMap<DatabaseSync, DocumentStore>();

export function documentStore(db: DatabaseSync, now: () => Date, hub: Hub): DocumentStore {
  const existing = stores.get(db);
  if (existing !== undefined) return existing;
  const created = new DocumentStore(db, now, hub);
  stores.set(db, created);
  return created;
}

export function openDocumentCount(db: DatabaseSync): number {
  return stores.get(db)?.openDocuments() ?? 0;
}

export function closeDocumentStore(db: DatabaseSync): void {
  const store = stores.get(db);
  if (store === undefined) return;
  store.close();
  stores.delete(db);
}

export function dropDocumentConnection(db: DatabaseSync, connection: Subscriber): void {
  stores.get(db)?.drop(connection);
}

export function forgetDocuments(db: DatabaseSync, ids: readonly string[]): void {
  stores.get(db)?.forget(ids);
}

class DocumentStore {
  readonly #db: DatabaseSync;
  readonly #now: () => Date;
  readonly #hub: Hub;
  readonly #docs = new DocCache();
  readonly #audience = new DocumentAudience();
  readonly #createKeys = new Map<string, string>();
  readonly #pushKeys = new Map<string, number>();
  readonly #moveKeys = new Map<string, string>();
  readonly #trashKeys = new Map<string, string>();
  readonly #restoreKeys = new Map<string, string>();
  readonly #revertKeys = new Map<string, number>();
  readonly #dirty = new Map<string, Dirty>();
  readonly #sweep: ReturnType<typeof setInterval>;
  #closed = false;

  constructor(db: DatabaseSync, now: () => Date, hub: Hub) {
    this.#db = db;
    this.#now = now;
    this.#hub = hub;
    this.#sweep = setInterval(() => {
      this.#docs.evictIdle(this.#now().getTime());
    }, DOC_SWEEP_MS);
    this.#sweep.unref();
  }

  close(): void {
    this.#closed = true;
    clearInterval(this.#sweep);
    for (const dirty of this.#dirty.values()) clearTimeout(dirty.timer);
    this.#dirty.clear();
    this.#docs.clear();
  }

  openDocuments(): number {
    return this.#docs.size;
  }

  drop(connection: Subscriber): void {
    this.#audience.drop(connection);
  }

  forget(ids: readonly string[]): void {
    for (const id of ids) this.#docs.drop(id);
  }

  list(): Result<"document.list"> {
    return withTransaction(this.#db, () => ({
      documents: listDocumentRows(this.#db).map((row) => toDocumentRecord(row)),
      eventSeq: newestSeq(this.#db),
      dataId: readDataId(this.#db),
      backup: readBackup(this.#db),
    }));
  }

  create(
    params: Params<"document.create">,
    caller: Caller,
    link?: { readonly conversation: string; readonly name: string },
  ): Result<"document.create"> {
    const Y = yjs();
    const remembered = this.#createKeys.get(params.key);
    if (remembered !== undefined) {
      const row = readDocumentRow(this.#db, remembered);
      if (row !== null) return toDocumentRecord(row);
    }
    const existing = readDocumentRow(this.#db, params.id);
    if (existing !== null) {
      this.#createKeys.set(params.key, params.id);
      return toDocumentRecord(existing);
    }
    if (params.parent === params.id) throw new MethodError("conflict", "a document cannot be its own parent");
    if (params.parent !== null && readDocumentRow(this.#db, params.parent) === null) {
      throw new MethodError("not_found", `no document ${params.parent}`);
    }
    const props = params.props === undefined ? {} : recordParam(params.props, "props");
    const schema = params.schema === undefined ? undefined : recordParam(params.schema, "schema");
    const title = params.title ?? "";
    const body = params.body ?? "";
    if (Buffer.byteLength(body) > BODY_LIMIT_BYTES) throw new MethodError("invalid_params", BODY_LIMIT_REASON);
    const doc = new Y.Doc({ gc: true });
    doc.transact(() => {
      doc.getText("title").insert(0, title);
      doc.getText("body").insert(0, body);
      replaceProps(doc.getMap("props"), props);
      if (schema !== undefined) replaceProps(doc.getMap("schema"), schema);
    });
    const derived = deriveDocument(doc);
    if (Buffer.byteLength(derived.body) > BODY_LIMIT_BYTES) throw new MethodError("invalid_params", BODY_LIMIT_REASON);
    const at = this.#now().toISOString();
    const origin = originOf(caller);
    const pending: PendingUpdate[] = [];
    const plan = planCollection(
      this.#db,
      { id: params.id, kind: params.kind, parent: params.parent },
      doc,
      derived.props,
      (documentId) => this.#peekDoc(documentId),
    );
    for (const patch of plan.docPatches) {
      if (patch.id === params.id) applyDocPatch(doc, patch);
    }
    const ystate = Y.encodeStateAsUpdate(doc);
    const schemaJson = params.kind === "collection" ? derived.schema : null;
    const viewsJson = params.kind === "collection" ? derived.views : null;
    let propsJson = plan.props;
    withTransaction(this.#db, () => {
      this.#db
        .prepare(
          `INSERT INTO documents (
            id, kind, parent, position, title, body, props, "schema", views,
            ystate, update_seq, created, updated, updated_by, trashed_at, derived_at,
            conversation, name
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, ?, ?, ?)`,
        )
        .run(
          params.id,
          params.kind,
          params.parent,
          params.position,
          derived.title,
          derived.body,
          propsJson,
          schemaJson,
          viewsJson,
          ystate,
          at,
          at,
          origin,
          at,
          link?.conversation ?? null,
          link?.name ?? null,
        );
      propsJson = applyCollectionPlan(
        this.#db,
        { id: params.id, parent: params.parent },
        plan,
        at,
        (documentId, change) => {
          if (documentId === params.id) return;
          this.#stageDoc(documentId, change, pending);
        },
        (documentId, before) => {
          recordDerivedRows(this.#db, documentId, before);
        },
      );
      if (propsJson !== plan.props) this.#db.prepare("UPDATE documents SET props = ? WHERE id = ?").run(propsJson, params.id);
      appendEvent(this.#db, { type: "document", ref: params.id, createdAt: at });
      recordDerivedRows(this.#db, params.id, null);
    });
    this.#applyPending(pending);
    this.#createKeys.set(params.key, params.id);
    this.#docs.insert(params.id, doc, this.#now().getTime());
    this.#hub.flush();
    return {
      id: params.id,
      kind: params.kind,
      parent: params.parent,
      position: params.position,
      title: derived.title,
      props: JSON.parse(propsJson) as unknown,
      schema: schemaJson === null ? null : (JSON.parse(schemaJson) as unknown),
      views: viewsJson === null ? null : (JSON.parse(viewsJson) as unknown),
      updateSeq: 0,
      updated: at,
      trashedAt: null,
      conversation: link?.conversation ?? null,
      name: link?.name ?? null,
    };
  }

  sync(params: Params<"document.sync">): Result<"document.sync"> {
    const documents: Result<"document.sync">["documents"][number][] = [];
    for (const item of params.documents) {
      const entry = this.#syncOne(item.id, item.stateVector);
      if (documents.length > 0 && Buffer.byteLength(JSON.stringify({ documents: [...documents, entry] })) > SYNC_LIMIT_BYTES) break;
      documents.push(entry);
    }
    return { documents };
  }

  push(params: Params<"document.push">, caller: Caller): Result<"document.push"> {
    const Y = yjs();
    const remembered = this.#pushKeys.get(params.key);
    if (remembered !== undefined) return { seq: remembered };
    const bytes = decodeBase64Url(params.update);
    if (bytes.byteLength === 0) throw new MethodError("invalid_params", "update is empty");
    if (bytes.byteLength > PUSH_LIMIT_BYTES) throw new MethodError("invalid_params", PUSH_LIMIT_REASON);
    if (readDocumentRow(this.#db, params.id) === null) throw new MethodError("not_found", `no document ${params.id}`);
    const now = this.#now();
    const current = this.#current(params.id, now.getTime());
    const trial = new Y.Doc({ gc: true });
    Y.applyUpdate(trial, Y.encodeStateAsUpdate(current));
    try {
      Y.applyUpdate(trial, bytes);
    } catch (error) {
      throw new MethodError("invalid_params", "update is not a Yjs document update", { cause: error });
    }
    const beforeDerived = deriveDocument(current);
    const derived = deriveDocument(trial);
    if (Buffer.byteLength(derived.body) > BODY_LIMIT_BYTES) throw new MethodError("invalid_params", BODY_LIMIT_REASON);
    const at = now.toISOString();
    const origin = originOf(caller);
    const seq = withTransaction(this.#db, () => {
      const inserted = insertUpdate(this.#db, params.id, bytes, origin, at);
      if (
        params.author !== undefined &&
        (beforeDerived.body !== derived.body || beforeDerived.props !== derived.props)
      ) {
        storeDocumentRevision(this.#db, {
          documentId: params.id,
          body: beforeDerived.body,
          props: beforeDerived.props,
          author: params.author,
          at,
          writeSeq: inserted,
        });
      }
      this.#db
        .prepare("UPDATE documents SET update_seq = ?, updated = ?, updated_by = ? WHERE id = ?")
        .run(inserted, at, origin, params.id);
      if (countDocumentUpdates(this.#db, params.id) >= COMPACT_AT) compactDocument(this.#db, params.id);
      return inserted;
    });
    this.#pushKeys.set(params.key, seq);
    try {
      Y.applyUpdate(current, bytes);
    } catch {
      this.#docs.drop(params.id);
    }
    this.#publish(params.id, bytes, origin, caller);
    this.#mark(params.id);
    return { seq };
  }

  open(params: Params<"document.open">, caller: Caller) {
    this.#require(params.id);
    const connection = connectionOf(caller);
    if (connection !== null) this.#audience.open(params.id, connection);
    return {};
  }

  closeDocument(params: Params<"document.close">, caller: Caller) {
    this.#require(params.id);
    const connection = connectionOf(caller);
    if (connection !== null) this.#audience.close(params.id, connection);
    return {};
  }

  move(params: Params<"document.move">, caller: Caller): Result<"document.move"> {
    const remembered = this.#rememberedRow(this.#moveKeys, params.key);
    if (remembered !== null) return remembered;
    const row = moveDocument(this.#db, params.id, params.parent, params.position, this.#now().toISOString(), originOf(caller));
    this.#moveKeys.set(params.key, params.id);
    this.#hub.flush();
    return toDocumentRecord(row);
  }

  trash(params: Params<"document.trash">, caller: Caller): Result<"document.trash"> {
    const remembered = this.#rememberedRow(this.#trashKeys, params.key);
    if (remembered !== null) return remembered;
    const row = trashSubtree(this.#db, params.id, this.#now().toISOString(), originOf(caller));
    this.#trashKeys.set(params.key, params.id);
    this.#hub.flush();
    return toDocumentRecord(row);
  }

  restore(params: Params<"document.restore">, caller: Caller): Result<"document.restore"> {
    const remembered = this.#rememberedRow(this.#restoreKeys, params.key);
    if (remembered !== null) return remembered;
    const row = restoreSubtree(this.#db, params.id, this.#now().toISOString(), originOf(caller));
    this.#restoreKeys.set(params.key, params.id);
    this.#hub.flush();
    return toDocumentRecord(row);
  }

  revisions(params: Params<"document.revisions">): Result<"document.revisions"> {
    this.#require(params.id);
    return { revisions: listDocumentRevisions(this.#db, params.id) };
  }

  revert(params: Params<"document.revert">, caller: Caller): Result<"document.revert"> {
    const Y = yjs();
    const remembered = this.#revertKeys.get(params.key);
    if (remembered !== undefined) return { seq: remembered };
    const row = this.#require(params.id);
    const revision = readDocumentRevision(this.#db, params.id, params.revision);
    if (revision === null) throw new MethodError("not_found", `no revision ${params.revision}`);
    const current = this.#current(params.id, this.#now().getTime());
    const body = current.getText("body").toJSON();
    const next = textAfterRevert(revision.body, bodyAfterWrite(this.#db, params.id, revision.id), body);
    if (next === body) {
      this.#revertKeys.set(params.key, row.updateSeq);
      return { seq: row.updateSeq };
    }
    const trial = new Y.Doc({ gc: true });
    Y.applyUpdate(trial, Y.encodeStateAsUpdate(current));
    const vector = Y.encodeStateVector(trial);
    applyTextDiff(trial.getText("body"), next);
    const update = Y.encodeStateAsUpdate(trial, vector);
    if (update.byteLength === 0) {
      this.#revertKeys.set(params.key, row.updateSeq);
      return { seq: row.updateSeq };
    }
    const pushed = this.push({ id: params.id, update: encodeBase64Url(update), key: params.key }, caller);
    this.#revertKeys.set(params.key, pushed.seq);
    return pushed;
  }

  #rememberedRow(keys: ReadonlyMap<string, string>, key: string): Result<"document.move"> | null {
    const id = keys.get(key);
    if (id === undefined) return null;
    const row = readDocumentRow(this.#db, id);
    return row === null ? null : toDocumentRecord(row);
  }

  #require(id: string): DocumentRow {
    const row = readDocumentRow(this.#db, id);
    if (row === null) throw new MethodError("not_found", `no document ${id}`);
    return row;
  }

  #current(id: string, now: number): Y.Doc {
    return this.#docs.get(id, now, () => {
      const row = readDocumentRow(this.#db, id);
      if (row === null) throw new MethodError("not_found", `no document ${id}`);
      const updates = readDocumentUpdates(this.#db, id).map((update) => update.bytes);
      return loadDocumentDoc(row.ystate, updates);
    });
  }

  #syncOne(id: string, stateVector: string): Result<"document.sync">["documents"][number] {
    const Y = yjs();
    if (readDocumentRow(this.#db, id) === null) throw new MethodError("not_found", `no document ${id}`);
    const doc = this.#current(id, this.#now().getTime());
    const vector = decodeBase64Url(stateVector);
    let update: Uint8Array;
    try {
      update = vector.byteLength === 0 ? Y.encodeStateAsUpdate(doc) : Y.encodeStateAsUpdate(doc, vector);
    } catch (error) {
      throw new MethodError("invalid_params", "stateVector is not a Yjs state vector", { cause: error });
    }
    return {
      id,
      update: encodeBase64Url(update),
      stateVector: encodeBase64Url(Y.encodeStateVector(doc)),
    };
  }

  #publish(id: string, bytes: Uint8Array, origin: string, caller: Caller): void {
    const frame: EventFrame = {
      event: "document.update",
      seq: newestSeq(this.#db),
      data: { id, update: encodeBase64Url(bytes), origin },
    };
    for (const listener of this.#audience.listeners(id, connectionOf(caller))) this.#hub.deliver(listener, frame);
  }

  #mark(id: string): void {
    if (this.#closed) return;
    const now = this.#now().getTime();
    const existing = this.#dirty.get(id);
    if (existing === undefined) {
      this.#arm(id, now, DERIVE_QUIET_MS);
      return;
    }
    clearTimeout(existing.timer);
    const elapsed = now - existing.since;
    if (elapsed >= DERIVE_MAX_WAIT_MS) {
      this.#dirty.delete(id);
      this.#derive(id);
      return;
    }
    this.#arm(id, existing.since, Math.min(DERIVE_QUIET_MS, DERIVE_MAX_WAIT_MS - elapsed));
  }

  #arm(id: string, since: number, wait: number): void {
    const timer = setTimeout(() => {
      this.#dirty.delete(id);
      this.#derive(id);
    }, wait);
    timer.unref();
    this.#dirty.set(id, { since, timer });
  }

  #derive(id: string, followChildren = true): void {
    if (this.#closed) return;
    const row = readDocumentRow(this.#db, id);
    if (row === null) return;
    const doc = this.#current(id, this.#now().getTime());
    const derived = deriveDocument(doc);
    const previous = { title: row.title, body: row.body, props: row.props };
    const at = this.#now().toISOString();
    const pending: PendingUpdate[] = [];
    const plan = planCollection(this.#db, row, doc, derived.props, (documentId) => (documentId === id ? doc : this.#peekDoc(documentId)));
    const schema = row.kind === "collection" ? derived.schema : null;
    const views = row.kind === "collection" ? derived.views : null;
    let props = plan.props;
    let children: string[] = [];
    withTransaction(this.#db, () => {
      props = applyCollectionPlan(
        this.#db,
        row,
        plan,
        at,
        (documentId, change) => {
          this.#stageDoc(documentId, change, pending);
        },
        (documentId, before) => {
          recordDerivedRows(this.#db, documentId, before);
        },
      );
      const textChanged = row.title !== derived.title || row.body !== derived.body || row.props !== props;
      if (textChanged || row.schema !== schema || row.views !== views) {
        this.#db
          .prepare('UPDATE documents SET title = ?, body = ?, props = ?, "schema" = ?, views = ?, derived_at = ? WHERE id = ?')
          .run(derived.title, derived.body, props, schema, views, at, id);
        appendEvent(this.#db, { type: "document", ref: id, createdAt: at });
      }
      if (textChanged) recordDerivedRows(this.#db, id, previous);
      if (followChildren && row.kind === "collection" && row.schema !== schema) children = childIds(this.#db, id);
    });
    this.#applyPending(pending);
    const marked = new Set<string>();
    for (const patch of plan.docPatches) {
      if (patch.id === id || marked.has(patch.id)) continue;
      marked.add(patch.id);
      this.#mark(patch.id);
    }
    for (const child of children) this.#derive(child, false);
    this.#hub.flush();
  }

  #peekDoc(id: string): Y.Doc | null {
    if (readDocumentRow(this.#db, id) === null) return null;
    return this.#current(id, this.#now().getTime());
  }

  #stageDoc(id: string, change: (doc: Y.Doc) => void, pending: PendingUpdate[]): void {
    const Y = yjs();
    const row = readDocumentRow(this.#db, id);
    if (row === null) return;
    const current = this.#current(id, this.#now().getTime());
    const trial = new Y.Doc({ gc: true });
    Y.applyUpdate(trial, Y.encodeStateAsUpdate(current));
    for (const item of pending) {
      if (item.id === id) Y.applyUpdate(trial, item.bytes);
    }
    const before = Y.encodeStateVector(trial);
    change(trial);
    const update = Y.encodeStateAsUpdate(trial, before);
    if (update.byteLength === 0) return;
    const at = this.#now().toISOString();
    const seq = insertUpdate(this.#db, id, update, row.updatedBy, at);
    this.#db.prepare("UPDATE documents SET update_seq = ?, updated = ?, updated_by = ? WHERE id = ?").run(seq, at, row.updatedBy, id);
    pending.push({ id, bytes: update, origin: row.updatedBy, current });
  }

  #applyPending(pending: readonly PendingUpdate[]): void {
    const Y = yjs();
    for (const item of pending) {
      try {
        Y.applyUpdate(item.current, item.bytes);
      } catch {
        this.#docs.drop(item.id);
      }
      this.#publish(item.id, item.bytes, item.origin, { kind: "local" });
    }
  }
}

interface PendingUpdate {
  readonly id: string;
  readonly bytes: Uint8Array;
  readonly origin: string;
  readonly current: Y.Doc;
}

function childIds(db: DatabaseSync, parent: string): string[] {
  return db
    .prepare("SELECT id FROM documents WHERE parent = ? ORDER BY position, id")
    .all(parent)
    .map((row) => text(row, "id"));
}

function insertUpdate(db: DatabaseSync, id: string, bytes: Uint8Array, origin: string, at: string): number {
  const row = db
    .prepare('INSERT INTO document_updates (document, "update", origin, created) VALUES (?, ?, ?, ?) RETURNING seq')
    .get(id, bytes, origin, at);
  const seq = row?.seq;
  if (typeof seq !== "number") throw new Error("document update insert failed");
  return seq;
}

function readBackup(db: DatabaseSync): { at: string | null; documentSeq: number } {
  return readBackupState(db);
}

function recordParam(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new MethodError("invalid_params", `${name} is an object`);
  }
  return Object.fromEntries(Object.entries(value));
}
