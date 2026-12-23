import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { migrate, openDatabase, withTransaction } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { MethodError } from "../protocol/errors.js";
import { Hub } from "../protocol/hub.js";
import { decodeBase64Url, encodeBase64Url } from "./bytes.js";
import { compactDocument } from "./compact.js";
import { countDocumentUpdates } from "./record.js";
import {
  DOCUMENT_WRITE_AUTHOR,
  bodyAfterWrite,
  listDocumentRevisions,
  storeDocumentRevision,
  textAfterRevert,
  trimDocumentRevisions,
} from "./revisions.js";
import { applyTextDiff } from "@chaeyn/classify-protocol";
import { closeDocumentStore, forgetDocuments, documentStore } from "./store.js";

const local = { kind: "local" as const };
const device = { kind: "device" as const, id: "dev-1" };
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
  const clock = { at: new Date("2026-04-01T00:00:00.000Z") };
  const store = documentStore(db, () => clock.at, new Hub(db));
  return { db, clock, store };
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

function pushText(
  store: ReturnType<typeof documentStore>,
  id: string,
  body: string,
  key: string,
  author?: string,
  caller: typeof local | typeof device = local,
): number {
  const doc = new Y.Doc({ gc: true });
  pull(store, id, doc);
  const before = Y.encodeStateVector(doc);
  applyTextDiff(doc.getText("body"), body);
  const update = Y.encodeStateAsUpdate(doc, before);
  if (update.byteLength === 0) throw new Error("edit produced an empty update");
  const pushed = store.push(
    { id, update: encodeBase64Url(update), key, ...(author === undefined ? {} : { author }) },
    caller,
  );
  return pushed.seq;
}

describe("textAfterRevert", () => {
  it("puts the old span back and keeps typing outside it", () => {
    expect(textAfterRevert("hello world", "hi world", "hi world!")).toBe("hello world!");
    expect(textAfterRevert("hello world", "hi world", "Hey hi world")).toBe("Hey hello world");
    expect(textAfterRevert("hello world", "hi world", "hi world!!")).toBe("hello world!!");
    expect(textAfterRevert("hello world", "helloworld", "helloworld!")).toBe("hello world!");
    expect(textAfterRevert("hello", "goodbye", "goodbye!")).toBe("hello!");
    expect(textAfterRevert("hello world", "hi world", "hello world!")).toBe("hello world!");
    expect(textAfterRevert("hello world", "hi world", "hey world!")).toBe("hello world!");
    expect(textAfterRevert("hello world", null, "hi world!")).toBe("hello world");
    expect(textAfterRevert("same", "same", "same!")).toBe("same!");
    expect(textAfterRevert("hello world", "hi world", "hi world")).toBe("hello world");
  });
});

describe("document revisions", () => {
  it("stores a revision only when an author changes the body or the props", () => {
    const { store } = openWorld();
    expect(DOCUMENT_WRITE_AUTHOR).toBe("local");
    store.create({ id: "document-1", kind: "page", parent: null, position: "a0", key: "create", body: "hello world" }, local);
    pushText(store, "document-1", "hello world!", "type", undefined, device);
    expect(store.revisions({ id: "document-1" }).revisions).toEqual([]);
    const seq = pushText(store, "document-1", "hi world!", "write", DOCUMENT_WRITE_AUTHOR);
    const listed = store.revisions({ id: "document-1" }).revisions;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: `rev-${String(seq)}`,
      author: "local",
      body: "hello world!",
      props: {},
    });
    const formatted = new Y.Doc({ gc: true });
    pull(store, "document-1", formatted);
    const formatBefore = Y.encodeStateVector(formatted);
    formatted.getText("body").format(0, 1, { bold: true });
    store.push(
      {
        id: "document-1",
        update: encodeBase64Url(Y.encodeStateAsUpdate(formatted, formatBefore)),
        key: "format",
        author: "local",
      },
      local,
    );
    expect(store.revisions({ id: "document-1" }).revisions).toHaveLength(1);
    const titled = new Y.Doc({ gc: true });
    pull(store, "document-1", titled);
    const titleBefore = Y.encodeStateVector(titled);
    titled.getText("title").insert(0, "Plan");
    store.push(
      {
        id: "document-1",
        update: encodeBase64Url(Y.encodeStateAsUpdate(titled, titleBefore)),
        key: "title",
        author: "local",
      },
      local,
    );
    expect(store.revisions({ id: "document-1" }).revisions).toHaveLength(1);
    const props = new Y.Doc({ gc: true });
    pull(store, "document-1", props);
    const propsBefore = Y.encodeStateVector(props);
    props.getMap("props").set("status", "open");
    store.push(
      {
        id: "document-1",
        update: encodeBase64Url(Y.encodeStateAsUpdate(props, propsBefore)),
        key: "props",
        author: "documents connector",
      },
      local,
    );
    const newest = store.revisions({ id: "document-1" }).revisions;
    expect(newest).toHaveLength(2);
    expect(newest[0]).toMatchObject({ author: "documents connector", body: "hi world!", props: {} });
    expect(newest[1]?.id).toBe(`rev-${String(seq)}`);
  });

  it("reverts the write and keeps typing that came after it", () => {
    const { db, store } = openWorld();
    store.create({ id: "document-1", kind: "page", parent: null, position: "a0", key: "create", body: "hello world" }, local);
    const seq = pushText(store, "document-1", "hi world", "write", "local");
    pushText(store, "document-1", "hi world!", "type", undefined, device);
    expect(bodyOf(store, "document-1")).toBe("hi world!");
    const reverted = store.revert({ id: "document-1", revision: `rev-${String(seq)}`, key: "undo" }, local);
    expect(bodyOf(store, "document-1")).toBe("hello world!");
    expect(store.revert({ id: "document-1", revision: `rev-${String(seq)}`, key: "undo" }, local)).toEqual(reverted);
    expect(bodyOf(store, "document-1")).toBe("hello world!");
    expect(refusal(() => store.revert({ id: "document-1", revision: "rev-9", key: "missing" }, local))).toBe(
      "not_found no revision rev-9",
    );
    expect(refusal(() => store.revisions({ id: "missing" }))).toBe("not_found no document missing");
    expect(listDocumentRevisions(db, "document-1")).toHaveLength(1);
  });

  it("reverts after compaction because the write update stays", () => {
    const { db, store } = openWorld();
    store.create({ id: "document-1", kind: "page", parent: null, position: "a0", key: "create", body: "hello world" }, local);
    pushText(store, "document-1", "Xhello world", "prefix", undefined, device);
    const seq = pushText(store, "document-1", "Xhi world", "write", "local");
    pushText(store, "document-1", "Xhi world!", "suffix", undefined, device);
    withTransaction(db, () => {
      compactDocument(db, "document-1");
    });
    expect(countDocumentUpdates(db, "document-1")).toBe(2);
    forgetDocuments(db, ["document-1"]);
    expect(bodyAfterWrite(db, "document-1", `rev-${String(seq)}`)).toBe("Xhi world");
    expect(bodyOf(store, "document-1")).toBe("Xhi world!");
    store.revert({ id: "document-1", revision: `rev-${String(seq)}`, key: "undo" }, local);
    expect(bodyOf(store, "document-1")).toBe("Xhello world!");
  });

  it("trims revisions older than 30 days and keeps a newer one", () => {
    const { db, clock } = openWorld();
    const now = clock.at;
    db.prepare(
      `INSERT INTO documents (
        id, kind, parent, position, title, body, props, ystate, update_seq, created, updated, updated_by
      ) VALUES ('document-1', 'page', NULL, 'a0', '', '', '{}', x'', 0, ?, ?, 'local')`,
    ).run(now.toISOString(), now.toISOString());
    storeDocumentRevision(db, {
      documentId: "document-1",
      body: "old",
      props: "{}",
      author: "local",
      at: new Date(now.getTime() - 30 * DAY_MS).toISOString(),
      writeSeq: 1,
    });
    storeDocumentRevision(db, {
      documentId: "document-1",
      body: "kept",
      props: "{}",
      author: "import:notion",
      at: new Date(now.getTime() - 29 * DAY_MS).toISOString(),
      writeSeq: 2,
    });
    expect(() =>
      storeDocumentRevision(db, {
        documentId: "document-1",
        body: "",
        props: "{}",
        author: "",
        at: now.toISOString(),
        writeSeq: 3,
      }),
    ).toThrow(/author is empty/);
    expect(trimDocumentRevisions(db, now)).toBe(1);
    expect(listDocumentRevisions(db, "document-1").map((revision) => revision.author)).toEqual(["import:notion"]);
  });
});
