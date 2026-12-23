import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  base64url,
  id,
  integer,
  move,
  nullable,
  object,
  parse,
  parseJson,
  type Infer,
} from "@chaeyn/classify-protocol";
import type { ArchiveMember } from "../backup/archive.js";
import { backupData } from "../backup/backup.js";
import { int } from "../db/rows.js";
import { DaemonError, errorCode } from "../daemon/errors.js";
import { FILE_MODE, ensureScratchDir } from "../daemon/paths.js";
import { listSkills } from "../skills/skills.js";

const MANIFEST_PATH = "move/manifest.json";
const SEALED_PATH = "move/secrets.sealed";

const count = integer({ min: 0 });

export const dataCounts = object({
  bots: count,
  conversations: count,
  routines: count,
  skills: count,
});
type DataCounts = Infer<typeof dataCounts>;

const manifest = object({
  version: integer({ min: 1, max: 1 }),
  move,
  counts: dataCounts,
  source: object({ device: id, publicKey: base64url }),
  sealKey: nullable(base64url),
});

export type Manifest = Infer<typeof manifest>;

export function countData(db: DatabaseSync, dataDir: string): DataCounts {
  const rows = (table: string): number =>
    int(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() ?? {}, "n");
  return {
    bots: rows("bots"),
    conversations: rows("conversations"),
    routines: rows("routines"),
    skills: listSkills(dataDir).length,
  };
}

export async function writeBundle(input: {
  readonly dataDir: string;
  readonly file: string;
  readonly manifest: Manifest;
  readonly sealed: Buffer | null;
}): Promise<void> {
  const scratch = await mkdtemp(join(await ensureScratchDir(input.dataDir), "move-"));
  try {
    const manifestFile = join(scratch, "manifest.json");
    await writeFile(manifestFile, JSON.stringify(input.manifest), {
      mode: FILE_MODE,
    });
    const extra: ArchiveMember[] = [
      { kind: "directory", path: "move", mode: 0o700 },
      {
        kind: "file",
        path: MANIFEST_PATH,
        mode: FILE_MODE,
        source: manifestFile,
      },
    ];
    if (input.sealed !== null) {
      const sealedFile = join(scratch, "secrets.sealed");
      await writeFile(sealedFile, input.sealed, { mode: FILE_MODE });
      extra.push({
        kind: "file",
        path: SEALED_PATH,
        mode: FILE_MODE,
        source: sealedFile,
      });
    }
    await backupData({ dataDir: input.dataDir, file: input.file, extra });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function takeMoveMembers(
  stage: string,
): Promise<{ readonly manifest: Manifest; readonly sealed: Buffer | null }> {
  let text: string;
  try {
    text = await readFile(join(stage, MANIFEST_PATH), "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT")
      throw new DaemonError("refused", "the bundle has no move manifest");
    throw error;
  }
  const json = parseJson(text);
  const parsed = json.ok ? parse(manifest, json.value) : null;
  if (parsed === null || !parsed.ok)
    throw new DaemonError("refused", "the move manifest is not valid");
  let sealed: Buffer | null = null;
  try {
    sealed = await readFile(join(stage, SEALED_PATH));
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  await rm(join(stage, "move"), { recursive: true, force: true });
  return { manifest: parsed.value, sealed };
}
