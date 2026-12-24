import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase } from "../db/database.js";
import { mediaPath } from "../media/store.js";
import { MEDIA_GRACE_HOURS, WORKER_RETENTION_DAYS, collectMedia, pruneWorkers } from "./retention.js";

const NOW = new Date("2026-05-20T12:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const dirs: string[] = [];
const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function open(): { readonly db: DatabaseSync; readonly dataDir: string } {
  const dataDir = mkdtempSync(join(tmpdir(), "classify-retention-"));
  dirs.push(dataDir);
  const db = openDatabase(join(dataDir, "maru.db"));
  databases.push(db);
  migrate(db);
  db.prepare("INSERT INTO bots (id, name, created_at) VALUES (?, ?, ?)").run("bot-1", "Bot", at(365));
  db.prepare("INSERT INTO conversations (id, bot_id, kind, created_at) VALUES (?, ?, ?, ?)").run(
    "conversation-1",
    "bot-1",
    "main",
    at(365),
  );
  return { db, dataDir };
}

function at(daysAgo: number): string {
  return new Date(NOW.getTime() - daysAgo * DAY_MS).toISOString();
}

function hoursAgo(hours: number): string {
  return new Date(NOW.getTime() - hours * HOUR_MS).toISOString();
}

function insertWorker(db: DatabaseSync, id: string, status: string, updatedDaysAgo: number): void {
  db.prepare(
    `INSERT INTO workers (
      id, bot_id, conversation_id, turn_id, kind, engine, prompt, status, title, progress, activity,
      stop_requested, seen, device_id, folder, placement_reason, tmux_target, transcript_conversation_id,
      capabilities, links, inbox, started_at, updated_at
    ) VALUES (?, 'bot-1', 'conversation-1', NULL, 'terminal', NULL, 'prompt', ?, 'Title', NULL, NULL,
      0, 0, NULL, NULL, NULL, NULL, NULL, '{}', NULL, '[]', ?, ?)`,
  ).run(id, status, at(updatedDaysAgo), at(updatedDaysAgo));
}

function insertDocument(db: DatabaseSync, id: string): void {
  db.prepare(
    `INSERT INTO documents (
      id, kind, parent, position, title, body, props, "schema", views,
      ystate, update_seq, created, updated, updated_by, trashed_at, derived_at
    ) VALUES (?, 'page', NULL, 'a0', 'Note', '', '{}', NULL, NULL, ?, 0, ?, ?, 'local', NULL, ?)`,
  ).run(id, new Uint8Array(), at(1), at(1), at(1));
}

function insertMedia(db: DatabaseSync, dataDir: string, id: string, createdAt: string): string {
  const path = mediaPath(dataDir, id);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "bytes");
  db.prepare("INSERT INTO media (id, name, type, size, conversation_id, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
    id,
    "note.txt",
    "text/plain",
    5,
    "conversation-1",
    createdAt,
  );
  return path;
}

function insertMediaDaysAgo(db: DatabaseSync, dataDir: string, id: string, daysAgo: number): string {
  return insertMedia(db, dataDir, id, at(daysAgo));
}

function insertMediaHoursAgo(db: DatabaseSync, dataDir: string, id: string, hours: number): string {
  return insertMedia(db, dataDir, id, hoursAgo(hours));
}

function referenceMedia(db: DatabaseSync, seq: number, id: string): void {
  db.prepare("INSERT INTO messages (id, conversation_id, seq, kind, data, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
    `message-${String(seq)}`,
    "conversation-1",
    seq,
    "user",
    JSON.stringify({ attachments: [{ media: id, name: "note.txt", type: "text/plain", size: 5 }] }),
    at(1),
  );
}

describe("pruneWorkers", () => {
  it("deletes old finished workers and keeps the rest", () => {
    const { db } = open();
    insertWorker(db, "worker-done", "done", WORKER_RETENTION_DAYS + 10);
    insertWorker(db, "worker-failed", "failed", WORKER_RETENTION_DAYS + 10);
    insertWorker(db, "worker-cancelled", "cancelled", WORKER_RETENTION_DAYS + 10);
    insertWorker(db, "worker-stale", "stale", WORKER_RETENTION_DAYS + 10);
    insertWorker(db, "worker-running", "running", WORKER_RETENTION_DAYS + 10);
    insertWorker(db, "worker-finished-recent", "done", 1);

    expect(pruneWorkers(db, NOW)).toBe(4);

    const remaining = db.prepare("SELECT id FROM workers ORDER BY id ASC").all();
    expect(remaining.map((row) => row["id"])).toEqual(["worker-finished-recent", "worker-running"]);
  });
});

describe("collectMedia", () => {
  it("removes old unreferenced media and keeps referenced or young media", () => {
    const { db, dataDir } = open();
    const unreferencedOld = insertMediaDaysAgo(db, dataDir, "aa".repeat(32), 2);
    const referencedOld = insertMediaDaysAgo(db, dataDir, "bb".repeat(32), 2);
    const unreferencedYoung = insertMediaDaysAgo(db, dataDir, "cc".repeat(32), 0);
    referenceMedia(db, 1, "bb".repeat(32));

    expect(collectMedia(db, dataDir, NOW)).toBe(1);

    expect(existsSync(unreferencedOld)).toBe(false);
    expect(existsSync(referencedOld)).toBe(true);
    expect(existsSync(unreferencedYoung)).toBe(true);

    const remaining = db.prepare("SELECT id FROM media ORDER BY id ASC").all();
    expect(remaining.map((row) => row["id"])).toEqual(["bb".repeat(32), "cc".repeat(32)]);
  });

  it("keeps old media that only a document references", () => {
    const { db, dataDir } = open();
    const id = "ee".repeat(32);
    const path = insertMediaDaysAgo(db, dataDir, id, 2);
    insertDocument(db, "note-1");
    db.prepare("INSERT INTO document_media (document, media_id) VALUES (?, ?)").run("note-1", id);
    const unreferenced = insertMediaDaysAgo(db, dataDir, "ff".repeat(32), 2);

    expect(collectMedia(db, dataDir, NOW)).toBe(1);
    expect(existsSync(path)).toBe(true);
    expect(existsSync(unreferenced)).toBe(false);
  });

  it("keeps unreferenced media inside the grace window", () => {
    const { db, dataDir } = open();
    const path = insertMediaHoursAgo(db, dataDir, "dd".repeat(32), MEDIA_GRACE_HOURS / 2);

    expect(collectMedia(db, dataDir, NOW)).toBe(0);
    expect(existsSync(path)).toBe(true);
  });
});
