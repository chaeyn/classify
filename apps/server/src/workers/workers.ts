import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  array,
  engineName,
  parse,
  worker as workerSchema,
  workerRequest,
  type Params,
  type Worker,
  type WorkerLinks,
  type WorkerRequest,
} from "@chaeyn/classify-protocol";
import { hasExplicitSkillEntry } from "../pstack/pstack.js";
import { revokeWorkerToken } from "../approvals/worker-tokens.js";
import { readBot } from "../bots/bots.js";
import { insertMessage } from "../conversations/messages.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { int, json, jsonOrNull, text, textOrNull, type Row } from "../db/rows.js";
import { startTurn, type LoopHost } from "../loop/engine.js";
import { teamRulesPromptFor } from "../memory/team-prompt.js";
import type { Caller } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { reportWorkerUsage } from "./worker-usage.js";
import { commandStartFields } from "./command.js";

const KEY_LIMIT = 256;
const updateKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const finishKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const steerKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const stopKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const rerunKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const dismissKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const wokeFor = new WeakMap<DatabaseSync, Map<string, string>>();

const COLUMNS = `id, bot_id, conversation_id, turn_id, kind, engine, prompt, status, title, progress, activity,
  stop_requested, seen, device_id, folder, placement_reason, tmux_target, transcript_conversation_id,
  capabilities, links, started_at, updated_at, model, account, command, progress_file, progress_every_seconds,
  without_pstack, caller_explicit_skill, pstack`;

const ENDED = new Set(["done", "failed", "cancelled"]);
export const FINISHED_WORKER_STATUSES: ReadonlySet<string> = new Set(["done", "failed", "cancelled", "stale"]);

export const CAPABILITIES: { readonly [K in Worker["kind"]]: readonly Worker["capabilities"][number][] } = {
  terminal: ["steer", "stop", "rerun", "terminal"],
  "local-agent": ["steer", "stop", "rerun", "terminal"],
  "cloud-agent": ["steer", "stop", "rerun"],
  ci: ["steer", "stop", "rerun"],
  pr: ["steer", "stop", "rerun"],
  command: ["stop", "rerun", "terminal"],
  other: ["stop"],
};

export interface WorkerPatch {
  readonly status?: Worker["status"];
  readonly title?: string;
  readonly progress?: string | null;
  readonly activity?: string | null;
  readonly links?: Worker["links"];
  readonly device?: string;
  readonly folder?: string;
  readonly placement?: string;
  readonly model?: string;
  readonly tmux?: string | null;
  readonly capabilities?: Worker["capabilities"];
  readonly stopRequested?: false;
  readonly stalled?: true;
  readonly run?: string;
  readonly followUp?: true;
  readonly pstack?: Worker["pstack"] | null;
}

interface Begun {
  readonly worker: Worker;
  readonly start: { readonly conversationId: string; readonly prompt: string } | null;
}

export function listWorkersFor(
  db: DatabaseSync,
  caller: Caller,
  bot: string | undefined,
  finishedBefore: string | undefined,
  team?: string,
): { workers: Worker[] } {
  if (caller.kind === "bot") {
    if (team !== undefined) throw ownWorker();
    if (bot !== undefined && bot !== caller.botId) throw ownWorker();
    return { workers: listWorkers(db, caller.botId, finishedBefore) };
  }
  if (bot !== undefined && team !== undefined) {
    throw new MethodError("invalid_params", "worker.list takes bot or team, not both");
  }
  if (team !== undefined) {
    return { workers: listTeamWorkers(db, team, finishedBefore) };
  }
  if (bot === undefined) throw new MethodError("invalid_params", "worker.list needs a bot");
  return { workers: listWorkers(db, bot, finishedBefore) };
}

export function startWorker(host: LoopHost, caller: Caller, params: Params<"worker.start">): Worker {
  const begun = withTransaction(host.db, () => insertWorker(host.db, caller, params, host.now().toISOString(), host.dataDir));
  beginWorkerTurn(host, begun.start);
  return begun.worker;
}

export function updateWorker(host: LoopHost, caller: Caller, params: Params<"worker.update">): Worker {
  const remembered = updateKeys.get(host.db)?.get(params.key);
  if (remembered !== undefined) return ownedWorker(host.db, caller, remembered);
  const begun = withTransaction(host.db, () => {
    const current = ownedWorker(host.db, caller, params.id);
    rejectUnverifiedEnd(host.db, current, params.status);
    return patchWorker(host.db, current, patchFrom(params), host.now().toISOString());
  });
  remember(updateKeys, host.db, params.key, begun.worker.id);
  beginWorkerTurn(host, begun.start);
  return begun.worker;
}

export function finishWorker(host: LoopHost, caller: Caller, params: Params<"worker.finish">): Worker {
  const remembered = finishKeys.get(host.db)?.get(params.key);
  if (remembered !== undefined) return ownedWorker(host.db, caller, remembered);
  const begun = withTransaction(host.db, () => {
    const current = ownedWorker(host.db, caller, params.id);
    rejectUnverifiedEnd(host.db, current, params.status);
    return patchWorker(host.db, current, { status: params.status }, host.now().toISOString());
  });
  remember(finishKeys, host.db, params.key, begun.worker.id);
  beginWorkerTurn(host, begun.start);
  return begun.worker;
}

export function settleWorker(host: LoopHost, id: string, patch: WorkerPatch): Worker {
  const { begun, before } = withTransaction(host.db, () => {
    const current = readWorker(host.db, id);
    if (current === null) throw new MethodError("not_found", `no worker ${id}`);
    return { begun: patchWorker(host.db, current, patch, host.now().toISOString()), before: current };
  });
  if (
    begun.worker.status !== before.status &&
    FINISHED_WORKER_STATUSES.has(begun.worker.status) &&
    !FINISHED_WORKER_STATUSES.has(before.status)
  ) {
    reportWorkerUsage(host, begun.worker);
  }
  beginWorkerTurn(host, begun.start);
  return begun.worker;
}

export function setWorkerAccount(host: LoopHost, id: string, account: string): Worker {
  const now = host.now().toISOString();
  return withTransaction(host.db, () => {
    host.db.prepare("UPDATE workers SET account = ?, updated_at = ? WHERE id = ?").run(account, now, id);
    appendEvent(host.db, { type: "worker", ref: id, createdAt: now });
    return readRequired(host.db, id);
  });
}

export function listWatchedWorkerIds(db: DatabaseSync): string[] {
  const rows = db
    .prepare(
      `SELECT id FROM workers
       WHERE tmux_target IS NOT NULL
         AND EXISTS (SELECT 1 FROM json_each(workers.capabilities) WHERE value = 'terminal')
       ORDER BY started_at, id`,
    )
    .all();
  return rows.map((row) => text(row, "id"));
}

export function readWorkerInbox(db: DatabaseSync, caller: Caller, id: string): { requests: WorkerRequest[] } {
  return withTransaction(db, () => {
    const worker = ownedWorker(db, caller, id);
    const row = db.prepare("SELECT inbox FROM workers WHERE id = ?").get(worker.id);
    if (row === undefined) throw new Error("worker inbox row missing");
    const parsed = parse(array(workerRequest), json(row, "inbox"));
    if (!parsed.ok) throw new Error("stored worker inbox does not match the protocol");
    db.prepare("UPDATE workers SET inbox = '[]' WHERE id = ?").run(worker.id);
    return { requests: [...parsed.value] };
  });
}

export function steerWorker(host: LoopHost, caller: Caller, params: Params<"worker.steer">): void {
  if (steerKeys.get(host.db)?.get(params.key) === params.id) return;
  withTransaction(host.db, () => {
    const current = ownedWorker(host.db, caller, params.id);
    requireCapability(current, "steer");
    appendInbox(host.db, current.id, { kind: "steer", text: params.text });
  });
  remember(steerKeys, host.db, params.key, params.id);
}

export function stopWorker(host: LoopHost, caller: Caller, params: Params<"worker.stop">, inbox = true): void {
  if (stopKeys.get(host.db)?.get(params.key) === params.id) return;
  const start = withTransaction(host.db, () => {
    const current = ownedWorker(host.db, caller, params.id);
    const now = host.now().toISOString();
    if (neverStarted(current) || (current.status === "queued" && dbQueued(host.db, current.id))) return patchWorker(host.db, current, { status: "cancelled" }, now, true).start;
    requireCapability(current, "stop");
    if (inbox && current.tmux === null) appendInbox(host.db, current.id, { kind: "stop" });
    if (!current.stopRequested) {
      host.db.prepare("UPDATE workers SET stop_requested = 1, updated_at = ? WHERE id = ?").run(now, current.id);
      appendEvent(host.db, { type: "worker", ref: current.id, createdAt: now });
    }
    return null;
  });
  remember(stopKeys, host.db, params.key, params.id);
  beginWorkerTurn(host, start);
}

export function rerunWorker(host: LoopHost, caller: Caller, params: Params<"worker.rerun">): Worker {
  const remembered = rerunKeys.get(host.db)?.get(params.key);
  if (remembered !== undefined) return ownedWorker(host.db, caller, remembered);
  const worker = withTransaction(host.db, () => {
    const current = ownedWorker(host.db, caller, params.id);
    requireCapability(current, "rerun");
    const now = host.now().toISOString();
    appendInbox(host.db, current.id, { kind: "rerun" });
    wokeFor.get(host.db)?.delete(current.id);
    if (params.withoutPstack !== undefined) {
      host.db.prepare("UPDATE workers SET without_pstack = ? WHERE id = ?").run(boolBit(params.withoutPstack), current.id);
    }
    if (!FINISHED_WORKER_STATUSES.has(current.status)) {
      return params.withoutPstack === undefined ? current : readRequired(host.db, current.id);
    }
    host.db
      .prepare("UPDATE workers SET status = 'running', stop_requested = 0, seen = 1, updated_at = ? WHERE id = ?")
      .run(now, current.id);
    appendEvent(host.db, { type: "worker", ref: current.id, createdAt: now });
    return readRequired(host.db, current.id);
  });
  remember(rerunKeys, host.db, params.key, worker.id);
  return worker;
}

export function setWorkerPstackOptOut(db: DatabaseSync, id: string, withoutPstack: boolean, now: string): void {
  db.prepare("UPDATE workers SET without_pstack = ?, updated_at = ? WHERE id = ?").run(boolBit(withoutPstack), now, id);
  appendEvent(db, { type: "worker", ref: id, createdAt: now });
}

export function dismissWorker(host: LoopHost, caller: Caller, params: Params<"worker.dismiss">): Worker {
  const remembered = dismissKeys.get(host.db)?.get(params.key);
  if (remembered !== undefined) return ownedWorker(host.db, caller, remembered);
  const begun = withTransaction(host.db, () => {
    const owned = ownedWorker(host.db, caller, params.id);
    const now = host.now().toISOString();
    revokeWorkerToken(host.db, owned.id, now);
    const cancelled = neverStarted(owned) ? patchWorker(host.db, owned, { status: "cancelled" }, now, true) : null;
    const current = cancelled?.worker ?? owned;
    if (!current.seen) {
      host.db.prepare("UPDATE workers SET seen = 1, updated_at = ? WHERE id = ?").run(now, current.id);
      appendEvent(host.db, { type: "worker", ref: current.id, createdAt: now });
    }
    return { worker: readRequired(host.db, current.id), start: cancelled?.start ?? null };
  });
  remember(dismissKeys, host.db, params.key, begun.worker.id);
  beginWorkerTurn(host, begun.start);
  return begun.worker;
}

export function markConversationWorkersSeen(db: DatabaseSync, conversationId: string, now: string): void {
  withTransaction(db, () => {
    const rows = db
      .prepare(
        `SELECT id FROM workers
         WHERE (conversation_id = ? OR conversation_id IN (SELECT id FROM conversations WHERE kind = 'seat' AND team_id = ?))
           AND seen = 0 AND status IN ('done', 'failed', 'cancelled', 'stale')`,
      )
      .all(conversationId, conversationId);
    for (const row of rows) {
      const id = text(row, "id");
      db.prepare("UPDATE workers SET seen = 1, updated_at = ? WHERE id = ?").run(now, id);
      appendEvent(db, { type: "worker", ref: id, createdAt: now });
    }
  });
}

export function readWorker(db: DatabaseSync, id: string): Worker | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM workers WHERE id = ?`).get(id);
  return row === undefined ? null : toWorker(row);
}

function insertWorker(
  db: DatabaseSync,
  caller: Caller,
  params: Params<"worker.start">,
  now: string,
  dataDir: string | undefined,
): Begun {
  const existing = readWorker(db, params.id);
  if (existing !== null) {
    if (caller.kind !== "bot" && params.bot === undefined) throw new MethodError("invalid_params", "a start needs a bot");
    assertStartOwner(caller, params.bot, existing.bot);
    return { worker: existing, start: null };
  }
  const owner = resolveStart(db, caller, params);
  const status = params.status ?? "running";
  const capabilities = CAPABILITIES[params.kind];
  const fields = commandStartFields(params);
  db.prepare(
    `INSERT INTO workers (
      id, bot_id, conversation_id, turn_id, kind, engine, prompt, status, title, progress, activity,
      stop_requested, seen, device_id, folder, placement_reason, tmux_target, transcript_conversation_id,
      capabilities, links, inbox, started_at, updated_at, model, env, account, command, progress_file, progress_every_seconds,
      without_pstack, caller_explicit_skill
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    params.id,
    owner.botId,
    owner.conversationId,
    owner.turnId,
    params.kind,
    params.engine === undefined ? null : engineName(params.engine),
    promptWithTeamRules(db, dataDir, owner.conversationId, params, fields.prompt),
    status,
    params.title,
    seenBit(status),
    JSON.stringify(capabilities),
    linksJson(params.links ?? null),
    now,
    now,
    params.model ?? null,
    params.env === undefined || params.env.length === 0 ? null : JSON.stringify(params.env),
    params.account ?? null,
    fields.command,
    fields.progressFile,
    fields.progressEverySeconds,
    params.kind === "command" || params.withoutPstack !== true ? 0 : 1,
    params.kind === "command" || !hasExplicitSkillEntry(fields.prompt) ? 0 : 1,
  );
  const worker = readRequired(db, params.id);
  writeStartedStep(db, worker, owner.turnId, now);
  appendEvent(db, { type: "worker", ref: worker.id, createdAt: now });
  return { worker, start: ENDED.has(worker.status) ? { conversationId: worker.conversation, prompt: endedLine(worker) } : null };
}

function promptWithTeamRules(
  db: DatabaseSync,
  dataDir: string | undefined,
  conversationId: string,
  params: Params<"worker.start">,
  prompt: string,
): string {
  if (params.kind === "command" || dataDir === undefined || params.withoutTeamRules === true) return prompt;
  const rules = teamRulesPromptFor(db, dataDir, conversationId);
  return rules === null ? prompt : `${rules}\n\n${prompt}`;
}

function patchWorker(db: DatabaseSync, current: Worker, patch: WorkerPatch, now: string, ownCancel = false): Begun {
  if (patch.run !== undefined && patch.run !== current.tmux) return { worker: current, start: null };
  const stopRequested = patch.stopRequested ?? current.stopRequested;
  const asked = patch.status ?? current.status;
  const status = stopRequested && (asked === "done" || asked === "failed") ? "cancelled" : asked;
  const title = patch.title ?? current.title;
  const progress = patch.progress === undefined ? current.progress : patch.progress;
  const activity = patch.activity === undefined ? current.activity : patch.activity;
  const links = patch.links === undefined ? current.links : patch.links;
  const device = patch.device ?? current.device;
  const folder = patch.folder ?? current.folder;
  const placement = patch.placement ?? current.placement;
  const model = patch.model ?? current.model ?? null;
  const tmux = patch.tmux === undefined ? current.tmux : patch.tmux;
  const capabilities = patch.capabilities ?? current.capabilities;
  const pstack = patch.pstack === undefined ? (current.pstack ?? null) : patch.pstack;
  const quiet = status === "cancelled" && (ownCancel || stopRequested);
  const same =
    status === current.status &&
    title === current.title &&
    progress === current.progress &&
    activity === current.activity &&
    linksJson(links) === linksJson(current.links) &&
    device === current.device &&
    folder === current.folder &&
    placement === current.placement &&
    model === (current.model ?? null) &&
    tmux === current.tmux &&
    stopRequested === current.stopRequested &&
    JSON.stringify(capabilities) === JSON.stringify(current.capabilities) &&
    JSON.stringify(pstack) === JSON.stringify(current.pstack ?? null);
  if (patch.followUp === true || tmux !== current.tmux) wokeFor.get(db)?.delete(current.id);
  if (same) return { worker: current, start: null };
  if (ENDED.has(status) && !ENDED.has(current.status)) revokeWorkerToken(db, current.id, now);
  db.prepare(
    `UPDATE workers SET status = ?, title = ?, progress = ?, activity = ?, links = ?, device_id = ?, folder = ?,
       placement_reason = ?, model = ?, tmux_target = ?, capabilities = ?, stop_requested = ?, seen = ?, updated_at = ?,
       pstack = ? WHERE id = ?`,
  ).run(
    status,
    title,
    progress,
    activity,
    linksJson(links),
    device,
    folder,
    placement,
    model,
    tmux,
    JSON.stringify(capabilities),
    boolBit(stopRequested),
    status === current.status ? boolBit(current.seen) : quiet ? 1 : seenBit(status),
    now,
    pstack === null ? null : JSON.stringify(pstack),
    current.id,
  );
  if (links?.prUrl !== current.links?.prUrl) {
    db.prepare("UPDATE work_items SET evidence=NULL WHERE worker=?").run(current.id);
  }
  if (tmux !== null && tmux !== current.tmux) {
    db.prepare("UPDATE work_items SET run=?,evidence=NULL,alert=NULL WHERE worker=?").run(tmux, current.id);
  }
  appendEvent(db, { type: "worker", ref: current.id, createdAt: now });
  const worker = readRequired(db, current.id);
  let start: Begun["start"] = null;
  if (status !== current.status && !quiet) {
    const stalled = status === "stale" && patch.stalled === true;
    if ((stalled || ENDED.has(status)) && !ENDED.has(current.status) && firstWake(db, worker)) {
      start = { conversationId: worker.conversation, prompt: endedLine(worker) };
    }
  }
  return { worker, start };
}

function firstWake(db: DatabaseSync, worker: Worker): boolean {
  if (worker.tmux === null || !ENDED.has(worker.status)) return true;
  const woke = wokeFor.get(db) ?? new Map<string, string>();
  if (!wokeFor.has(db)) wokeFor.set(db, woke);
  const key = `${worker.tmux}\n${worker.status}`;
  if (woke.get(worker.id) === key) return false;
  woke.set(worker.id, key);
  return true;
}

function patchFrom(params: Params<"worker.update">): WorkerPatch {
  return {
    ...(params.status === undefined ? {} : { status: params.status }),
    ...(params.title === undefined ? {} : { title: params.title }),
    ...(params.progress === undefined ? {} : { progress: params.progress }),
    ...(params.activity === undefined ? {} : { activity: params.activity }),
    ...(params.links === undefined ? {} : { links: params.links }),
  };
}

function writeStartedStep(db: DatabaseSync, worker: Worker, turnId: string | null, now: string): void {
  const id = randomUUID();
  insertMessage(db, {
    id,
    conversationId: worker.conversation,
    kind: "step",
    authorBotId: null,
    turnId,
    text: "Started Worker",
    data: {
      tool: "worker",
      status: "done",
      summary: "Started Worker",
      narration: null,
      callId: randomUUID(),
      arguments: JSON.stringify({ title: worker.title }),
      batch: randomUUID(),
      result: worker.id,
      worker: worker.id,
    },
    createdAt: now,
    unread: false,
  });
  appendEvent(db, { type: "message", ref: id, createdAt: now });
}

function beginWorkerTurn(host: LoopHost, start: Begun["start"]): void {
  if (start === null) return;
  startTurn(host, { conversationId: start.conversationId, trigger: "worker", prompt: start.prompt });
}

function listWorkers(db: DatabaseSync, botId: string, finishedBefore: string | undefined): Worker[] {
  if (readBot(db, botId) === null) throw new MethodError("not_found", `no bot ${botId}`);
  const rows = db.prepare(`SELECT ${COLUMNS} FROM workers WHERE bot_id = ? ORDER BY updated_at DESC, id ASC`).all(botId);
  return rows.map((row) => toWorker(row)).filter((worker) => listed(worker, finishedBefore));
}

function listTeamWorkers(db: DatabaseSync, teamId: string, finishedBefore: string | undefined): Worker[] {
  const team = db.prepare("SELECT kind FROM conversations WHERE id = ?").get(teamId);
  if (team === undefined || text(team, "kind") !== "team") throw new MethodError("not_found", `no team ${teamId}`);
  const rows = db
    .prepare(
      `SELECT ${COLUMNS}
       FROM workers
       WHERE bot_id IN (
         SELECT team_members.bot_id
         FROM team_members
         JOIN bots ON bots.id = team_members.bot_id
         WHERE team_members.conversation_id = ? AND bots.archived_at IS NULL AND bots.built_in IS NULL
       )
       ORDER BY updated_at DESC, id ASC`,
    )
    .all(teamId);
  return rows.map((row) => toWorker(row)).filter((worker) => listed(worker, finishedBefore));
}

function listed(worker: Worker, finishedBefore: string | undefined): boolean {
  if (finishedBefore === undefined || !FINISHED_WORKER_STATUSES.has(worker.status)) return true;
  return Date.parse(worker.updatedAt) >= Date.parse(finishedBefore);
}

function resolveStart(
  db: DatabaseSync,
  caller: Caller,
  params: Params<"worker.start">,
): { botId: string; conversationId: string; turnId: string | null } {
  if (caller.kind === "bot") {
    if (params.bot !== undefined && params.bot !== caller.botId) throw ownWorker();
    if (params.conversation !== undefined && params.conversation !== caller.conversationId) throw ownWorker();
    return { botId: caller.botId, conversationId: caller.conversationId, turnId: caller.turnId };
  }
  if (params.bot === undefined) throw new MethodError("invalid_params", "a start needs a bot");
  if (readBot(db, params.bot) === null) throw new MethodError("not_found", `no bot ${params.bot}`);
  return { botId: params.bot, conversationId: conversationFor(db, params.bot, params.conversation), turnId: null };
}

function conversationFor(db: DatabaseSync, botId: string, conversationId: string | undefined): string {
  if (conversationId === undefined) return mainConversation(db, botId);
  const row = db.prepare("SELECT bot_id FROM conversations WHERE id = ?").get(conversationId);
  if (row === undefined) throw new MethodError("not_found", `no conversation ${conversationId}`);
  if (text(row, "bot_id") !== botId) throw new MethodError("invalid_params", "that conversation belongs to another bot");
  return conversationId;
}

function mainConversation(db: DatabaseSync, botId: string): string {
  const row = db
    .prepare("SELECT id FROM conversations WHERE bot_id = ? AND kind = 'main' ORDER BY created_at, id LIMIT 1")
    .get(botId);
  if (row === undefined) throw new MethodError("not_found", `no main conversation for ${botId}`);
  return text(row, "id");
}

export function ownedWorker(db: DatabaseSync, caller: Caller, id: string): Worker {
  const worker = readWorker(db, id);
  if (worker === null) throw new MethodError("not_found", `no worker ${id}`);
  assertOwn(caller, worker.bot);
  return worker;
}

function assertStartOwner(caller: Caller, bot: string | undefined, owner: string): void {
  assertOwn(caller, owner);
  if (caller.kind !== "bot" && bot !== undefined && bot !== owner) {
    throw new MethodError("forbidden", "that worker belongs to another bot");
  }
}

function assertOwn(caller: Caller, botId: string): void {
  if (caller.kind === "bot" && caller.botId !== botId) throw ownWorker();
}

function ownWorker(): MethodError {
  return new MethodError("forbidden", "a bot can only use its own workers");
}

function rejectUnverifiedEnd(db: DatabaseSync, worker: Worker, status: Worker["status"] | undefined): void {
  if (status === undefined || status === worker.status) return;
  if (db.prepare("SELECT 1 FROM work_items WHERE worker=?").get(worker.id) === undefined) return;
  if (status === "done" || worker.status === "queued") {
    throw new MethodError("conflict", "A scheduled Worker needs an observed run. Use worker stop to cancel it.");
  }
}

function dbQueued(db: DatabaseSync, id: string): boolean {
  return db.prepare("SELECT 1 FROM work_items WHERE worker=? AND run IS NULL").get(id) !== undefined;
}

function neverStarted(worker: Worker): boolean {
  return worker.status === "needs-input" && worker.tmux === null && !worker.capabilities.includes("stop");
}

export function requireCapability(worker: Worker, action: "steer" | "stop" | "rerun"): void {
  if (worker.capabilities.includes(action)) return;
  if (action === "steer" && worker.kind === "command") {
    throw new MethodError("forbidden", "this Worker does not take steer");
  }
  throw new MethodError("forbidden", `this worker cannot ${action}`);
}

function appendInbox(db: DatabaseSync, id: string, request: WorkerRequest): void {
  const row = db.prepare("SELECT inbox FROM workers WHERE id = ?").get(id);
  if (row === undefined) throw new Error("worker inbox row missing");
  const parsed = parse(array(workerRequest), json(row, "inbox"));
  if (!parsed.ok) throw new Error("stored worker inbox does not match the protocol");
  db.prepare("UPDATE workers SET inbox = ? WHERE id = ?").run(JSON.stringify([...parsed.value, request]), id);
}

function seenBit(status: string): number {
  return FINISHED_WORKER_STATUSES.has(status) ? 0 : 1;
}

function boolBit(value: boolean): number {
  return value ? 1 : 0;
}

function endedLine(worker: Worker): string {
  if (worker.status === "stale") return `Worker ${worker.id} has made no progress for a while and may be stuck. ${worker.title}`;
  const error = worker.status === "failed" && worker.progress !== null ? ` ${worker.progress}` : "";
  return `Worker ${worker.id} ${worker.status}. ${worker.title}${error}`;
}

function linksJson(links: WorkerLinks | null): string | null {
  if (links === null) return null;
  const body: Record<string, string> = {};
  if (links.url !== undefined) body.url = links.url;
  if (links.prUrl !== undefined) body.prUrl = links.prUrl;
  if (links.logPath !== undefined) body.logPath = links.logPath;
  return JSON.stringify(body);
}

function toWorker(row: Row): Worker {
  return stored({
    id: text(row, "id"),
    bot: text(row, "bot_id"),
    conversation: text(row, "conversation_id"),
    turn: textOrNull(row, "turn_id"),
    kind: text(row, "kind"),
    engine: textOrNull(row, "engine"),
    prompt: text(row, "prompt"),
    status: text(row, "status"),
    title: text(row, "title"),
    progress: textOrNull(row, "progress"),
    activity: textOrNull(row, "activity"),
    stopRequested: int(row, "stop_requested") === 1,
    seen: int(row, "seen") === 1,
    device: textOrNull(row, "device_id"),
    folder: textOrNull(row, "folder"),
    placement: textOrNull(row, "placement_reason"),
    tmux: textOrNull(row, "tmux_target"),
    transcript: textOrNull(row, "transcript_conversation_id"),
    capabilities: json(row, "capabilities"),
    links: jsonOrNull(row, "links"),
    startedAt: text(row, "started_at"),
    updatedAt: text(row, "updated_at"),
    ...(textOrNull(row, "model") === null ? {} : { model: textOrNull(row, "model") }),
    ...(textOrNull(row, "account") === null ? {} : { account: textOrNull(row, "account") }),
    ...(textOrNull(row, "command") === null ? {} : { command: textOrNull(row, "command") }),
    ...(textOrNull(row, "progress_file") === null ? {} : { progressFile: textOrNull(row, "progress_file") }),
    ...(intOrNull(row, "progress_every_seconds") === null
      ? {}
      : { progressEverySeconds: intOrNull(row, "progress_every_seconds") }),
    ...(jsonOrNull(row, "pstack") === null ? {} : { pstack: jsonOrNull(row, "pstack") }),
  });
}

function intOrNull(row: Row, key: string): number | null {
  const value = row[key];
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error(`expected ${key} to be an integer or null`);
  return value;
}

function stored(value: unknown): Worker {
  const parsed = parse(workerSchema, value);
  if (!parsed.ok) throw new Error("stored worker does not match the protocol");
  return parsed.value;
}

function readRequired(db: DatabaseSync, id: string): Worker {
  const worker = readWorker(db, id);
  if (worker === null) throw new Error("worker insert did not return a row");
  return worker;
}

export function remember(map: WeakMap<DatabaseSync, Map<string, string>>, db: DatabaseSync, key: string, id: string): void {
  const keys = map.get(db) ?? new Map<string, string>();
  if (!map.has(db)) map.set(db, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, id);
}
