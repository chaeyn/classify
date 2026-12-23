import type { DatabaseSync } from "node:sqlite";
import { MAX_USAGE_WINDOWS, type AccountUsage, type UsageWindow } from "@chaeyn/classify-protocol";
import { appendEvent, withTransaction } from "../db/database.js";

export const UNDATED_WINDOW_MS = 24 * 60 * 60 * 1000;

const ORDER = ["primary", "secondary", "five-hour", "seven-day", "seven-day-opus", "seven-day-sonnet"];

type Held = { readonly window: UsageWindow; readonly seenAt: number };

const stores = new WeakMap<DatabaseSync, Map<string, Map<string, Held>>>();

export function readAccountUsage(db: DatabaseSync, id: string, now: Date): AccountUsage | null {
  const held = stores.get(db)?.get(id);
  if (held === undefined) return null;
  return present(live(held, now.getTime()));
}

export function recordAccountUsage(db: DatabaseSync, id: string, windows: readonly UsageWindow[], now: string): boolean {
  const at = Date.parse(now);
  if (!Number.isFinite(at) || windows.length === 0) return false;
  let accounts = stores.get(db);
  if (accounts === undefined) {
    accounts = new Map();
    stores.set(db, accounts);
  }
  const before = live(accounts.get(id) ?? new Map<string, Held>(), at);
  const after = new Map(before);
  for (const window of windows) after.set(window.id, { window, seenAt: at });
  const kept = new Map(order([...after.values()]).slice(0, MAX_USAGE_WINDOWS).map((held) => [held.window.id, held]));
  accounts.set(id, kept);
  if (!usageChanged(present(before), present(kept))) return false;
  return withTransaction(db, () => {
    if (db.prepare("SELECT 1 FROM accounts WHERE id = ?").get(id) === undefined) return false;
    appendEvent(db, { type: "account", ref: id, createdAt: now });
    return true;
  });
}

export function clearAccountUsage(db: DatabaseSync, id: string): void {
  stores.get(db)?.delete(id);
}

export function usageChanged(before: AccountUsage | null, after: AccountUsage | null): boolean {
  if (before === null || after === null) return before !== after;
  if (before.windows.length !== after.windows.length) return true;
  return after.windows.some((window, index) => {
    const earlier = before.windows[index];
    return (
      earlier === undefined ||
      earlier.id !== window.id ||
      earlier.label !== window.label ||
      Math.round(earlier.usedPercent) !== Math.round(window.usedPercent) ||
      minuteOf(earlier.resetsAt) !== minuteOf(window.resetsAt)
    );
  });
}

function live(held: ReadonlyMap<string, Held>, now: number): Map<string, Held> {
  const kept = new Map<string, Held>();
  for (const [id, entry] of held) {
    const reset = entry.window.resetsAt;
    if (reset === null ? now - entry.seenAt > UNDATED_WINDOW_MS : Date.parse(reset) <= now) continue;
    kept.set(id, entry);
  }
  return kept;
}

function present(held: ReadonlyMap<string, Held>): AccountUsage | null {
  const entries = order([...held.values()]);
  if (entries.length === 0) return null;
  const newest = Math.max(...entries.map((entry) => entry.seenAt));
  return { windows: entries.map((entry) => entry.window), updatedAt: new Date(newest).toISOString() };
}

function order(entries: readonly Held[]): Held[] {
  return [...entries].sort((a, b) => rank(a.window.id) - rank(b.window.id) || a.window.id.localeCompare(b.window.id));
}

function rank(id: string): number {
  const index = ORDER.indexOf(id);
  return index === -1 ? ORDER.length : index;
}

function minuteOf(value: string | null): number | null {
  return value === null ? null : Math.floor(Date.parse(value) / 60_000);
}
