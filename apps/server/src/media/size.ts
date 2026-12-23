import type { DatabaseSync } from "node:sqlite";
import type { Result } from "@chaeyn/classify-protocol";
import { int } from "../db/rows.js";

export function mediaSize(db: DatabaseSync): Result<"media.size"> {
  const row = db.prepare("SELECT COUNT(*) AS files, COALESCE(SUM(size), 0) AS bytes FROM media").get();
  if (row === undefined) return { files: 0, bytes: 0 };
  return { files: int(row, "files"), bytes: int(row, "bytes") };
}
