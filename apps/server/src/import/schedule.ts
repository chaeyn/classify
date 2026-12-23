import type { Schedule } from "@chaeyn/classify-protocol";

const WEEKDAY_NAMES: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

const MAX_TIMES = 24;

type RoutineSchedule =
  | { readonly ok: true; readonly schedule: Schedule }
  | { readonly ok: false; readonly expression: string | null };

export function routineSchedule(value: unknown): RoutineSchedule {
  if (!isRecord(value)) return { ok: false, expression: null };
  const kind = typeof value.kind === "string" ? value.kind : undefined;
  const expression = typeof value.expr === "string" && value.expr.trim().length > 0 ? value.expr.trim() : null;
  if (kind === "every" || (kind === undefined && expression === null && "everyMs" in value)) {
    return everySchedule(value.everyMs);
  }
  if (kind === "at" || (kind === undefined && typeof value.at === "string")) {
    return onceSchedule(value.at);
  }
  if (kind === "cron" || expression !== null) {
    const zone = typeof value.tz === "string" && isTimeZone(value.tz) ? value.tz : value.tz === undefined ? "UTC" : null;
    if (expression === null || zone === null) return { ok: false, expression };
    const schedule = weeklySchedule(expression, zone);
    return schedule === null ? { ok: false, expression } : { ok: true, schedule };
  }
  return { ok: false, expression };
}

function everySchedule(value: unknown): RoutineSchedule {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0 || value % 60_000 !== 0) {
    return { ok: false, expression: null };
  }
  const minutes = value / 60_000;
  if (minutes < 1 || minutes > 10_080) return { ok: false, expression: null };
  return { ok: true, schedule: { kind: "every", minutes } };
}

function onceSchedule(value: unknown): RoutineSchedule {
  if (typeof value !== "string") return { ok: false, expression: null };
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return { ok: false, expression: null };
  return { ok: true, schedule: { kind: "once", at: at.toISOString() } };
}

function weeklySchedule(expression: string, tz: string): Schedule | null {
  const parts = expression.split(/\s+/);
  if (parts.length !== 5) return null;
  const [minuteField, hourField, dayField, monthField, weekdayField] = parts;
  if (dayField !== "*" || monthField !== "*") return null;
  const days = expandWeekdays(weekdayField ?? "");
  if (days === null || days.length === 0) return null;
  const minutes = expandField(minuteField ?? "", 0, 59);
  const hours = expandField(hourField ?? "", 0, 23);
  if (minutes === null || hours === null || minutes.length === 0 || hours.length === 0) return null;
  if (minutes.length * hours.length > MAX_TIMES) return null;
  const times: { hour: number; minute: number }[] = [];
  for (const hour of hours) {
    for (const minute of minutes) times.push({ hour, minute });
  }
  return { kind: "weekly", days, times, tz };
}

function expandWeekdays(field: string): number[] | null {
  const named = field.replace(/[a-z]{3}/gi, (token) => {
    const day = WEEKDAY_NAMES[token.toLowerCase()];
    return day === undefined ? token : String(day);
  });
  const expanded = expandField(named, 0, 7);
  if (expanded === null) return null;
  const days = new Set<number>();
  for (const day of expanded) days.add(day % 7);
  return [...days].sort((left, right) => left - right);
}

function expandField(field: string, min: number, max: number): number[] | null {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    if (part.length === 0) return null;
    const [range, stepText] = part.split("/");
    if (range === undefined) return null;
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isSafeInteger(step) || step < 1) return null;
    let from: number;
    let to: number;
    if (range === "*") {
      from = min;
      to = max;
    } else if (range.includes("-")) {
      const [startText, endText] = range.split("-");
      from = Number(startText);
      to = Number(endText);
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) return null;
    } else {
      const single = Number(range);
      if (!Number.isSafeInteger(single)) return null;
      from = single;
      to = stepText === undefined ? single : max;
    }
    if (from < min || to > max || from > to) return null;
    for (let value = from; value <= to; value += step) out.add(value);
  }
  return [...out].sort((left, right) => left - right);
}

function isTimeZone(value: string): boolean {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
