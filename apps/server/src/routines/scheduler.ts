import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  parse,
  routineRun as routineRunSchema,
  schedule as scheduleSchema,
  type Params,
  type RoutineRun,
  type Schedule,
} from "@chaeyn/classify-protocol";
import { insertMessage } from "../conversations/messages.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { int, json, text, textOrNull, type Row } from "../db/rows.js";
import { finishHookTurn } from "../hooks/runs.js";
import { writeTurnNotice } from "../loop/notice.js";
import { setRoutineFinisher, startTurn, type LoopHost } from "../loop/engine.js";
import { MethodError } from "../protocol/errors.js";
import { recordSkippedCall } from "../usage/skipped.js";
import { fireDueWakes, nextWakeAt, skipMissedCheckIns } from "../wakes/wakes.js";
import type { Caller } from "../protocol/dispatch.js";
import { shellPrecheck, type RunPrecheck } from "./precheck.js";
import { nextRun } from "./schedule.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const KEY_LIMIT = 256;
const PAUSE_AFTER_FAILURES = 5;

interface Timer {
  unref(): void;
  cancel(): void;
}

type Later = (ms: number, run: () => void) => Timer;

export interface SchedulerJob {
  readonly name: string;
  next(): Date | null;
  run(): void;
}

interface Session {
  readonly host: LoopHost;
  readonly later: Later;
  readonly jobs: readonly SchedulerJob[];
  readonly paused: () => boolean;
  readonly precheck: RunPrecheck;
  timer: Timer | null;
  stopped: boolean;
}

interface Claim {
  readonly nextRunAt: string | null;
  readonly expected: string;
}

interface Begun {
  readonly id: string;
  readonly fresh: boolean;
}

interface RoutineEnd {
  readonly turnId: string;
  readonly routineId?: string;
  readonly outcome: "done" | "error" | "quiet";
  readonly card: string | null;
  readonly answer?: string;
}

const sessions = new WeakMap<DatabaseSync, Session>();
const runKeys = new WeakMap<DatabaseSync, Map<string, string>>();

export function startScheduler(
  host: LoopHost,
  later?: Later,
  jobs: readonly SchedulerJob[] = [],
  paused: () => boolean = () => false,
  precheck: RunPrecheck = shellPrecheck(host.dataDir),
): () => void {
  const existing = sessions.get(host.db);
  if (existing !== undefined && !existing.stopped) {
    return () => {
      stopSession(existing);
    };
  }
  setRoutineFinisher((db, nowIso, end) => {
    finishRoutineTurn(db, nowIso, end);
    finishHookTurn(db, nowIso, end);
  });
  const session: Session = {
    host,
    later: later ?? defaultLater,
    jobs,
    paused,
    precheck,
    timer: null,
    stopped: false,
  };
  sessions.set(host.db, session);
  reconcileOrphans(host.db, host.now().toISOString());
  skipMissedCheckIns(host.db, host.now());
  catchUp(session);
  arm(session);
  host.hub.flush();
  return () => {
    stopSession(session);
  };
}

export function noteSchedule(db: DatabaseSync): void {
  const session = sessions.get(db);
  if (session === undefined || session.stopped) return;
  catchUp(session);
  arm(session);
}

export function runRoutine(host: LoopHost, caller: Caller, params: Params<"routine.run">): RoutineRun {
  const remembered = runKeys.get(host.db)?.get(params.key);
  if (remembered !== undefined) {
    const run = readRoutineRun(host.db, remembered);
    if (run === null) throw new MethodError("not_found", `no run ${remembered}`);
    assertOwnRun(host.db, caller, run.routine);
    return run;
  }
  const row = host.db
    .prepare("SELECT id, bot_id, prompt, schedule, enabled, next_run_at FROM routines WHERE id = ?")
    .get(params.id);
  if (row === undefined) throw new MethodError("not_found", `no routine ${params.id}`);
  const botId = text(row, "bot_id");
  assertOwnBot(caller, botId);
  const now = host.now();
  const nowIso = now.toISOString();
  const nextAt = textOrNull(row, "next_run_at");
  const claim =
    int(row, "enabled") === 1 && nextAt !== null && Date.parse(nextAt) <= now.getTime()
      ? { nextRunAt: advance(readSchedule(row), now), expected: nextAt }
      : null;
  const begun = beginRun(host.db, params.id, nowIso, claim);
  if (begun === null) {
    const running = runningRun(host.db, params.id);
    if (running === null) throw new MethodError("conflict", "the routine changed");
    remember(host.db, params.key, running.id);
    return running;
  }
  if (begun.fresh) launch(host, botId, params.id, text(row, "prompt"), begun, true);
  const run = mustRun(host.db, begun.id);
  remember(host.db, params.key, run.id);
  return run;
}

export function readRoutineRun(db: DatabaseSync, id: string): RoutineRun | null {
  const row = db
    .prepare("SELECT id, routine_id, status, card_message_id, started_at, ended_at FROM routine_runs WHERE id = ?")
    .get(id);
  return row === undefined ? null : toRun(row);
}

function finishRoutineTurn(db: DatabaseSync, nowIso: string, end: RoutineEnd): void {
  withTransaction(db, () => {
    const routineId = routineOf(db, end);
    if (routineId === null) return;
    const row = db
      .prepare(
        "SELECT id FROM routine_runs WHERE routine_id = ? AND status = 'running' ORDER BY started_at, id LIMIT 1",
      )
      .get(routineId);
    if (row === undefined) return;
    const runId = text(row, "id");
    const updated = db
      .prepare(
        "UPDATE routine_runs SET status = ?, card_message_id = ?, answer = ?, ended_at = ? WHERE id = ? AND status = 'running'",
      )
      .run(end.outcome, end.card, end.answer ?? null, nowIso, runId);
    if (Number(updated.changes) === 0) return;
    appendEvent(db, { type: "routine.run", ref: runId, createdAt: nowIso });
    appendEvent(db, { type: "routine", ref: routineId, createdAt: nowIso });
    if (end.outcome === "error") countFailure(db, routineId, nowIso);
    else db.prepare("UPDATE routines SET failures = 0 WHERE id = ?").run(routineId);
  });
}

function countFailure(db: DatabaseSync, routineId: string, nowIso: string): void {
  db.prepare("UPDATE routines SET failures = failures + 1 WHERE id = ?").run(routineId);
  const row = db.prepare("SELECT bot_id, name, failures, enabled FROM routines WHERE id = ?").get(routineId);
  if (row === undefined || int(row, "enabled") === 0 || int(row, "failures") < PAUSE_AFTER_FAILURES) return;
  db.prepare("UPDATE routines SET enabled = 0, next_run_at = NULL WHERE id = ?").run(routineId);
  const conversationId = mainConversation(db, text(row, "bot_id"));
  const messageId = randomUUID();
  insertMessage(db, {
    id: messageId,
    conversationId,
    kind: "event",
    authorBotId: null,
    turnId: null,
    text: `Routine paused after ${String(PAUSE_AFTER_FAILURES)} failures in a row: ${text(row, "name")}. Turn it back on in Activity when it is fixed.`,
    data: { type: "routine-paused", routine: routineId, routineName: text(row, "name") },
    createdAt: nowIso,
    unread: true,
  });
  appendEvent(db, { type: "message", ref: messageId, createdAt: nowIso });
  writeTurnNotice(db, conversationId, messageId, nowIso);
}

function stopSession(session: Session): void {
  session.stopped = true;
  session.timer?.cancel();
  session.timer = null;
}

function catchUp(session: Session): void {
  if (session.paused()) return;
  const now = session.host.now();
  const nowIso = now.toISOString();
  const rows = session.host.db
    .prepare(
      `SELECT id, bot_id, prompt, schedule, next_run_at, precheck FROM routines
       WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
       ORDER BY next_run_at, id`,
    )
    .all(nowIso);
  for (const row of rows) {
    const late = now.getTime() - Date.parse(text(row, "next_run_at"));
    if (late >= HOUR_MS) skipRoutine(session, row, nowIso);
    else fireDue(session, row, now, nowIso);
  }
  fireDueWakes(session.host);
  for (const job of session.jobs) {
    const due = job.next();
    if (due !== null && due.getTime() <= now.getTime()) job.run();
  }
}

function arm(session: Session): void {
  session.timer?.cancel();
  session.timer = null;
  if (session.stopped || session.paused()) return;
  const nowIso = session.host.now().toISOString();
  const row = session.host.db
    .prepare(
      `SELECT next_run_at FROM routines
       WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at > ?
       ORDER BY next_run_at, id LIMIT 1`,
    )
    .get(nowIso);
  const times = row === undefined ? [] : [Date.parse(text(row, "next_run_at"))];
  const wakeAt = nextWakeAt(session.host.db, nowIso);
  if (wakeAt !== null) times.push(Date.parse(wakeAt));
  for (const job of session.jobs) {
    const due = job.next();
    if (due !== null) times.push(due.getTime());
  }
  if (times.length === 0) return;
  const wait = Math.min(DAY_MS, Math.max(0, Math.min(...times) - session.host.now().getTime()));
  const handle = session.later(wait, () => {
    session.timer = null;
    if (session.stopped) return;
    catchUp(session);
    arm(session);
  });
  handle.unref();
  session.timer = handle;
}

function fireDue(session: Session, row: Row, now: Date, nowIso: string): void {
  const routineId = text(row, "id");
  const begun = beginRun(session.host.db, routineId, nowIso, {
    nextRunAt: advance(readSchedule(row), now),
    expected: text(row, "next_run_at"),
  });
  const botId = text(row, "bot_id");
  const prompt = text(row, "prompt");
  const command = textOrNull(row, "precheck");
  if (begun === null || !begun.fresh || command === null) {
    launch(session.host, botId, routineId, prompt, begun, false);
    return;
  }
  void session.precheck(command, botId).then((verdict) => {
    if (verdict === "skip") finishSkipped(session.host, routineId, botId, begun.id);
    else launch(session.host, botId, routineId, prompt, begun, false);
  });
}

function finishSkipped(host: LoopHost, routineId: string, botId: string, runId: string): void {
  const nowIso = host.now().toISOString();
  const wrote = withTransaction(host.db, () => {
    const updated = host.db
      .prepare("UPDATE routine_runs SET status = 'skipped', ended_at = ? WHERE id = ? AND status = 'running'")
      .run(nowIso, runId);
    if (Number(updated.changes) === 0) return false;
    recordSkippedCall(host.db, { kind: "routine", botId, routineId, createdAt: nowIso });
    appendEvent(host.db, { type: "routine.run", ref: runId, createdAt: nowIso });
    appendEvent(host.db, { type: "routine", ref: routineId, createdAt: nowIso });
    return true;
  });
  if (wrote) host.hub.flush();
}

function skipRoutine(session: Session, row: Row, nowIso: string): void {
  const routineId = text(row, "id");
  const expected = text(row, "next_run_at");
  const advanced = advance(readSchedule(row), session.host.now());
  const runId = randomUUID();
  const wrote = withTransaction(session.host.db, () => {
    const updated = session.host.db
      .prepare("UPDATE routines SET next_run_at = ? WHERE id = ? AND enabled = 1 AND next_run_at = ?")
      .run(advanced, routineId, expected);
    if (Number(updated.changes) === 0) return false;
    session.host.db
      .prepare(
        `INSERT INTO routine_runs (id, routine_id, status, card_message_id, started_at, ended_at)
         VALUES (?, ?, 'skipped', NULL, ?, ?)`,
      )
      .run(runId, routineId, nowIso, nowIso);
    appendEvent(session.host.db, { type: "routine.run", ref: runId, createdAt: nowIso });
    return true;
  });
  if (wrote) session.host.hub.flush();
}

function beginRun(db: DatabaseSync, routineId: string, nowIso: string, claim: Claim | null): Begun | null {
  return withTransaction(db, () => {
    const running = db
      .prepare(
        "SELECT id FROM routine_runs WHERE routine_id = ? AND status = 'running' ORDER BY started_at, id LIMIT 1",
      )
      .get(routineId);
    if (running !== undefined) return { id: text(running, "id"), fresh: false };
    if (claim === null) {
      db.prepare("UPDATE routines SET last_run_at = ? WHERE id = ?").run(nowIso, routineId);
    } else {
      const updated = db
        .prepare("UPDATE routines SET last_run_at = ?, next_run_at = ? WHERE id = ? AND enabled = 1 AND next_run_at = ?")
        .run(nowIso, claim.nextRunAt, routineId, claim.expected);
      if (Number(updated.changes) === 0) return null;
    }
    const id = randomUUID();
    db.prepare(
      `INSERT INTO routine_runs (id, routine_id, status, card_message_id, started_at, ended_at)
       VALUES (?, ?, 'running', NULL, ?, NULL)`,
    ).run(id, routineId, nowIso);
    appendEvent(db, { type: "routine.run", ref: id, createdAt: nowIso });
    return { id, fresh: true };
  });
}

function launch(
  host: LoopHost,
  botId: string,
  routineId: string,
  prompt: string,
  begun: Begun | null,
  rethrow: boolean,
): void {
  if (begun === null || !begun.fresh) return;
  try {
    const conversationId = mainConversation(host.db, botId);
    host.hub.flush();
    startTurn(host, { conversationId, trigger: "routine", routineId, prompt });
  } catch (error) {
    finishRoutineTurn(host.db, host.now().toISOString(), { turnId: "", routineId, outcome: "error", card: null });
    if (rethrow) throw error;
  }
}

function reconcileOrphans(db: DatabaseSync, nowIso: string): void {
  const rows = db.prepare("SELECT id, routine_id FROM routine_runs WHERE status = 'running'").all();
  for (const row of rows) {
    const live = db
      .prepare("SELECT 1 FROM turns WHERE routine_id = ? AND status = 'running' LIMIT 1")
      .get(text(row, "routine_id"));
    if (live !== undefined) continue;
    const runId = text(row, "id");
    withTransaction(db, () => {
      const updated = db
        .prepare(
          "UPDATE routine_runs SET status = 'error', card_message_id = NULL, ended_at = ? WHERE id = ? AND status = 'running'",
        )
        .run(nowIso, runId);
      if (Number(updated.changes) === 0) return;
      appendEvent(db, { type: "routine.run", ref: runId, createdAt: nowIso });
      appendEvent(db, { type: "routine", ref: text(row, "routine_id"), createdAt: nowIso });
    });
  }
}

function routineOf(db: DatabaseSync, end: RoutineEnd): string | null {
  if (end.turnId.length > 0) {
    const turn = db.prepare("SELECT routine_id FROM turns WHERE id = ?").get(end.turnId);
    if (turn !== undefined) return textOrNull(turn, "routine_id");
  }
  return end.routineId ?? null;
}

function runningRun(db: DatabaseSync, routineId: string): RoutineRun | null {
  const row = db
    .prepare("SELECT id FROM routine_runs WHERE routine_id = ? AND status = 'running' ORDER BY started_at, id LIMIT 1")
    .get(routineId);
  return row === undefined ? null : readRoutineRun(db, text(row, "id"));
}

function mustRun(db: DatabaseSync, id: string): RoutineRun {
  const run = readRoutineRun(db, id);
  if (run === null) throw new Error("routine run insert did not return a row");
  return run;
}

function advance(schedule: Schedule, now: Date): string | null {
  if (schedule.kind === "once") return null;
  if (schedule.kind === "weekly") return nextRun(schedule, new Date(now.getTime() + 1));
  return nextRun(schedule, now);
}

function mainConversation(db: DatabaseSync, botId: string): string {
  const row = db
    .prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main' ORDER BY created_at, id LIMIT 1")
    .get(botId);
  if (row === undefined) throw new MethodError("not_found", `no main conversation for ${botId}`);
  return text(row, "id");
}

function readSchedule(row: Row): Schedule {
  const parsed = parse(scheduleSchema, json(row, "schedule"));
  if (!parsed.ok) throw new Error("stored schedule does not match the protocol");
  return parsed.value;
}

function toRun(row: Row): RoutineRun {
  const parsed = parse(routineRunSchema, {
    id: text(row, "id"),
    routine: text(row, "routine_id"),
    status: text(row, "status"),
    card: textOrNull(row, "card_message_id"),
    startedAt: text(row, "started_at"),
    endedAt: textOrNull(row, "ended_at"),
  });
  if (!parsed.ok) throw new Error("stored routine run does not match the protocol");
  return parsed.value;
}

function assertOwnRun(db: DatabaseSync, caller: Caller, routineId: string): void {
  const row = db.prepare("SELECT bot_id FROM routines WHERE id = ?").get(routineId);
  if (row === undefined) return;
  assertOwnBot(caller, text(row, "bot_id"));
}

function assertOwnBot(caller: Caller, botId: string): void {
  if (caller.kind === "bot" && caller.botId !== botId) {
    throw new MethodError("forbidden", "a bot can only use its own routines");
  }
}

function remember(db: DatabaseSync, key: string, id: string): void {
  const keys = runKeys.get(db) ?? new Map<string, string>();
  if (!runKeys.has(db)) runKeys.set(db, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, id);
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
