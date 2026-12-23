import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { MoveFolder } from "@chaeyn/classify-protocol";
import { readVaultSetting } from "../vault/host.js";

interface DataWalk {
  readonly bytes: number;
  readonly links: readonly string[];
}

export async function walkData(dataDir: string): Promise<DataWalk> {
  let bytes = 0;
  const links: string[] = [];
  const visit = async (path: string): Promise<void> => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile()) bytes += (await lstat(full)).size;
      else if (entry.isSymbolicLink()) links.push(full);
    }
  };
  await visit(dataDir);
  return { bytes, links };
}

interface OutsideInput {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly links: readonly string[];
  readonly primary: string | null;
  readonly to: string;
}

export async function outsideFolders(input: OutsideInput): Promise<MoveFolder[]> {
  const data = await realpath(input.dataDir);
  const candidates: [MoveFolder["kind"], string][] = [
    ...optional(readVaultSetting(input.db)).map((path) => ["vault", path] as [MoveFolder["kind"], string]),
    ...workFolders(input.db, input.primary).map((path) => ["work", path] as [MoveFolder["kind"], string]),
    ...input.links.map((path) => ["link", path] as [MoveFolder["kind"], string]),
  ];
  const found = new Map<string, MoveFolder["kind"]>();
  for (const [kind, path] of candidates) {
    const real = await realpath(path).catch(() => null);
    if (real === null || within(real, data) || found.has(real)) continue;
    found.set(real, kind);
  }
  const paths = [...found.keys()];
  return paths
    .filter((path) => !paths.some((other) => other !== path && within(path, other)))
    .sort()
    .slice(0, 100)
    .map((path) => ({ path, kind: found.get(path) ?? "link", fix: copyStep(path, input.to) }));
}

function workFolders(db: DatabaseSync, primary: string | null): string[] {
  const workers = db
    .prepare("SELECT DISTINCT folder FROM workers WHERE folder IS NOT NULL AND (device_id IS NULL OR device_id = ?)")
    .all(primary ?? "")
    .map((row) => row.folder);
  const connectors = db
    .prepare("SELECT DISTINCT cwd FROM connectors WHERE cwd IS NOT NULL")
    .all()
    .map((row) => row.cwd);
  return [...workers, ...connectors].filter((path): path is string => typeof path === "string" && isAbsolute(path));
}

function optional(path: string | null): string[] {
  return path === null ? [] : [path];
}

function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

export function copyStep(path: string, host: string): string {
  const parent = quote(dirname(path));
  const remote = `mkdir -p ${parent} && tar -C ${parent} -xf -`;
  const wrapped = /["$`\\!]/.test(remote) ? quote(remote) : `"${remote}"`;
  return `tar -C ${parent} -cf - ${quote(basename(path))} | ssh ${quote(host)} ${wrapped}`;
}

function quote(value: string): string {
  return /^[A-Za-z0-9_./@:+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}
