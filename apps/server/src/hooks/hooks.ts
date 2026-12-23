import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { hook as hookSchema, parse, type Hook, type Params, type Result } from "@chaeyn/classify-protocol";
import { lockedError, rethrowSeal } from "../accounts/accounts.js";
import { writeAudit } from "../approvals/audit.js";
import { readBot } from "../bots/bots.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { int, json, text, textOrNull, type Row } from "../db/rows.js";
import type { Caller } from "../protocol/dispatch.js";
import { MethodError } from "../protocol/errors.js";
import { hookSecretId } from "../secrets/names.js";
import type { SecretStore } from "../secrets/store.js";
import { createHookLimits, type HookLimits } from "./limits.js";

const KEY_LIMIT = 256;
const SECRET_BYTES = 32;
const COLUMNS = "id, bot_id, name, kind, enabled, events, prompt, created_at, last_delivery_at, deliveries, dropped";

interface HookStore {
  readonly db: DatabaseSync;
  readonly secrets: SecretStore;
}

interface HookState {
  readonly limits: HookLimits;
  readonly secrets: Map<string, string>;
  readonly updateKeys: Map<string, string>;
  readonly deleteKeys: Map<string, string>;
  creating: Promise<unknown>;
}

const states = new WeakMap<DatabaseSync, HookState>();

export function hookState(db: DatabaseSync): HookState {
  const existing = states.get(db);
  if (existing !== undefined) return existing;
  const created: HookState = {
    limits: createHookLimits(),
    secrets: new Map(),
    updateKeys: new Map(),
    deleteKeys: new Map(),
    creating: Promise.resolve(),
  };
  states.set(db, created);
  return created;
}

function hookPath(id: string): string {
  return `/hooks/${id}`;
}

export function listHooksFor(db: DatabaseSync, caller: Caller, bot: string | undefined): { hooks: Hook[] } {
  if (caller.kind === "bot") {
    if (bot !== undefined && bot !== caller.botId) throw ownBot();
    return { hooks: listHooks(db, caller.botId) };
  }
  return { hooks: listHooks(db, bot) };
}

export function createHook(
  store: HookStore,
  caller: Caller,
  params: Params<"hook.create">,
  now: Date,
): Promise<Result<"hook.create">> {
  const state = hookState(store.db);
  const run = state.creating.then(
    () => createOne(store, caller, params, now),
    () => createOne(store, caller, params, now),
  );
  state.creating = run.catch(() => undefined);
  return run;
}

export function updateHook(db: DatabaseSync, caller: Caller, params: Params<"hook.update">, now: Date): Hook {
  const state = hookState(db);
  const remembered = state.updateKeys.get(params.key);
  if (remembered !== undefined) {
    const hook = readHook(db, remembered);
    if (hook === null) throw new MethodError("not_found", `no hook ${remembered}`);
    assertOwn(caller, hook.bot);
    return hook;
  }
  const hook = withTransaction(db, () => {
    const current = readHook(db, params.id);
    if (current === null) throw new MethodError("not_found", `no hook ${params.id}`);
    assertOwn(caller, current.bot);
    const name = params.name ?? current.name;
    const prompt = params.prompt === undefined ? current.prompt : instruction(params.prompt);
    const enabled = params.enabled ?? current.enabled;
    const events = params.events === undefined ? current.events : unique(params.events);
    const same =
      name === current.name &&
      prompt === current.prompt &&
      enabled === current.enabled &&
      JSON.stringify(events) === JSON.stringify(current.events);
    if (same) return current;
    const at = now.toISOString();
    db.prepare("UPDATE hooks SET name = ?, prompt = ?, enabled = ?, events = ? WHERE id = ?").run(
      name,
      prompt,
      enabled ? 1 : 0,
      JSON.stringify(events),
      current.id,
    );
    if (!enabled) db.prepare("DELETE FROM hook_runs WHERE hook_id = ? AND status = 'queued'").run(current.id);
    writeAudit(db, at, actorOf(caller), "hook.update", current.id);
    appendEvent(db, { type: "hook", ref: current.id, createdAt: at });
    return mustRead(db, current.id);
  });
  remember(state.updateKeys, params.key, hook.id);
  return hook;
}

export async function deleteHook(store: HookStore, caller: Caller, params: Params<"hook.delete">, now: Date): Promise<void> {
  const state = hookState(store.db);
  if (state.deleteKeys.get(params.key) === params.id) return;
  const current = readHook(store.db, params.id);
  if (current === null) throw new MethodError("not_found", `no hook ${params.id}`);
  assertOwn(caller, current.bot);
  await forgetSecrets(store, [current.id]);
  withTransaction(store.db, () => {
    const at = now.toISOString();
    store.db.prepare("DELETE FROM hooks WHERE id = ?").run(current.id);
    writeAudit(store.db, at, actorOf(caller), "hook.delete", current.id);
    appendEvent(store.db, { type: "hook", ref: current.id, createdAt: at });
  });
  remember(state.deleteKeys, params.key, params.id);
}

export function botHookSecrets(store: HookStore, botId: string): () => Promise<void> {
  const ids = store.db
    .prepare("SELECT id FROM hooks WHERE bot_id = ? ORDER BY id")
    .all(botId)
    .map((row) => text(row, "id"));
  if (ids.length > 0 && store.secrets.locked()) throw lockedError(store.secrets);
  return async () => {
    if (ids.length > 0) await forgetSecrets(store, ids);
  };
}

export async function readHookSecret(store: HookStore, id: string): Promise<string | null> {
  const state = hookState(store.db);
  const cached = state.secrets.get(id);
  if (cached !== undefined) return cached;
  if (store.secrets.locked()) return null;
  let secret: string | null;
  try {
    secret = await store.secrets.get(hookSecretId(id));
  } catch {
    return null;
  }
  if (secret !== null && readHook(store.db, id) !== null) state.secrets.set(id, secret);
  return secret;
}

export function readHook(db: DatabaseSync, id: string): Hook | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM hooks WHERE id = ?`).get(id);
  return row === undefined ? null : toHook(db, row);
}

async function createOne(
  store: HookStore,
  caller: Caller,
  params: Params<"hook.create">,
  now: Date,
): Promise<Result<"hook.create">> {
  if (caller.kind === "bot") {
    throw new MethodError(
      "forbidden",
      "a bot cannot add a hook: the signing secret is shown once, to the user. Give the user the classify hook add command to run",
    );
  }
  const { db, secrets } = store;
  const existing = readHook(db, params.id);
  if (existing !== null) return { hook: existing, path: hookPath(existing.id), secret: null };
  if (readBot(db, params.bot) === null) throw new MethodError("not_found", `no bot ${params.bot}`);
  const prompt = instruction(params.prompt);
  if (params.kind === "slack" && params.secret === undefined) {
    throw new MethodError("invalid_params", "a slack hook needs the app's signing secret");
  }
  if (params.kind !== "slack" && params.secret !== undefined) {
    throw new MethodError("invalid_params", `the server makes the secret of a ${params.kind} hook`);
  }
  if (secrets.locked()) throw lockedError(secrets);
  const secret = params.secret ?? randomBytes(SECRET_BYTES).toString("hex");
  try {
    await secrets.put(hookSecretId(params.id), secret);
  } catch (error) {
    rethrowSeal(error);
  }
  const hook = await stored(store, params.id, () => {
    const at = now.toISOString();
    db.prepare(
      `INSERT INTO hooks (id, bot_id, name, kind, enabled, events, prompt, created_at, last_delivery_at, deliveries, dropped)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0)`,
    ).run(
      params.id,
      params.bot,
      params.name,
      params.kind,
      (params.enabled ?? true) ? 1 : 0,
      JSON.stringify(unique(params.events ?? [])),
      prompt,
      at,
    );
    writeAudit(db, at, actorOf(caller), "hook.create", params.id);
    appendEvent(db, { type: "hook", ref: params.id, createdAt: at });
    return mustRead(db, params.id);
  });
  hookState(db).secrets.set(hook.id, secret);
  return { hook, path: hookPath(hook.id), secret: params.secret === undefined ? secret : null };
}

async function stored(store: HookStore, id: string, insert: () => Hook): Promise<Hook> {
  try {
    return withTransaction(store.db, insert);
  } catch (error) {
    await store.secrets.delete(hookSecretId(id)).catch(() => undefined);
    throw error;
  }
}

async function forgetSecrets(store: HookStore, ids: readonly string[]): Promise<void> {
  if (store.secrets.locked()) throw lockedError(store.secrets);
  const state = hookState(store.db);
  for (const id of ids) {
    try {
      await store.secrets.delete(hookSecretId(id));
    } catch (error) {
      rethrowSeal(error);
    }
    state.secrets.delete(id);
    state.limits.forget(id);
  }
}

function listHooks(db: DatabaseSync, botId: string | undefined): Hook[] {
  if (botId !== undefined && readBot(db, botId) === null) throw new MethodError("not_found", `no bot ${botId}`);
  const rows =
    botId === undefined
      ? db.prepare(`SELECT ${COLUMNS} FROM hooks ORDER BY name, id`).all()
      : db.prepare(`SELECT ${COLUMNS} FROM hooks WHERE bot_id = ? ORDER BY name, id`).all(botId);
  return rows.map((row) => toHook(db, row));
}

function instruction(prompt: string): string {
  if (prompt.trim().length === 0) throw new MethodError("invalid_params", "a hook needs a prompt");
  return prompt;
}

function unique(events: readonly string[]): string[] {
  return [...new Set(events)];
}

function assertOwn(caller: Caller, botId: string): void {
  if (caller.kind === "bot" && caller.botId !== botId) throw ownBot();
}

function ownBot(): MethodError {
  return new MethodError("forbidden", "a bot can only use its own hooks");
}

function actorOf(caller: Caller): string {
  if (caller.kind === "local") return "local";
  if (caller.kind === "device") return `device:${caller.id}`;
  return `bot:${caller.botId}`;
}

function mustRead(db: DatabaseSync, id: string): Hook {
  const hook = readHook(db, id);
  if (hook === null) throw new Error("hook write did not return a row");
  return hook;
}

function toHook(db: DatabaseSync, row: Row): Hook {
  const lastRun = lastRunOf(db, text(row, "id"));
  const parsed = parse(hookSchema, {
    id: text(row, "id"),
    bot: text(row, "bot_id"),
    name: text(row, "name"),
    kind: text(row, "kind"),
    enabled: int(row, "enabled") === 1,
    events: json(row, "events"),
    prompt: text(row, "prompt"),
    createdAt: text(row, "created_at"),
    lastDeliveryAt: textOrNull(row, "last_delivery_at"),
    deliveries: int(row, "deliveries"),
    dropped: int(row, "dropped"),
    ...(lastRun === null ? {} : { lastRun }),
  });
  if (!parsed.ok) throw new Error("stored hook does not match the protocol");
  return parsed.value;
}

function lastRunOf(db: DatabaseSync, hookId: string): { readonly at: string; readonly result: "ok" | "failed" | "quiet" } | null {
  const row = db
    .prepare(
      `SELECT status, ended_at FROM hook_runs
       WHERE hook_id = ? AND ended_at IS NOT NULL
       ORDER BY ended_at DESC, rowid DESC LIMIT 1`,
    )
    .get(hookId);
  if (row === undefined) return null;
  const status = text(row, "status");
  const result = status === "done" ? "ok" : status === "quiet" ? "quiet" : "failed";
  return { at: text(row, "ended_at"), result };
}

function remember(keys: Map<string, string>, key: string, id: string): void {
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, id);
}
