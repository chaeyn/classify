import type { Schedule } from "@chaeyn/classify-protocol";

const OFFSETS = [-120, -90, -60, -30, 0, 30, 60, 90, 120] as const;

type Civil = { readonly year: number; readonly month: number; readonly day: number };

type Wall = Civil & { readonly hour: number; readonly minute: number; readonly second: number };

export function nextRun(schedule: Schedule, now: Date): string | null {
  if (schedule.kind === "every") return new Date(now.getTime() + schedule.minutes * 60_000).toISOString();
  if (schedule.kind === "once") {
    const at = new Date(schedule.at);
    return at.getTime() >= now.getTime() ? at.toISOString() : null;
  }
  return nextWeekly(schedule, now);
}

export function canonicalize(schedule: Schedule): Schedule {
  if (schedule.kind === "every") return { kind: "every", minutes: schedule.minutes };
  if (schedule.kind === "once") return { kind: "once", at: new Date(schedule.at).toISOString() };
  return {
    kind: "weekly",
    days: [...schedule.days].sort((left, right) => left - right),
    times: [...schedule.times]
      .map((time) => ({ hour: time.hour, minute: time.minute }))
      .sort((left, right) => left.hour - right.hour || left.minute - right.minute),
    tz: schedule.tz,
  };
}

function nextWeekly(schedule: Extract<Schedule, { kind: "weekly" }>, now: Date): string | null {
  const format = formatter(schedule.tz);
  const start = readWall(now, format);
  let best: number | null = null;
  for (let offset = 0; offset <= 8; offset += 1) {
    const date = addDays(start, offset);
    if (!schedule.days.includes(weekday(date))) continue;
    for (const time of schedule.times) {
      for (const instant of occurrences(date, time.hour, time.minute, format)) {
        const ms = instant.getTime();
        if (ms < now.getTime()) continue;
        if (best === null || ms < best) best = ms;
      }
    }
  }
  return best === null ? null : new Date(best).toISOString();
}

function occurrences(date: Civil, hour: number, minute: number, format: Intl.DateTimeFormat): Date[] {
  const naive = Date.UTC(date.year, date.month - 1, date.day, hour, minute, 0);
  const guess = naive - offsetMinutes(new Date(naive), format) * 60_000;
  const found: Date[] = [];
  const seen = new Set<number>();
  for (const delta of OFFSETS) {
    const instant = new Date(guess + delta * 60_000);
    const wall = readWall(instant, format);
    if (
      wall.year !== date.year ||
      wall.month !== date.month ||
      wall.day !== date.day ||
      wall.hour !== hour ||
      wall.minute !== minute ||
      wall.second !== 0
    ) {
      continue;
    }
    const ms = instant.getTime();
    if (seen.has(ms)) continue;
    seen.add(ms);
    found.push(instant);
  }
  found.sort((left, right) => left.getTime() - right.getTime());
  return found;
}

function offsetMinutes(instant: Date, format: Intl.DateTimeFormat): number {
  const wall = readWall(instant, format);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return Math.round((asUtc - instant.getTime()) / 60_000);
}

function readWall(instant: Date, format: Intl.DateTimeFormat): Wall {
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of format.formatToParts(instant)) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") hour = Number(part.value);
    else if (part.type === "minute") minute = Number(part.value);
    else if (part.type === "second") second = Number(part.value);
  }
  if (hour === 24) hour = 0;
  return { year, month, day, hour, minute, second };
}

function formatter(tz: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function addDays(date: Civil, days: number): Civil {
  const utc = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: utc.getUTCFullYear(), month: utc.getUTCMonth() + 1, day: utc.getUTCDate() };
}

function weekday(date: Civil): number {
  return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
}
