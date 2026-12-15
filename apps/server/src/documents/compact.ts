import type { DatabaseSync } from "node:sqlite";
import { yjs } from "../lazy/yjs.js";
import { withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";
import { loadDocumentDoc } from "./docs.js";
import { readDocumentRow, readDocumentUpdates } from "./record.js";
import { keptUpdateSeq } from "./revisions.js";

export function compactDocument(db: DatabaseSync, id: string): void {
  const row = readDocumentRow(db, id);
  if (row === null) return;
  const updates = readDocumentUpdates(db, id);
  const last = updates.at(-1);
  if (last === undefined) return;
  const keep = keptUpdateSeq(db, id);
  const anchor = keep !== null && updates.some((update) => update.seq === keep) ? keep : null;
  const prior = anchor === null ? updates : updates.filter((update) => update.seq < anchor);
  const doc = loadDocumentDoc(row.ystate, prior.map((update) => update.bytes));
  const ystate = yjs().encodeStateAsUpdate(doc);
  db.prepare("UPDATE documents SET ystate = ?, update_seq = ? WHERE id = ?").run(ystate, last.seq, id);
  const limit = anchor === null ? last.seq + 1 : anchor;
  db.prepare("DELETE FROM document_updates WHERE document = ? AND seq < ?").run(id, limit);
}

export function compactPending(db: DatabaseSync): void {
  const rows = db.prepare("SELECT DISTINCT document FROM document_updates").all();
  for (const row of rows) {
    const id = text(row, "document");
    withTransaction(db, () => {
      compactDocument(db, id);
    });
  }
}
