import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { formatBackupStatus } from "../cli/backup.js";
import { migrate, openDatabase } from "../db/database.js";
import { closeDocumentStore, documentStore } from "../documents/store.js";
import { renderEvent } from "../protocol/events.js";
import { Hub } from "../protocol/hub.js";
import { restoreData } from "./backup.js";
import {
  SAME_DISK_WARNING,
  clearBackupSchedule,
  hasBackupFolder,
  readBackupState,
  backupStatus,
  runDueBackup,
  runScheduledBackup,
  setBackupSchedule,
  startBackupSchedule,
  type BackupHost,
} from "./schedule.js";

const dirs: string[] = [];
const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) {
    closeDocumentStore(db);
    db.close();
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface World {
  readonly root: string;
  readonly dataDir: string;
  readonly db: DatabaseSync;
  readonly clock: { at: Date };
  readonly host: BackupHost;
  readonly disk: { folder: number };
}

function world(): World {
  const root = mkdtempSync(join(tmpdir(), "classify-backup-schedule-"));
  dirs.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  const db = openDatabase(join(dataDir, "maru.db"));
  databases.push(db);
  migrate(db);
  const clock = { at: new Date(2026, 4, 20, 2, 0, 0, 0) };
  const disk = { folder: 2 };
  const host: BackupHost = {
    db,
    dataDir,
    now: () => clock.at,
    hub: new Hub(db),
    deviceOf: (path) => Promise.resolve(path === dataDir ? 1 : disk.folder),
  };
  return { root, dataDir, db, clock, host, disk };
}

function insertDocument(db: DatabaseSync): void {
  const now = "2026-05-20T03:00:00.000Z";
  db.prepare(
    `INSERT INTO documents (
      id, kind, parent, position, title, body, props, ystate, update_seq, created, updated, updated_by
    ) VALUES (?, 'page', NULL, 'a0', 'Page', 'hello', '{}', ?, 1, ?, ?, 'test')`,
  ).run("note-1", Buffer.from([0]), now, now);
  db.prepare('INSERT INTO document_updates (document, "update", origin, created) VALUES (?, ?, ?, ?)').run(
    "note-1",
    Buffer.from([1, 2, 3]),
    "test",
    now,
  );
}

function copiedSeq(database: string): number {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const row = db.prepare("SELECT MAX(seq) AS seq FROM document_updates").get();
    const seq = row?.seq;
    return typeof seq === "number" ? seq : 0;
  } finally {
    db.close();
  }
}

function archives(folder: string): string[] {
  return readdirSync(folder).filter((name) => (name.startsWith("classify-") || name.startsWith("maru-")) && name.endsWith(".tar"));
}

function noticeCount(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS n FROM events WHERE type = 'backup-notice'").get();
  const count = row?.n;
  return typeof count === "number" ? count : 0;
}

async function schedule(host: BackupHost, folder: string, extra: { readonly at?: string; readonly keep?: number; readonly key?: string } = {}) {
  return setBackupSchedule(host, {
    key: extra.key ?? randomUUID(),
    folder,
    at: extra.at ?? "03:00",
    keep: extra.keep ?? 14,
  });
}

describe("backup schedule", () => {
  it("stores a schedule, repeats one key, and turns it off", async () => {
    const { root, host, db } = world();
    const folder = join(root, "backups");
    const first = await schedule(host, folder, { key: "k-once", at: "04:00", keep: 3 });
    const repeat = await setBackupSchedule(host, { key: "k-once", folder: join(root, "other"), at: "05:00", keep: 9 });
    expect(repeat).toEqual(first);
    expect(hasBackupFolder(db)).toBe(true);

    const off = await setBackupSchedule(host, { key: "k-off", off: true });
    expect(off).toEqual({ schedule: null, warning: null });
    expect(hasBackupFolder(db)).toBe(false);
    await expect(setBackupSchedule(host, { key: "k-bad", off: true, folder })).rejects.toThrow(/no other fields/);
    await expect(setBackupSchedule(host, { key: "k-rel", folder: "relative" })).rejects.toThrow(/absolute/);
  });

  it("writes an archive restore accepts and records the copy's document seq", async () => {
    const { root, db, host } = world();
    insertDocument(db);
    const folder = join(root, "backups");
    await schedule(host, folder, { keep: 2 });
    await runScheduledBackup(host);

    const files = archives(folder);
    expect(files).toHaveLength(1);
    const name = files[0];
    if (name === undefined) throw new Error("missing archive");
    const archive = join(folder, name);
    const restored = join(root, "restored");
    await restoreData({ dataDir: restored, file: archive });
    const seq = copiedSeq(join(restored, "maru.db"));
    expect(seq).toBeGreaterThan(0);

    const row = db.prepare("SELECT document_seq, error FROM backups").get();
    expect(row?.document_seq).toBe(seq);
    expect(row?.error).toBeNull();
    expect(readBackupState(db).documentSeq).toBe(seq);
    expect(documentStore(db, () => host.now(), new Hub(db)).list().backup.documentSeq).toBe(seq);

    const frame = renderEvent(db, stored(db, "backup"));
    expect(frame?.event).toBe("backup");
    if (frame?.event === "backup") expect(frame.data.documentSeq).toBe(seq);
  });

  it("keeps only the requested number of archives", async () => {
    const { root, host } = world();
    const folder = join(root, "backups");
    await schedule(host, folder, { keep: 2 });
    await runScheduledBackup(host);
    await runScheduledBackup(host);
    await runScheduledBackup(host);
    expect(archives(folder)).toHaveLength(2);
  });

  it("prunes legacy maru- archives", async () => {
    const { root, host } = world();
    const folder = join(root, "backups");
    mkdirSync(folder, { recursive: true });
    const legacy = join(folder, "maru-20200101T000000000Z-deadbeef.tar");
    writeFileSync(legacy, "old");
    await schedule(host, folder, { keep: 1 });
    await runScheduledBackup(host);
    expect(existsSync(legacy)).toBe(false);
    expect(archives(folder)).toHaveLength(1);
  });

  it("flags a folder on the same disk and hides Backed up", async () => {
    const { root, db, host, disk, clock } = world();
    insertDocument(db);
    disk.folder = 1;
    const folder = join(root, "backups");
    const set = await schedule(host, folder);
    expect(set.warning).toBe(SAME_DISK_WARNING);
    expect(set.schedule?.sameDisk).toBe(true);
    await runScheduledBackup(host);

    const status = await backupStatus(host);
    expect(status.warning).toBe(SAME_DISK_WARNING);
    expect(status.run?.documentSeq).toBeGreaterThan(0);
    expect(readBackupState(db)).toEqual({ at: null, documentSeq: 0 });
    expect(formatBackupStatus(status)).toContain(SAME_DISK_WARNING);
    expect(formatBackupStatus(status)).toContain(`document seq: ${String(status.run?.documentSeq ?? 0)}`);

    disk.folder = 2;
    clock.at = new Date(2026, 4, 20, 2, 30, 0, 0);
    const moved = await schedule(host, join(root, "other"));
    expect(moved.warning).toBeNull();
    expect(readBackupState(db)).toEqual({ at: null, documentSeq: 0 });
    await runScheduledBackup(host);
    expect(readBackupState(db).documentSeq).toBeGreaterThan(0);
  });

  it("writes the error and raises one notice, then another the next day", async () => {
    const { root, db, host, clock } = world();
    const folder = join(root, "not-a-directory");
    writeFileSync(folder, "nope");
    await schedule(host, folder);
    await runDueBackup(host);
    expect(noticeCount(db)).toBe(0);

    clock.at = new Date(2026, 4, 20, 3, 0, 0, 0);
    await runDueBackup(host);
    const status = await backupStatus(host);
    expect(status.run?.error).toBeTruthy();
    expect(noticeCount(db)).toBe(1);
    const notice = renderEvent(db, stored(db, "backup-notice"));
    expect(notice?.event).toBe("notice");
    if (notice?.event === "notice") expect(notice.data.kind).toBe("backup");

    clock.at = new Date(2026, 4, 20, 3, 30, 0, 0);
    await runDueBackup(host);
    expect(noticeCount(db)).toBe(1);

    clock.at = new Date(2026, 4, 21, 3, 0, 0, 0);
    await runDueBackup(host);
    expect(noticeCount(db)).toBe(2);
  });

  it("arms a short timer and stops", async () => {
    const { host } = world();
    let armed = 0;
    let release: () => void = () => undefined;
    const seen = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stop = startBackupSchedule(host, (ms) => {
      armed = ms;
      release();
      return {
        unref() {
          return undefined;
        },
        cancel() {
          return undefined;
        },
      };
    });
    await seen;
    expect(armed).toBe(5_000);
    stop();
  });

  it("drops the schedule without dropping same-disk history", async () => {
    const { root, db, host, disk } = world();
    disk.folder = 1;
    await schedule(host, join(root, "backups"));
    await runScheduledBackup(host);
    clearBackupSchedule(db);
    expect(hasBackupFolder(db)).toBe(false);
    expect(readBackupState(db)).toEqual({ at: null, documentSeq: 0 });
  });
});

function stored(db: DatabaseSync, type: string): { seq: number; type: string; ref: string; createdAt: string } {
  const row = db.prepare("SELECT seq, type, ref, created_at FROM events WHERE type = ? ORDER BY seq DESC LIMIT 1").get(type);
  const seq = row?.seq;
  const storedType = row?.type;
  const ref = row?.ref;
  const createdAt = row?.created_at;
  if (typeof seq !== "number" || typeof storedType !== "string" || typeof ref !== "string" || typeof createdAt !== "string") {
    throw new Error(`missing ${type} event`);
  }
  return { seq, type: storedType, ref, createdAt };
}
