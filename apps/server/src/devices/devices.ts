import { createPublicKey, randomUUID, verify, type KeyObject } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { helloSignedText, type Device, type DeviceCapacity, type Params } from "@chaeyn/classify-protocol";
import { isSshHost } from "@chaeyn/classify-runner";
import { appendEvent, withTransaction } from "../db/database.js";
import { jsonOrNull, text, textOrNull, type Row } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import { dropPushToken } from "../push/tokens.js";
import type { PendingPairing } from "./pairing.js";
import { serverVersion } from "../release/version.js";
import { statusOf } from "./capacity.js";
import { probeSshHost } from "./ssh.js";

const ED25519_PUBLIC_KEY_BYTES = 32;
const KEY_LIMIT = 256;

const DEVICE_COLUMNS = "id, name, kind, ssh_alias, paired_at, last_seen_at, revoked_at, capacity, version";

const sshKeys = new WeakMap<DatabaseSync, Map<string, string>>();
const renameKeys = new WeakMap<DatabaseSync, Map<string, string>>();

export function readDevice(db: DatabaseSync, id: string): Device | null {
  const row = db.prepare(`SELECT ${DEVICE_COLUMNS} FROM devices WHERE id = ?`).get(id);
  return row === undefined ? null : toDevice(row);
}

export function listDevices(db: DatabaseSync, primaryCapacity?: DeviceCapacity): Device[] {
  return db
    .prepare(`SELECT ${DEVICE_COLUMNS} FROM devices ORDER BY paired_at, id`)
    .all()
    .map((row) => toDevice(row, primaryCapacity));
}

export function findDeviceByPublicKey(db: DatabaseSync, publicKey: string): Device | null {
  const row = db.prepare(`SELECT ${DEVICE_COLUMNS} FROM devices WHERE public_key = ?`).get(publicKey);
  return row === undefined ? null : toDevice(row);
}

export function readFreeMemory(db: DatabaseSync): Map<string, number> {
  const rows = db
    .prepare(
      "SELECT id, json_extract(capacity, '$.freeMemory') AS free FROM devices WHERE json_extract(capacity, '$.state') = 'online'",
    )
    .all();
  const known = new Map<string, number>();
  for (const row of rows) {
    if (typeof row.free === "number") known.set(text(row, "id"), row.free);
  }
  return known;
}

export function registerPrimary(db: DatabaseSync, now: string): void {
  if (readPrimary(db) !== null) return;
  const id = randomUUID();
  try {
    withTransaction(db, () => {
      if (readPrimary(db) !== null) return;
      db.prepare(
        "INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, 'primary', 'primary', NULL, ?)",
      ).run(id, now);
      appendEvent(db, { type: "device", ref: id, createdAt: now });
    });
  } catch (error) {
    if (!isUniqueConstraint(error) || readPrimary(db) === null) throw error;
  }
}

export function renameDevice(db: DatabaseSync, params: Params<"device.rename">, now: string): Device {
  const remembered = renameKeys.get(db)?.get(params.key);
  if (remembered !== undefined) {
    const device = readDevice(db, remembered);
    if (device === null) throw new MethodError("not_found", `no device ${remembered}`);
    return device;
  }
  const device = withTransaction(db, () => {
    const current = readDevice(db, params.id);
    if (current === null) throw new MethodError("not_found", `no device ${params.id}`);
    if (current.name === params.name) return current;
    db.prepare("UPDATE devices SET name = ? WHERE id = ?").run(params.name, params.id);
    appendEvent(db, { type: "device", ref: params.id, createdAt: now });
    const stored = readDevice(db, params.id);
    if (stored === null) throw new Error("renamed device disappeared");
    return stored;
  });
  remember(renameKeys, db, params.key, device.id);
  return device;
}

export async function addSshDevice(
  db: DatabaseSync,
  params: Extract<Params<"device.add">, { kind: "ssh" }>,
  now: string,
  dataDir: string,
  env: NodeJS.ProcessEnv,
): Promise<Device> {
  const remembered = sshKeys.get(db)?.get(params.key);
  if (remembered !== undefined) {
    const device = readDevice(db, remembered);
    if (device === null) throw new MethodError("not_found", `no device ${remembered}`);
    return device;
  }
  if (!isSshHost(params.host)) throw new MethodError("invalid_params", "host must be an ssh host or user@host");
  if (sshAliasTaken(db, params.host)) throw new MethodError("conflict", "an ssh device for this host already exists");
  const probe = await probeSshHost(params.host, dataDir, env);
  if (!probe.ok) throw new MethodError("unavailable", probe.problem);
  const id = randomUUID();
  const device = withTransaction(db, () => {
    if (sshAliasTaken(db, params.host)) throw new MethodError("conflict", "an ssh device for this host already exists");
    db.prepare(
      "INSERT INTO devices (id, name, kind, public_key, ssh_alias, paired_at) VALUES (?, ?, 'ssh', NULL, ?, ?)",
    ).run(id, params.name, params.host, now);
    appendEvent(db, { type: "device", ref: id, createdAt: now });
    const stored = readDevice(db, id);
    if (stored === null) throw new Error("ssh device insert did not return a row");
    return stored;
  });
  remember(sshKeys, db, params.key, device.id);
  return device;
}

export function pairDevice(db: DatabaseSync, pending: PendingPairing, publicKey: string, now: string): string {
  return withTransaction(db, () => {
    const taken = db
      .prepare("SELECT id FROM devices WHERE public_key = ? AND revoked_at IS NULL")
      .get(publicKey);
    if (taken !== undefined) throw new MethodError("conflict", "this key is already paired");
    const id = randomUUID();
    db.prepare(
      "INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, ?, ?, ?, ?)",
    ).run(id, pending.name, pending.kind, publicKey, now);
    appendEvent(db, { type: "device", ref: id, createdAt: now });
    audit(db, now, "pairing-code", "device.pair", id);
    return id;
  });
}

export function revokeDevice(db: DatabaseSync, id: string, actor: string, now: string): void {
  withTransaction(db, () => {
    const row = db.prepare("SELECT kind, revoked_at FROM devices WHERE id = ?").get(id);
    if (row === undefined) throw new MethodError("not_found", `no device ${id}`);
    if (text(row, "kind") === "primary") throw new MethodError("forbidden", "the main device cannot be revoked");
    if (textOrNull(row, "revoked_at") !== null) return;
    db.prepare("UPDATE devices SET revoked_at = ? WHERE id = ?").run(now, id);
    dropPushToken(db, id);
    appendEvent(db, { type: "device", ref: id, createdAt: now });
    audit(db, now, actor, "device.revoke", id);
  });
}

type HelloCheck = { readonly ok: true; readonly joined: boolean } | { readonly ok: false; readonly code: "unauthorized" | "revoked" };

export function checkHello(db: DatabaseSync, deviceId: string, nonce: string, signature: string, now: string): HelloCheck {
  const row = db.prepare("SELECT kind, public_key, revoked_at FROM devices WHERE id = ?").get(deviceId);
  if (row === undefined) return { ok: false, code: "unauthorized" };
  const publicKey = textOrNull(row, "public_key");
  if (publicKey === null) return { ok: false, code: "unauthorized" };
  if (textOrNull(row, "revoked_at") !== null) return { ok: false, code: "revoked" };
  const signed = Buffer.from(helloSignedText(nonce), "utf8");
  if (!verify(null, signed, parsePublicKey(publicKey), Buffer.from(signature, "base64url"))) {
    return { ok: false, code: "unauthorized" };
  }
  db.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").run(now, deviceId);
  return { ok: true, joined: text(row, "kind") === "joined" };
}

export function parsePublicKey(publicKey: string): KeyObject {
  if (Buffer.from(publicKey, "base64url").length !== ED25519_PUBLIC_KEY_BYTES) {
    throw new MethodError("invalid_params", "publicKey must be a raw 32-byte Ed25519 key in base64url");
  }
  return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
}

function audit(db: DatabaseSync, time: string, actor: string, action: string, target: string): void {
  db.prepare("INSERT INTO audit (time, actor, action, target) VALUES (?, ?, ?, ?)").run(time, actor, action, target);
}

export function readPrimary(db: DatabaseSync): string | null {
  const row = db.prepare("SELECT id FROM devices WHERE kind = 'primary' AND revoked_at IS NULL").get();
  return row === undefined ? null : text(row, "id");
}

function sshAliasTaken(db: DatabaseSync, host: string): boolean {
  return (
    db.prepare("SELECT id FROM devices WHERE kind = 'ssh' AND ssh_alias = ? AND revoked_at IS NULL").get(host) !==
    undefined
  );
}

function isUniqueConstraint(error: unknown): boolean {
  return error instanceof Error && error.message.includes("UNIQUE constraint failed");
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

function versionOf(kind: string, stored: string | null): { version?: string } {
  const version = kind === "primary" ? serverVersion() : stored;
  return version === null ? {} : { version };
}

export function recordDeviceVersion(db: DatabaseSync, id: string, version: string, now: string): void {
  const { changes } = db.prepare("UPDATE devices SET version = ? WHERE id = ? AND version IS NOT ?").run(version, id, version);
  if (changes > 0) appendEvent(db, { type: "device", ref: id, createdAt: now });
}

export function recordDeviceRequests(db: DatabaseSync, id: string, deviceRequests: readonly string[]): void {
  db.prepare("UPDATE devices SET device_requests = ? WHERE id = ?").run(JSON.stringify(deviceRequests), id);
}

export function readDeviceRequests(db: DatabaseSync, id: string): readonly string[] | null {
  const stored = db.prepare("SELECT device_requests FROM devices WHERE id = ?").get(id)?.["device_requests"];
  if (typeof stored !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === "string") ? parsed : null;
  } catch {
    return null;
  }
}

function toDevice(row: Row, primaryCapacity?: DeviceCapacity): Device {
  const kind = text(row, "kind");
  const status = statusOf(kind, jsonOrNull(row, "capacity"));
  const capacity = kind === "primary" ? (primaryCapacity ?? status.capacity) : status.capacity;
  const base = {
    id: text(row, "id"),
    name: text(row, "name"),
    pairedAt: textOrNull(row, "paired_at"),
    lastSeenAt: textOrNull(row, "last_seen_at"),
    revoked: textOrNull(row, "revoked_at") !== null,
    ...(status.state === undefined ? {} : { state: status.state }),
    ...(capacity === undefined ? {} : { capacity }),
    ...versionOf(kind, textOrNull(row, "version")),
  };
  if (kind === "ssh") {
    const sshAlias = textOrNull(row, "ssh_alias");
    if (sshAlias === null) throw new Error("ssh device has no alias");
    return { ...base, kind, sshAlias };
  }
  if (kind === "primary" || kind === "joined" || kind === "client") return { ...base, kind };
  throw new Error(`unknown device kind ${kind}`);
}

