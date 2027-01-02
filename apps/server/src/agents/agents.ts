import type { DatabaseSync } from "node:sqlite";
import { engineName, type Agent, type Device, type Params } from "@chaeyn/classify-protocol";
import { hasClaudeHome } from "../accounts/claude-homes.js";
import { DSH_PRIMARY_ONLY_REASON } from "../engines/dsh.js";
import { appendEvent, withTransaction } from "../db/database.js";
import { int, text, textOrNull, type Row } from "../db/rows.js";
import { readDevice } from "../devices/devices.js";
import { workerEngineName } from "../engines/followers.js";
import { MethodError } from "../protocol/errors.js";

const AGENTS_REF = "agents";
const COLUMNS = "device_id, name, version, signed_in, connected, checked_at, identity";

export interface AgentReport {
  readonly name: string;
  readonly version: string;
  readonly signedIn: boolean | null;
  readonly identity?: string;
}

export interface AgentDetection {
  readonly agents: readonly AgentReport[];
  readonly unread: readonly string[];
}

export function listAgents(db: DatabaseSync, device?: string): Agent[] {
  if (device === undefined) {
    return db.prepare(`SELECT ${COLUMNS} FROM agents ORDER BY device_id, name`).all().map(agentOf);
  }
  return db.prepare(`SELECT ${COLUMNS} FROM agents WHERE device_id = ? ORDER BY name`).all(device).map(agentOf);
}

export function listAgentsFor(db: DatabaseSync, params: Params<"agent.list">): Agent[] {
  if (params.device !== undefined) requireDevice(db, params.device);
  return listAgents(db, params.device);
}

export function applyAgentReport(
  db: DatabaseSync,
  device: string,
  report: readonly AgentReport[],
  now: string,
  unread: readonly string[] = [],
): Agent[] {
  const owner = requireDevice(db, device);
  const reported = new Map<string, AgentReport>();
  for (const entry of report) {
    const name = engineName(entry.name);
    if (name !== entry.name && reported.has(name)) continue;
    reported.set(name, { ...entry, name });
  }
  return withTransaction(db, () => {
    const before = listAgents(db, device);
    const disconnected = disconnectedNames(db, device);
    const defaultConnected = owner.kind === "primary" || owner.kind === "joined" || owner.kind === "ssh";
    const kept = new Set(unread.map(engineName));
    for (const agent of before) {
      if (reported.size === 0 || reported.has(agent.name) || kept.has(agent.name)) continue;
      db.prepare("DELETE FROM agents WHERE device_id = ? AND name = ?").run(device, agent.name);
    }
    for (const entry of reported.values()) {
      const connected = defaultConnected && !disconnected.has(entry.name) ? 1 : 0;
      db.prepare(
        `INSERT INTO agents (device_id, name, version, signed_in, connected, checked_at, identity) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (device_id, name) DO UPDATE SET
           version = excluded.version, signed_in = excluded.signed_in, checked_at = excluded.checked_at, identity = excluded.identity`,
      ).run(device, entry.name, entry.version, flagOrNull(entry.signedIn), connected, now, identityOf(entry));
    }
    const after = listAgents(db, device);
    if (!sameFacts(before, after)) appendEvent(db, { type: "agent", ref: AGENTS_REF, createdAt: now });
    return after;
  });
}

export function connectAgent(db: DatabaseSync, params: Params<"agent.connect">, now: string): Agent {
  const device = requireDevice(db, params.device);
  if (device.revoked) throw new MethodError("conflict", `device ${params.device} is revoked`);
  return setConnected(db, params.device, engineName(params.name), true, now);
}

export function disconnectAgent(db: DatabaseSync, params: Params<"agent.disconnect">, now: string): Agent {
  requireDevice(db, params.device);
  return setConnected(db, params.device, engineName(params.name), false, now);
}

export function agentProblem(db: DatabaseSync, device: Device, engine: string | null, account?: string | null): string | null {
  const name = workerEngineName(engine);
  if (name === "dsh" && device.kind !== "primary") return DSH_PRIMARY_ONLY_REASON;
  if (device.kind === "ssh") return null;
  if (name === null) return null;
  const agent = readAgent(db, device.id, name);
  if (agent === null) return `the agent ${name} is not installed on the device ${device.name}`;
  if (!agent.connected) return `the agent ${name} is not connected on the device ${device.name}`;
  const named = name === "claude" && device.kind === "primary" && account != null && hasClaudeHome(account) ? accountSignIn(db, account) : null;
  if (named !== null) return named.signedIn ? null : `the Claude account ${named.label} (${account ?? ""}) is not signed in on the device ${device.name}; run classify account signin ${account ?? ""}`;
  if (agent.signedIn === false) return `the agent ${name} is not signed in on the device ${device.name}`;
  return null;
}

function accountSignIn(db: DatabaseSync, id: string): { readonly label: string; readonly signedIn: boolean } | null {
  const row = db.prepare("SELECT label, status FROM accounts WHERE id = ? AND kind = 'agent' AND provider = 'claude'").get(id);
  return row === undefined ? null : { label: text(row, "label"), signedIn: text(row, "status") === "signed-in" };
}

function setConnected(db: DatabaseSync, device: string, name: string, connected: boolean, now: string): Agent {
  return withTransaction(db, () => {
    const agent = readAgent(db, device, name);
    if (agent === null) throw new MethodError("not_found", `the device ${device} reported no agent ${name}`);
    if (connected) {
      db.prepare("DELETE FROM agent_disconnects WHERE device_id = ? AND name = ?").run(device, name);
    } else {
      db.prepare(
        `INSERT INTO agent_disconnects (device_id, name, disconnected_at) VALUES (?, ?, ?)
         ON CONFLICT (device_id, name) DO UPDATE SET disconnected_at = excluded.disconnected_at`,
      ).run(device, name, now);
    }
    if (agent.connected === connected) return agent;
    db.prepare("UPDATE agents SET connected = ? WHERE device_id = ? AND name = ?").run(connected ? 1 : 0, device, name);
    appendEvent(db, { type: "agent", ref: AGENTS_REF, createdAt: now });
    return { ...agent, connected };
  });
}

function disconnectedNames(db: DatabaseSync, device: string): Set<string> {
  const rows = db.prepare("SELECT name FROM agent_disconnects WHERE device_id = ?").all(device);
  return new Set(rows.map((row) => text(row, "name")));
}

function readAgent(db: DatabaseSync, device: string, name: string): Agent | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM agents WHERE device_id = ? AND name = ?`).get(device, name);
  return row === undefined ? null : agentOf(row);
}

function requireDevice(db: DatabaseSync, id: string): Device {
  const device = readDevice(db, id);
  if (device === null) throw new MethodError("not_found", `no device ${id}`);
  return device;
}

function agentOf(row: Row): Agent {
  const signedIn = row["signed_in"];
  const identity = textOrNull(row, "identity");
  return {
    device: text(row, "device_id"),
    name: text(row, "name"),
    version: text(row, "version"),
    signedIn: signedIn === null ? null : signedIn === 1,
    connected: int(row, "connected") === 1,
    checkedAt: text(row, "checked_at"),
    ...(identity === null ? {} : { identity }),
  };
}

function flagOrNull(value: boolean | null): number | null {
  if (value === null) return null;
  return value ? 1 : 0;
}

function sameFacts(before: readonly Agent[], after: readonly Agent[]): boolean {
  if (before.length !== after.length) return false;
  return before.every((agent, index) => {
    const next = after[index];
    return (
      next !== undefined &&
      next.name === agent.name &&
      next.version === agent.version &&
      next.signedIn === agent.signedIn &&
      next.connected === agent.connected &&
      (next.identity ?? null) === (agent.identity ?? null)
    );
  });
}

function identityOf(entry: AgentReport): string | null {
  const identity = entry.identity?.trim() ?? "";
  return identity.length > 0 ? identity : null;
}
