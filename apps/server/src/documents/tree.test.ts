import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { eventsAfter, migrate, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { retainDocuments } from "../daily/retention.js";
import { MethodError } from "../protocol/errors.js";
import { renderEvent } from "../protocol/events.js";
import { Hub } from "../protocol/hub.js";
import { decodeBase64Url, encodeBase64Url } from "./bytes.js";
import { countDocumentUpdates, readDocumentRow } from "./record.js";
import { listDocumentRevisions, storeDocumentRevision } from "./revisions.js";
import { applyTextDiff } from "@chaeyn/classify-protocol";
import { closeDocumentStore, documentStore } from "./store.js";

const local = { kind: "local" as const };
const databases: DatabaseSync[] = [];
const DAY_MS = 24 * 60 * 60 * 1000;

afterEach(() => {
  for (const db of databases.splice(0)) {
    closeDocumentStore(db);
    db.close();
  }
  removeTempDirs();
});

function openWorld() {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  databases.push(db);
  const clock = { at: new Date("2026-01-01T00:00:00.000Z") };
  const store = documentStore(db, () => clock.at, new Hub(db));
  return { db, clock, store };
}

function page(
  id: string,
  key: string,
  extra: { kind?: "page" | "collection"; parent?: string | null; position?: string; body?: string } = {},
) {
  return {
    id,
    kind: extra.kind ?? ("page" as const),
    parent: extra.parent ?? null,
    position: extra.position ?? "a0",
    key,
    ...(extra.body === undefined ? {} : { body: extra.body }),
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

function rows(db: DatabaseSync, sql: string, ...params: string[]): number {
  const row = db.prepare(sql).get(...params);
  const n = row?.n;
  if (typeof n !== "number") throw new Error("count failed");
  return n;
}

function pushBody(store: ReturnType<typeof documentStore>, id: string, body: string, key: string): void {
  const doc = new Y.Doc({ gc: true });
  const synced = store.sync({ documents: [{ id, stateVector: encodeBase64Url(Y.encodeStateVector(doc)) }] });
  const entry = synced.documents[0];
  if (entry === undefined) throw new Error("sync returned nothing");
  Y.applyUpdate(doc, decodeBase64Url(entry.update));
  const before = Y.encodeStateVector(doc);
  applyTextDiff(doc.getText("body"), body);
  const update = Y.encodeStateAsUpdate(doc, before);
  store.push({ id, update: encodeBase64Url(update), key }, local);
}

function bodyOf(store: ReturnType<typeof documentStore>, id: string): string {
  const doc = new Y.Doc({ gc: true });
  const synced = store.sync({ documents: [{ id, stateVector: encodeBase64Url(Y.encodeStateVector(doc)) }] });
  const entry = synced.documents[0];
  if (entry === undefined) throw new Error("sync returned nothing");
  Y.applyUpdate(doc, decodeBase64Url(entry.update));
  return doc.getText("body").toJSON();
}

describe("document tree", () => {
  it("refuses a move into its own subtree and a missing document", () => {
    const { db, store } = openWorld();
    store.create(page("a", "k-a"), local);
    store.create(page("b", "k-b", { parent: "a", position: "a0" }), local);
    store.create(page("c", "k-c", { parent: "b", position: "a0" }), local);
    expect(refusal(() => store.move({ id: "a", parent: "c", position: "a0", key: "cycle" }, local))).toBe(
      "conflict a document cannot move into its own subtree",
    );
    expect(refusal(() => store.move({ id: "b", parent: "b", position: "a0", key: "self" }, local))).toBe(
      "conflict a document cannot move into its own subtree",
    );
    expect(refusal(() => store.move({ id: "missing", parent: null, position: "a0", key: "gone" }, local))).toBe(
      "not_found no document missing",
    );
    expect(refusal(() => store.move({ id: "c", parent: "missing", position: "a0", key: "parent" }, local))).toBe(
      "not_found no document missing",
    );
    const moved = store.move({ id: "c", parent: null, position: "b0", key: "up" }, local);
    expect(moved.parent).toBeNull();
    expect(moved.position).toBe("b0");
    store.move({ id: "c", parent: "a", position: "z", key: "up" }, local);
    expect(readDocumentRow(db, "c")).toMatchObject({ parent: null, position: "b0" });
  });

  it("refuses a row leaving its collection and allows a reorder or a page moving in", () => {
    const { db, store } = openWorld();
    store.create(page("col", "k-col", { kind: "collection" }), local);
    store.create(page("other", "k-other", { kind: "collection", position: "a00" }), local);
    store.create(page("row", "k-row", { parent: "col" }), local);
    store.create(page("page", "k-page", { position: "a000" }), local);
    const leave = "conflict a row cannot leave its collection";
    expect(refusal(() => store.move({ id: "row", parent: null, position: "a0", key: "root" }, local))).toBe(leave);
    expect(refusal(() => store.move({ id: "row", parent: "page", position: "a0", key: "page" }, local))).toBe(leave);
    expect(refusal(() => store.move({ id: "row", parent: "other", position: "a0", key: "other" }, local))).toBe(leave);
    const reordered = store.move({ id: "row", parent: "col", position: "a9", key: "reorder" }, local);
    expect(reordered).toMatchObject({ id: "row", parent: "col", position: "a9" });
    const into = store.move({ id: "page", parent: "col", position: "b0", key: "into" }, local);
    expect(into).toMatchObject({ parent: "col", position: "b0" });
    const before = rows(db, "SELECT count(*) AS n FROM events WHERE type = 'document'");
    store.move({ id: "page", parent: "col", position: "b0", key: "noop" }, local);
    expect(rows(db, "SELECT count(*) AS n FROM events WHERE type = 'document'")).toBe(before);
  });

  it("trashes and restores the subtree without moving the clock", () => {
    const { db, clock, store } = openWorld();
    const start = clock.at;
    store.create(page("parent", "k-p"), local);
    store.create(page("child", "k-c", { parent: "parent" }), local);
    store.create(page("grand", "k-g", { parent: "child" }), local);
    store.create(page("other", "k-o", { position: "a00" }), local);
    const trashed = store.trash({ id: "parent", key: "t1" }, local);
    expect(trashed.trashedAt).toBe(start.toISOString());
    expect(readDocumentRow(db, "child")?.trashedAt).toBe(start.toISOString());
    expect(readDocumentRow(db, "grand")?.trashedAt).toBe(start.toISOString());
    expect(readDocumentRow(db, "other")?.trashedAt).toBeNull();
    clock.at = new Date(start.getTime() + 10 * DAY_MS);
    const again = store.trash({ id: "parent", key: "t2" }, local);
    expect(again.trashedAt).toBe(start.toISOString());
    expect(readDocumentRow(db, "grand")?.trashedAt).toBe(start.toISOString());
    store.restore({ id: "parent", key: "r1" }, local);
    expect(readDocumentRow(db, "parent")?.trashedAt).toBeNull();
    expect(readDocumentRow(db, "child")?.trashedAt).toBeNull();
    expect(readDocumentRow(db, "grand")?.trashedAt).toBeNull();
    expect(readDocumentRow(db, "other")?.trashedAt).toBeNull();
    expect(refusal(() => store.trash({ id: "missing", key: "t3" }, local))).toBe("not_found no document missing");
    expect(refusal(() => store.restore({ id: "missing", key: "r2" }, local))).toBe("not_found no document missing");
  });

  it("purges a document after 30 days and keeps one trashed for 29", () => {
    const { db, clock, store } = openWorld();
    const start = clock.at;
    store.create(page("keep", "k-keep", { body: "stay" }), local);
    store.create(page("old", "k-old", { parent: "keep", body: "gone" }), local);
    store.create(page("child", "k-child", { parent: "old", body: "live" }), local);
    store.create(page("root-old", "k-root", { position: "a00", body: "root" }), local);
    store.create(page("root-child", "k-root-child", { parent: "root-old", body: "up" }), local);
    store.create(page("fresh", "k-fresh", { position: "a000", body: "soon" }), local);
    pushBody(store, "old", "gone!", "push-old");
    pushBody(store, "root-old", "root!", "push-root");
    db.prepare("INSERT INTO document_links (from_document, to_document, target_text, kind) VALUES (?, ?, 'see', 'link')").run(
      "keep",
      "old",
    );
    db.prepare("INSERT INTO document_links (from_document, to_document, target_text, kind) VALUES (?, ?, 'see', 'link')").run(
      "old",
      "child",
    );
    db.prepare("INSERT INTO document_links (from_document, to_document, target_text, kind) VALUES (?, ?, 'see', 'link')").run(
      "keep",
      "fresh",
    );
    db.prepare("INSERT INTO media (id, name, type, size, created_at) VALUES ('media-1', 'pic.png', 'image/png', 4, ?)").run(
      start.toISOString(),
    );
    db.prepare("INSERT INTO document_media (document, media_id) VALUES ('old', 'media-1')").run();
    store.trash({ id: "old", key: "t-old" }, local);
    store.trash({ id: "root-old", key: "t-root" }, local);
    store.restore({ id: "child", key: "r-child" }, local);
    store.restore({ id: "root-child", key: "r-root-child" }, local);
    clock.at = new Date(start.getTime() + DAY_MS);
    store.trash({ id: "fresh", key: "t-fresh" }, local);
    clock.at = new Date(start.getTime() + 30 * DAY_MS);
    storeDocumentRevision(db, {
      documentId: "keep",
      body: "old body",
      props: "{}",
      author: "local",
      at: start.toISOString(),
      writeSeq: 100,
    });
    storeDocumentRevision(db, {
      documentId: "keep",
      body: "new body",
      props: "{}",
      author: "documents connector",
      at: clock.at.toISOString(),
      writeSeq: 102,
    });
    storeDocumentRevision(db, {
      documentId: "old",
      body: "still new",
      props: "{}",
      author: "local",
      at: clock.at.toISOString(),
      writeSeq: 101,
    });
    const indexed = readDocumentRow(db, "old");
    if (indexed === null || indexed.body.length < 3) throw new Error("the doomed document has no body to index");
    db.prepare("INSERT INTO documents_fts (rowid, title, body, props) SELECT rowid, title, body, props FROM documents WHERE id = 'old'").run();
    expect(rows(db, "SELECT count(*) AS n FROM documents_fts WHERE documents_fts MATCH ?", indexed.body)).toBe(1);
    const removed = retainDocuments(db, clock.at);
    expect(new Set(removed)).toEqual(new Set(["old", "root-old"]));
    expect(readDocumentRow(db, "old")).toBeNull();
    expect(readDocumentRow(db, "root-old")).toBeNull();
    expect(readDocumentRow(db, "child")).toMatchObject({ parent: "keep", trashedAt: null });
    expect(readDocumentRow(db, "root-child")).toMatchObject({ parent: null, trashedAt: null });
    expect(readDocumentRow(db, "fresh")?.trashedAt).toBe(new Date(start.getTime() + DAY_MS).toISOString());
    expect(readDocumentRow(db, "keep")?.trashedAt).toBeNull();
    expect(countDocumentUpdates(db, "old")).toBe(0);
    expect(countDocumentUpdates(db, "root-old")).toBe(0);
    expect(rows(db, "SELECT count(*) AS n FROM document_links WHERE from_document = ? OR to_document = ?", "old", "old")).toBe(0);
    expect(rows(db, "SELECT count(*) AS n FROM document_links WHERE to_document = ?", "fresh")).toBe(1);
    expect(rows(db, "SELECT count(*) AS n FROM document_revisions WHERE document = ?", "old")).toBe(0);
    expect(rows(db, "SELECT count(*) AS n FROM document_media WHERE document = ?", "old")).toBe(0);
    expect(rows(db, "SELECT count(*) AS n FROM media WHERE id = ?", "media-1")).toBe(1);
    expect(rows(db, "SELECT count(*) AS n FROM documents_fts WHERE documents_fts MATCH ?", indexed.body)).toBe(0);
    expect(listDocumentRevisions(db, "keep").map((revision) => revision.id)).toEqual(["rev-102"]);
    const deleted = eventsAfter(db, 0).filter((event) => event.type === "document" && event.ref === "old").at(-1);
    if (deleted === undefined) throw new Error("no delete event");
    expect(renderEvent(db, deleted)).toMatchObject({ event: "document", data: { change: "delete", id: "old" } });
    const moved = eventsAfter(db, 0).filter((event) => event.type === "document" && event.ref === "child").at(-1);
    if (moved === undefined) throw new Error("no reparent event");
    expect(renderEvent(db, moved)).toMatchObject({
      event: "document",
      data: { change: "upsert", document: { id: "child", parent: "keep" } },
    });
    const gone = encodeBase64Url(Uint8Array.of(1));
    expect(refusal(() => store.push({ id: "old", update: gone, key: "after" }, local))).toBe("not_found no document old");
  });

  it("keeps an edit pushed to a trashed document in the trash", () => {
    const { db, store } = openWorld();
    store.create(page("document-1", "k1", { body: "hello" }), local);
    const trashed = store.trash({ id: "document-1", key: "t1" }, local);
    pushBody(store, "document-1", "hello!", "edit");
    const row = readDocumentRow(db, "document-1");
    expect(row?.trashedAt).toBe(trashed.trashedAt);
    expect(bodyOf(store, "document-1")).toBe("hello!");
  });
});
