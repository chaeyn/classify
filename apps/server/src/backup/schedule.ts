import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { isAbsolute, join, dirname, resolve } from "node:path";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type { BackupRun, Params, Result } from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { errorCode } from "../daemon/errors.js";
import { MethodError } from "../protocol/errors.js";
import { backupData } from "./backup.js";

export const SAME_DISK_WARNING = "Backups are on the same disk as the data";
const DEFAULT_BACKUP_AT = "03:00";
const DEFAULT_BACKUP_KEEP = 14;

const SCHEDULE_KEY = "backup.schedule";
const SAME_DISK_KEY = "backup.sameDisk";
const CHECK_MS = 5_000;
const MAX_FOLDER = 980;
const MAX_KEEP = 1000;
const ERROR_LIMIT = 2000;
const SAME_DISK_LIMIT = 200;
const KEY_LIMIT = 256;
const ARCHIVE_PREFIX = "classify-";
const ARCHIVE_PREFIXES = ["classify-", "maru-"] as const;
const ARCHIVE_SUFFIX = ".tar";
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const NOTICE_ID = "backup";
const EPOCH = "1970-01-01T00:00:00.000Z";

export type DeviceOf = (path: string) => Promise<number | null>;

export interface BackupHost {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly now: () => Date;
  readonly hub: { flush(): void };
  readonly deviceOf?: DeviceOf;
  readonly logger?: { warn(message: string): void };
}

interface Timer {
  unref(): void;
  cancel(): void;
}

type Later = (ms: number, run: () => void) => Timer;

interface StoredSchedule {
  readonly folder: string;
  readonly at: string;
  readonly keep: number;
  readonly sameDisk: boolean;
  readonly armedAt: string;
}

interface BackupRow {
  readonly id: string;
  readonly started: string;
  readonly finished: string | null;
  readonly file: string;
  readonly size: number | null;
  readonly documentSeq: number | null;
  readonly error: string | null;
}

const appliedKeys = new WeakMap<DatabaseSync, Map<string, true>>();
const chains = new WeakMap<DatabaseSync, Promise<void>>();

export function clearBackupSchedule(db: DatabaseSync): void {
  db.prepare("DELETE FROM settings WHERE key = ?").run(SCHEDULE_KEY);
}

export function hasBackupFolder(db: DatabaseSync): boolean {
  return readStored(db) !== null;
}

export function readBackupState(db: DatabaseSync): { at: string | null; documentSeq: number } {
  if (readStored(db)?.sameDisk === true) return { at: null, documentSeq: 0 };
  const hidden = new Set(sameDiskIds(db));
  const rows = db
    .prepare(
      `SELECT id, finished, document_seq FROM backups
       WHERE finished IS NOT NULL AND error IS NULL AND document_seq IS NOT NULL
       ORDER BY finished DESC`,
    )
    .all();
  for (const row of rows) {
    const id = row.id;
    const finished = row.finished;
    const documentSeq = row.document_seq;
    if (typeof id !== "string" || hidden.has(id)) continue;
    if (typeof finished !== "string" || typeof documentSeq !== "number") continue;
    return { at: finished, documentSeq };
  }
  return { at: null, documentSeq: 0 };
}

export function readBackupRun(db: DatabaseSync, id: string): BackupRun | null {
  const row = readBackupRow(db, id);
  return row === null ? null : toRun(row);
}

export function readBackupNotice(
  db: DatabaseSync,
  id: string,
): { kind: "backup"; bot: string; conversation: string; seq: number; title: string; text: string } | null {
  const row = readBackupRow(db, id);
  if (row === null || row.error === null) return null;
  return {
    kind: "backup",
    bot: NOTICE_ID,
    conversation: NOTICE_ID,
    seq: 0,
    title: "Backup failed",
    text: row.error,
  };
}

export async function backupStatus(host: BackupHost): Promise<Result<"backup.status">> {
  const schedule = publish(await refreshSameDisk(host));
  return { schedule, warning: warningOf(schedule), run: newestRun(host.db) };
}

export async function setBackupSchedule(
  host: BackupHost,
  params: Params<"backup.schedule">,
): Promise<Result<"backup.schedule">> {
  if (alreadyApplied(host.db, params.key)) {
    const schedule = publish(await refreshSameDisk(host));
    return { schedule, warning: warningOf(schedule) };
  }
  if (params.off === true) {
    if (params.folder !== undefined || params.at !== undefined || params.keep !== undefined) {
      throw new MethodError("invalid_params", "off clears the schedule and takes no other fields");
    }
    clearBackupSchedule(host.db);
    rememberKey(host.db, params.key);
    return { schedule: null, warning: null };
  }
  if (params.folder === undefined) throw new MethodError("invalid_params", "a folder or off is required");
  const folder = absoluteFolder(params.folder);
  const at = params.at ?? DEFAULT_BACKUP_AT;
  const keep = params.keep ?? DEFAULT_BACKUP_KEEP;
  const sameDisk = await folderOnSameDisk(host.dataDir, folder, deviceOf(host));
  const stored = { folder, at, keep, sameDisk, armedAt: host.now().toISOString() };
  writeSchedule(host.db, stored);
  rememberKey(host.db, params.key);
  const schedule = publish(stored);
  return { schedule, warning: warningOf(schedule) };
}

export async function runScheduledBackup(host: BackupHost): Promise<void> {
  await exclusive(host.db, () => attemptBackup(host));
}

export async function runDueBackup(host: BackupHost): Promise<void> {
  await exclusive(host.db, async () => {
    if (!isDue(host.db, host.now())) return;
    await attemptBackup(host);
  });
}

export function startBackupSchedule(host: BackupHost, later: Later = defaultLater): () => void {
  let stopped = false;
  let timer: Timer | null = null;

  const arm = (): void => {
    timer?.cancel();
    timer = null;
    if (stopped) return;
    const handle = later(waitMs(host), () => {
      timer = null;
      if (stopped) return;
      launch(host, () => {
        arm();
      });
    });
    handle.unref();
    timer = handle;
  };

  launch(host, () => {
    arm();
  });

  return () => {
    stopped = true;
    timer?.cancel();
    timer = null;
  };
}

async function deviceNumber(path: string): Promise<number | null> {
  let current = resolve(path);
  for (;;) {
    try {
      const info = await stat(current);
      return Number.isSafeInteger(info.dev) ? info.dev : null;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") return null;
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}

function deviceOf(host: BackupHost): DeviceOf {
  return host.deviceOf ?? deviceNumber;
}

function publish(schedule: StoredSchedule | null): Result<"backup.schedule">["schedule"] {
  if (schedule === null) return null;
  return { folder: schedule.folder, at: schedule.at, keep: schedule.keep, sameDisk: schedule.sameDisk };
}

function warningOf(schedule: { readonly sameDisk: boolean } | null): string | null {
  if (schedule === null || !schedule.sameDisk) return null;
  return SAME_DISK_WARNING;
}

function absoluteFolder(folder: string): string {
  if (!isAbsolute(folder)) throw new MethodError("invalid_params", "folder must be an absolute path");
  const cleaned = resolve(folder);
  if (cleaned.length > MAX_FOLDER) throw new MethodError("invalid_params", "folder path is too long");
  return cleaned;
}

async function refreshSameDisk(host: BackupHost): Promise<StoredSchedule | null> {
  const schedule = readStored(host.db);
  if (schedule === null) return null;
  const sameDisk = await folderOnSameDisk(host.dataDir, schedule.folder, deviceOf(host));
  if (sameDisk === schedule.sameDisk) return schedule;
  const next = { ...schedule, sameDisk };
  writeSchedule(host.db, next);
  return next;
}

async function folderOnSameDisk(dataDir: string, folder: string, readDevice: DeviceOf): Promise<boolean> {
  const data = await readDevice(dataDir);
  const dest = await readDevice(folder);
  if (data === null || dest === null) return false;
  return data === dest;
}

async function attemptBackup(host: BackupHost): Promise<void> {
  const schedule = await refreshSameDisk(host);
  if (schedule === null) return;
  const started = host.now().toISOString();
  const file = join(schedule.folder, archiveName(host.now()));
  const id = randomUUID();
  insertStarted(host.db, { id, started, file });
  try {
    await mkdir(schedule.folder, { recursive: true });
    const documentSeq = await backupData({ dataDir: host.dataDir, file });
    const info = await stat(file);
    const size = Number.isSafeInteger(info.size) && info.size >= 0 ? info.size : null;
    await pruneArchives(schedule.folder, schedule.keep, file);
    finishRun(host, { id, finished: host.now().toISOString(), size, documentSeq, error: null, sameDisk: schedule.sameDisk });
  } catch (error) {
    const message = failureText(error);
    host.logger?.warn(`backup failed: ${message}`);
    finishRun(host, {
      id,
      finished: host.now().toISOString(),
      size: null,
      documentSeq: null,
      error: message,
      sameDisk: false,
    });
  }
}

function finishRun(
  host: BackupHost,
  row: {
    readonly id: string;
    readonly finished: string;
    readonly size: number | null;
    readonly documentSeq: number | null;
    readonly error: string | null;
    readonly sameDisk: boolean;
  },
): void {
  withTransaction(host.db, () => {
    host.db
      .prepare("UPDATE backups SET finished = ?, size = ?, document_seq = ?, error = ? WHERE id = ?")
      .run(row.finished, row.size, row.documentSeq, row.error, row.id);
    if (row.sameDisk) markSameDisk(host.db, row.id);
    appendEvent(host.db, { type: "backup", ref: row.id, createdAt: row.finished });
    if (row.error !== null) appendEvent(host.db, { type: "backup-notice", ref: row.id, createdAt: row.finished });
  });
  host.hub.flush();
}

function insertStarted(db: DatabaseSync, row: { readonly id: string; readonly started: string; readonly file: string }): void {
  db.prepare("INSERT INTO backups (id, started, finished, file, size, document_seq, error) VALUES (?, ?, NULL, ?, NULL, NULL, NULL)").run(
    row.id,
    row.started,
    row.file,
  );
}

function isDue(db: DatabaseSync, now: Date): boolean {
  const schedule = readStored(db);
  if (schedule === null) return false;
  const slot = latestSlot(schedule.at, now);
  if (slot.getTime() <= Date.parse(schedule.armedAt)) return false;
  const started = lastStarted(db);
  if (started === null) return true;
  return Date.parse(started) < slot.getTime();
}

function lastStarted(db: DatabaseSync): string | null {
  const row = db.prepare("SELECT started FROM backups ORDER BY started DESC LIMIT 1").get();
  const started = row?.started;
  return typeof started === "string" ? started : null;
}

function waitMs(host: BackupHost): number {
  const schedule = readStored(host.db);
  if (schedule === null) return CHECK_MS;
  const next = nextSlot(schedule.at, host.now());
  const until = next.getTime() - host.now().getTime();
  if (!Number.isFinite(until) || until <= 0) return CHECK_MS;
  return Math.min(CHECK_MS, until);
}

function latestSlot(at: string, now: Date): Date {
  const today = scheduledInstant(at, now);
  if (today.getTime() <= now.getTime()) return today;
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, today.getHours(), today.getMinutes(), 0, 0);
}

function nextSlot(at: string, now: Date): Date {
  const today = scheduledInstant(at, now);
  if (today.getTime() > now.getTime()) return today;
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, today.getHours(), today.getMinutes(), 0, 0);
}

function scheduledInstant(at: string, day: Date): Date {
  const clock = parseClock(at);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), clock.hour, clock.minute, 0, 0);
}

function parseClock(value: string): { readonly hour: number; readonly minute: number } {
  const matched = CLOCK.exec(value);
  const hour = matched?.[1];
  const minute = matched?.[2];
  if (hour === undefined || minute === undefined) {
    throw new MethodError("invalid_params", "at must be a time of day HH:MM");
  }
  return { hour: Number(hour), minute: Number(minute) };
}

function archiveName(now: Date): string {
  const stamp = now.toISOString().replaceAll("-", "").replaceAll(":", "").replace(".", "");
  return `${ARCHIVE_PREFIX}${stamp}-${randomBytes(4).toString("hex")}${ARCHIVE_SUFFIX}`;
}

async function pruneArchives(folder: string, keep: number, current: string): Promise<void> {
  const names = await readdir(folder);
  const others: { readonly path: string; readonly mtime: number; readonly name: string }[] = [];
  for (const name of names) {
    if (!ARCHIVE_PREFIXES.some((prefix) => name.startsWith(prefix)) || !name.endsWith(ARCHIVE_SUFFIX)) continue;
    const path = join(folder, name);
    if (path === current) continue;
    const info = await stat(path);
    if (!info.isFile()) continue;
    others.push({ path, mtime: info.mtimeMs, name });
  }
  others.sort((left, right) => right.mtime - left.mtime || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  const extra = others.slice(Math.max(0, keep - 1));
  for (const archive of extra) await rm(archive.path, { force: true });
}

function newestRun(db: DatabaseSync): BackupRun | null {
  const row = db.prepare("SELECT id, started, finished, file, size, document_seq, error FROM backups ORDER BY started DESC LIMIT 1").get();
  if (row === undefined) return null;
  const parsed = parseRow(row);
  return parsed === null ? null : toRun(parsed);
}

function readBackupRow(db: DatabaseSync, id: string): BackupRow | null {
  const row = db
    .prepare("SELECT id, started, finished, file, size, document_seq, error FROM backups WHERE id = ?")
    .get(id);
  return row === undefined ? null : parseRow(row);
}

function parseRow(row: Record<string, SQLOutputValue>): BackupRow | null {
  const id = row.id;
  const started = row.started;
  const file = row.file;
  if (typeof id !== "string" || typeof started !== "string" || typeof file !== "string") return null;
  const finished = row.finished;
  const size = row.size;
  const documentSeq = row.document_seq;
  const error = row.error;
  return {
    id,
    started,
    finished: typeof finished === "string" ? finished : null,
    file,
    size: typeof size === "number" ? size : null,
    documentSeq: typeof documentSeq === "number" ? documentSeq : null,
    error: typeof error === "string" ? error : null,
  };
}

function toRun(row: BackupRow): BackupRun {
  return {
    id: row.id,
    started: row.started,
    finished: row.finished,
    file: row.file,
    size: row.size,
    documentSeq: row.documentSeq,
    error: row.error,
  };
}

function failureText(error: unknown): string {
  const message = error instanceof Error ? error.message.trim() : "";
  const text = message.length > 0 ? message : "backup failed";
  return text.length > ERROR_LIMIT ? text.slice(0, ERROR_LIMIT) : text;
}

function readStored(db: DatabaseSync): StoredSchedule | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(SCHEDULE_KEY);
  const value = row?.value;
  if (typeof value !== "string") return null;
  return parseSchedule(value);
}

function parseSchedule(value: string): StoredSchedule | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const folder = record.folder;
  const at = record.at;
  const keep = record.keep;
  const sameDisk = record.sameDisk;
  if (typeof folder !== "string" || !isAbsolute(folder) || folder.length > MAX_FOLDER) return null;
  if (typeof at !== "string" || !CLOCK.test(at)) return null;
  if (typeof keep !== "number" || !Number.isSafeInteger(keep) || keep < 1 || keep > MAX_KEEP) return null;
  if (typeof sameDisk !== "boolean") return null;
  const armedRaw = record.armedAt;
  const armedAt = typeof armedRaw === "string" && Number.isFinite(Date.parse(armedRaw)) ? armedRaw : EPOCH;
  return { folder, at, keep, sameDisk, armedAt };
}

function writeSchedule(db: DatabaseSync, schedule: StoredSchedule): void {
  writeJson(db, SCHEDULE_KEY, schedule);
}

function sameDiskIds(db: DatabaseSync): readonly string[] {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(SAME_DISK_KEY);
  const value = row?.value;
  if (typeof value !== "string") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === "string");
}

function markSameDisk(db: DatabaseSync, id: string): void {
  const next = [...sameDiskIds(db).filter((item) => item !== id), id].slice(-SAME_DISK_LIMIT);
  writeJson(db, SAME_DISK_KEY, next);
}

function writeJson(db: DatabaseSync, key: string, value: unknown): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(key, JSON.stringify(value));
}

function alreadyApplied(db: DatabaseSync, key: string): boolean {
  return appliedKeys.get(db)?.has(key) === true;
}

function rememberKey(db: DatabaseSync, key: string): void {
  const keys = appliedKeys.get(db) ?? new Map<string, true>();
  if (!appliedKeys.has(db)) appliedKeys.set(db, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, true);
}

async function exclusive(db: DatabaseSync, run: () => Promise<void>): Promise<void> {
  const previous = chains.get(db) ?? Promise.resolve();
  const current = previous.then(run, run);
  chains.set(
    db,
    current.then(
      () => undefined,
      () => undefined,
    ),
  );
  await current;
}

function launch(host: BackupHost, after: () => void): void {
  void runDueBackup(host).then(after, (error: unknown) => {
    host.logger?.warn(`backup failed: ${failureText(error)}`);
    after();
  });
}

function defaultLater(ms: number, run: () => void): Timer {
  const timer = setTimeout(run, ms);
  return {
    unref() {
      timer.unref();
    },
    cancel() {
      clearTimeout(timer);
    },
  };
}
