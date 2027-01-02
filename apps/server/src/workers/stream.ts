import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Worker } from "@chaeyn/classify-protocol";
import { clipText } from "../conversations/messages.js";
import { appendEvent, newestSeq, withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";
import type { Hub } from "../protocol/hub.js";
import { redactStoredText } from "../tools/redact.js";
import { readWorker } from "./workers.js";

export const WORKER_DELTA_MS = 50;

interface StreamHost {
  readonly db: DatabaseSync;
  readonly hub: Hub;
  readonly now: () => Date;
}

interface Draft {
  readonly workerId: string;
  readonly conversationId: string;
  readonly turnId: string;
  readonly messageId: string;
  readonly head: string | null;
  text: string;
  sent: string;
  lastEmit: number | null;
  timer: ReturnType<typeof setTimeout> | null;
}

interface Claim {
  readonly messageId: string;
  readonly turnId: string;
  readonly text: string;
  readonly loose: boolean;
}

const drafts = new WeakMap<DatabaseSync, Map<string, Draft>>();
const parked = new WeakMap<DatabaseSync, Map<string, Claim[]>>();

export function streamWorkerAssistant(host: StreamHost, workerId: string, fullText: string): void {
  const text = clipText(redactStoredText(fullText));
  if (text.length === 0) return;
  const known = draftMap(host.db);
  let draft = known.get(workerId);
  if (draft !== undefined && !text.startsWith(draft.text)) {
    parkDraft(host, draft);
    known.delete(workerId);
    draft = undefined;
  }
  if (draft === undefined) {
    const opened = openDraft(host, workerId, null);
    if (opened === null) return;
    draft = opened;
    known.set(workerId, draft);
  }
  if (text === draft.text) return;
  draft.text = text;
  scheduleDelta(host, draft);
}

export function streamWorkerDraft(host: StreamHost, workerId: string, head: string, fullText: string): void {
  const text = clipText(redactStoredText(fullText));
  if (text.length === 0) return;
  const known = draftMap(host.db);
  let draft = known.get(workerId);
  if (draft !== undefined && draft.head !== head && !text.startsWith(draft.text)) {
    parkDraft(host, draft);
    known.delete(workerId);
    draft = undefined;
  }
  if (draft === undefined) {
    const opened = openDraft(host, workerId, head);
    if (opened === null) return;
    draft = opened;
    known.set(workerId, draft);
  }
  if (text === draft.text || !text.startsWith(draft.text)) return;
  draft.text = text;
  scheduleDelta(host, draft);
}

export function hasWorkerDraft(db: DatabaseSync, workerId: string): boolean {
  return draftMap(db).has(workerId) || (parkedMap(db).get(workerId)?.length ?? 0) > 0;
}

export function closeWorkerStreams(db: DatabaseSync): void {
  for (const draft of drafts.get(db)?.values() ?? []) clearTimer(draft);
  drafts.delete(db);
  parked.delete(db);
}

export function claimStreamedAssistant(db: DatabaseSync, workerId: string, text: string): { messageId: string; turnId: string } | null {
  const known = draftMap(db);
  const draft = known.get(workerId);
  const waiting = parkedMap(db).get(workerId);
  const loose = waiting?.findIndex((item) => item.loose) ?? -1;
  if (waiting !== undefined && loose >= 0) {
    const [claimed] = waiting.splice(loose, 1);
    if (claimed !== undefined) return { messageId: claimed.messageId, turnId: claimed.turnId };
  }
  if (draft !== undefined && draft.head !== null) {
    clearTimer(draft);
    known.delete(workerId);
    return { messageId: draft.messageId, turnId: draft.turnId };
  }
  if (draft !== undefined && draft.text.length > 0 && text.startsWith(draft.text)) {
    clearTimer(draft);
    known.delete(workerId);
    return { messageId: draft.messageId, turnId: draft.turnId };
  }
  if (waiting === undefined) return null;
  const index = waiting.findIndex((item) => item.text === text);
  if (index < 0) return null;
  const [claimed] = waiting.splice(index, 1);
  return claimed === undefined ? null : { messageId: claimed.messageId, turnId: claimed.turnId };
}

export function clearParkedClaims(db: DatabaseSync, workerId: string): void {
  parkedMap(db).delete(workerId);
}

export function finishClaimedTurn(db: DatabaseSync, turnId: string, now: string): boolean {
  const updated = db
    .prepare(
      `UPDATE turns
       SET status = 'done', ended_at = ?, partial_message_id = NULL, partial_text = NULL
       WHERE id = ? AND status = 'running'`,
    )
    .run(now, turnId);
  if (Number(updated.changes) === 0) return false;
  appendEvent(db, { type: "turn", ref: turnId, createdAt: now });
  return true;
}

function finishedWorkerStreamTurnIds(db: DatabaseSync): string[] {
  return db
    .prepare(
      `SELECT turns.id AS id FROM turns
       WHERE turns.trigger = 'worker-stream' AND turns.status = 'running' AND turns.queued = 0
         AND NOT EXISTS (
           SELECT 1 FROM workers
           WHERE workers.transcript_conversation_id = turns.conversation_id
             AND workers.status = 'running'
         )`,
    )
    .all()
    .map((row) => text(row, "id"));
}

export function closeFinishedWorkerStreamTurns(db: DatabaseSync, now: string): number {
  if (finishedWorkerStreamTurnIds(db).length === 0) return 0;
  return withTransaction(db, () => {
    let closed = 0;
    for (const id of finishedWorkerStreamTurnIds(db)) {
      if (finishClaimedTurn(db, id, now)) closed += 1;
    }
    return closed;
  });
}

export function cancelWorkerStream(db: DatabaseSync, workerId: string, now: string): void {
  const draft = draftMap(db).get(workerId);
  if (draft !== undefined) clearTimer(draft);
  draftMap(db).delete(workerId);
  const waiting = parkedMap(db).get(workerId) ?? [];
  parkedMap(db).delete(workerId);
  const turns = new Set<string>(waiting.map((item) => item.turnId));
  if (draft !== undefined) turns.add(draft.turnId);
  const worker = readWorker(db, workerId);
  if (worker?.transcript != null) {
    const running = db
      .prepare("SELECT id FROM turns WHERE conversation_id = ? AND status = 'running'")
      .all(worker.transcript);
    for (const row of running) turns.add(text(row, "id"));
  }
  for (const turnId of turns) finishClaimedTurn(db, turnId, now);
}

export function applyWorkerDeltas(host: StreamHost, deltas: readonly { worker: string; tmux: string; text: string }[] | undefined): void {
  if (deltas === undefined) return;
  for (const delta of deltas) {
    const worker = readWorker(host.db, delta.worker);
    if (worker === null || worker.tmux !== delta.tmux) continue;
    streamWorkerAssistant(host, delta.worker, delta.text);
  }
}

function openDraft(host: StreamHost, workerId: string, head: string | null): Draft | null {
  const now = host.now().toISOString();
  const draft = withTransaction(host.db, (): Draft | null => {
    const worker = readWorker(host.db, workerId);
    if (worker === null) return null;
    const conversationId = worker.transcript ?? openConversation(host.db, worker, now);
    const running = host.db
      .prepare("SELECT id FROM turns WHERE conversation_id = ? AND trigger = 'worker-stream' AND status = 'running'")
      .all(conversationId);
    for (const row of running) finishClaimedTurn(host.db, text(row, "id"), now);
    const turnId = randomUUID();
    const messageId = randomUUID();
    host.db
      .prepare(
        `INSERT INTO turns (
          id, conversation_id, trigger, status, started_at, ended_at, attempts, error, queued
        ) VALUES (?, ?, 'worker-stream', 'running', ?, NULL, '[]', NULL, 0)`,
      )
      .run(turnId, conversationId, now);
    appendEvent(host.db, { type: "turn", ref: turnId, createdAt: now });
    return { workerId, conversationId, turnId, messageId, head, text: "", sent: "", lastEmit: null, timer: null };
  });
  if (draft !== null) host.hub.flush();
  return draft;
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

function scheduleDelta(host: StreamHost, draft: Draft): void {
  if (draft.timer !== null) return;
  const wait = draft.lastEmit === null ? 0 : Math.max(0, WORKER_DELTA_MS - (Date.now() - draft.lastEmit));
  draft.timer = setTimeout(() => {
    draft.timer = null;
    emitDelta(host, draft.workerId);
    const current = draftMap(host.db).get(draft.workerId);
    if (current !== undefined && current.text !== current.sent) scheduleDelta(host, current);
  }, wait);
  draft.timer.unref();
}

function emitDelta(host: StreamHost, workerId: string): void {
  const draft = draftMap(host.db).get(workerId);
  if (draft === undefined) return;
  if (!draft.text.startsWith(draft.sent)) draft.sent = "";
  const piece = draft.text.slice(draft.sent.length);
  if (piece.length === 0) return;
  const next = draft.sent + piece;
  const updated = host.db
    .prepare("UPDATE turns SET partial_message_id = ?, partial_text = ? WHERE id = ? AND status = 'running'")
    .run(draft.messageId, next, draft.turnId);
  if (Number(updated.changes) === 0) {
    clearTimer(draft);
    draftMap(host.db).delete(workerId);
    return;
  }
  draft.sent = next;
  draft.lastEmit = Date.now();
  host.hub.pass({
    event: "message.delta",
    seq: newestSeq(host.db),
    data: { conversation: draft.conversationId, turn: draft.turnId, message: draft.messageId, text: piece },
  });
}

function parkDraft(host: StreamHost, draft: Draft): void {
  clearTimer(draft);
  finishClaimedTurn(host.db, draft.turnId, host.now().toISOString());
  const waiting = parkedMap(host.db).get(draft.workerId) ?? [];
  waiting.push({ messageId: draft.messageId, turnId: draft.turnId, text: draft.text, loose: draft.head !== null });
  parkedMap(host.db).set(draft.workerId, waiting);
  host.hub.flush();
}

function clearTimer(draft: Draft): void {
  if (draft.timer === null) return;
  clearTimeout(draft.timer);
  draft.timer = null;
}

function draftMap(db: DatabaseSync): Map<string, Draft> {
  const known = drafts.get(db) ?? new Map<string, Draft>();
  drafts.set(db, known);
  return known;
}

function parkedMap(db: DatabaseSync): Map<string, Claim[]> {
  const known = parked.get(db) ?? new Map<string, Claim[]>();
  parked.set(db, known);
  return known;
}
