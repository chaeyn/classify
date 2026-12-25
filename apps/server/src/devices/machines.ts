import type { DatabaseSync } from "node:sqlite";
import type { DeviceCapacity, Machine, MachinePart } from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";
import { jsonOrNull, text, textOrNull, type Row } from "../db/rows.js";
import { MethodError } from "../protocol/errors.js";
import { serverVersion } from "../release/version.js";
import { statusOf } from "./capacity.js";

const MACHINE_COLUMNS = "id, name, kind, machine_id, ssh_alias, paired_at, last_seen_at, capacity, version";

type Connected = (device: string) => boolean;

export function recordMachineId(db: DatabaseSync, id: string, machineId: string, version: string | undefined, now: string): boolean {
  return withTransaction(db, () => {
    const row = db.prepare("SELECT kind, machine_id, version, revoked_at FROM devices WHERE id = ?").get(id);
    if (row === undefined) throw new MethodError("not_found", `no device ${id}`);
    const kind = text(row, "kind");
    if (kind !== "client" && kind !== "joined" && kind !== "primary") {
      throw new MethodError("forbidden", "only the app and the daemon report a machine id");
    }
    if (textOrNull(row, "revoked_at") !== null) throw new MethodError("conflict", `device ${id} is revoked`);
    const sameId = textOrNull(row, "machine_id") === machineId;
    const sameVersion = version === undefined || textOrNull(row, "version") === version;
    if (sameId && sameVersion) return false;
    db.prepare("UPDATE devices SET machine_id = ?, version = COALESCE(?, version) WHERE id = ?").run(machineId, version ?? null, id);
    appendEvent(db, { type: "device", ref: id, createdAt: now });
    return true;
  });
}

export function recordPrimaryMachineId(db: DatabaseSync, id: string, machineId: string): void {
  db.prepare("UPDATE devices SET machine_id = ? WHERE id = ? AND kind = 'primary' AND machine_id IS NOT ?").run(machineId, id, machineId);
}

export function listMachines(db: DatabaseSync, connected: Connected, primaryCapacity?: DeviceCapacity): Machine[] {
  const rows = db
    .prepare(`SELECT ${MACHINE_COLUMNS} FROM devices WHERE revoked_at IS NULL ORDER BY paired_at, id`)
    .all();
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = textOrNull(row, "machine_id") ?? text(row, "id");
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [row]);
    else group.push(row);
  }
  return [...groups].map(([key, members]) => toMachine(key, members, connected, primaryCapacity));
}

export function revokeMachine(db: DatabaseSync, key: string, actor: string, now: string): string[] {
  return withTransaction(db, () => {
    const members = membersOf(db, key);
    if (members.some((row) => text(row, "kind") === "primary")) {
      throw new MethodError("forbidden", "the main device cannot be revoked");
    }
    return revokeRows(db, members, actor, "machine.revoke", now);
  });
}

export function stopMachineDaemon(db: DatabaseSync, key: string, actor: string, now: string): string[] {
  return withTransaction(db, () => {
    const members = membersOf(db, key);
    if (members.some((row) => text(row, "kind") === "primary")) {
      throw new MethodError("forbidden", "the main device cannot be stopped from here");
    }
    const daemons = members.filter((row) => text(row, "kind") === "joined");
    if (daemons.length === 0 && members.some((row) => text(row, "kind") === "ssh")) {
      throw new MethodError("invalid_params", "an ssh device has no daemon to stop");
    }
    return revokeRows(db, daemons, actor, "machine.daemon.stop", now);
  });
}

function membersOf(db: DatabaseSync, key: string): Row[] {
  const rows = db
    .prepare(`SELECT ${MACHINE_COLUMNS}, revoked_at FROM devices WHERE machine_id = ? OR id = ? ORDER BY paired_at, id`)
    .all(key, key);
  if (rows.length === 0) throw new MethodError("not_found", `no machine ${key}`);
  return rows;
}

function revokeRows(db: DatabaseSync, rows: readonly Row[], actor: string, action: string, now: string): string[] {
  const revoked: string[] = [];
  for (const row of rows) {
    if (textOrNull(row, "revoked_at") !== null) continue;
    const id = text(row, "id");
    db.prepare("UPDATE devices SET revoked_at = ? WHERE id = ?").run(now, id);
    appendEvent(db, { type: "device", ref: id, createdAt: now });
    db.prepare("INSERT INTO audit (time, actor, action, target) VALUES (?, ?, ?, ?)").run(now, actor, action, id);
    revoked.push(id);
  }
  return revoked;
}

function toMachine(
  key: string,
  members: readonly Row[],
  connected: Connected,
  primaryCapacity?: DeviceCapacity,
): Machine {
  const app = latest(members.filter((row) => text(row, "kind") === "client"));
  const daemon = latest(members.filter((row) => text(row, "kind") !== "client"));
  const appPart = app === null ? null : toPart(app, connected, primaryCapacity);
  const daemonPart = daemon === null ? null : toPart(daemon, connected, primaryCapacity);
  const named = daemon ?? app;
  if (named === null) throw new Error("machine without a device");
  const states = [daemonPart?.state, appPart?.state].filter((state) => state !== undefined);
  const state = states.includes("online") ? "online" : states.length > 0 ? "offline" : undefined;
  const version = daemonPart?.version ?? appPart?.version;
  return {
    id: key,
    name: text(named, "name"),
    merged: textOrNull(named, "machine_id") !== null && app !== null && daemon !== null,
    app: appPart,
    daemon: daemonPart,
    ...(state === undefined ? {} : { state }),
    ...(version === undefined ? {} : { version }),
  };
}

function latest(rows: readonly Row[]): Row | null {
  let best: Row | null = null;
  for (const row of rows) {
    if (best === null || seenKey(row) >= seenKey(best)) best = row;
  }
  return best;
}

function seenKey(row: Row): string {
  return `${textOrNull(row, "last_seen_at") ?? ""}|${textOrNull(row, "paired_at") ?? ""}`;
}

function toPart(row: Row, connected: Connected, primaryCapacity?: DeviceCapacity): MachinePart {
  const kind = text(row, "kind");
  if (kind !== "primary" && kind !== "joined" && kind !== "ssh" && kind !== "client") throw new Error(`unknown device kind ${kind}`);
  const id = text(row, "id");
  const status = statusOf(kind, jsonOrNull(row, "capacity"));
  const state = kind === "client" ? (connected(id) ? "online" : "offline") : status.state;
  const capacity = kind === "primary" ? (primaryCapacity ?? status.capacity) : status.capacity;
  const stored = textOrNull(row, "version");
  const version = kind === "primary" ? serverVersion() : stored;
  const sshAlias = textOrNull(row, "ssh_alias");
  return {
    id,
    kind,
    lastSeenAt: textOrNull(row, "last_seen_at"),
    ...(state === undefined ? {} : { state }),
    ...(version === null ? {} : { version }),
    ...(kind === "ssh" && sshAlias !== null ? { sshAlias } : {}),
    ...(capacity === undefined ? {} : { capacity }),
  };
}
