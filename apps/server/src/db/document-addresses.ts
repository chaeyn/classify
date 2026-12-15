import type { DatabaseSync } from "node:sqlite";
import type * as Y from "yjs";
import { yjs } from "../lazy/yjs.js";

const FROM = "maru://note/";
const TO = "maru://document/";

export function rewriteDocumentAddresses(db: DatabaseSync): void {
  const rows = db.prepare("SELECT id, ystate FROM documents").all();
  if (rows.length === 0) return;
  const update = db.prepare("UPDATE documents SET ystate = ? WHERE id = ?");
  for (const row of rows) {
    const id = row.id;
    const ystate = row.ystate;
    if (typeof id !== "string" || !(ystate instanceof Uint8Array)) continue;
    const next = rewriteYState(ystate);
    if (next !== null) update.run(next, id);
  }
}

export function rewriteYState(bytes: Uint8Array): Uint8Array | null {
  const Y = yjs();
  const doc = new Y.Doc();
  Y.applyUpdate(doc, bytes);
  const changed = rewriteDoc(doc);
  const next = changed ? Y.encodeStateAsUpdate(doc) : null;
  doc.destroy();
  return next;
}

const TEXT_ROOTS = ["title", "body"] as const;
const MAP_ROOTS = ["props", "schema"] as const;
const ARRAY_ROOTS = ["views"] as const;

function rewriteDoc(doc: Y.Doc): boolean {
  let changed = false;
  for (const key of TEXT_ROOTS) {
    if (!doc.share.has(key)) continue;
    if (rewriteText(doc.getText(key))) changed = true;
  }
  for (const key of MAP_ROOTS) {
    if (!doc.share.has(key)) continue;
    if (rewriteMap(doc.getMap(key))) changed = true;
  }
  for (const key of ARRAY_ROOTS) {
    if (!doc.share.has(key)) continue;
    if (rewriteArray(doc.getArray(key))) changed = true;
  }
  return changed;
}

function rewriteValue(value: unknown): boolean {
  const Y = yjs();
  if (value instanceof Y.Text) return rewriteText(value);
  if (value instanceof Y.Map) return rewriteMap(value);
  if (value instanceof Y.Array) return rewriteArray(value);
  return false;
}

function rewriteText(text: Y.Text): boolean {
  const current = text.toJSON();
  if (typeof current !== "string") return false;
  const indexes: number[] = [];
  let at = current.indexOf(FROM);
  while (at !== -1) {
    indexes.push(at);
    at = current.indexOf(FROM, at + FROM.length);
  }
  for (let index = indexes.length - 1; index >= 0; index -= 1) {
    const start = indexes[index];
    if (start === undefined) continue;
    text.delete(start, FROM.length);
    text.insert(start, TO);
  }
  return indexes.length > 0;
}

function rewriteMap(map: Y.Map<unknown>): boolean {
  let changed = false;
  for (const [key, value] of map.entries()) {
    if (typeof value === "string") {
      const next = value.replaceAll(FROM, TO);
      if (next !== value) {
        map.set(key, next);
        changed = true;
      }
    } else if (rewriteValue(value)) {
      changed = true;
    }
  }
  return changed;
}

function rewriteArray(array: Y.Array<unknown>): boolean {
  let changed = false;
  for (let index = 0; index < array.length; index += 1) {
    const value = array.get(index);
    if (typeof value === "string") {
      const next = value.replaceAll(FROM, TO);
      if (next !== value) {
        array.delete(index, 1);
        array.insert(index, [next]);
        changed = true;
      }
    } else if (rewriteValue(value)) {
      changed = true;
    }
  }
  return changed;
}
