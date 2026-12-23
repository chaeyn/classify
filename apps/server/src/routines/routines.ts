import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { parse, routine as routineSchema, type Params, type Routine, type Schedule, type Schema } from "@chaeyn/classify-protocol";
import type { Caller } from "../protocol/dispatch.js";
import { readBot } from "../bots/bots.js";
import { insertMessage } from "../conversations/messages.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { int, json, text, textOrNull, type Row } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import { noteSchedule } from "./scheduler.js";
import { canonicalize, nextRun } from "./schedule.js";

const KEY_LIMIT = 256;
const MIN_EVERY_MINUTES = 5;
const MAX_ROUTINES_PER_BOT = 20;
const updateKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const deleteKeys = new WeakMap<DatabaseSync, Map<string, string>>();

const COLUMNS = "id, bot_id, name, prompt, schedule, enabled, last_run_at, next_run_at, created_at, model_tier, precheck";

export function listRoutinesFor(db: DatabaseSync, caller: Caller, bot: string | undefined): { routines: Routine[] } {
  if (caller.kind === "bot") {
    if (bot !== undefined && bot !== caller.botId) throw ownBot();
    return { routines: listRoutines(db, caller.botId) };
  }
  return { routines: listRoutines(db, bot) };
}

export function insertRoutineRow(
  db: DatabaseSync,
  input: {
    readonly id: string;
    readonly botId: string;
    readonly name: string;
    readonly prompt: string;
    readonly schedule: Schedule;
    readonly enabled: boolean;
    readonly createdAt: string;
    readonly now: Date;
    readonly tier?: string | null;
    readonly precheck?: string | null;
  },
): void {
  const schedule = canonicalize(input.schedule);
  db.prepare(
    `INSERT INTO routines (
      id, bot_id, name, prompt, schedule, enabled, last_run_at, next_run_at, created_at, model_tier, precheck
    ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.botId,
    input.name,
    input.prompt,
    JSON.stringify(schedule),
    input.enabled ? 1 : 0,
    input.enabled ? nextRun(schedule, input.now) : null,
    input.createdAt,
    input.tier ?? null,
    input.precheck ?? null,
  );
}

export function createRoutine(db: DatabaseSync, caller: Caller, params: Params<"routine.create">, now: Date): Routine {
  const created = withTransaction(db, () => {
    const existing = readRoutine(db, params.id);
    if (existing !== null) {
      assertOwn(caller, existing.bot);
      return existing;
    }
    assertOwn(caller, params.bot);
    assertPrecheckAllowed(caller, params.precheck);
    if (readBot(db, params.bot) === null) throw new MethodError("not_found", `no bot ${params.bot}`);
    assertEveryInterval(params.schedule);
    const count = db.prepare("SELECT count(*) AS n FROM routines WHERE bot_id = ?").get(params.bot);
    if (count !== undefined && int(count, "n") >= MAX_ROUTINES_PER_BOT) {
      throw new MethodError("conflict", `a bot can have at most ${String(MAX_ROUTINES_PER_BOT)} routines`);
    }
    const conversationId = mainConversation(db, params.bot);
    const enabled = params.enabled ?? true;
    const createdAt = now.toISOString();
    insertRoutineRow(db, {
      id: params.id,
      botId: params.bot,
      name: params.name,
      prompt: params.prompt,
      schedule: params.schedule,
      enabled,
      createdAt,
      now,
      tier: params.tier ?? null,
      precheck: params.precheck ?? null,
    });
    writeNote(db, conversationId, "created", params.name, createdAt);
    appendEvent(db, { type: "routine", ref: params.id, createdAt });
    const stored = readRoutine(db, params.id);
    if (stored === null) throw new Error("routine insert did not return a row");
    return stored;
  });
  noteSchedule(db);
  return created;
}

export function updateRoutine(db: DatabaseSync, caller: Caller, params: Params<"routine.update">, now: Date): Routine {
  const remembered = updateKeys.get(db)?.get(params.key);
  if (remembered !== undefined) {
    const routine = readRoutine(db, remembered);
    if (routine === null) throw new MethodError("not_found", `no routine ${remembered}`);
    assertOwn(caller, routine.bot);
    return routine;
  }
  const routine = withTransaction(db, () => {
    const current = readRoutine(db, params.id);
    if (current === null) throw new MethodError("not_found", `no routine ${params.id}`);
    assertOwn(caller, current.bot);
    assertPrecheckAllowed(caller, params.precheck);
    if (params.schedule !== undefined && params.schedule.kind !== current.schedule.kind) {
      throw new MethodError("invalid_params", "an edit keeps the schedule kind");
    }
    if (params.schedule !== undefined) assertEveryInterval(params.schedule);
    const schedule = params.schedule === undefined ? current.schedule : canonicalize(params.schedule);
    const enabled = params.enabled ?? current.enabled;
    const name = params.name ?? current.name;
    const prompt = params.prompt ?? current.prompt;
    const tier = params.tier === undefined ? current.tier ?? null : params.tier;
    const precheck = params.precheck === undefined ? current.precheck ?? null : params.precheck;
    const same =
      name === current.name &&
      (current.precheck ?? null) === precheck &&
      prompt === current.prompt &&
      enabled === current.enabled &&
      (current.tier ?? null) === tier &&
      JSON.stringify(schedule) === JSON.stringify(current.schedule);
    if (!same) {
      const createdAt = now.toISOString();
      const next =
        params.schedule !== undefined || params.enabled !== undefined ? due(schedule, enabled, now) : current.nextRunAt;
      db.prepare(
        "UPDATE routines SET name = ?, prompt = ?, schedule = ?, enabled = ?, next_run_at = ?, model_tier = ?, precheck = ?, failures = CASE WHEN ? = 1 AND enabled = 0 THEN 0 ELSE failures END WHERE id = ?",
      ).run(
        name,
        prompt,
        JSON.stringify(schedule),
        enabled ? 1 : 0,
        next,
        tier,
        precheck,
        enabled ? 1 : 0,
        current.id,
      );
      writeNote(db, mainConversation(db, current.bot), "changed", name, createdAt);
      appendEvent(db, { type: "routine", ref: current.id, createdAt });
    }
    const stored = readRoutine(db, current.id);
    if (stored === null) throw new Error("routine update did not return a row");
    return stored;
  });
  remember(updateKeys, db, params.key, routine.id);
  noteSchedule(db);
  return routine;
}

export function deleteRoutine(db: DatabaseSync, caller: Caller, params: Params<"routine.delete">, now: Date): void {
  if (deleteKeys.get(db)?.get(params.key) === params.id) return;
  withTransaction(db, () => {
    const current = readRoutine(db, params.id);
    if (current === null) throw new MethodError("not_found", `no routine ${params.id}`);
    assertOwn(caller, current.bot);
    const createdAt = now.toISOString();
    writeNote(db, mainConversation(db, current.bot), "deleted", current.name, createdAt);
    db.prepare("DELETE FROM routines WHERE id = ?").run(current.id);
    appendEvent(db, { type: "routine", ref: current.id, createdAt });
  });
  remember(deleteKeys, db, params.key, params.id);
  noteSchedule(db);
}

export function readRoutine(db: DatabaseSync, id: string): Routine | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM routines WHERE id = ?`).get(id);
  return row === undefined ? null : toRoutine(db, row);
}

function listRoutines(db: DatabaseSync, botId: string | undefined): Routine[] {
  if (botId !== undefined && readBot(db, botId) === null) throw new MethodError("not_found", `no bot ${botId}`);
  const rows =
    botId === undefined
      ? db.prepare(`SELECT ${COLUMNS} FROM routines ORDER BY name, id`).all()
      : db.prepare(`SELECT ${COLUMNS} FROM routines WHERE bot_id = ? ORDER BY name, id`).all(botId);
  return rows.map((row) => toRoutine(db, row));
}

function assertPrecheckAllowed(caller: Caller, precheck: string | null | undefined): void {
  if (caller.kind === "bot" && precheck !== undefined) {
    throw new MethodError("forbidden", "only a person can set a routine's pre-check command");
  }
}

function assertEveryInterval(schedule: Schedule): void {
  if (schedule.kind === "every" && schedule.minutes < MIN_EVERY_MINUTES) {
    throw new MethodError("invalid_params", `a routine runs at most every ${String(MIN_EVERY_MINUTES)} minutes`);
  }
}

function due(schedule: Schedule, enabled: boolean, now: Date): string | null {
  if (!enabled) return null;
  return nextRun(schedule, now);
}

function writeNote(
  db: DatabaseSync,
  conversationId: string,
  action: "created" | "changed" | "deleted",
  name: string,
  createdAt: string,
): void {
  const id = randomUUID();
  const label =
    action === "created" ? "Routine created" : action === "changed" ? "Routine changed" : "Routine deleted";
  insertMessage(db, {
    id,
    conversationId,
    kind: "event",
    authorBotId: null,
    turnId: null,
    text: `${label}: ${name}`,
    data: { type: "routine" },
    createdAt,
    unread: false,
  });
  appendEvent(db, { type: "message", ref: id, createdAt });
}

function mainConversation(db: DatabaseSync, botId: string): string {
  const row = db
    .prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main' ORDER BY created_at, id LIMIT 1")
    .get(botId);
  if (row === undefined) throw new MethodError("not_found", `no main conversation for ${botId}`);
  return text(row, "id");
}

function assertOwn(caller: Caller, botId: string): void {
  if (caller.kind === "bot" && caller.botId !== botId) throw ownBot();
}

function ownBot(): MethodError {
  return new MethodError("forbidden", "a bot can only use its own routines");
}

function toRoutine(db: DatabaseSync, row: Row): Routine {
  const lastRun = lastRunOf(db, text(row, "id"));
  return stored(routineSchema, {
    id: text(row, "id"),
    bot: text(row, "bot_id"),
    name: text(row, "name"),
    prompt: text(row, "prompt"),
    schedule: json(row, "schedule"),
    enabled: int(row, "enabled") === 1,
    lastRunAt: textOrNull(row, "last_run_at"),
    nextRunAt: textOrNull(row, "next_run_at"),
    ...(lastRun === null ? {} : { lastRun }),
    ...tierField(textOrNull(row, "model_tier")),
    ...precheckField(textOrNull(row, "precheck")),
  });
}

function precheckField(value: string | null): { precheck: string } | Record<string, never> {
  return value === null ? {} : { precheck: value };
}

function tierField(value: string | null): { tier: "default" | "fast" | "standard" | "deep" | "visual" } | Record<string, never> {
  if (value === null) return {};
  if (value === "default" || value === "fast" || value === "standard" || value === "deep" || value === "visual") {
    return { tier: value };
  }
  throw new Error("stored model_tier does not match the protocol");
}

function lastRunOf(db: DatabaseSync, routineId: string): { readonly at: string; readonly result: "ok" | "failed" | "quiet" } | null {
  const row = db
    .prepare(
      `SELECT status, ended_at FROM routine_runs
       WHERE routine_id = ? AND ended_at IS NOT NULL AND status IN ('done', 'error', 'quiet')
       ORDER BY ended_at DESC LIMIT 1`,
    )
    .get(routineId);
  if (row === undefined) return null;
  const result = lastRunResult(text(row, "status"));
  if (result === null) return null;
  return { at: text(row, "ended_at"), result };
}

function lastRunResult(status: string): "ok" | "failed" | "quiet" | null {
  if (status === "done") return "ok";
  if (status === "error") return "failed";
  if (status === "quiet") return "quiet";
  return null;
}

function stored(schema: Schema<Routine>, value: unknown): Routine {
  const parsed = parse(schema, value);
  if (!parsed.ok) throw new Error("stored routine does not match the protocol");
  return parsed.value;
}

function remember(map: WeakMap<DatabaseSync, Map<string, string>>, db: DatabaseSync, key: string, id: string): void {
  const keys = map.get(db) ?? new Map<string, string>();
  if (!map.has(db)) map.set(db, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, id);
}
