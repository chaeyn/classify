import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Params } from "@chaeyn/classify-protocol";
import { migrate, openDatabase } from "../../../db/database.js";
import { text, textOrNull } from "../../../db/rows.js";
import { removeTempDirs, tempDatabaseFile } from "../../../db/temp-database.test-util.js";
import { Hub } from "../../../protocol/hub.js";
import { closeDocumentStore } from "../../store.js";
import { documentImport, runDocumentImport } from "../core.js";
import type { NotionClient, NotionPage } from "./client.js";
import { storedZip } from "./inventory.test-util.js";
import { loadNotionReader } from "./reader.js";

const CREATED = "2026-01-02T03:04:05.000Z";
const UPDATED = "2026-01-03T03:04:05.000Z";
const IMPORTED_AT = "2026-04-05T06:07:08.000Z";
const BOOK = "00000000-0000-4000-8000-000000000001";
const AUTHOR_DB = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const CATALOGUE = "11111111-1111-4111-8111-111111111111";
const GUIDE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HIDDEN = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TASKS = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OPEN = "dddddddd-dddd-4ddd-8ddd-dddddddddd01";
const DONE = "dddddddd-dddd-4ddd-8ddd-dddddddddd02";
const ONE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01";
const TWO = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeee02";

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) {
    closeDocumentStore(db);
    db.close();
  }
  removeTempDirs();
});

describe("Notion databases", () => {
  it("keeps every edge of a 30-item relation and stays quiet on the next run", async () => {
    const authorIds = Array.from({ length: 30 }, (_item, index) => {
      const tail = (index + 1).toString(16).padStart(12, "0");
      return `22222222-2222-4222-8222-${tail}`;
    });
    const { db, dataDir, call } = world();
    const client = relationClient(authorIds);
    const first = await runDocumentImport(await loadNotionReader({ label: "Example", dataDir, client, now: CREATED }), call);
    expect(first.pass).toBe("PASS");
    expect(relationCount(db)).toBe(30);

    const stored = listed(db);
    const catalogue = stored.find((row) => row.title === "Catalogue");
    const author = stored.find((row) => row.title === "Author 01");
    if (catalogue === undefined || author === undefined) throw new Error("imported rows are missing");
    const authors = objectOf(catalogue.props).authors;
    const documentIds = new Set(stored.map((row) => row.id));
    expect(Array.isArray(authors)).toBe(true);
    if (!Array.isArray(authors)) return;
    expect(authors).toHaveLength(30);
    for (const id of authors) {
      expect(typeof id).toBe("string");
      if (typeof id !== "string") continue;
      expect(documentIds.has(id)).toBe(true);
      expect(authorIds).not.toContain(id);
    }
    expect(objectOf(author.props).books).toEqual([catalogue.id]);

    const second = await runDocumentImport(await loadNotionReader({ label: "Example", dataDir, client, now: CREATED }), call);
    expect(second.created).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.pass).toBe("PASS");
  });

  it("reports an export page the API omitted, then passes in a fresh world", async () => {
    const zip = storedZip([`Guide ${plain(GUIDE)}.md`, `Hidden ${plain(HIDDEN)}.md`]);
    const hidden = await importPages([{ id: GUIDE, title: "Guide" }], zip);
    expect(hidden.pass).toContain("Missing is not empty");
    expect(hidden.pass).not.toContain("Counts do not match");

    const seen = await importPages(
      [
        { id: GUIDE, title: "Guide" },
        { id: HIDDEN, title: "Hidden" },
      ],
      zip,
    );
    expect(seen.pass).toBe("PASS");
  });

  it("imports one page for a database that has two data sources", async () => {
    const { db, dataDir, call } = world();
    const client = multiClient();
    const result = await runDocumentImport(await loadNotionReader({ label: "Example", dataDir, client, now: CREATED }), call);
    expect(result.pass).toBe("PASS");
    const stored = listed(db);
    const tasks = stored.find((row) => row.title === "Tasks");
    const open = stored.find((row) => row.title === "Open");
    const done = stored.find((row) => row.title === "Done");
    const one = stored.find((row) => row.title === "One");
    if (tasks === undefined || open === undefined || done === undefined || one === undefined) {
      throw new Error("data sources were not imported");
    }
    expect(tasks.kind).toBe("page");
    expect(open.kind).toBe("collection");
    expect(open.parent).toBe(tasks.id);
    expect(done.parent).toBe(tasks.id);
    expect(open.position).toBe("a0");
    expect(done.position).toBe("a1");
    expect(one.parent).toBe(open.id);
  });
});

function world() {
  const file = tempDatabaseFile();
  const db = openDatabase(file);
  migrate(db);
  databases.push(db);
  const dataDir = dirname(file);
  const now = (): Date => new Date(IMPORTED_AT);
  const hub = new Hub(db);
  const call = (params: Params<"document.import">): Promise<ReturnType<typeof documentImport>> =>
    Promise.resolve(documentImport(db, dataDir, now, hub, params));
  return { db, dataDir, call };
}

async function importPages(
  pages: readonly { readonly id: string; readonly title: string }[],
  inventory: Uint8Array,
): Promise<{ readonly pass: string | null }> {
  const { dataDir, call } = world();
  const client = emptyClient({
    searchPages: () => Promise.resolve(pages.map((item) => notionPage(item.id, item.title, { type: "workspace" }))),
  });
  const reader = await loadNotionReader({ label: "Example", dataDir, client, now: CREATED, inventory });
  return runDocumentImport(reader, call);
}

function relationClient(authorIds: readonly string[]): NotionClient {
  const book = databaseRecord(BOOK, "Books", {
    Name: { id: "title", type: "title", title: {} },
    Authors: dual("authors", AUTHOR_DB, "books", "Books"),
  });
  const authors = databaseRecord(AUTHOR_DB, "Authors", {
    Name: { id: "title", type: "title", title: {} },
    Books: dual("books", BOOK, "authors", "Authors"),
  });
  const catalogue = notionPage(CATALOGUE, "Catalogue", { type: "database", id: BOOK }, {
    Name: titleValue("Catalogue"),
    Authors: {
      id: "authors",
      type: "relation",
      has_more: true,
      relation: authorIds.slice(0, 25).map((id) => ({ id })),
    },
  });
  const rows = authorIds.map((id, index) => {
    const title = `Author ${String(index + 1).padStart(2, "0")}`;
    return notionPage(id, title, { type: "database", id: AUTHOR_DB }, {
      Name: titleValue(title),
      Books: {
        id: "books",
        type: "relation",
        has_more: false,
        relation: [{ id: "99999999-9999-4999-8999-999999999999" }],
      },
    });
  });
  return emptyClient({
    searchDatabases: () => Promise.resolve([{ object: "database", id: BOOK }, { object: "database", id: AUTHOR_DB }]),
    readObject: (path) => {
      if (path.endsWith(BOOK)) return Promise.resolve(book);
      if (path.endsWith(AUTHOR_DB)) return Promise.resolve(authors);
      return Promise.reject(new Error(`unexpected read ${path}`));
    },
    queryRows: (path) => {
      if (path.includes(BOOK)) return Promise.resolve([catalogue]);
      if (path.includes(AUTHOR_DB)) return Promise.resolve(rows);
      return Promise.reject(new Error(`unexpected query ${path}`));
    },
    pageProperty: (pageId, propertyId) => {
      if (pageId !== CATALOGUE || propertyId !== "authors") return Promise.resolve([]);
      return Promise.resolve(
        authorIds.map((id, index) => ({ type: "relation", relation: { id }, id: `item-${String(index)}` })),
      );
    },
  });
}

function multiClient(): NotionClient {
  const database = {
    ...databaseRecord(TASKS, "Tasks", {}),
    data_sources: [
      { id: OPEN, name: "Open" },
      { id: DONE, name: "Done" },
    ],
  };
  const open = dataSource(OPEN, "Open", "a * b");
  const done = dataSource(DONE, "Done", "");
  return emptyClient({
    searchDatabases: () => Promise.resolve([{ object: "database", id: TASKS }]),
    readObject: (path) => {
      if (path.endsWith(`/databases/${TASKS}`)) return Promise.resolve(database);
      if (path.endsWith(OPEN)) return Promise.resolve(open);
      if (path.endsWith(DONE)) return Promise.resolve(done);
      return Promise.reject(new Error(`unexpected read ${path}`));
    },
    queryRows: (path) => {
      if (path.includes(OPEN)) return Promise.resolve([notionPage(ONE, "One", { type: "database", id: OPEN })]);
      if (path.includes(DONE)) return Promise.resolve([notionPage(TWO, "Two", { type: "database", id: DONE })]);
      return Promise.reject(new Error(`unexpected query ${path}`));
    },
  });
}

function emptyClient(partial: Partial<NotionClient>): NotionClient {
  return {
    searchPages: () => Promise.resolve([]),
    searchDatabases: () => Promise.resolve([]),
    readObject: () => Promise.reject(new Error("unexpected read")),
    queryRows: () => Promise.resolve([]),
    pageProperty: () => Promise.resolve([]),
    children: () => Promise.resolve([]),
    block: () => Promise.reject(new Error("unexpected block")),
    ...partial,
  };
}

function databaseRecord(id: string, title: string, properties: Record<string, unknown>): Record<string, unknown> {
  return {
    object: "database",
    id,
    created_time: CREATED,
    last_edited_time: UPDATED,
    archived: false,
    title: [{ plain_text: title }],
    description: [],
    parent: { type: "workspace", workspace: true },
    properties,
  };
}

function dataSource(id: string, title: string, description: string): Record<string, unknown> {
  return {
    object: "data_source",
    id,
    title: [{ plain_text: title }],
    description: description.length === 0 ? [] : [{ plain_text: description }],
    properties: { Name: { id: "title", type: "title", title: {} } },
  };
}

function dual(id: string, databaseId: string, pairedId: string, pairedName: string): Record<string, unknown> {
  return {
    id,
    type: "relation",
    relation: {
      database_id: databaseId,
      type: "dual_property",
      dual_property: { synced_property_id: pairedId, synced_property_name: pairedName },
    },
  };
}

function titleValue(title: string): Record<string, unknown> {
  return { id: "title", type: "title", title: [{ plain_text: title }] };
}

function notionPage(
  id: string,
  title: string,
  parent: NotionPage["parent"],
  properties: Record<string, unknown> = {},
): NotionPage {
  return { id, title, created: CREATED, updated: UPDATED, archived: false, parent, properties };
}

interface Stored {
  readonly id: string;
  readonly title: string;
  readonly props: string;
  readonly kind: string;
  readonly parent: string | null;
  readonly position: string;
}

function listed(db: DatabaseSync): Stored[] {
  return db
    .prepare("SELECT id, title, props, kind, parent, position FROM documents")
    .all()
    .map((row) => ({
      id: text(row, "id"),
      title: text(row, "title"),
      props: text(row, "props"),
      kind: text(row, "kind"),
      parent: textOrNull(row, "parent"),
      position: text(row, "position"),
    }));
}

function relationCount(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS n FROM document_links WHERE kind = 'relation'").get();
  const count = row?.n;
  if (typeof count !== "number") throw new Error("link count failed");
  return count;
}

function objectOf(raw: string): Record<string, unknown> {
  const value = JSON.parse(raw) as unknown;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("props are not an object");
  return value as Record<string, unknown>;
}

function plain(id: string): string {
  return id.replaceAll("-", "");
}
