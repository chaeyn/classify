import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const directories: string[] = [];

export function tempDatabaseFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "classify-db-"));
  directories.push(dir);
  return path.join(dir, "maru.db");
}

export function removeTempDirs(): void {
  for (const dir of directories.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}
