import type { DatabaseSync } from "node:sqlite";
import { MAX_USAGE_ROWS, type Params, type UsageAgent, type UsageAgentName, type UsageList } from "@chaeyn/classify-protocol";
import { recordAccountIdentity } from "../accounts/accounts.js";
import { defaultClaudeAccount, releaseClaudeLimit } from "../accounts/claude-limit.js";
import { recordAccountUsage } from "../accounts/usage.js";
import { eventsAfter, newestSeq } from "../db/database.js";
import { readProtocolTurn } from "../conversations/messages.js";
import { claudeUsageFromLimits } from "../providers/agent/usage.js";
import { absent, planUsage, readSeat, seatOnline, type AgentPlan, type Seat, type SeatResult, type UsageServices } from "./collect.js";
import { DEVICE_OFFLINE } from "./place.js";
import { readFailure, systemUsageDeps, type AgentReading, type UsageDeps } from "./read.js";

export type { UsageServices };

export const READ_EVERY_MS = 60_000;
export const CLI_FALLBACK_MS = 5 * 60_000;
const MAX_BACKOFF_MS = 15 * 60_000;
const TICK_MS = 2_000;
const TURN_QUIET_MS = 2_000;
const TURN_BATCH_MS = 10_000;

const ENDED = new Set(["done", "error", "stopped", "interrupted"]);

type Slot = {
  readonly seat: Seat;
  reading: AgentReading | null;
  checkedAt: string | null;
  offline: boolean;
  running: Promise<void> | null;
  dueAt: number;
  readAt: number;
  failures: number;
  online: boolean | null;
  identity: string | null;
};

type Row = {
  readonly device: string;
  readonly identity: string | null;
  readonly account?: string;
  readonly reading: AgentReading;
  readonly checkedAt: string;
  readonly offline: boolean;
  readonly refreshing: boolean;
};

class UsageMonitor {
  readonly #services: UsageServices;
  readonly #local: UsageDeps;
  #plan: readonly AgentPlan[] = [];
  readonly #slots = new Map<string, Slot>();
  #pushed = "";
  #seq: number;
  #turnFirst: number | null = null;
  #turnLast = 0;
  #stopped = false;

  constructor(services: UsageServices) {
    this.#services = services;
    this.#local = services.usage ?? systemUsageDeps(services.runEnv, services.now, services.dataDir);
    this.#seq = newestSeq(services.db);
    this.replan();
  }

  replan(): void {
    const plan = planUsage(this.#services.db);
    const keep = new Map(plan.flatMap((entry) => entry.seats).map((seat) => [seat.key, seat]));
    for (const [key, slot] of this.#slots) {
      if (keep.get(key)?.credential !== slot.seat.credential) this.#slots.delete(key);
    }
    for (const seat of keep.values()) {
      if (this.#slots.has(seat.key)) continue;
      this.#slots.set(seat.key, {
        seat,
        reading: null,
        checkedAt: null,
        offline: false,
        running: null,
        dueAt: 0,
        readAt: 0,
        failures: 0,
        online: seatOnline(seat, this.#services),
        identity: null,
      });
    }
    this.#plan = plan;
    this.push();
  }

  kick(): void {
    if (this.#stopped) return;
    const now = this.#clock();
    for (const slot of this.#slots.values()) {
      if (slot.running === null && slot.dueAt <= now) void this.#read(slot);
    }
  }

  refresh(): void {
    this.replan();
    for (const slot of this.#slots.values()) slot.dueAt = 0;
    this.kick();
  }

  tick(): void {
    this.replan();
    this.#noteTurns();
    const now = this.#clock();
    for (const slot of this.#slots.values()) {
      const online = seatOnline(slot.seat, this.#services);
      if (online === true && slot.online === false) slot.dueAt = 0;
      slot.online = online;
    }
    if (this.#turnFirst !== null && (now - this.#turnLast >= TURN_QUIET_MS || now - this.#turnFirst >= TURN_BATCH_MS)) {
      this.#turnFirst = null;
      for (const slot of this.#slots.values()) {
        if (now - slot.readAt >= TURN_BATCH_MS) slot.dueAt = 0;
      }
    }
    this.kick();
  }

  list(): UsageList {
    const checkedAt = this.#services.now().toISOString();
    const agents = this.#plan.flatMap((entry) => this.#rows(entry, checkedAt));
    return { agents: agents.slice(0, MAX_USAGE_ROWS), checkedAt };
  }

  stop(): void {
    this.#stopped = true;
  }

  push(): void {
    const hub = this.#services.hub;
    if (hub === undefined || this.#stopped) return;
    const data = this.list();
    const shape = JSON.stringify(data.agents);
    if (shape === this.#pushed) return;
    this.#pushed = shape;
    hub.pass({ event: "usage", seq: newestSeq(this.#services.db), data });
  }

  #read(slot: Slot): Promise<void> {
    if (slot.running !== null) return slot.running;
    const since = this.#services.now().toISOString();
    const running = readSeat(slot.seat, this.#services, this.#local)
      .catch((error: unknown): SeatResult => ({ reading: absent(readFailure(slot.seat.agent, error)), offline: false }))
      .then((result) => {
        slot.running = null;
        if (this.#stopped || this.#slots.get(slot.seat.key) !== slot) return;
        if (this.#apply(slot, result, since)) this.#pushed = "";
        this.push();
      });
    slot.running = running;
    this.push();
    return running;
  }

  #apply(slot: Slot, result: SeatResult, since: string): boolean {
    const now = this.#clock();
    slot.readAt = now;
    if (result.identity !== undefined) slot.identity = result.identity;
    if (result.offline || result.reading === null) {
      slot.offline = result.offline;
      slot.dueAt = now + READ_EVERY_MS;
      return false;
    }
    const reading = result.reading;
    slot.offline = false;
    if (failed(reading)) {
      slot.failures += 1;
      slot.dueAt = now + Math.min(READ_EVERY_MS * 2 ** (slot.failures - 1), MAX_BACKOFF_MS);
      if (signedOut(reading) || slot.reading === null || slot.reading.limits.length === 0) {
        slot.reading = reading;
        slot.checkedAt = this.#services.now().toISOString();
      }
      return false;
    }
    slot.failures = 0;
    slot.dueAt = now + (reading.spawned === true ? CLI_FALLBACK_MS : READ_EVERY_MS);
    slot.reading = reading;
    slot.checkedAt = this.#services.now().toISOString();
    const account = this.#accountOf(slot.seat);
    if (account === null) return false;
    const identity = result.identity ?? slot.identity ?? slot.seat.identity;
    const idChanged = identity !== null && recordAccountIdentity(this.#services.db, account, identity, slot.checkedAt);
    const released = slot.seat.agent === "claude" ? releaseClaudeLimit(this.#services.db, account, reading.limits, since, slot.checkedAt) : false;
    const windows = claudeUsageFromLimits(reading.limits, new Date(slot.checkedAt));
    const usageUpdated = recordAccountUsage(this.#services.db, account, windows, slot.checkedAt);
    if (idChanged || released || usageUpdated) this.#services.hub?.flush?.();
    return released;
  }

  #accountOf(seat: Seat): string | null {
    if (seat.agent !== "claude" && seat.agent !== "antigravity") return null;
    if (seat.account !== null) return seat.account.id;
    if (seat.place !== null && seat.place.kind !== "primary") return null;
    return seat.agent === "claude" ? defaultClaudeAccount(this.#services.db) : null;
  }

  #noteTurns(): void {
    const db = this.#services.db;
    const newest = newestSeq(db);
    if (newest === this.#seq) return;
    const ended = eventsAfter(db, this.#seq).some((event) => {
      if (event.type !== "turn" || event.ref === null) return false;
      const turn = readProtocolTurn(db, event.ref);
      return turn !== null && turn.trigger !== "worker-stream" && ENDED.has(turn.state);
    });
    this.#seq = newest;
    if (!ended) return;
    const now = this.#clock();
    this.#turnFirst ??= now;
    this.#turnLast = now;
  }

  #rows(entry: AgentPlan, checkedAt: string): UsageAgent[] {
    if (entry.fixed !== null) {
      return [toAgent(entry.agent, { ...entry.fixed, identity: null, reading: absent(entry.fixed.unknown), checkedAt, offline: false, refreshing: false }, [])];
    }
    const rows = entry.seats.flatMap((seat): Row[] => {
      const slot = this.#slots.get(seat.key);
      if (slot === undefined) return [];
      const identity = slot.identity ?? seat.identity;
      const account = seat.account === null ? {} : { account: seat.account.label };
      const refreshing = slot.running !== null || slot.reading === null;
      if (slot.reading === null) {
        const reading = absent(slot.offline ? DEVICE_OFFLINE : null);
        return [{ device: seat.device, identity, ...account, reading, checkedAt, offline: slot.offline, refreshing: refreshing && !slot.offline }];
      }
      return [
        {
          device: seat.device,
          identity,
          ...account,
          reading: slot.reading,
          checkedAt: slot.checkedAt ?? checkedAt,
          offline: slot.offline,
          refreshing: slot.running !== null,
        },
      ];
    });
    const installed = rows.filter((row) => row.reading.unknown !== "Not installed");
    if (installed.length === 0) {
      const first = rows[0];
      if (first === undefined) return [];
      return [toAgent(entry.agent, { ...first, identity: null }, [])];
    }
    const named = installed.filter((row) => row.account !== undefined);
    const devices = installed.filter((row) => row.account === undefined);
    if (named.length === 0) return merge(devices).map((group) => toAgent(entry.agent, group.row, group.devices));
    return joinAccounts(entry.agent, named, merge(devices));
  }

  #clock(): number {
    return this.#services.now().getTime();
  }
}

const monitors = new WeakMap<DatabaseSync, UsageMonitor>();

function monitorOf(services: UsageServices): UsageMonitor {
  const known = monitors.get(services.db);
  if (known !== undefined) return known;
  const made = new UsageMonitor(services);
  monitors.set(services.db, made);
  return made;
}

export function listUsage(services: UsageServices, params: Params<"usage.list">): UsageList {
  const monitor = monitorOf(services);
  if (params.refresh === true) {
    monitor.refresh();
  } else {
    monitor.replan();
    monitor.kick();
  }
  return monitor.list();
}

export function usageChanged(services: UsageServices): void {
  const monitor = monitorOf(services);
  monitor.replan();
  monitor.kick();
}

export function usageAccountsChanged(db: DatabaseSync): void {
  const monitor = monitors.get(db);
  if (monitor === undefined) return;
  monitor.replan();
  monitor.kick();
}

export function startUsage(services: UsageServices, tickMs = TICK_MS): () => void {
  const monitor = monitorOf(services);
  monitor.kick();
  const timer = setInterval(() => {
    monitor.tick();
  }, tickMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    monitor.stop();
    monitors.delete(services.db);
  };
}

export function tickUsage(services: UsageServices): void {
  monitorOf(services).tick();
}

function failed(reading: AgentReading): boolean {
  return reading.unknown !== null && reading.unknown.startsWith("Couldn't read ");
}

function signedOut(reading: AgentReading): boolean {
  return reading.unknown !== null && /not signed in/i.test(reading.unknown);
}

function merge(rows: readonly Row[]): Array<{ readonly row: Row; readonly devices: readonly string[] }> {
  const groups = new Map<string, Row[]>();
  const out: Row[][] = [];
  for (const row of rows) {
    const key = row.identity?.trim().toLowerCase() ?? "";
    const group = key.length > 0 ? groups.get(key) : undefined;
    if (group !== undefined) {
      group.push(row);
      continue;
    }
    const next = [row];
    if (key.length > 0) groups.set(key, next);
    out.push(next);
  }
  return out.map((group) => {
    const first = group[0] as Row;
    const best =
      group.find((row) => row.reading.limits.length > 0 && !row.offline) ??
      group.find((row) => row.reading.unknown === null && !row.offline && !row.refreshing) ??
      group.find((row) => !row.offline) ??
      first;
    return { row: best, devices: group.map((row) => row.device) };
  });
}

function joinAccounts(
  agent: UsageAgentName,
  accounts: readonly Row[],
  groups: ReadonlyArray<{ readonly row: Row; readonly devices: readonly string[] }>,
): UsageAgent[] {
  const claimed = new Set<number>();
  const joined = accounts.map((row) => {
    const key = row.identity?.trim().toLowerCase() ?? "";
    const matches = groups.flatMap((group, index) =>
      key.length > 0 && group.row.identity?.trim().toLowerCase() === key ? [{ group, index }] : [],
    );
    for (const match of matches) claimed.add(match.index);
    const devices = [...new Set([row.device, ...matches.flatMap((match) => match.group.devices)])];
    const fallback = matches.find((match) => row.reading.limits.length === 0 && match.group.row.reading.limits.length > 0);
    const shown = fallback === undefined ? row : { ...row, reading: fallback.group.row.reading, checkedAt: fallback.group.row.checkedAt };
    return toAgent(agent, shown, devices);
  });
  const rest = groups.flatMap((group, index) => (claimed.has(index) || group.row.identity === null ? [] : [{ ...toAgent(agent, group.row, group.devices), unlisted: true as const }]));
  return [...joined, ...rest];
}

function toAgent(agent: UsageAgentName, row: Row, devices: readonly string[]): UsageAgent {
  return {
    agent,
    device: row.device,
    plan: row.reading.plan,
    limits: [...row.reading.limits],
    unknown: row.reading.unknown,
    checkedAt: row.checkedAt,
    ...(devices.length > 1 ? { devices: [...devices] } : {}),
    ...(row.identity === null ? {} : { account: row.identity }),
    ...(row.account === undefined ? {} : { name: row.account }),
    ...(row.offline ? { offline: true } : {}),
    ...(row.refreshing ? { refreshing: true } : {}),
  };
}
