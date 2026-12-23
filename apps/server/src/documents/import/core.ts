import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Params, Result } from "@chaeyn/classify-protocol";
import { withTransaction } from "../../db/database.js";
import { text } from "../../db/rows.js";
import { MethodError } from "../../protocol/errors.js";
import type { Hub } from "../../protocol/hub.js";
import { forgetDocuments } from "../store.js";
import { deriveTitle } from "../derive-title.js";
import { listDocumentRows, readDocumentRow, type DocumentRow } from "../record.js";
import { contentKey } from "./duplicates.js";
import { canonicalBody, resolveSourceLinks, unresolvedSourceLinks } from "./links.js";
import { resolveImportedItem, rewriteImportedRelations } from "./relations.js";
import { textMatches } from "./plaintext.js";
import { buildReport, countImported, reportFolderName, writeReportFiles } from "./report.js";
import {
  bindSource,
  importAuthor,
  isReservedSource,
  lookupBinding,
  lookupSource,
  primarySourceId,
  REPORT_TITLE,
  reportSourceId,
  rootSourceId,
  rootTitle,
  sourceDocumentMap,
} from "./sources.js";
import { emptyTallies, parseTallies, type PossibleDocument, type Tallies } from "./tallies.js";
import type { ConvertedDocument, ImportCounts, ImportKind, ImportRole, DocumentImportReader } from "./types.js";
import { listOf, documentShape, propsJson, recordOf, writeImportedDocument, type DocumentDraft } from "./write.js";

const DOCUMENT_IMPORT_BATCH = 50;

type ImportCall = (params: Params<"document.import">) => Promise<Result<"document.import">>;

interface RunDocumentImportOptions {
  readonly batchSize?: number;
  readonly afterBatch?: (index: number) => void;
}

interface OpenRun {
  readonly id: string;
  readonly started: string;
  readonly phase: string;
  readonly tallies: Tallies;
}

interface DocumentIn {
  readonly sourceId: string;
  readonly kind: "page" | "collection";
  readonly parentSourceId: string | null;
  readonly position: string;
  readonly title: string;
  readonly body: string;
  readonly created: string;
  readonly updated: string;
  readonly sourcePlain: string;
  readonly props: Record<string, unknown>;
  readonly schema: Record<string, unknown> | null;
  readonly views: readonly unknown[] | null;
  readonly attachments: readonly { readonly name: string }[];
}

const remembered = new WeakMap<DatabaseSync, Map<string, Result<"document.import">>>();

export function documentImport(
  db: DatabaseSync,
  dataDir: string,
  now: () => Date,
  hub: Hub,
  params: Params<"document.import">,
): Result<"document.import"> {
  const hit = remembered.get(db)?.get(params.key);
  if (hit !== undefined) return hit;
  const result =
    params.phase === "open"
      ? openRun(db, now, hub, params)
      : params.phase === "batch"
        ? batchRun(db, now, hub, params)
        : finishRun(db, dataDir, now, hub, params);
  let cache = remembered.get(db);
  if (cache === undefined) {
    cache = new Map();
    remembered.set(db, cache);
  }
  cache.set(params.key, result);
  return result;
}

export async function runDocumentImport(
  reader: DocumentImportReader,
  call: ImportCall,
  options: RunDocumentImportOptions = {},
): Promise<Result<"document.import">> {
  const batchSize = options.batchSize ?? DOCUMENT_IMPORT_BATCH;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > DOCUMENT_IMPORT_BATCH) {
    throw new MethodError("invalid_params", "an import batch has 1 to 50 documents");
  }
  const documents = orderDocuments(reader.documents());
  await call({ key: randomUUID(), kind: reader.kind, label: reader.label, phase: "open" });
  const chunks = chunk(documents, batchSize);
  for (let index = 0; index < chunks.length; index += 1) {
    const group = chunks[index];
    if (group === undefined) continue;
    await call({
      key: randomUUID(),
      kind: reader.kind,
      label: reader.label,
      phase: "batch",
      documents: group.map(protocolDocument),
    });
    options.afterBatch?.(index);
  }
  return call({
    key: randomUUID(),
    kind: reader.kind,
    label: reader.label,
    phase: "finish",
    source: reader.sourceCounts(),
    skipped: reader.skipped(),
    missing: reader.missing(),
    attachmentFailures: reader.attachmentFailures(),
    externalFiles: reader.externalFiles(),
    brokenTargets: [...reader.brokenTargets()],
    ownerConfirmed: reader.ownerConfirmed,
  });
}

export function orderDocuments<T extends { readonly sourceId: string; readonly parentSourceId: string | null }>(
  documents: readonly T[],
): T[] {
  const byId = new Map(documents.map((document) => [document.sourceId, document]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const ordered: T[] = [];
  const visit = (document: T): void => {
    if (visited.has(document.sourceId)) return;
    if (visiting.has(document.sourceId)) throw new MethodError("invalid_params", "import documents contain a parent cycle");
    visiting.add(document.sourceId);
    if (document.parentSourceId !== null) {
      const parent = byId.get(document.parentSourceId);
      if (parent !== undefined) visit(parent);
    }
    visiting.delete(document.sourceId);
    visited.add(document.sourceId);
    ordered.push(document);
  };
  for (const document of documents) visit(document);
  return ordered;
}

function openRun(
  db: DatabaseSync,
  now: () => Date,
  hub: Hub,
  params: Params<"document.import">,
): Result<"document.import"> {
  const existing = loadOpen(db, params.kind, params.label);
  if (existing !== null) {
    return view(existing, true, lookupSource(db, params.kind, rootSourceId(params.label)));
  }
  const id = randomUUID();
  const at = now().toISOString();
  const tallies = emptyTallies();
  const touched: string[] = [];
  let rootId: string | null = null;
  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO import_runs (id, source_kind, label, started, finished, phase, counts, report_path)
       VALUES (?, ?, ?, ?, NULL, 'batches', ?, NULL)`,
    ).run(id, params.kind, params.label, at, JSON.stringify(tallies));
    const root = ensureRoot(db, params.kind, params.label, at);
    rootId = root.id;
    if (root.fresh) touched.push(root.id);
  });
  forgetDocuments(db, touched);
  hub.flush();
  return view({ id, started: at, phase: "batches", tallies }, false, rootId);
}

function batchRun(
  db: DatabaseSync,
  now: () => Date,
  hub: Hub,
  params: Params<"document.import">,
): Result<"document.import"> {
  const open = requireOpen(db, params.kind, params.label);
  const at = now().toISOString();
  const touched: string[] = [];
  withTransaction(db, () => {
    for (const document of (params.documents ?? []).map(incoming)) {
      const id = applyItem(db, params.kind, params.label, open.tallies, document, at);
      if (id !== null) touched.push(id);
    }
    saveTallies(db, open.id, open.tallies);
  });
  forgetDocuments(db, touched);
  hub.flush();
  return view(open, false, lookupSource(db, params.kind, rootSourceId(params.label)));
}

function finishRun(
  db: DatabaseSync,
  dataDir: string,
  now: () => Date,
  hub: Hub,
  params: Params<"document.import">,
): Result<"document.import"> {
  const open = requireOpen(db, params.kind, params.label);
  const at = now().toISOString();
  const broken = new Set(params.brokenTargets ?? []);
  const touched: string[] = [];
  withTransaction(db, () => {
    db.prepare("UPDATE import_runs SET phase = 'links' WHERE id = ?").run(open.id);
    touched.push(...resolveRunLinks(db, params.kind, open.tallies, broken, at));
    touched.push(...rewriteImportedRelations(db, params.kind, at));
    saveTallies(db, open.id, open.tallies);
  });
  forgetDocuments(db, touched);
  hub.flush();
  const rootId = lookupSource(db, params.kind, rootSourceId(params.label));
  if (rootId === null) throw new MethodError("invalid_params", "import root is missing");
  const source = params.source ?? emptyCounts();
  const imported = countImported(db, params.kind, params.label, rootId, open.tallies);
  const previous = hasFinishedRun(db, params.kind, params.label, open.id);
  const rerunFailed = previous && (open.tallies.created !== 0 || open.tallies.updated !== 0);
  const built = buildReport({
    kind: params.kind,
    label: params.label,
    runId: open.id,
    started: open.started,
    finished: at,
    source,
    imported,
    skipped: params.skipped ?? [],
    missing: params.missing ?? [],
    attachmentFailures: params.attachmentFailures ?? [],
    externalFiles: params.externalFiles ?? [],
    brokenLinks: open.tallies.brokenLinks,
    missingLinks: open.tallies.missingLinks,
    textCheck: open.tallies.textCheck,
    merged: open.tallies.merged,
    possible: open.tallies.possible,
    created: open.tallies.created,
    updated: open.tallies.updated,
    attachmentsBySource: open.tallies.attachments,
    rerunFailed,
    ownerConfirmed: params.ownerConfirmed === true,
    titleOf: (documentId) => readDocumentRow(db, documentId)?.title ?? documentId,
  });
  const folder = reportFolderName(params.kind, params.label, open.started);
  const relative = `import/${folder}`;
  writeReportFiles(join(dataDir, "import", folder), built.markdown, built.document);
  let reportDocumentId = "";
  withTransaction(db, () => {
    db.prepare("UPDATE import_runs SET phase = 'report' WHERE id = ?").run(open.id);
    reportDocumentId = ensureReport(db, params.kind, params.label, rootId, built.markdown, at);
    db.prepare(
      "UPDATE import_runs SET finished = ?, phase = 'done', report_path = ?, counts = ? WHERE id = ?",
    ).run(at, relative, JSON.stringify(open.tallies), open.id);
  });
  forgetDocuments(db, [reportDocumentId]);
  hub.flush();
  return {
    runId: open.id,
    phase: "done",
    created: open.tallies.created,
    updated: open.tallies.updated,
    merged: open.tallies.merged.length,
    resumed: false,
    rootId,
    reportDocumentId,
    pass: built.pass,
    report: built.markdown,
  };
}

function applyItem(
  db: DatabaseSync,
  kind: ImportKind,
  label: string,
  tallies: Tallies,
  item: DocumentIn,
  at: string,
): string | null {
  if (item.sourceId.startsWith("maru:") || isReservedSource(item.sourceId)) {
    throw new MethodError("invalid_params", "a source id must not start with maru:");
  }
  const resolved = resolveImportedItem(db, kind, item);
  if (!tallies.sourceIds.includes(resolved.sourceId)) tallies.sourceIds.push(resolved.sourceId);
  tallies.attachments[resolved.sourceId] = resolved.attachments.length;
  const parent = parentOf(db, kind, label, resolved.parentSourceId);
  const role: ImportRole = item.kind === "collection" ? "collection" : parent.collection ? "row" : "page";
  const author = importAuthor(kind);
  const binding = lookupBinding(db, kind, item.sourceId);
  if (binding !== null) {
    if (binding.alias) {
      const kept = primarySourceId(db, kind, binding.documentId) ?? binding.documentId;
      rememberMerge(tallies, item, binding.documentId, kept, role);
      const row = readDocumentRow(db, binding.documentId);
      setText(tallies, item, row === null ? item.body : row.body);
      return null;
    }
    const row = readDocumentRow(db, binding.documentId);
    if (row === null) throw new MethodError("conflict", "import source points at a missing document");
    const draft = draftOf(resolved, binding.documentId, parent.id, author);
    const map = sourceDocumentMap(db, kind);
    let wrote: string | null = null;
    if (!sameImported(db, draft, row, map)) {
      const effect = writeImportedDocument(db, draft, { revise: true, at });
      if (effect === "updated") tallies.updated += 1;
      if (effect !== "unchanged") wrote = binding.documentId;
    }
    const stored = readDocumentRow(db, binding.documentId);
    setText(tallies, item, stored === null ? item.body : stored.body);
    recordPossible(db, kind, tallies, item, binding.documentId, map);
    return wrote;
  }
  const map = sourceDocumentMap(db, kind);
  const match = findMatch(db, kind, resolved, map);
  if (match !== null) {
    bindSource(db, kind, item.sourceId, match.id, false);
    rememberMerge(tallies, item, match.id, match.sourceId, role);
    setText(tallies, item, match.body);
    return null;
  }
  const id = randomUUID();
  const draft = draftOf(resolved, id, parent.id, author);
  const effect = writeImportedDocument(db, draft, { revise: false, at });
  bindSource(db, kind, item.sourceId, id, true);
  if (effect === "created") tallies.created += 1;
  recordPossible(db, kind, tallies, item, id, sourceDocumentMap(db, kind));
  const stored = readDocumentRow(db, id);
  setText(tallies, item, stored === null ? item.body : stored.body);
  return effect === "unchanged" ? null : id;
}

function sameImported(db: DatabaseSync, draft: DocumentDraft, row: DocumentRow, map: ReadonlyMap<string, string>): boolean {
  const shaped = documentShape(db, draft);
  return (
    shaped.title === row.title &&
    canonicalBody(draft.body, map) === canonicalBody(row.body, map) &&
    shaped.props === row.props &&
    shaped.schema === row.schema &&
    shaped.views === row.views &&
    draft.kind === row.kind &&
    draft.parent === row.parent &&
    draft.position === row.position &&
    draft.created === row.created &&
    draft.updated === row.updated
  );
}

function resolveRunLinks(
  db: DatabaseSync,
  kind: ImportKind,
  tallies: Tallies,
  broken: ReadonlySet<string>,
  at: string,
): string[] {
  const map = sourceDocumentMap(db, kind);
  const author = importAuthor(kind);
  const seen = new Set<string>();
  const touched: string[] = [];
  tallies.brokenLinks = [];
  tallies.missingLinks = [];
  for (const sourceId of tallies.sourceIds) {
    const documentId = map.get(sourceId);
    if (documentId === undefined || seen.has(documentId)) continue;
    seen.add(documentId);
    const row = readDocumentRow(db, documentId);
    if (row === null || isReservedDocument(db, kind, documentId)) continue;
    const resolved = resolveSourceLinks(row.body, map);
    const body = resolved === row.body ? row.body : resolved;
    if (resolved !== row.body) {
      writeImportedDocument(db, draftFromStored(row, resolved, author), { revise: false, at });
      touched.push(documentId);
    }
    for (const link of unresolvedSourceLinks(body)) {
      const failure = { fromSourceId: sourceId, documentId, target: link.target, label: link.label };
      if (broken.has(link.target)) tallies.brokenLinks.push(failure);
      else tallies.missingLinks.push(failure);
    }
  }
  return touched;
}

function ensureRoot(
  db: DatabaseSync,
  kind: ImportKind,
  label: string,
  at: string,
): { readonly id: string; readonly fresh: boolean } {
  const sourceId = rootSourceId(label);
  const existing = lookupSource(db, kind, sourceId);
  if (existing !== null) return { id: existing, fresh: false };
  const id = randomUUID();
  writeImportedDocument(
    db,
    {
      id,
      kind: "page",
      parent: null,
      position: nextPosition(db, null),
      title: rootTitle(kind, label),
      body: "",
      props: {},
      schema: null,
      views: null,
      created: at,
      updated: at,
      author: importAuthor(kind),
    },
    { revise: false, at },
  );
  bindSource(db, kind, sourceId, id, true);
  return { id, fresh: true };
}

function ensureReport(
  db: DatabaseSync,
  kind: ImportKind,
  label: string,
  rootId: string,
  body: string,
  at: string,
): string {
  const sourceId = reportSourceId(label);
  const author = importAuthor(kind);
  const existing = lookupSource(db, kind, sourceId);
  if (existing === null) {
    const id = randomUUID();
    writeImportedDocument(
      db,
      {
        id,
        kind: "page",
        parent: rootId,
        position: nextPosition(db, rootId),
        title: REPORT_TITLE,
        body,
        props: {},
        schema: null,
        views: null,
        created: at,
        updated: at,
        author,
      },
      { revise: false, at },
    );
    bindSource(db, kind, sourceId, id, true);
    return id;
  }
  const row = readDocumentRow(db, existing);
  if (row === null) throw new MethodError("conflict", "import report is missing");
  writeImportedDocument(
    db,
    {
      id: existing,
      kind: "page",
      parent: rootId,
      position: row.position,
      title: REPORT_TITLE,
      body,
      props: {},
      schema: null,
      views: null,
      created: row.created,
      updated: at,
      author,
    },
    { revise: true, at },
  );
  return existing;
}

function parentOf(
  db: DatabaseSync,
  kind: ImportKind,
  label: string,
  parentSourceId: string | null,
): { readonly id: string; readonly collection: boolean } {
  if (parentSourceId === null) {
    const root = lookupSource(db, kind, rootSourceId(label));
    if (root === null) throw new MethodError("invalid_params", "import root is missing");
    return { id: root, collection: false };
  }
  const id = lookupSource(db, kind, parentSourceId);
  if (id === null) throw new MethodError("invalid_params", `import parent was not imported: ${parentSourceId}`);
  const row = readDocumentRow(db, id);
  if (row === null) throw new MethodError("invalid_params", `import parent was not imported: ${parentSourceId}`);
  return { id, collection: row.kind === "collection" };
}

function findMatch(
  db: DatabaseSync,
  kind: ImportKind,
  item: DocumentIn,
  map: ReadonlyMap<string, string>,
): { readonly id: string; readonly sourceId: string; readonly body: string } | null {
  const key = contentKey(deriveTitle(item.title), canonicalBody(item.body, map), propsJson(item.props));
  for (const row of listDocumentRows(db)) {
    if (row.trashedAt !== null || isReservedDocument(db, kind, row.id)) continue;
    if (contentKey(row.title, canonicalBody(row.body, map), row.props) !== key) continue;
    return { id: row.id, sourceId: primarySourceId(db, kind, row.id) ?? row.id, body: row.body };
  }
  return null;
}

function recordPossible(
  db: DatabaseSync,
  kind: ImportKind,
  tallies: Tallies,
  item: DocumentIn,
  documentId: string,
  map: ReadonlyMap<string, string>,
): void {
  const title = deriveTitle(item.title);
  const key = contentKey(title, canonicalBody(item.body, map), propsJson(item.props));
  const peers: PossibleDocument[] = [];
  for (const row of listDocumentRows(db)) {
    if (row.id === documentId || row.trashedAt !== null || row.title !== title) continue;
    if (isReservedDocument(db, kind, row.id)) continue;
    if (contentKey(row.title, canonicalBody(row.body, map), row.props) === key) continue;
    const sourceId = primarySourceId(db, kind, row.id);
    if (sourceId === null || isReservedSource(sourceId)) continue;
    peers.push({ sourceId, documentId: row.id });
  }
  if (peers.length === 0) return;
  let group = tallies.possible.find((itemGroup) => itemGroup.title === title);
  if (group === undefined) {
    group = { title, documents: [] };
    tallies.possible.push(group);
  }
  const documents = [{ sourceId: item.sourceId, documentId }, ...peers];
  for (const document of documents) {
    if (!group.documents.some((existing) => existing.documentId === document.documentId)) group.documents.push(document);
  }
}

function rememberMerge(tallies: Tallies, item: DocumentIn, documentId: string, keptSourceId: string, role: ImportRole): void {
  if (tallies.merged.some((itemMerge) => itemMerge.sourceId === item.sourceId)) return;
  tallies.merged.push({ title: deriveTitle(item.title), keptSourceId, sourceId: item.sourceId, documentId, role });
}

function setText(tallies: Tallies, item: DocumentIn, markdown: string): void {
  tallies.textCheck = tallies.textCheck.filter((failure) => failure.sourceId !== item.sourceId);
  if (!textMatches(item.sourcePlain, markdown)) {
    tallies.textCheck.push({ sourceId: item.sourceId, title: deriveTitle(item.title) });
  }
}

function draftOf(item: DocumentIn, id: string, parent: string, author: string): DocumentDraft {
  return {
    id,
    kind: item.kind,
    parent,
    position: item.position,
    title: item.title,
    body: item.body,
    props: item.props,
    schema: item.schema,
    views: item.views,
    created: item.created,
    updated: item.updated,
    author,
  };
}

function draftFromStored(row: DocumentRow, body: string, author: string): DocumentDraft {
  return {
    id: row.id,
    kind: row.kind,
    parent: row.parent,
    position: row.position,
    title: row.title,
    body,
    props: recordOf(parseJson(row.props)),
    schema: row.kind === "collection" ? recordOf(parseJson(row.schema)) : null,
    views: row.kind === "collection" ? listOf(parseJson(row.views)) : null,
    created: row.created,
    updated: row.updated,
    author,
  };
}

function isReservedDocument(db: DatabaseSync, kind: ImportKind, documentId: string): boolean {
  const sourceId = primarySourceId(db, kind, documentId);
  return sourceId !== null && isReservedSource(sourceId);
}

function loadOpen(db: DatabaseSync, kind: ImportKind, label: string): OpenRun | null {
  const row = db
    .prepare(
      `SELECT id, started, phase, counts FROM import_runs
       WHERE source_kind = ? AND label = ? AND finished IS NULL
       ORDER BY started DESC, id DESC LIMIT 1`,
    )
    .get(kind, label);
  if (row === undefined) return null;
  return {
    id: text(row, "id"),
    started: text(row, "started"),
    phase: text(row, "phase"),
    tallies: parseTallies(text(row, "counts")),
  };
}

function requireOpen(db: DatabaseSync, kind: ImportKind, label: string): OpenRun {
  const open = loadOpen(db, kind, label);
  if (open === null) throw new MethodError("invalid_params", "no open import run");
  return open;
}

function hasFinishedRun(db: DatabaseSync, kind: ImportKind, label: string, exceptId: string): boolean {
  const row = db
    .prepare(
      `SELECT id FROM import_runs
       WHERE source_kind = ? AND label = ? AND finished IS NOT NULL AND id != ?
       LIMIT 1`,
    )
    .get(kind, label, exceptId);
  return row !== undefined;
}

function saveTallies(db: DatabaseSync, id: string, tallies: Tallies): void {
  db.prepare("UPDATE import_runs SET counts = ? WHERE id = ?").run(JSON.stringify(tallies), id);
}

function view(open: OpenRun, resumed: boolean, rootId: string | null): Result<"document.import"> {
  return {
    runId: open.id,
    phase: open.phase,
    created: open.tallies.created,
    updated: open.tallies.updated,
    merged: open.tallies.merged.length,
    resumed,
    rootId,
    reportDocumentId: null,
    pass: null,
    report: null,
  };
}

function nextPosition(db: DatabaseSync, parent: string | null): string {
  const rows =
    parent === null
      ? db.prepare("SELECT position FROM documents WHERE parent IS NULL ORDER BY position").all()
      : db.prepare("SELECT position FROM documents WHERE parent = ? ORDER BY position").all(parent);
  const last = rows.at(-1);
  if (last === undefined) return "a0";
  return `${text(last, "position")}0`;
}

function incoming(document: NonNullable<Params<"document.import">["documents"]>[number]): DocumentIn {
  return {
    sourceId: document.sourceId,
    kind: document.kind,
    parentSourceId: document.parentSourceId,
    position: document.position,
    title: document.title,
    body: document.body,
    created: document.created,
    updated: document.updated,
    sourcePlain: document.sourcePlain,
    props: recordOf(document.props),
    schema: document.kind === "collection" ? recordOf(document.schema) : null,
    views: document.kind === "collection" ? listOf(document.views) : null,
    attachments: document.attachments ?? [],
  };
}

function protocolDocument(document: ConvertedDocument): NonNullable<Params<"document.import">["documents"]>[number] {
  return {
    sourceId: document.sourceId,
    kind: document.kind,
    parentSourceId: document.parentSourceId,
    position: document.position,
    title: document.title,
    body: document.body,
    created: document.created,
    updated: document.updated,
    sourcePlain: document.sourcePlain,
    ...(document.props === undefined ? {} : { props: document.props }),
    ...(document.schema === undefined ? {} : { schema: document.schema }),
    ...(document.views === undefined ? {} : { views: document.views }),
    ...(document.attachments === undefined ? {} : { attachments: [...document.attachments] }),
  };
}

function emptyCounts(): ImportCounts {
  return {
    pages: 0,
    collections: 0,
    rows: 0,
    properties: [],
    propertyValues: [],
    relationEdges: [],
    attachments: 0,
    internalLinks: 0,
  };
}

function parseJson(value: string | null): unknown {
  if (value === null) return null;
  return JSON.parse(value) as unknown;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}
