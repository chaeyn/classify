import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EventFrame } from "@chaeyn/classify-protocol";
import * as Y from "yjs";
import { migrate, openDatabase, withTransaction } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { MethodError } from "../protocol/errors.js";
import { Hub, type Subscriber } from "../protocol/hub.js";
import { decodeBase64Url, encodeBase64Url } from "./bytes.js";
import { compactDocument, compactPending } from "./compact.js";
import { DOC_IDLE_MS, loadDocumentDoc } from "./docs.js";
import { BODY_LIMIT_BYTES, BODY_LIMIT_REASON, PUSH_LIMIT_BYTES, PUSH_LIMIT_REASON } from "./limits.js";
import { countDocumentUpdates, readDocumentRow } from "./record.js";
import { closeDocumentStore, documentStore } from "./store.js";

const local = { kind: "local" as const };
const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) {
    closeDocumentStore(db);
    db.close();
  }
  vi.useRealTimers();
  removeTempDirs();
});

function openWorld() {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  const clock = { at: new Date("2026-01-02T03:04:05.000Z") };
  const hub = new Hub(db);
  const store = documentStore(db, () => clock.at, hub);
  return { db, clock, hub, store };
}

function page(id: string, key: string, extra: { title?: string; body?: string; parent?: string | null; props?: unknown; schema?: unknown } = {}) {
  return {
    id,
    kind: "page" as const,
    parent: extra.parent ?? null,
    position: "a0",
    key,
    ...(extra.title === undefined ? {} : { title: extra.title }),
    ...(extra.body === undefined ? {} : { body: extra.body }),
    ...(extra.props === undefined ? {} : { props: extra.props }),
    ...(extra.schema === undefined ? {} : { schema: extra.schema }),
  };
}

function refusal(run: () => void): string {
  try {
    run();
  } catch (error) {
    if (error instanceof MethodError) return `${error.code} ${error.message}`;
    throw error;
  }
  return "";
}

function pull(store: ReturnType<typeof documentStore>, id: string, doc: Y.Doc): void {
  const result = store.sync({ documents: [{ id, stateVector: encodeBase64Url(Y.encodeStateVector(doc)) }] });
  const entry = result.documents[0];
  if (entry === undefined) throw new Error("sync returned nothing");
  Y.applyUpdate(doc, decodeBase64Url(entry.update));
}

function bodyOf(store: ReturnType<typeof documentStore>, id: string): string {
  const doc = new Y.Doc({ gc: true });
  pull(store, id, doc);
  return doc.getText("body").toJSON();
}

function documentEvents(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS n FROM events WHERE type = 'document'").get();
  const count = row?.n;
  if (typeof count !== "number") throw new Error("document event count failed");
  return count;
}

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let next = Math.imul(state ^ (state >>> 15), 1 | state);
    next = (next + Math.imul(next ^ (next >>> 7), 61 | next)) ^ next;
    return ((next ^ (next >>> 14)) >>> 0) / 4294967296;
  };
}

class Sink implements Subscriber {
  readonly frames: EventFrame[] = [];
  sentSeq = 0;
  readonly device: string;
  constructor(device: string) {
    this.device = device;
  }
  send(frame: EventFrame): void {
    this.frames.push(frame);
  }
  close(): void {
    return undefined;
  }
}

describe("document store", () => {
  it("converges two clients across 1000 edits and a compaction", () => {
    const { db, store } = openWorld();
    store.create(page("document-1", "create-1", { body: "" }), local);
    const left = new Y.Doc({ gc: true });
    const right = new Y.Doc({ gc: true });
    const rand = mulberry32(719);
    const letters = "abcdefghijklmnopqrstuvwxyz";
    let pushes = 0;
    for (let index = 0; index < 1000; index += 1) {
      const editor = index % 2 === 0 ? left : right;
      pull(store, "document-1", editor);
      const before = Y.encodeStateVector(editor);
      const text = editor.getText("body");
      const current = text.toJSON();
      if (current.length >= 80 || (current.length > 0 && rand() < 0.3)) {
        text.delete(Math.floor(rand() * current.length), 1);
      } else {
        const letter = letters[Math.floor(rand() * letters.length)] ?? "a";
        text.insert(Math.floor(rand() * (current.length + 1)), letter);
      }
      const update = Y.encodeStateAsUpdate(editor, before);
      if (update.byteLength === 0) throw new Error("edit produced an empty update");
      store.push({ id: "document-1", update: encodeBase64Url(update), key: `edit-${String(index)}` }, local);
      pushes += 1;
      if (pushes === 200) expect(countDocumentUpdates(db, "document-1")).toBe(0);
      if (index === 500) {
        withTransaction(db, () => {
          compactDocument(db, "document-1");
        });
        expect(countDocumentUpdates(db, "document-1")).toBe(0);
        const row = readDocumentRow(db, "document-1");
        if (row === null) throw new Error("missing document");
        const fromState = loadDocumentDoc(row.ystate, []);
        expect(fromState.getText("body").toJSON()).toBe(editor.getText("body").toJSON());
      }
    }
    pull(store, "document-1", left);
    pull(store, "document-1", right);
    const server = new Y.Doc({ gc: true });
    pull(store, "document-1", server);
    const text = server.getText("body").toJSON();
    expect(left.getText("body").toJSON()).toBe(text);
    expect(right.getText("body").toJSON()).toBe(text);
    expect(pushes).toBe(1000);
  }, 30_000);

  it("returns the same seq for the same key and applies the same bytes once", () => {
    const { store } = openWorld();
    store.create(page("document-1", "create-1", { body: "hello" }), local);
    const doc = new Y.Doc({ gc: true });
    pull(store, "document-1", doc);
    const before = Y.encodeStateVector(doc);
    doc.getText("body").insert(doc.getText("body").length, "!");
    const update = encodeBase64Url(Y.encodeStateAsUpdate(doc, before));
    const first = store.push({ id: "document-1", update, key: "push-1" }, local);
    const text = bodyOf(store, "document-1");
    expect(store.push({ id: "document-1", update: encodeBase64Url(new Uint8Array(8)), key: "push-1" }, local)).toEqual(first);
    expect(bodyOf(store, "document-1")).toBe(text);
    store.push({ id: "document-1", update, key: "push-2" }, local);
    expect(bodyOf(store, "document-1")).toBe(text);
    expect(text).toBe("hello!");
  });

  it("refuses an empty update, a push over 1 MB, and a body over 2 MB", () => {
    const { db, store } = openWorld();
    store.create(page("document-1", "create-1", { body: "" }), local);
    expect(refusal(() => store.push({ id: "document-1", update: "", key: "empty" }, local))).toBe("invalid_params update is empty");
    const over = encodeBase64Url(new Uint8Array(PUSH_LIMIT_BYTES + 1));
    expect(refusal(() => store.push({ id: "document-1", update: over, key: "over" }, local))).toBe(`invalid_params ${PUSH_LIMIT_REASON}`);
    const exact = refusal(() => store.push({ id: "document-1", update: encodeBase64Url(new Uint8Array(PUSH_LIMIT_BYTES)), key: "exact" }, local));
    expect(exact.includes(PUSH_LIMIT_REASON)).toBe(false);
    expect(refusal(() => store.push({ id: "document-1", update: encodeBase64Url(Uint8Array.of(1, 2, 3)), key: "bad" }, local))).toBe(
      "invalid_params update is not a Yjs document update",
    );
    expect(bodyOf(store, "document-1")).toBe("");
    const chunk = "x".repeat(700_000);
    const doc = new Y.Doc({ gc: true });
    pull(store, "document-1", doc);
    for (let index = 0; index < 2; index += 1) {
      const before = Y.encodeStateVector(doc);
      doc.getText("body").insert(doc.getText("body").length, chunk);
      const update = Y.encodeStateAsUpdate(doc, before);
      expect(update.byteLength).toBeLessThanOrEqual(PUSH_LIMIT_BYTES);
      store.push({ id: "document-1", update: encodeBase64Url(update), key: `chunk-${String(index)}` }, local);
    }
    const before = Y.encodeStateVector(doc);
    doc.getText("body").insert(doc.getText("body").length, chunk);
    const tooBig = encodeBase64Url(Y.encodeStateAsUpdate(doc, before));
    expect(refusal(() => store.push({ id: "document-1", update: tooBig, key: "body" }, local))).toBe(`invalid_params ${BODY_LIMIT_REASON}`);
    expect(Buffer.byteLength(bodyOf(store, "document-1"))).toBeLessThanOrEqual(BODY_LIMIT_BYTES);
    const wide = "\u0800".repeat(699_051);
    expect(Buffer.byteLength(wide)).toBeGreaterThan(BODY_LIMIT_BYTES);
    expect(refusal(() => store.create(page("document-big", "create-big", { body: wide }), local))).toBe(`invalid_params ${BODY_LIMIT_REASON}`);
    expect(readDocumentRow(db, "document-big")).toBeNull();
    const recovered = new Y.Doc({ gc: true });
    pull(store, "document-1", recovered);
    const mark = Y.encodeStateVector(recovered);
    recovered.getText("body").insert(0, "ok");
    const seq = store.push({ id: "document-1", update: encodeBase64Url(Y.encodeStateAsUpdate(recovered, mark)), key: "body" }, local);
    expect(seq.seq).toBeGreaterThan(0);
  });

  it("drops cached documents after 10 idle minutes without another request", () => {
    vi.useFakeTimers();
    const started = Date.parse("2026-01-02T03:04:05.000Z");
    const { clock, store } = openWorld();
    clock.at = new Date(started);
    store.create(page("document-idle", "create-idle", { body: "text" }), local);
    expect(store.openDocuments()).toBe(1);
    clock.at = new Date(started + DOC_IDLE_MS);
    vi.advanceTimersByTime(60_000);
    expect(store.openDocuments()).toBe(0);
  });

  it("stores at most 11 document events across 10 seconds of typing", () => {
    vi.useFakeTimers();
    const started = Date.parse("2026-01-02T03:04:05.000Z");
    const { db, clock, store } = openWorld();
    clock.at = new Date(started);
    store.create(page("document-1", "create-1", { body: "" }), local);
    const before = documentEvents(db);
    const doc = new Y.Doc({ gc: true });
    for (let index = 0; index < 40; index += 1) {
      clock.at = new Date(started + index * 250);
      pull(store, "document-1", doc);
      const prior = Y.encodeStateVector(doc);
      doc.getText("body").insert(doc.getText("body").length, "a");
      store.push(
        { id: "document-1", update: encodeBase64Url(Y.encodeStateAsUpdate(doc, prior)), key: `type-${String(index)}` },
        local,
      );
    }
    clock.at = new Date(started + 40 * 250);
    vi.advanceTimersByTime(1000);
    const added = documentEvents(db) - before;
    expect(added).toBeGreaterThan(0);
    expect(added).toBeLessThanOrEqual(11);
    expect(bodyOf(store, "document-1")).toBe("a".repeat(40));
  });

  it("stores no document event when a push leaves the derived columns unchanged", () => {
    vi.useFakeTimers();
    const { db, store } = openWorld();
    store.create(page("document-1", "create-1", { body: "same" }), local);
    const before = documentEvents(db);
    const doc = new Y.Doc({ gc: true });
    pull(store, "document-1", doc);
    const prior = Y.encodeStateVector(doc);
    doc.transact(() => {
      const text = doc.getText("body");
      const at = text.length;
      text.insert(at, "z");
      text.delete(at, 1);
    });
    const update = Y.encodeStateAsUpdate(doc, prior);
    expect(update.byteLength).toBeGreaterThan(0);
    store.push({ id: "document-1", update: encodeBase64Url(update), key: "meta" }, local);
    vi.advanceTimersByTime(1000);
    expect(documentEvents(db)).toBe(before);
    expect(countDocumentUpdates(db, "document-1")).toBe(1);
    expect(bodyOf(store, "document-1")).toBe("same");
  });

  it("sends document.update only to connections that opened the document, and the stored document event to every connection", () => {
    vi.useFakeTimers();
    const { hub, store } = openWorld();
    store.create(page("document-1", "create-1", { body: "start" }), local);
    const opened = new Sink("dev-opened");
    const closed = new Sink("dev-closed");
    hub.add(opened);
    hub.add(closed);
    opened.frames.splice(0);
    closed.frames.splice(0);
    store.open({ id: "document-1" }, { kind: "device", id: opened.device, connection: opened });
    store.open({ id: "document-1" }, { kind: "device", id: opened.device, connection: opened });
    const doc = new Y.Doc({ gc: true });
    pull(store, "document-1", doc);
    const prior = Y.encodeStateVector(doc);
    doc.getText("body").insert(doc.getText("body").length, "!");
    store.push({ id: "document-1", update: encodeBase64Url(Y.encodeStateAsUpdate(doc, prior)), key: "live" }, local);
    expect(opened.frames.filter((frame) => frame.event === "document.update")).toHaveLength(1);
    expect(closed.frames.filter((frame) => frame.event === "document.update")).toHaveLength(0);
    vi.advanceTimersByTime(1000);
    expect(opened.frames.filter((frame) => frame.event === "document")).toHaveLength(1);
    expect(closed.frames.filter((frame) => frame.event === "document")).toHaveLength(1);

    const other = new Sink("dev-other");
    hub.add(other);
    other.frames.splice(0);
    opened.frames.splice(0);
    store.open({ id: "document-1" }, { kind: "device", id: other.device, connection: other });
    const again = Y.encodeStateVector(doc);
    doc.getText("body").insert(doc.getText("body").length, "?");
    store.push(
      { id: "document-1", update: encodeBase64Url(Y.encodeStateAsUpdate(doc, again)), key: "from-open" },
      { kind: "device", id: opened.device, connection: opened },
    );
    expect(opened.frames.filter((frame) => frame.event === "document.update")).toHaveLength(0);
    expect(other.frames.filter((frame) => frame.event === "document.update")).toHaveLength(1);
    expect(store.open({ id: "document-1" }, local)).toEqual({});
    expect(store.closeDocument({ id: "document-1" }, local)).toEqual({});
    expect(refusal(() => store.open({ id: "missing" }, local))).toBe("not_found no document missing");
  });

  it("keeps schema in the document and leaves the schema and views columns empty", () => {
    const { db, store } = openWorld();
    const created = store.create(page("document-1", "create-1", { title: "Hello\nthere", props: { b: 1, a: "z" }, schema: { status: { type: "select" } } }), local);
    expect(created.schema).toBeNull();
    expect(created.views).toBeNull();
    expect(created.title).toBe("Hello");
    expect(created.props).toEqual({ a: "z", b: 1 });
    const row = readDocumentRow(db, "document-1");
    if (row === null) throw new Error("missing document");
    expect(row.schema).toBeNull();
    expect(row.views).toBeNull();
    expect(row.props).toBe('{"a":"z","b":1}');
    const doc = new Y.Doc({ gc: true });
    pull(store, "document-1", doc);
    const status = doc.getMap("schema").get("status");
    expect(status instanceof Y.Map).toBe(true);
    const listed = store.list();
    expect(listed.backup).toEqual({ at: null, documentSeq: 0 });
    expect(listed.dataId).toMatch(/^[0-9a-f]{32}$/);
    expect(listed.documents.map((document) => document.id)).toEqual(["document-1"]);
    expect(store.sync({ documents: [] })).toEqual({ documents: [] });
    expect(refusal(() => store.sync({ documents: [{ id: "missing", stateVector: "" }] }))).toBe("not_found no document missing");
    const truncated = Uint8Array.of(1);
    expect(refusal(() => store.sync({ documents: [{ id: "document-1", stateVector: encodeBase64Url(truncated) }] }))).toBe(
      "invalid_params stateVector is not a Yjs state vector",
    );
  });

  it("refuses a cycle of one document and returns an existing id or key unchanged", () => {
    const { store } = openWorld();
    const created = store.create(page("document-1", "create-1", { title: "One", body: "body" }), local);
    expect(store.create(page("document-1", "create-2", { title: "Changed", body: "other" }), local)).toEqual(created);
    expect(store.create(page("document-2", "create-1", { title: "Other" }), local).id).toBe("document-1");
    expect(refusal(() => store.create(page("document-3", "create-3", { parent: "document-3" }), local))).toBe(
      "conflict a document cannot be its own parent",
    );
    expect(refusal(() => store.create(page("document-4", "create-4", { parent: "missing" }), local))).toBe("not_found no document missing");
    expect(refusal(() => store.create(page("document-5", "create-5", { props: [] }), local))).toBe("invalid_params props is an object");
    expect(readDocumentRowSafe(store)).toBe("body");
  });

  it("compacts every document that still has updates", () => {
    const { db, store } = openWorld();
    store.create(page("document-1", "create-1", { body: "v" }), local);
    const doc = new Y.Doc({ gc: true });
    pull(store, "document-1", doc);
    const before = Y.encodeStateVector(doc);
    doc.getText("body").insert(doc.getText("body").length, "2");
    store.push({ id: "document-1", update: encodeBase64Url(Y.encodeStateAsUpdate(doc, before)), key: "one" }, local);
    expect(countDocumentUpdates(db, "document-1")).toBe(1);
    compactPending(db);
    expect(countDocumentUpdates(db, "document-1")).toBe(0);
    expect(bodyOf(store, "document-1")).toBe("v2");
  });
});

function readDocumentRowSafe(store: ReturnType<typeof documentStore>): string {
  return bodyOf(store, "document-1");
}
