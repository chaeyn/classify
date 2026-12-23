import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { stableJson, type Params } from "@chaeyn/classify-protocol";
import { migrate, openDatabase } from "../../db/database.js";
import { text, textOrNull } from "../../db/rows.js";
import { removeTempDirs, tempDatabaseFile } from "../../db/temp-database.test-util.js";
import { MethodError } from "../../protocol/errors.js";
import { Hub } from "../../protocol/hub.js";
import { listDocumentRows } from "../record.js";
import { closeDocumentStore } from "../store.js";
import { documentImport, orderDocuments, runDocumentImport } from "./core.js";
import { syntheticReader, type SyntheticBreak } from "./synthetic.js";

const databases: DatabaseSync[] = [];
const AT = "2026-01-02T03:04:05.000Z";

afterEach(() => {
  for (const db of databases.splice(0)) {
    closeDocumentStore(db);
    db.close();
  }
  removeTempDirs();
});

function world() {
  const file = tempDatabaseFile();
  const db = openDatabase(file);
  migrate(db);
  databases.push(db);
  const dataDir = dirname(file);
  const now = (): Date => new Date(AT);
  const hub = new Hub(db);
  const call = (params: Params<"document.import">): Promise<ReturnType<typeof documentImport>> =>
    Promise.resolve(documentImport(db, dataDir, now, hub, params));
  return { db, dataDir, call, now, hub };
}

function documentCount(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS n FROM documents").get();
  const count = row?.n;
  if (typeof count !== "number") throw new Error("document count failed");
  return count;
}

function finishedAt(db: DatabaseSync): string | null {
  const row = db.prepare("SELECT finished FROM import_runs ORDER BY started DESC LIMIT 1").get();
  if (row === undefined) throw new Error("import run is missing");
  return textOrNull(row, "finished");
}

function reportFile(db: DatabaseSync, dataDir: string): { readonly path: string; readonly markdown: string } {
  const row = db.prepare("SELECT report_path FROM import_runs WHERE finished IS NOT NULL LIMIT 1").get();
  if (row === undefined) throw new Error("import report is missing");
  const path = text(row, "report_path");
  return { path, markdown: readFileSync(join(dataDir, path, "report.md"), "utf8") };
}

function snapshot(db: DatabaseSync): string {
  const rows = listDocumentRows(db).filter((row) => row.trashedAt === null && row.title !== "Import report");
  const titles = new Map(rows.map((row) => [row.id, row.title]));
  const items = rows.map((row) => ({
    kind: row.kind,
    title: row.title,
    parent: row.parent === null ? null : (titles.get(row.parent) ?? row.parent),
    position: row.position,
    body: rewriteDocumentLinks(row.body, titles),
    props: row.props,
    schema: row.schema,
    views: row.views,
    updatedBy: row.updatedBy,
  }));
  items.sort((left, right) => {
    const byTitle = left.title.localeCompare(right.title);
    if (byTitle !== 0) return byTitle;
    const byBody = left.body.localeCompare(right.body);
    if (byBody !== 0) return byBody;
    return left.position.localeCompare(right.position);
  });
  return stableJson(items);
}

function rewriteDocumentLinks(body: string, titles: ReadonlyMap<string, string>): string {
  return body.replace(/maru:\/\/document\/([A-Za-z0-9._:-]+)/g, (match, id: string) => {
    const title = titles.get(id);
    return title === undefined ? match : `maru://document/${title}`;
  });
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

function onlyFailure(pass: string | null, expected: string): void {
  const lines = (pass ?? "").split("\n");
  expect(lines[0]).toBe("FAIL");
  expect(lines.slice(1)).toEqual([expected]);
}

const breaks = [
  ["missing", "Missing is not empty"],
  ["counts", "Counts do not match for pages"],
  ["attachments", "Attachments has a failed download"],
  ["links", "Links has a target that was not imported"],
  ["text", "Text check is not empty"],
  ["confirm", "The owner has not confirmed the report"],
] as const satisfies readonly (readonly [SyntheticBreak, string])[];

describe("document import", () => {
  it("imports the synthetic source and reports zero changes on the next run", async () => {
    const { db, dataDir, call } = world();
    const first = await runDocumentImport(syntheticReader({ label: "Example" }), call);
    expect(first.pass).toBe("PASS");
    expect(first.created).toBe(8);
    expect(first.updated).toBe(0);
    expect(first.merged).toBe(1);
    expect(first.report).toContain("`page-plan-copy` merged into `page-plan`");
    expect(first.report).toContain("page-plan-alt");
    const saved = reportFile(db, dataDir);
    expect(saved.path.startsWith("import/documents-notion-Example-")).toBe(true);
    expect(saved.path.includes(dataDir)).toBe(false);
    expect(saved.markdown.includes(dataDir)).toBe(false);
    expect(saved.markdown).toContain("`page-plan-copy` merged into `page-plan`");
    const second = await runDocumentImport(syntheticReader({ label: "Example" }), call);
    expect(second.pass).toBe("PASS");
    expect(second.created).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.report).toContain("Created: 0");
    expect(second.report).toContain("Updated: 0");
    expect(second.report).toContain("`page-plan-copy` merged into `page-plan`");
    expect(second.report).toContain("page-plan-alt");
  });

  it("resumes a run killed after half its batches", async () => {
    const killed = world();
    await expect(
      runDocumentImport(syntheticReader({ label: "Example" }), killed.call, {
        batchSize: 2,
        afterBatch(index) {
          if (index >= 1) throw new Error("killed");
        },
      }),
    ).rejects.toThrow("killed");
    expect(finishedAt(killed.db)).toBeNull();
    const before = documentCount(killed.db);
    await runDocumentImport(syntheticReader({ label: "Example" }), killed.call, { batchSize: 2 });
    expect(documentCount(killed.db)).toBeGreaterThan(before);
    expect(finishedAt(killed.db)).not.toBeNull();
    const fresh = world();
    const done = await runDocumentImport(syntheticReader({ label: "Example" }), fresh.call);
    expect(done.pass).toBe("PASS");
    expect(snapshot(killed.db)).toBe(snapshot(fresh.db));
  });

  it("names an Obsidian root Vault", async () => {
    const { db, call } = world();
    const result = await runDocumentImport(syntheticReader({ label: "Example", kind: "obsidian" }), call);
    expect(result.pass).toBe("PASS");
    expect(listDocumentRows(db).some((row) => row.title === "Vault: Example")).toBe(true);
  });

  it.each(breaks)("fails only %s", async (broken, line) => {
    const { call } = world();
    const result = await runDocumentImport(syntheticReader({ label: "Example", break: broken }), call);
    onlyFailure(result.pass, line);
  });

  it("fails only the re-run check when the source changed", async () => {
    const { call } = world();
    const reader = syntheticReader({ label: "Example", break: "rerun" });
    const first = await runDocumentImport(reader, call);
    expect(first.pass).toBe("PASS");
    expect(first.updated).toBe(0);
    const second = await runDocumentImport(reader, call);
    expect(second.created).toBe(0);
    expect(second.updated).toBeGreaterThan(0);
    onlyFailure(second.pass, "A second run created or updated documents");
  });

  it("rejects a parent cycle, a reserved source id, and an unknown parent", () => {
    expect(() =>
      orderDocuments([
        { sourceId: "a", parentSourceId: "b" },
        { sourceId: "b", parentSourceId: "a" },
      ]),
    ).toThrow(MethodError);
    const { db, dataDir, now, hub } = world();
    documentImport(db, dataDir, now, hub, { key: "k-open", kind: "notion", label: "Example", phase: "open" });
    const reserved = refusal(() => {
      documentImport(db, dataDir, now, hub, {
        key: "k-reserved",
        kind: "notion",
        label: "Example",
        phase: "batch",
        documents: [page("maru:hidden", null)],
      });
    });
    expect(reserved).toBe("invalid_params a source id must not start with maru:");
    const missing = refusal(() => {
      documentImport(db, dataDir, now, hub, {
        key: "k-missing-parent",
        kind: "notion",
        label: "Example",
        phase: "batch",
        documents: [page("child", "missing-parent")],
      });
    });
    expect(missing).toBe("invalid_params import parent was not imported: missing-parent");
  });
});

function page(sourceId: string, parentSourceId: string | null) {
  return {
    sourceId,
    kind: "page" as const,
    parentSourceId,
    position: "a0",
    title: "Hidden",
    body: "",
    created: AT,
    updated: AT,
    sourcePlain: "",
  };
}
