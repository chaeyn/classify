import { existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import type { Services } from "../protocol/dispatch.js";
import { readSignalPayloads, type SignalPackPayload, type StoredSignalProject } from "./signals.js";

interface AttachInput {
  readonly packs: readonly { readonly source: string; readonly device: string }[];
  readonly projectKeys: readonly string[];
  readonly toBotId: string;
  readonly now: string;
  readonly reassign?: boolean;
  readonly fromBotId?: string;
}

interface AttachResult {
  readonly attached: number;
  readonly workers: number;
  readonly files: number;
  readonly routines: number;
}

interface FileMove {
  readonly from: string;
  readonly to: string;
  readonly relative: string;
  readonly rowId: string;
  readonly newRowId: string;
}

export function attachHistory(services: Services, input: AttachInput): AttachResult {
  const result = { attached: 0, workers: 0, files: 0, routines: 0 };
  if (input.projectKeys.length === 0 || input.packs.length === 0) return result;
  const payloads = readSignalPayloads(services.db, input.packs);
  for (const key of input.projectKeys) {
    const already = attached(services.db, key);
    if (already && input.reassign !== true) continue;
    const found = findProject(payloads, key);
    if (found === null) {
      if (already && input.reassign === true && input.fromBotId !== undefined) {
        const moved = services.db
          .prepare("UPDATE designer_attachments SET bot_id = ? WHERE project_key = ? AND bot_id = ?")
          .run(input.toBotId, key, input.fromBotId);
        result.attached += Number(moved.changes);
      }
      continue;
    }
    const moved = attachProject(services, found.payload, found.project, input);
    result.attached += 1;
    result.workers += moved.workers;
    result.files += moved.files;
    result.routines += moved.routines;
  }
  return result;
}

export function moveAttachedProjects(
  services: Services,
  input: {
    readonly fromBotId: string;
    readonly toBotId: string;
    readonly projectKeys: readonly string[];
    readonly now: string;
  },
): number {
  const rows = services.db
    .prepare("SELECT project_key, source, device FROM designer_attachments WHERE bot_id = ?")
    .all(input.fromBotId);
  const refs = new Map<string, { source: string; device: string }>();
  for (const row of rows) {
    const source = text(row, "source");
    const device = text(row, "device");
    refs.set(`${source}\u0000${device}`, { source, device });
  }
  const keys =
    input.projectKeys.length > 0
      ? input.projectKeys
      : rows.map((row) => text(row, "project_key"));
  const result = attachHistory(services, {
    packs: [...refs.values()],
    projectKeys: keys,
    toBotId: input.toBotId,
    now: input.now,
    reassign: true,
    fromBotId: input.fromBotId,
  });
  return result.attached;
}

function attachProject(
  services: Services,
  payload: SignalPackPayload,
  project: StoredSignalProject,
  input: AttachInput,
): { workers: number; files: number; routines: number } {
  const moved = { workers: 0, files: 0, routines: 0 };
  const done: FileMove[] = [];
  try {
    withTransaction(services.db, () => {
      const original = originalBotId(services.db, project);
      const from = input.fromBotId ?? original;
      const moves = fileMoves(services.db, services.dataDir, project, from, input.toBotId);
      for (const move of moves) {
        if (move.from === move.to) continue;
        if (!existsSync(move.from)) {
          throw new MethodError("not_found", `imported file is missing: ${move.relative}`);
        }
      }
      moved.workers = moveWorkers(services.db, project, from, input.toBotId);
      moved.routines = moveRoutines(services.db, project, from, input.toBotId);
      for (const move of moves) {
        if (move.from === move.to) continue;
        mkdirSync(dirname(move.to), { recursive: true });
        renameSync(move.from, move.to);
        done.push(move);
      }
      for (const move of moves) {
        if (move.rowId === move.newRowId) continue;
        services.db
          .prepare("UPDATE import_sources SET row_id = ? WHERE kind = 'file' AND row_id = ?")
          .run(move.newRowId, move.rowId);
      }
      if (input.reassign === true) {
        services.db
          .prepare(
            `UPDATE designer_attachments
             SET bot_id = ?, original_bot_id = COALESCE(original_bot_id, ?)
             WHERE project_key = ?`,
          )
          .run(input.toBotId, original, project.key);
      } else {
        services.db
          .prepare(
            `INSERT INTO designer_attachments (project_key, bot_id, source, device, original_bot_id, attached_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (project_key) DO NOTHING`,
          )
          .run(project.key, input.toBotId, payload.source, payload.device, original, input.now);
      }
      moved.files = moves.length;
    });
  } catch (error) {
    for (const move of done.reverse()) {
      try {
        renameSync(move.to, move.from);
      } catch {
        continue;
      }
    }
    throw error;
  }
  return moved;
}

function attached(db: DatabaseSync, projectKey: string): boolean {
  return db.prepare("SELECT 1 FROM designer_attachments WHERE project_key = ?").get(projectKey) !== undefined;
}

function findProject(
  payloads: readonly SignalPackPayload[],
  key: string,
): { readonly payload: SignalPackPayload; readonly project: StoredSignalProject } | null {
  for (const payload of payloads) {
    const project = payload.projects.find((entry) => entry.key === key);
    if (project !== undefined) return { payload, project };
  }
  return null;
}

function originalBotId(db: DatabaseSync, project: StoredSignalProject): string | null {
  for (const sourceId of project.attach.sessions) {
    const row = db
      .prepare(
        `SELECT workers.bot_id AS bot_id
         FROM import_sources
         JOIN workers ON workers.id = import_sources.row_id
         WHERE import_sources.kind = 'worker' AND import_sources.source_id = ?`,
      )
      .get(sourceId);
    if (row !== undefined) return text(row, "bot_id");
  }
  for (const routineId of project.attach.routines) {
    const row = db.prepare("SELECT bot_id FROM routines WHERE id = ?").get(routineId);
    if (row !== undefined) return text(row, "bot_id");
  }
  for (const relative of project.attach.memory) {
    const row = db
      .prepare(
        `SELECT row_id FROM import_sources
         WHERE kind = 'file' AND substr(row_id, -length(?)) = ?`,
      )
      .get(`/${relative}`, `/${relative}`);
    if (row === undefined) continue;
    const match = /^bots\/([^/]+)\//u.exec(text(row, "row_id"));
    if (match?.[1] !== undefined) return match[1];
  }
  return null;
}

function moveWorkers(
  db: DatabaseSync,
  project: StoredSignalProject,
  original: string | null,
  toBotId: string,
): number {
  const main = mainConversation(db, toBotId);
  let moved = 0;
  for (const sourceId of project.attach.sessions) {
    const source = db
      .prepare("SELECT row_id FROM import_sources WHERE kind = 'worker' AND source_id = ?")
      .get(sourceId);
    if (source === undefined) continue;
    const workerId = text(source, "row_id");
    const worker = db.prepare("SELECT bot_id, transcript_conversation_id FROM workers WHERE id = ?").get(workerId);
    if (worker === undefined) continue;
    const fromBot = text(worker, "bot_id");
    if (fromBot === toBotId) continue;
    if (original !== null && fromBot !== original) continue;
    db.prepare(
      `UPDATE workers
       SET bot_id = ?, conversation_id = ?, turn_id = NULL, status = 'done', seen = 1, capabilities = '["transcript"]'
       WHERE id = ?`,
    ).run(toBotId, main, workerId);
    const transcript = textOrNull(worker, "transcript_conversation_id");
    if (transcript !== null) {
      db.prepare(
        `UPDATE conversations
         SET bot_id = ?,
             unread_count = 0,
             read_through_seq = (SELECT coalesce(max(seq), 0) FROM messages WHERE conversation_id = ?)
         WHERE id = ?`,
      ).run(toBotId, transcript, transcript);
    }
    moved += 1;
  }
  return moved;
}

function moveRoutines(
  db: DatabaseSync,
  project: StoredSignalProject,
  original: string | null,
  toBotId: string,
): number {
  let moved = 0;
  for (const routineId of project.attach.routines) {
    const row = db.prepare("SELECT bot_id FROM routines WHERE id = ?").get(routineId);
    if (row === undefined) continue;
    const fromBot = text(row, "bot_id");
    if (fromBot === toBotId) continue;
    if (original !== null && fromBot !== original) continue;
    db.prepare("UPDATE routines SET bot_id = ?, enabled = 0, next_run_at = NULL WHERE id = ?").run(
      toBotId,
      routineId,
    );
    moved += 1;
  }
  return moved;
}

function fileMoves(
  db: DatabaseSync,
  dataDir: string,
  project: StoredSignalProject,
  original: string | null,
  toBotId: string,
): FileMove[] {
  const moves: FileMove[] = [];
  for (const relative of project.attach.memory) {
    if (!isSafeRelative(relative)) throw new MethodError("invalid_params", `unsafe imported path ${relative}`);
    const rowId = fileRow(db, original, relative);
    if (rowId === null) continue;
    if (!isSafeRelative(rowId)) throw new MethodError("invalid_params", `unsafe imported row ${rowId}`);
    const newRowId = `bots/${toBotId}/${relative}`;
    moves.push({
      from: join(dataDir, rowId),
      to: join(dataDir, newRowId),
      relative,
      rowId,
      newRowId,
    });
  }
  return moves;
}

function fileRow(db: DatabaseSync, original: string | null, relative: string): string | null {
  if (original !== null) {
    const row = db
      .prepare("SELECT row_id FROM import_sources WHERE kind = 'file' AND row_id = ?")
      .get(`bots/${original}/${relative}`);
    if (row !== undefined) return text(row, "row_id");
  }
  const row = db
    .prepare("SELECT row_id FROM import_sources WHERE kind = 'file' AND substr(row_id, -length(?)) = ?")
    .get(`/${relative}`, `/${relative}`);
  return row === undefined ? null : text(row, "row_id");
}

function mainConversation(db: DatabaseSync, botId: string): string {
  const row = db
    .prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main' ORDER BY created_at, id LIMIT 1")
    .get(botId);
  if (row === undefined) throw new MethodError("not_found", `no main conversation for ${botId}`);
  return text(row, "id");
}

function isSafeRelative(value: string): boolean {
  if (value.length === 0 || value.startsWith("/") || value.includes("\\") || value.includes("\0")) return false;
  return value.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}