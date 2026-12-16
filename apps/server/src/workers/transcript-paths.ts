import type { DatabaseSync } from "node:sqlite";

const paths = new WeakMap<DatabaseSync, Map<string, string>>();

export function rememberTranscriptPath(db: DatabaseSync, workerId: string, path: string | null): void {
  let known = paths.get(db);
  if (known === undefined) {
    known = new Map<string, string>();
    paths.set(db, known);
  }
  if (path === null) known.delete(workerId);
  else known.set(workerId, path);
}

export function transcriptPath(db: DatabaseSync, workerId: string): string | null {
  return paths.get(db)?.get(workerId) ?? null;
}
