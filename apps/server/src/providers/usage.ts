import type { UsageWindow } from "@chaeyn/classify-protocol";

const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const WHOLE = /^\d{1,12}$/;
const RESET_HORIZON_MS = 60 * 24 * 60 * 60 * 1000;
const SLOTS = ["primary", "secondary"] as const;

type Slot = (typeof SLOTS)[number];

export function planUsageFromHeaders(headers: Headers, now: Date): UsageWindow[] {
  const windows: UsageWindow[] = [];
  for (const slot of SLOTS) {
    const window = planWindow(headers, slot, now);
    if (window !== null) windows.push(window);
  }
  return windows;
}

function planWindow(headers: Headers, slot: Slot, now: Date): UsageWindow | null {
  const used = decimal(headers.get(`x-codex-${slot}-used-percent`));
  if (used === null) return null;
  const minutes = whole(headers.get(`x-codex-${slot}-window-minutes`));
  const reset = whole(headers.get(`x-codex-${slot}-reset-at`));
  if (used === 0 && (minutes === null || minutes === 0) && reset === null) return null;
  return {
    id: slot,
    label: windowLabel(slot, minutes),
    usedPercent: clampPercent(used),
    resetsAt: reset === null ? null : resetFromEpochSeconds(reset, now),
  };
}

export function windowLabel(slot: Slot, minutes: number | null): string {
  if (minutes === null || minutes <= 0) return slot === "primary" ? "Primary limit" : "Secondary limit";
  if (minutes % 10_080 === 0) return minutes === 10_080 ? "Weekly limit" : `${String(minutes / 10_080)}-week limit`;
  if (minutes % 1_440 === 0) return minutes === 1_440 ? "Daily limit" : `${String(minutes / 1_440)}-day limit`;
  if (minutes % 60 === 0) return `${String(minutes / 60)}-hour limit`;
  return `${String(minutes)}-minute limit`;
}

export function clampPercent(value: number): number {
  if (value <= 0) return 0;
  if (value >= 100) return 100;
  return value;
}

export function resetFromEpochSeconds(seconds: number, now: Date): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const at = Math.floor(seconds) * 1000;
  const from = now.getTime();
  if (at <= from || at - from > RESET_HORIZON_MS) return null;
  return new Date(at).toISOString();
}

function decimal(value: string | null): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (!DECIMAL.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function whole(value: string | null): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return WHOLE.test(trimmed) ? Number(trimmed) : null;
}
