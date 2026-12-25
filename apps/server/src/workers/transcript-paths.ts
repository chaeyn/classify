import type { DatabaseSync } from "node:sqlite";
import { textOrNull } from "../db/rows.js";

const paths = new WeakMap<DatabaseSync, Map<string, string | null>>();

export function rememberTranscriptPath(db: DatabaseSync, workerId: string, path: string | null): void {
  let known = paths.get(db);
  if (known === undefined) {
    known = new Map<string, string | null>();
    paths.set(db, known);
  }
  if (known.has(workerId)) {
    if (known.get(workerId) === path) return;
  } else if (storedPath(db, workerId) === path) {
    known.set(workerId, path);
    return;
  }
  known.set(workerId, path);
  db.prepare("UPDATE workers SET transcript_path = ? WHERE id = ?").run(path, workerId);
}

export function transcriptPath(db: DatabaseSync, workerId: string): string | null {
  const known = paths.get(db);
  if (known !== undefined && known.has(workerId)) return known.get(workerId) ?? null;
  return storedPath(db, workerId);
}

function storedPath(db: DatabaseSync, workerId: string): string | null {
  const row = db.prepare("SELECT transcript_path FROM workers WHERE id = ?").get(workerId);
  return row === undefined ? null : textOrNull(row, "transcript_path");
}
