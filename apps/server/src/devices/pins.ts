import type { DatabaseSync } from "node:sqlite";
import type { Params, Pin } from "@chaeyn/classify-protocol";
import { readBot } from "../bots/bots.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { text } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import { readDevice } from "./devices.js";

const KEY_LIMIT = 256;
const PINS_REF = "pins";

const pinKeys = new WeakMap<DatabaseSync, Map<string, true>>();

export function listPins(db: DatabaseSync): Pin[] {
  return db
    .prepare("SELECT scope, target, device_id FROM pins ORDER BY scope, target")
    .all()
    .map((row) => ({ scope: text(row, "scope") as Pin["scope"], target: text(row, "target"), device: text(row, "device_id") }));
}

export function setPin(db: DatabaseSync, params: Params<"pin.set">, now: string): Pin {
  if (seen(db, params.key)) return requirePin(db, params);
  requirePinDevice(db, params.device);
  if (params.scope === "bot" && readBot(db, params.target) === null) {
    throw new MethodError("not_found", `no bot ${params.target}`);
  }
  const pin: Pin = { scope: params.scope, target: params.target, device: params.device };
  withTransaction(db, () => {
    if (same(readPin(db, params), pin)) return;
    db.prepare("INSERT OR REPLACE INTO pins (scope, target, device_id, created_at) VALUES (?, ?, ?, ?)").run(
      pin.scope,
      pin.target,
      pin.device,
      now,
    );
    appendEvent(db, { type: "pin", ref: PINS_REF, createdAt: now });
  });
  remember(db, params.key);
  return pin;
}

export function clearPin(db: DatabaseSync, params: Params<"pin.clear">, now: string): Record<string, never> {
  if (seen(db, params.key)) return {};
  withTransaction(db, () => {
    const removed = db.prepare("DELETE FROM pins WHERE scope = ? AND target = ?").run(params.scope, params.target);
    if (removed.changes === 0) return;
    appendEvent(db, { type: "pin", ref: PINS_REF, createdAt: now });
  });
  remember(db, params.key);
  return {};
}

function readPin(db: DatabaseSync, params: { readonly scope: Pin["scope"]; readonly target: string }): Pin | null {
  const row = db.prepare("SELECT device_id FROM pins WHERE scope = ? AND target = ?").get(params.scope, params.target);
  return row === undefined ? null : { scope: params.scope, target: params.target, device: text(row, "device_id") };
}

function requirePin(db: DatabaseSync, params: Params<"pin.set">): Pin {
  const pin = readPin(db, params);
  if (pin === null) throw new MethodError("not_found", `no pin for ${params.scope} ${params.target}`);
  return pin;
}

function requirePinDevice(db: DatabaseSync, id: string): void {
  const device = readDevice(db, id);
  if (device === null) throw new MethodError("not_found", `no device ${id}`);
  if (device.revoked) throw new MethodError("conflict", `device ${id} is revoked`);
}

function same(left: Pin | null, right: Pin): boolean {
  return left !== null && left.scope === right.scope && left.target === right.target && left.device === right.device;
}

function seen(db: DatabaseSync, key: string): boolean {
  return pinKeys.get(db)?.has(key) === true;
}

function remember(db: DatabaseSync, key: string): void {
  const keys = pinKeys.get(db) ?? new Map<string, true>();
  if (!pinKeys.has(db)) pinKeys.set(db, keys);
  if (keys.size >= KEY_LIMIT && !keys.has(key)) {
    const oldest = keys.keys().next().value;
    if (oldest !== undefined) keys.delete(oldest);
  }
  keys.set(key, true);
}
