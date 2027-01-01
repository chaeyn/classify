import { randomUUID } from "node:crypto";
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Device, Worker } from "@chaeyn/classify-protocol";
import { claudeErrorAfter, claudeLimitAfter } from "../engines/claude-transcript.js";
import type { ClaudeLimit } from "../providers/agent/usage.js";
import { deriveStepMeta } from "../tools/step-meta.js";
import { clipText, insertMessage, updateStep, type StepData } from "../conversations/messages.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text, textOrNull } from "../db/rows.js";
import {
  EMPTY_TRANSCRIPT,
  rowChanges,
  transcriptFollower,
  transcriptPlace,
  type RowChange,
  type StoredRow,
  type TranscriptFollower,
  type TranscriptPlace,
  type TranscriptState,
} from "../engines/index.js";
import type { LoopHost } from "../loop/engine.js";
import { readDevice } from "../devices/devices.js";
import { openSource } from "../runs/runs.js";
import { armRemoteTail, closeRemoteTail, closeRemoteTails, findRemoteTranscript } from "./ssh-transcript.js";
import { claimStreamedAssistant, clearParkedClaims, finishClaimedTurn } from "./stream.js";
import { armTranscriptWatch, closeTranscriptWatch, serializeFollow } from "./transcript-watch.js";
import { workerAccountEnv } from "./worker-account.js";
import { readWorker } from "./workers.js";
import { rememberTranscriptPath } from "./transcript-paths.js";

const HEAD_BYTES = 1024 * 1024;
const TICK_BYTES = 4 * 1024 * 1024;
const MISS_LIMIT = 150;
const NEWLINE = 0x0a;
const SUFFIX = ".jsonl";

interface TranscriptHost extends LoopHost {
  readonly runEnv: NodeJS.ProcessEnv;
  readonly dataDir: string;
}

export interface TranscriptRun {
  readonly id: string;
  readonly startedAt: number;
  readonly dir?: string;
}

interface Follow {
  readonly run: string;
  readonly path: string | null;
  readonly misses: number;
  readonly offset: number;
  readonly state: TranscriptState;
  readonly ids: readonly string[];
  readonly limit: ClaudeLimit | null;
  readonly error: string | null;
  readonly revision: number;
}

interface Appended {
  readonly text: string;
  readonly offset: number;
}

const follows = new WeakMap<DatabaseSync, Map<string, Follow>>();

export function transcriptMarker(runId: string): string {
  return `/${runId}/result.md`;
}

export function ownsTranscript(follower: TranscriptFollower, head: string, marker: string): boolean {
  const text = follower.firstUserText(head);
  return text !== null && text.includes(marker);
}

export function wholeLines(buffer: Buffer, full: boolean): Buffer {
  const end = buffer.lastIndexOf(NEWLINE);
  if (end >= 0) return buffer.subarray(0, end + 1);
  return full ? buffer : buffer.subarray(0, 0);
}

export async function readAppended(path: string, offset: number, limit = TICK_BYTES): Promise<Appended | null> {
  try {
    const handle = await open(path, "r");
    try {
      const length = Math.min(limit, (await handle.stat()).size - offset);
      if (length <= 0) return null;
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      const lines = wholeLines(buffer.subarray(0, bytesRead), bytesRead === limit);
      if (lines.length === 0) return null;
      return { text: lines.toString("utf8"), offset: offset + lines.length };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

export async function recentTranscripts(dir: string, depth: number, since: number): Promise<readonly string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const found: string[] = [];
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (depth > 0) {
        if (entry.isDirectory()) found.push(...(await recentTranscripts(path, depth - 1, since)));
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(SUFFIX)) continue;
      if (await modifiedSince(path, since)) found.push(path);
    }
    return found;
  } catch {
    return [];
  }
}

interface TranscriptFile {
  readonly path: string;
  readonly head: string;
}

export async function findTranscriptFile(
  place: TranscriptPlace,
  follower: TranscriptFollower,
  run: TranscriptRun,
): Promise<TranscriptFile | null> {
  const marker = transcriptMarker(run.id);
  for (const path of await recentTranscripts(place.root, place.depth, run.startedAt)) {
    const head = await readAppended(path, 0, HEAD_BYTES);
    if (head !== null && ownsTranscript(follower, head.text, marker)) return { path, head: head.text };
  }
  return null;
}

export async function findTranscript(
  place: TranscriptPlace,
  follower: TranscriptFollower,
  run: TranscriptRun,
): Promise<string | null> {
  return (await findTranscriptFile(place, follower, run))?.path ?? null;
}

export function followWorkerTranscript(
  host: TranscriptHost,
  worker: Worker,
  locate: () => Promise<TranscriptRun | null>,
): Promise<void> {
  return serializeFollow(host.db, worker.id, () => followOnce(host, worker, locate));
}

async function followOnce(host: TranscriptHost, worker: Worker, locate: () => Promise<TranscriptRun | null>): Promise<void> {
  const follower = transcriptFollower(worker.engine);
  if (follower === null || worker.tmux === null || worker.device === null) return;
  const device = readDevice(host.db, worker.device);
  if (device?.kind === "ssh") {
    await followRemote(host, worker, device, follower, locate);
    return;
  }
  const place = transcriptPlace(worker.engine, { ...host.runEnv, ...workerAccountEnv(worker) });
  if (place === null) return;
  const known = followOf(host.db, worker, worker.tmux);
  const follow = known.path === null ? await locateTranscript(known, place, follower, locate) : known;
  remember(host.db, worker.id, follow);
  if (follow.path === null) return;
  armTranscriptWatch(host.db, worker.id, follow.path, () => followWorkerTranscript(host, worker, locate));
  const appended = await readAppended(follow.path, follow.offset);
  if (appended === null) return;
  applyAppended(host, worker.id, follower, follow, appended);
}

async function followRemote(
  host: TranscriptHost,
  worker: Worker,
  device: Extract<Device, { kind: "ssh" }>,
  follower: TranscriptFollower,
  locate: () => Promise<TranscriptRun | null>,
): Promise<void> {
  const run = worker.tmux;
  if (run === null) return;
  const known = followOf(host.db, worker, run);
  let follow = known;
  if (known.path === null && known.misses < MISS_LIMIT) {
    const located = await locate();
    if (located !== null) {
      const exec = openSource(device, host.dataDir, host.runEnv).source.exec;
      const marker = transcriptMarker(located.id);
      const owns = (head: string): boolean => ownsTranscript(follower, head, marker);
      const path = await findRemoteTranscript(exec, worker.engine, { marker, ...(located.dir === undefined ? {} : { dir: located.dir }) }, owns);
      follow = path === null ? { ...known, misses: known.misses + 1 } : { ...known, path };
    }
  }
  remember(host.db, worker.id, follow);
  const path = follow.path;
  if (path === null) return;
  const target = { host: device.sshAlias, socketDir: join(host.dataDir, "ssh"), env: host.runEnv };
  armRemoteTail(host.db, worker.id, target, path, follow.offset, (text, end) => {
    void serializeFollow(host.db, worker.id, () => {
      const current = follows.get(host.db)?.get(worker.id);
      if (current !== undefined && current.run === run && current.path === path) {
        applyAppended(host, worker.id, follower, current, { text, offset: end });
      }
      return Promise.resolve();
    }).catch(() => undefined);
  });
}

function applyAppended(host: LoopHost, workerId: string, follower: TranscriptFollower, follow: Follow, appended: Appended): void {
  const state = follower(follow.state, appended.text);
  const ids = storeTranscriptRows(host, workerId, follow.run, follow.ids, rowChanges(follow.state.rows, state.rows, follow.ids.length), true);
  const chunk = `${follow.state.rest}${appended.text}`;
  const limit = claudeLimitAfter(chunk, follow.limit, host.now());
  const error = claudeErrorAfter(chunk, follow.error, host.now());
  const worked = state.rows !== follow.state.rows || state.turnEnded !== follow.state.turnEnded || error !== follow.error;
  remember(host.db, workerId, {
    ...follow,
    offset: appended.offset,
    state,
    ids,
    limit,
    error,
    revision: worked ? follow.revision + 1 : follow.revision,
  });
}

export function takeTranscriptLimit(db: DatabaseSync, workerId: string): ClaudeLimit | null {
  const current = follows.get(db)?.get(workerId);
  if (current === undefined || current.limit === null) return null;
  remember(db, workerId, { ...current, limit: null });
  return current.limit;
}

export function transcriptTurnEnded(db: DatabaseSync, workerId: string): boolean {
  return follows.get(db)?.get(workerId)?.state.turnEnded === true;
}

export function transcriptApiError(db: DatabaseSync, workerId: string): string | null {
  return follows.get(db)?.get(workerId)?.error ?? null;
}

export function transcriptOffset(db: DatabaseSync, workerId: string): number {
  return follows.get(db)?.get(workerId)?.offset ?? 0;
}

export function transcriptActivity(db: DatabaseSync, workerId: string): number {
  return follows.get(db)?.get(workerId)?.revision ?? 0;
}

type TranscriptFollow = Follow;

export function knownTranscript(db: DatabaseSync, workerId: string, run: string): TranscriptFollow | null {
  const current = follows.get(db)?.get(workerId);
  return current === undefined || current.run !== run || current.path === null ? null : current;
}

export function moveTranscript(db: DatabaseSync, workerId: string, run: string, path: string, from: TranscriptFollow | null, size: number): void {
  closeTranscriptWatch(db, workerId);
  remember(
    db,
    workerId,
    from === null ? { run, path, misses: 0, offset: size, state: EMPTY_TRANSCRIPT, ids: [], limit: null, error: null, revision: 0 } : { ...from, run, path, limit: null, error: null },
  );
}

export function forgetTranscript(db: DatabaseSync, workerId: string): void {
  follows.get(db)?.delete(workerId);
  rememberTranscriptPath(db, workerId, null);
  closeTranscriptWatch(db, workerId);
  closeRemoteTail(db, workerId);
}

export function closeTranscriptFollows(db: DatabaseSync): void {
  closeRemoteTails(db);
}

async function modifiedSince(path: string, since: number): Promise<boolean> {
  try {
    return (await stat(path)).mtimeMs >= since;
  } catch {
    return false;
  }
}

async function locateTranscript(
  follow: Follow,
  place: TranscriptPlace,
  follower: TranscriptFollower,
  locate: () => Promise<TranscriptRun | null>,
): Promise<Follow> {
  if (follow.misses >= MISS_LIMIT) return follow;
  const run = await locate();
  if (run === null) return follow;
  const path = await findTranscript(place, follower, run);
  return path === null ? { ...follow, misses: follow.misses + 1 } : { ...follow, path };
}

function followOf(db: DatabaseSync, worker: Worker, run: string): Follow {
  const current = follows.get(db)?.get(worker.id);
  if (current !== undefined && current.run === run) return current;
  return { run, path: null, misses: 0, offset: 0, state: EMPTY_TRANSCRIPT, ids: storedIds(db, worker.transcript, run), limit: null, error: null, revision: 0 };
}

function remember(db: DatabaseSync, workerId: string, follow: Follow): void {
  const known = follows.get(db) ?? new Map<string, Follow>();
  follows.set(db, known);
  known.set(workerId, follow);
  rememberTranscriptPath(db, workerId, follow.path);
}

function storedIds(db: DatabaseSync, conversationId: string | null, run: string): readonly string[] {
  if (conversationId === null) return [];
  const rows = db
    .prepare(
      `SELECT id FROM messages
       WHERE conversation_id = ? AND json_extract(data, '$.extra.run') = ?
       ORDER BY seq`,
    )
    .all(conversationId, run);
  return rows.map((row) => text(row, "id"));
}

export function relayTranscriptRows(host: LoopHost, workerId: string, run: string, changes: readonly RowChange[]): void {
  if (changes.length === 0) return;
  const worker = readWorker(host.db, workerId);
  if (worker === null) return;
  storeTranscriptRows(host, workerId, run, storedIds(host.db, worker.transcript, run), changes, true);
}

export function storeTranscriptRows(
  host: LoopHost,
  workerId: string,
  run: string,
  stored: readonly string[],
  changes: readonly RowChange[],
  live = false,
): readonly string[] {
  if (changes.length === 0) return stored;
  const ids = withTransaction(host.db, () => {
    const worker = readWorker(host.db, workerId);
    if (worker === null) return stored;
    const now = host.now().toISOString();
    const conversationId = worker.transcript ?? openConversation(host.db, worker, now);
    const next = [...stored];
    let currentTurnId = latestTurnForRun(host.db, conversationId, run);
    for (const change of changes) {
      const id = change.type === "insert" ? randomUUID() : next[change.index];
      if (id === undefined) continue;
      if (change.type === "insert") {
        let messageId = id;
        if (change.row.kind === "user") {
          if (currentTurnId !== null) finishClaimedTurn(host.db, currentTurnId, now);
          currentTurnId = null;
          clearParkedClaims(host.db, workerId);
          insertRow(host.db, id, conversationId, run, change.row, now, null);
        } else if (change.row.kind === "assistant") {
          const claimed = claimStreamedAssistant(host.db, workerId, clipText(change.row.text));
          const turnId = claimed?.turnId ?? openTranscriptTurn(host.db, conversationId, now);
          if (currentTurnId !== null && currentTurnId !== turnId) {
            finishClaimedTurn(host.db, currentTurnId, now);
          }
          currentTurnId = turnId;
          messageId = claimed?.messageId ?? id;
          insertRow(host.db, messageId, conversationId, run, change.row, now, turnId);
        } else {
          insertRow(host.db, id, conversationId, run, change.row, now, currentTurnId);
        }
        next.push(messageId);
        appendEvent(host.db, { type: "message", ref: messageId, createdAt: now });
      } else if (change.row.kind === "step") {
        updateStep(host.db, id, stepOf(change.row, run));
        appendEvent(host.db, { type: "message", ref: id, createdAt: now });
      }
    }
    if (!live && currentTurnId !== null) finishClaimedTurn(host.db, currentTurnId, now);
    return next;
  });
  host.hub.flush();
  return ids;
}

function openConversation(db: DatabaseSync, worker: Worker, now: string): string {
  const id = randomUUID();
  db.prepare("INSERT INTO conversations (id, bot_id, kind, title, created_at) VALUES (?, ?, 'worker', ?, ?)").run(
    id,
    worker.bot,
    worker.title,
    now,
  );
  db.prepare("UPDATE workers SET transcript_conversation_id = ?, updated_at = ? WHERE id = ?").run(id, now, worker.id);
  appendEvent(db, { type: "conversation", ref: id, createdAt: now });
  appendEvent(db, { type: "worker", ref: worker.id, createdAt: now });
  return id;
}

function latestTurnForRun(db: DatabaseSync, conversationId: string, run: string): string | null {
  const row = db
    .prepare(
      `SELECT kind, turn_id FROM messages
       WHERE conversation_id = ? AND json_extract(data, '$.extra.run') = ?
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(conversationId, run);
  if (row === undefined || text(row, "kind") === "user") return null;
  return textOrNull(row, "turn_id");
}

function openTranscriptTurn(db: DatabaseSync, conversationId: string, now: string): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO turns (
      id, conversation_id, trigger, status, started_at, ended_at, attempts, error, queued
    ) VALUES (?, ?, 'worker-stream', 'done', ?, ?, '[]', NULL, 0)`,
  ).run(id, conversationId, now, now);
  appendEvent(db, { type: "turn", ref: id, createdAt: now });
  return id;
}

function stepOf(row: Extract<StoredRow, { kind: "step" }>, run: string): StepData {
  const args = row.arguments ?? "{}";
  const meta = deriveStepMeta({
    tool: row.tool,
    arguments: args,
    ...(row.purpose === undefined ? {} : { purpose: row.purpose }),
  });
  return {
    tool: row.tool,
    status: row.status,
    summary: row.summary,
    narration: null,
    callId: row.callId,
    arguments: args,
    batch: row.callId,
    ...(row.result === undefined ? {} : { result: row.result }),
    kind: row.stepKind ?? meta.kind,
    ...(meta.purpose === undefined ? {} : { purpose: meta.purpose }),
    extra: { run },
  };
}

function insertRow(
  db: DatabaseSync,
  id: string,
  conversationId: string,
  run: string,
  row: StoredRow,
  now: string,
  turnId: string | null,
): void {
  insertMessage(db, {
    id,
    conversationId,
    kind: row.kind,
    authorBotId: null,
    turnId,
    text: clipText(row.kind === "step" ? row.summary : row.text),
    data: row.kind === "step" ? stepOf(row, run) : { extra: { run } },
    createdAt: now,
    unread: false,
  });
}
