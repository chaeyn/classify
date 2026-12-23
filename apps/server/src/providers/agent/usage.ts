import type { AccountUsage, UsageLimit, UsageWindow } from "@chaeyn/classify-protocol";
import { clampPercent, resetFromEpochSeconds } from "../usage.js";
import { field, text } from "./jsonrpc.js";

export const CLAUDE_RATE_LIMIT_META = "_claude/rateLimit";
export const CLAUDE_LIMIT_TEXT = "Claude usage limit reached";

const LIMIT_PREFIXES = [
  "You've hit your",
  "You've reached your",
  "You're out of usage credits",
  "You're out of extra usage",
  "Your org is out of usage",
  "Your seat type doesn't include usage",
  "Your seat type doesn't include extra usage",
  "Your usage allocation has been disabled",
  "Your group's usage limit is set to $0",
  "Claude AI usage limit reached",
];

const RPC_INTERNAL_ERROR = /^Internal error:\s*/;
const OVERAGE = new Set(["allowed", "allowed_warning"]);
const FIVE_HOURS = 300;
const WEEK = 10_080;
const RESET_HORIZON_MS = 60 * 24 * 60 * 60 * 1000;

function isModelWindow(id: string): boolean {
  return id.startsWith("seven-day-");
}

export type ClaudeLimit = { readonly resetsAt: string | null };

const WINDOWS: Readonly<Record<string, { readonly id: string; readonly label: string }>> = {
  five_hour: { id: "five-hour", label: "5-hour limit" },
  seven_day: { id: "seven-day", label: "Weekly limit" },
  seven_day_opus: { id: "seven-day-opus", label: "Weekly Opus limit" },
  seven_day_sonnet: { id: "seven-day-sonnet", label: "Weekly Sonnet limit" },
};

export function claudeUsageFromRateLimit(info: unknown, now: Date): UsageWindow[] {
  const type = text(field(info, "rateLimitType"));
  const known = type === undefined || !Object.hasOwn(WINDOWS, type) ? undefined : WINDOWS[type];
  if (known === undefined) return [];
  const rejected = text(field(info, "status")) === "rejected";
  const utilization = field(info, "utilization");
  const reported = typeof utilization === "number" && Number.isFinite(utilization) && utilization >= 0 ? utilization : null;
  if (reported === null && !rejected) return [];
  const reset = field(info, "resetsAt");
  return [
    {
      id: known.id,
      label: known.label,
      usedPercent: rejected ? 100 : clampPercent((reported ?? 0) * 100),
      resetsAt: typeof reset === "number" ? resetFromEpochSeconds(reset, now) : null,
    },
  ];
}

export function claudeLimitFromRateLimit(info: unknown, now: Date): ClaudeLimit | null {
  if (text(field(info, "status")) !== "rejected") return null;
  const overage = text(field(info, "overageStatus"));
  if ((overage !== undefined && OVERAGE.has(overage)) || field(info, "isUsingOverage") === true) return null;
  const reset = field(info, "resetsAt");
  return { resetsAt: typeof reset === "number" ? resetFromEpochSeconds(reset, now) : null };
}

export function claudeUsageFromLimits(limits: readonly UsageLimit[], now: Date): UsageWindow[] {
  const seen = new Set<string>();
  const windows: UsageWindow[] = [];
  for (const limit of limits) {
    const mapped = mapClaudeLimit(limit);
    if (mapped === null || seen.has(mapped.id)) continue;
    seen.add(mapped.id);
    windows.push({
      id: mapped.id,
      label: mapped.label,
      usedPercent: clampPercent(limit.usedPercent),
      resetsAt: futureReset(limit.resetsAt, now),
    });
  }
  return windows;
}

function mapClaudeLimit(limit: UsageLimit): { readonly id: string; readonly label: string } | null {
  const lower = limit.name.trim().toLowerCase();
  if (lower === "all models") {
    if (limit.window === FIVE_HOURS) return { id: "five-hour", label: "5-hour limit" };
    if (limit.window === WEEK) return { id: "seven-day", label: "Weekly limit" };
  }
  if (limit.window === WEEK) {
    const slug = slugify(lower);
    if (slug.length === 0) return null;
    const id = `seven-day-${slug}`.slice(0, 32).replace(/-+$/, "");
    if (id.length === 0) return null;
    return { id, label: `Weekly ${limit.name.trim()} limit`.slice(0, 200) };
  }
  const slug = slugify(lower);
  if (slug.length === 0) return null;
  return { id: slug.slice(0, 32).replace(/-+$/, ""), label: limit.name.trim().slice(0, 200) };
}

function slugify(value: string): string {
  return value.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function futureReset(iso: string | null, now: Date): string | null {
  if (iso === null) return null;
  const at = Date.parse(iso);
  const from = now.getTime();
  if (!Number.isFinite(at) || at <= from || at - from > RESET_HORIZON_MS) return null;
  return new Date(at).toISOString();
}

export function claudeLimitFromUsage(usage: AccountUsage | null, now: Date): ClaudeLimit | null {
  if (usage === null) return null;
  let latest: number | null = null;
  for (const window of usage.windows) {
    if (isModelWindow(window.id) || window.usedPercent < 100 || window.resetsAt === null) continue;
    const at = Date.parse(window.resetsAt);
    if (!Number.isFinite(at) || at <= now.getTime()) continue;
    if (latest === null || at > latest) latest = at;
  }
  return latest === null ? null : { resetsAt: new Date(latest).toISOString() };
}

export function isClaudeLimitText(message: string): boolean {
  const trimmed = message.trim().replace(RPC_INTERNAL_ERROR, "");
  return LIMIT_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

export function claudeLimitMessage(limit: ClaudeLimit): string {
  return limit.resetsAt === null ? CLAUDE_LIMIT_TEXT : `${CLAUDE_LIMIT_TEXT}, resets at ${limit.resetsAt}`;
}

export function claudeUsageLeft(usage: AccountUsage | null): number | null {
  const used = (usage?.windows ?? []).filter((window) => !isModelWindow(window.id)).map((window) => window.usedPercent);
  return used.length === 0 ? null : Math.max(0, 100 - Math.max(...used));
}
