import { randomBytes } from "node:crypto";
import { lstat, mkdir, mkdtemp, open, readdir, readFile, readlink, realpath, rename, rm, stat, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { fetchStatus } from "../cli/client.js";
import { DEFAULT_BUSY_TIMEOUT_MS } from "../db/database.js";
import { SCHEMA_VERSION } from "../db/schema.js";
import { purgeQuick } from "../quick/store.js";
import { DaemonError, errorCode } from "../daemon/errors.js";
import {
  DATABASE_FILENAME,
  LOG_DIRNAME,
  SCRATCH_DIRNAME,
  SERVER_KEY_FILENAME,
  SERVER_NOISE_KEY_FILENAME,
  SOCKET_FILENAME,
  dataPaths,
  ensureScratchDir,
  permissionBits,
} from "../daemon/paths.js";
import { contained } from "../permissions/paths.js";
import { SECRETS_FILENAME } from "../secrets/names.js";
import { extractArchive, writeArchive, type ArchiveMember } from "./archive.js";

const EXCLUDED = [
  SECRETS_FILENAME,
  SOCKET_FILENAME,
  SERVER_KEY_FILENAME,
  SERVER_NOISE_KEY_FILENAME,
  LOG_DIRNAME,
  `${DATABASE_FILENAME}-wal`,
  `${DATABASE_FILENAME}-shm`,
  DATABASE_FILENAME,
] as const;

interface BackupInput {
  readonly dataDir: string;
  readonly file: string;
  readonly extra?: readonly ArchiveMember[];
}

export async function backupData(input: BackupInput): Promise<number> {
  const root = resolve(input.dataDir);
  const destination = resolve(input.file);
  if (!(await exists(root))) throw new Error("the data directory does not exist");
  if (contained(destination, [root])) throw new Error("the backup file is inside the data directory");
  const database = join(root, DATABASE_FILENAME);
  if (!(await exists(database))) throw new Error("the database is missing");
  const scratch = await mkdtemp(join(await ensureScratchDir(input.dataDir), "backup-"));
  const partial = join(dirname(destination), `.${basename(destination)}.${randomBytes(8).toString("hex")}.partial`);
  try {
    const snapshot = join(scratch, DATABASE_FILENAME);
    snapshotDatabase(database, snapshot);
    const documentSeq = documentSeqIn(snapshot);
    const mode = permissionBits((await lstat(database)).mode);
    const members = await collect(root);
    members.push({ kind: "file", path: DATABASE_FILENAME, mode, source: snapshot }, ...(input.extra ?? []));
    await writeArchive(partial, members);
    await rename(partial, destination);
    return documentSeq;
  } finally {
    await rm(partial, { force: true });
    await rm(scratch, { recursive: true, force: true });
  }
}

interface RestoreInput {
  readonly dataDir: string;
  readonly file: string;
  readonly beforePublish?: (stage: string) => Promise<void>;
}

export async function restoreData(input: RestoreInput): Promise<void> {
  const root = resolve(input.dataDir);
  const archive = resolve(input.file);
  await assertStopped(root);
  const lockPath = join(dirname(root), `${basename(root)}.restore.lock`);
  let locked = false;
  let stage: string | undefined;
  let committed = false;
  try {
    await acquireLock(lockPath);
    locked = true;
    await removeStaleStages(root);
    stage = await mkdtemp(join(dirname(root), `${basename(root)}.stage-`));
    await extractArchive(archive, stage, restoreSkipped);
    await settleMemory(stage);
    assertSnapshot(join(stage, DATABASE_FILENAME));
    await input.beforePublish?.(stage);
    await assertStopped(root);
    const published = await publishStage(root, stage);
    committed = true;
    if (published.aside !== undefined) await removeAside(published.aside);
    for (const old of published.stale) await removeAside(old);
  } finally {
    if (stage !== undefined && !committed) await rm(stage, { recursive: true, force: true });
    if (locked) await releaseLock(lockPath);
  }
}

function excluded(name: string): boolean {
  for (const item of EXCLUDED) {
    if (item === name) return true;
  }
  return false;
}

const BOT_MEMORY = /^bots\/([^/]+)\/memory$/u;
const MEMORY_COPIES = "bot-memory";
const RUN_SCRATCH = /^runs\/tmp-[^/]*(?:\/|$)/u;
const RUN_TMP = /^runs\/[^/]+\/tmp(?:\/|$)/u;
const STAGING = ".staging";

function leftOut(relativePath: string): boolean {
  if (relativePath === SCRATCH_DIRNAME || relativePath.startsWith(`${SCRATCH_DIRNAME}/`)) return true;
  if (RUN_SCRATCH.test(relativePath) || RUN_TMP.test(relativePath)) return true;
  return relativePath.split("/").some((part) => part === STAGING || excluded(part));
}

function restoreSkipped(relativePath: string): boolean {
  if (relativePath === DATABASE_FILENAME) return false;
  return leftOut(relativePath);
}

interface Memory {
  readonly bot: string;
  readonly folder: string;
}

async function collect(root: string): Promise<ArchiveMember[]> {
  const members: ArchiveMember[] = [];
  const memories: Memory[] = [];
  await walk(root, "", members, memories);
  if (memories.length === 0) return members;
  members.push({ kind: "directory", path: MEMORY_COPIES, mode: 0o700 });
  for (const memory of memories) {
    const path = `${MEMORY_COPIES}/${memory.bot}`;
    members.push({ kind: "directory", path, mode: permissionBits((await stat(memory.folder)).mode) });
    await walk(memory.folder, path, members, []);
  }
  return members;
}

async function walk(dir: string, relativePath: string, members: ArchiveMember[], memories: Memory[]): Promise<void> {
  const names = await readdir(dir);
  names.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  for (const name of names) {
    const path = relativePath.length === 0 ? name : `${relativePath}/${name}`;
    if (leftOut(path)) continue;
    const full = join(dir, name);
    const info = await lstat(full);
    if (info.isSymbolicLink()) {
      members.push({ kind: "symlink", path, target: await readlink(full) });
      const bot = BOT_MEMORY.exec(path)?.[1];
      const folder = bot === undefined ? null : await realpath(full).catch(() => null);
      if (bot !== undefined && folder !== null && (await stat(folder)).isDirectory()) memories.push({ bot, folder });
      continue;
    }
    const mode = permissionBits(info.mode);
    if (info.isDirectory()) {
      members.push({ kind: "directory", path, mode });
      await walk(full, path, members, memories);
      continue;
    }
    if (!info.isFile()) continue;
    members.push({ kind: "file", path, mode, source: full });
  }
}

async function settleMemory(stage: string): Promise<void> {
  const copies = join(stage, MEMORY_COPIES);
  let bots: string[];
  try {
    bots = await readdir(copies);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  for (const bot of bots) {
    const link = join(stage, "bots", bot, "memory");
    const info = await lstat(link).catch(() => null);
    if (info?.isSymbolicLink() !== true) continue;
    const target = await stat(link).catch(() => null);
    if (target?.isDirectory() === true) continue;
    await unlink(link);
    await mkdir(dirname(link), { recursive: true });
    await rename(join(copies, bot), link);
  }
  await rm(copies, { recursive: true, force: true });
}

function documentSeqIn(database: string): number {
  const db = new DatabaseSync(database, { readOnly: true, timeout: DEFAULT_BUSY_TIMEOUT_MS });
  try {
    const row = db.prepare("SELECT MAX(seq) AS seq FROM document_updates").get();
    const seq = row?.seq;
    return typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0 ? seq : 0;
  } finally {
    db.close();
  }
}

function snapshotDatabase(source: string, destination: string): void {
  const db = new DatabaseSync(source, { timeout: DEFAULT_BUSY_TIMEOUT_MS });
  try {
    db.exec(`PRAGMA busy_timeout = ${String(DEFAULT_BUSY_TIMEOUT_MS)}`);
    db.exec(`VACUUM INTO ${sqlLiteral(destination)}`);
  } finally {
    db.close();
  }
  dropQuickFrom(destination);
}

function dropQuickFrom(snapshot: string): void {
  const copy = new DatabaseSync(snapshot, { timeout: DEFAULT_BUSY_TIMEOUT_MS });
  try {
    purgeQuick(copy);
    copy.exec("VACUUM");
  } finally {
    copy.close();
  }
}

function sqlLiteral(value: string): string {
  if (value.includes("\u0000")) throw new Error("the snapshot path is invalid");
  return `'${value.replaceAll("'", "''")}'`;
}

function assertSnapshot(database: string): void {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(database, { readOnly: true });
  } catch (error) {
    throw new Error("the backup has no database", { cause: error });
  }
  try {
    const checks = db.prepare("PRAGMA integrity_check").all();
    const first = checks[0];
    if (checks.length !== 1 || first === undefined || first.integrity_check !== "ok") {
      throw new Error("integrity check failed");
    }
    const version = schemaVersion(db);
    if (version > SCHEMA_VERSION) {
      throw new Error(`schema version ${String(version)} is newer than this build`);
    }
  } finally {
    db.close();
  }
}

function schemaVersion(db: DatabaseSync): number {
  let row: Record<string, SQLOutputValue> | undefined;
  try {
    row = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get();
  } catch (error) {
    throw new Error("the backup is missing schema_migrations", { cause: error });
  }
  if (row === undefined) throw new Error("the backup is missing schema_migrations");
  const version = row.version;
  if (typeof version !== "number" || !Number.isSafeInteger(version)) {
    throw new Error("the backup is missing schema_migrations");
  }
  return version;
}

async function assertStopped(dataDir: string): Promise<void> {
  try {
    await fetchStatus(dataPaths(dataDir).socketPath);
  } catch (error) {
    if (error instanceof DaemonError && error.code === "unreachable") return;
    if (error instanceof DaemonError) throw new Error("the server is running", { cause: error });
    throw error;
  }
  throw new Error("the server is running");
}

async function publishStage(
  root: string,
  stage: string,
): Promise<{ readonly aside: string | undefined; readonly stale: readonly string[] }> {
  const stale = await staleAsides(root);
  if (!(await exists(root))) {
    await rename(stage, root);
    return { aside: undefined, stale };
  }
  const aside = join(dirname(root), `${basename(root)}.aside-${randomBytes(8).toString("hex")}`);
  await rename(root, aside);
  try {
    await rename(stage, root);
  } catch (error) {
    try {
      await rename(aside, root);
    } catch (restoreError) {
      throw new Error("restore could not put the data directory back", { cause: restoreError });
    }
    throw error;
  }
  return { aside, stale };
}

async function staleAsides(dataDir: string): Promise<string[]> {
  return generatedSiblings(dataDir, `${basename(dataDir)}.aside-`, /^[0-9a-f]{16}$/);
}

async function removeStaleStages(dataDir: string): Promise<void> {
  for (const path of await generatedSiblings(dataDir, `${basename(dataDir)}.stage-`, /^[A-Za-z0-9]{6}$/)) {
    await removeAside(path);
  }
}

async function generatedSiblings(dataDir: string, prefix: string, suffix: RegExp): Promise<string[]> {
  const parent = dirname(dataDir);
  let names: string[];
  try {
    names = await readdir(parent);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  const found: string[] = [];
  for (const name of names) {
    if (!name.startsWith(prefix) || !suffix.test(name.slice(prefix.length))) continue;
    const full = join(parent, name);
    const info = await lstat(full);
    if (info.isSymbolicLink() || !info.isDirectory()) continue;
    found.push(full);
  }
  return found;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function removeAside(path: string): Promise<void> {
  const info = await lstat(path);
  if (info.isSymbolicLink()) {
    await rm(path, { force: true });
    return;
  }
  await rm(path, { recursive: true, force: true });
}

async function acquireLock(lockPath: string): Promise<void> {
  let starting = 0;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await createLock(lockPath);
      return;
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
      const held = await lockHeldByLiveProcess(lockPath);
      if (held === "alive") throw new Error("a restore is already running", { cause: error });
      if (held === "starting") {
        starting += 1;
        if (starting < 4) {
          await delay(25);
          continue;
        }
      }
      await rm(lockPath, { force: true });
    }
  }
  throw new Error("a restore is already running");
}

async function createLock(lockPath: string): Promise<void> {
  const handle = await open(lockPath, "wx", 0o600);
  try {
    await handle.writeFile(`${String(process.pid)}\n`);
  } catch (error) {
    await handle.close();
    await rm(lockPath, { force: true });
    throw error;
  }
  await handle.close();
}

async function lockHeldByLiveProcess(lockPath: string): Promise<"alive" | "starting" | "dead"> {
  let text: string;
  try {
    text = await readFile(lockPath, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return "dead";
    throw error;
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) return "starting";
  const pid = Number(trimmed);
  if (!Number.isInteger(pid) || pid <= 0) return "dead";
  return pidAlive(pid) ? "alive" : "dead";
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

async function releaseLock(lockPath: string): Promise<void> {
  let text: string;
  try {
    text = await readFile(lockPath, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  if (text.trim() !== String(process.pid)) return;
  await rm(lockPath, { force: true });
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}
