import type { DatabaseSync } from "node:sqlite";
import { USAGE_AGENTS, type Device, type UsageAgentName } from "@chaeyn/classify-protocol";
import { readAntigravityAccountIdentity } from "../accounts/antigravity-auth.js";
import { ANTIGRAVITY_GEMINI_DIR_ENV, antigravityHomePath, hasAntigravityHome } from "../accounts/antigravity-homes.js";
import { claudeAccountEnv, hasClaudeHome } from "../accounts/claude-homes.js";
import { listAgents } from "../agents/agents.js";
import type { SshScript } from "../agents/ssh.js";
import { listAccounts } from "../accounts/accounts.js";
import { text, textOrNull } from "../db/rows.js";
import { listDevices, readDevice, readPrimary } from "../devices/devices.js";
import { runSshScript } from "../devices/ssh.js";
import { deviceAsks, type DeviceAsks } from "../join/ask.js";
import type { Hub } from "../protocol/hub.js";
import { READ_TIMEOUT_MS, readAgent, readClaudeIdentity, readFailure, systemUsageDeps, type AgentReading, type UsageDeps } from "./read.js";
import { sshUsageDeps } from "./remote.js";
import { usageTarget, type UsageDevice, type UsageInstall, type UsageSeat } from "./place.js";

const JOINED_READ_MS = READ_TIMEOUT_MS + 10_000;
const CANNOT_READ = "that device cannot run a usage read";

export type UsageServices = {
  readonly db: DatabaseSync;
  readonly now: () => Date;
  readonly runEnv: NodeJS.ProcessEnv;
  readonly usage?: UsageDeps;
  readonly accountUsage?: (env: NodeJS.ProcessEnv) => UsageDeps;
  readonly dataDir?: string;
  readonly ssh?: SshScript;
  readonly asks?: Pick<DeviceAsks, "ask" | "online">;
  readonly hub?: Pick<Hub, "pass"> & { readonly flush?: () => void };
};

export type Seat = {
  readonly key: string;
  readonly agent: UsageAgentName;
  readonly device: string;
  readonly identity: string | null;
  readonly credential: string;
  readonly place: UsageSeat | null;
  readonly account: SeatAccount | null;
};

type SeatAccount = { readonly id: string; readonly label: string; readonly ownHome: boolean };

type FixedRow = { readonly device: string; readonly unknown: string };

export type AgentPlan = {
  readonly agent: UsageAgentName;
  readonly fixed: FixedRow | null;
  readonly seats: readonly Seat[];
};

export type SeatResult = { readonly reading: AgentReading | null; readonly offline: boolean; readonly identity?: string | null };

export function planUsage(db: DatabaseSync): AgentPlan[] {
  const machineIds = deviceMachineIds(db);
  const devices = listDevices(db)
    .filter((device) => !device.revoked)
    .map((device) => toUsageDevice(device, machineIds.get(device.id) ?? null));
  const agents = listAgents(db);
  const installs = agents.map(toInstall);
  const primaryId = readPrimary(db);
  const localName = deviceName(db, primaryId);
  return USAGE_AGENTS.map((agent) => {
    const target = usageTarget(agent, primaryId, devices, installs);
    if (target.kind === "local") {
      return { agent, fixed: null, seats: [{ key: `local\n${agent}`, agent, device: localName, identity: null, credential: "", place: null, account: null }] };
    }
    if (target.kind === "missing") return { agent, fixed: { device: localName, unknown: "Not installed" }, seats: [] };
    if (target.kind === "hidden") return { agent, fixed: null, seats: [] };
    if (target.kind === "unsigned") return { agent, fixed: { device: target.device, unknown: "Not signed in" }, seats: [] };
    return {
      agent,
      fixed: null,
      seats: target.seats.map((seat) => {
        const install = installs.find((entry) => entry.deviceId === seat.id && entry.name === agent);
        return {
          key: `${seat.id}\n${agent}`,
          agent,
          device: seat.name,
          identity: seat.identity,
          credential: `${String(install?.signedIn ?? null)}\n${seat.identity ?? ""}\n${seat.kind}\n${seat.sshAlias ?? ""}`,
          place: seat,
          account: null,
        };
      }),
    };
  }).map((plan) => (plan.agent === "claude" || plan.agent === "antigravity" ? withAccountSeats(db, plan, plan.agent, localName) : plan));
}

function withAccountSeats(db: DatabaseSync, plan: AgentPlan, engine: "claude" | "antigravity", localName: string): AgentPlan {
  let listed: ReturnType<typeof listAccounts>["accounts"];
  try {
    listed = listAccounts(db).accounts;
  } catch {
    return plan;
  }
  const accounts = listed.filter(
    (account) => account.kind === "subscription" && account.engine === engine,
  );
  if (accounts.length === 0) return plan;
  const hasHome = engine === "claude" ? hasClaudeHome : hasAntigravityHome;
  const primaryIndex = plan.seats.findIndex((seat) => seat.place === null || seat.place.kind === "primary");
  const primary = primaryIndex === -1 ? null : (plan.seats[primaryIndex] as Seat);
  const defaultAccount = primary === null ? null : (accounts.find((account) => !hasHome(account.id)) ?? null);
  const seats = accounts.map((account): Seat => {
    const ownHome = hasHome(account.id);
    if (primary !== null && defaultAccount !== null && account.id === defaultAccount.id) {
      return {
        ...primary,
        key: `account\n${account.id}`,
        credential: `${primary.credential}\naccount\n${account.id}`,
        account: { id: account.id, label: account.label, ownHome: false },
      };
    }
    return {
      key: `account\n${account.id}`,
      agent: engine,
      device: localName,
      identity: engine === "antigravity" ? (account.identity ?? null) : null,
      credential: `account\n${account.id}\n${String(ownHome)}`,
      place: null,
      account: { id: account.id, label: account.label, ownHome },
    };
  });
  const remaining = defaultAccount !== null ? plan.seats.filter((_, index) => index !== primaryIndex) : plan.seats;
  return { ...plan, fixed: null, seats: [...remaining, ...seats] };
}

export async function readSeat(seat: Seat, services: UsageServices, local: UsageDeps): Promise<SeatResult> {
  const place = seat.place;
  if (seat.account !== null) {
    if (seat.agent === "antigravity") {
      const env = seat.account.ownHome ? antigravityUsageEnv(services.runEnv, seat.account.id) : services.runEnv;
      const deps = services.accountUsage?.(env) ?? services.usage ?? systemUsageDeps(env, services.now, services.dataDir);
      const identity = readAntigravityAccountIdentity(seat.account.id, env, services.now().getTime()) ?? seat.identity;
      return { reading: await readSafely(seat.agent, deps), offline: false, identity };
    }
    if (!seat.account.ownHome) {
      const reading = await readSafely(seat.agent, local);
      const identity = (await readClaudeIdentity(local)) ?? seat.identity;
      return { reading, offline: false, identity };
    }
    const env = { ...services.runEnv, ...claudeAccountEnv(seat.account.id) };
    const deps = services.accountUsage?.(env) ?? services.usage ?? systemUsageDeps(env, services.now, services.dataDir);
    return { reading: await readSafely(seat.agent, deps), offline: false, identity: await readClaudeIdentity(deps) };
  }
  if (place === null || place.kind === "primary") {
    const reading = await readSafely(seat.agent, local);
    const identity = seat.agent === "claude" ? (seat.identity ?? (await readClaudeIdentity(local))) : undefined;
    return { reading, offline: false, ...(identity === undefined ? {} : { identity }) };
  }
  if (place.kind === "ssh" && place.sshAlias !== null && place.sshAlias.length > 0) {
    const deps = sshUsageDeps(place.sshAlias, services.ssh ?? sshFrom(services), services.now);
    return { reading: await readSafely(seat.agent, deps), offline: false };
  }
  if (place.kind === "joined") {
    const asks = askerOf(services);
    if (!asks.online(place.id)) return { reading: null, offline: true };
    try {
      const reading = await asks.ask(place.id, "usage.read", { agent: seat.agent }, { timeoutMs: JOINED_READ_MS });
      return { reading, offline: false };
    } catch (error) {
      if (!asks.online(place.id)) return { reading: null, offline: true };
      return { reading: absent(readFailure(seat.agent, error)), offline: false };
    }
  }
  return { reading: absent(readFailure(seat.agent, new Error(CANNOT_READ))), offline: false };
}

export function seatOnline(seat: Seat, services: UsageServices): boolean | null {
  if (seat.place?.kind !== "joined") return null;
  return askerOf(services).online(seat.place.id);
}

export function absent(unknown: string | null): AgentReading {
  return { plan: null, limits: [], unknown };
}

function antigravityUsageEnv(runEnv: NodeJS.ProcessEnv, accountId: string): NodeJS.ProcessEnv {
  const folder = antigravityHomePath(accountId);
  return folder === null ? runEnv : { ...runEnv, [ANTIGRAVITY_GEMINI_DIR_ENV]: folder };
}

function askerOf(services: UsageServices): Pick<DeviceAsks, "ask" | "online"> {
  return services.asks ?? deviceAsks(services.db);
}

function sshFrom(services: UsageServices): SshScript {
  return (host, script) => runSshScript(host, services.dataDir ?? "", services.runEnv, script, READ_TIMEOUT_MS);
}

async function readSafely(agent: UsageAgentName, deps: UsageDeps): Promise<AgentReading> {
  try {
    return await readAgent(agent, deps);
  } catch (error) {
    return absent(readFailure(agent, error));
  }
}

function toUsageDevice(device: Device, machineId: string | null): UsageDevice {
  return {
    id: device.id,
    name: device.name,
    kind: device.kind,
    sshAlias: device.kind === "ssh" ? device.sshAlias : null,
    machineId,
    online: device.state === "online",
    lastSeenAt: device.lastSeenAt,
    pairedAt: device.pairedAt,
  };
}

function deviceMachineIds(db: DatabaseSync): Map<string, string> {
  const ids = new Map<string, string>();
  for (const row of db.prepare("SELECT id, machine_id FROM devices WHERE revoked_at IS NULL").all()) {
    const machineId = textOrNull(row, "machine_id");
    if (machineId !== null && machineId.length > 0) ids.set(text(row, "id"), machineId);
  }
  return ids;
}

function toInstall(agent: {
  readonly device: string;
  readonly name: string;
  readonly signedIn: boolean | null;
  readonly connected: boolean;
  readonly identity?: string;
}): UsageInstall {
  return { deviceId: agent.device, name: agent.name, signedIn: agent.signedIn, connected: agent.connected, identity: agent.identity ?? null };
}

function deviceName(db: DatabaseSync, primary: string | null): string {
  return (primary === null ? null : readDevice(db, primary)?.name) ?? "This device";
}
