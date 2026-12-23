import type { DatabaseSync } from "node:sqlite";
import type { Params, WorkerDefault } from "@chaeyn/classify-protocol";
import { readBot } from "../bots/bots.js";
import { withTransaction } from "../db/database.js";
import { text, textOrNull, type Row } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import { coveringEntry } from "./place.js";

const KEY_LIMIT = 256;

const defaultKeys = new WeakMap<DatabaseSync, Map<string, true>>();

export interface WorkerDefaultChoice {
  readonly engine?: string;
  readonly model?: string;
}

export function listWorkerDefaults(db: DatabaseSync): WorkerDefault[] {
  return db
    .prepare("SELECT scope, target, engine, model FROM worker_defaults ORDER BY scope, target")
    .all()
    .map(toDefault);
}

export function setWorkerDefault(db: DatabaseSync, params: Params<"worker.default.set">, now: string): WorkerDefault {
  if (seen(db, params.key)) return requireDefault(db, params);
  const engine = params.engine ?? null;
  const model = params.model ?? null;
  if (engine === null && model === null) {
    throw new MethodError("invalid_params", "a worker default needs an engine or a model");
  }
  if (params.scope === "bot" && readBot(db, params.target) === null) {
    throw new MethodError("not_found", `no bot ${params.target}`);
  }
  const entry: WorkerDefault = {
    scope: params.scope,
    target: params.target,
    ...(engine === null ? {} : { engine }),
    ...(model === null ? {} : { model }),
  };
  withTransaction(db, () => {
    if (same(readDefault(db, params), entry)) return;
    db.prepare(
      `INSERT INTO worker_defaults (scope, target, engine, model, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (scope, target) DO UPDATE SET engine = excluded.engine, model = excluded.model, created_at = excluded.created_at`,
    ).run(entry.scope, entry.target, engine, model, now);
  });
  remember(db, params.key);
  return entry;
}

export function clearWorkerDefault(db: DatabaseSync, params: Params<"worker.default.clear">): Record<string, never> {
  if (seen(db, params.key)) return {};
  withTransaction(db, () => {
    db.prepare("DELETE FROM worker_defaults WHERE scope = ? AND target = ?").run(params.scope, params.target);
  });
  remember(db, params.key);
  return {};
}

export function workerDefaultsFor(db: DatabaseSync, bot: string, folder: string): WorkerDefaultChoice {
  const defaults = listWorkerDefaults(db);
  const workspace = coveringEntry(
    defaults.filter((entry) => entry.scope === "workspace").map((entry) => ({ ...entry, folder: entry.target })),
    folder,
  );
  const botDefault = defaults.find((entry) => entry.scope === "bot" && entry.target === bot) ?? null;
  const engine = workspace?.engine ?? botDefault?.engine;
  const model = workspace?.model ?? botDefault?.model;
  return {
    ...(engine === undefined ? {} : { engine }),
    ...(model === undefined ? {} : { model }),
  };
}

function readDefault(db: DatabaseSync, params: { readonly scope: WorkerDefault["scope"]; readonly target: string }): WorkerDefault | null {
  const row = db.prepare("SELECT scope, target, engine, model FROM worker_defaults WHERE scope = ? AND target = ?").get(params.scope, params.target);
  return row === undefined ? null : toDefault(row);
}

function requireDefault(db: DatabaseSync, params: Params<"worker.default.set">): WorkerDefault {
  const entry = readDefault(db, params);
  if (entry === null) throw new MethodError("not_found", `no worker default for ${params.scope} ${params.target}`);
  return entry;
}

function toDefault(row: Row): WorkerDefault {
  const engine = textOrNull(row, "engine");
  const model = textOrNull(row, "model");
  return {
    scope: text(row, "scope") as WorkerDefault["scope"],
    target: text(row, "target"),
    ...(engine === null ? {} : { engine }),
    ...(model === null ? {} : { model }),
  };
}

function same(left: WorkerDefault | null, right: WorkerDefault): boolean {
  return (
    left !== null &&
    left.scope === right.scope &&
    left.target === right.target &&
    left.engine === right.engine &&
    left.model === right.model
  );
}

function seen(db: DatabaseSync, key: string): boolean {
  return defaultKeys.get(db)?.has(key) === true;
}

function remember(db: DatabaseSync, key: string): void {
  const keys = defaultKeys.get(db) ?? new Map<string, true>();
  if (!defaultKeys.has(db)) defaultKeys.set(db, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, true);
}
