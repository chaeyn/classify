import type { T } from '../i18n';
import type { Schedule } from '../protocol';
import type { Validation } from './settingsForms.ts';

export type RoutineKind = 'weekly' | 'every' | 'once';
export type IntervalUnit = 'minutes' | 'hours';

export type RoutineDraft = {
  readonly name: string;
  readonly prompt: string;
  readonly kind: RoutineKind;
  readonly days: readonly number[];
  readonly times: readonly string[];
  readonly intervalAmount: string;
  readonly intervalUnit: IntervalUnit;
  readonly onceAt: string;
  readonly tz: string;
};

export const ROUTINE_KINDS: readonly RoutineKind[] = ['weekly', 'every', 'once'];
export const WEEKDAYS: readonly number[] = [0, 1, 2, 3, 4, 5, 6];

export type ClockTimeValue = { readonly hour: number; readonly minute: number };

export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatClockTime(time: ClockTimeValue): string {
  return `${pad2(time.hour)}:${pad2(time.minute)}`;
}

export function parseClockTime(raw: string): ClockTimeValue | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (match === null) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

export function toggleWeekday(days: readonly number[], day: number): number[] {
  if (!Number.isInteger(day) || day < 0 || day > 6) return [...days];
  return days.includes(day)
    ? days.filter((value) => value !== day)
    : [...days, day].sort((a, b) => a - b);
}

export function localDateTimeText(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function defaultRoutineDraft(now = Date.now()): RoutineDraft {
  const tomorrow = new Date(now + 24 * 3_600_000);
  tomorrow.setHours(9, 0, 0, 0);
  return {
    name: '',
    prompt: '',
    kind: 'weekly',
    days: [1, 2, 3, 4, 5],
    times: ['09:00'],
    intervalAmount: '1',
    intervalUnit: 'hours',
    onceAt: localDateTimeText(tomorrow.getTime()),
    tz: deviceTimeZone(),
  };
}

export function buildWeeklySchedule(
  input: { readonly days: readonly number[]; readonly times: readonly string[]; readonly tz: string },
  tr: T,
): Validation<Extract<Schedule, { kind: 'weekly' }>> {
  const days = [...new Set(input.days.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))].sort(
    (a, b) => a - b,
  );
  if (days.length === 0) return { ok: false, error: tr('routine.error.day') };
  if (input.times.length === 0) return { ok: false, error: tr('routine.error.timeRequired') };
  if (input.times.length > 24) return { ok: false, error: tr('routine.error.tooManyTimes') };
  const parsed: ClockTimeValue[] = [];
  const seen = new Set<number>();
  for (const raw of input.times) {
    const time = parseClockTime(raw);
    if (time === null) return { ok: false, error: tr('routine.error.timeShape', { time: raw }) };
    const key = time.hour * 60 + time.minute;
    if (seen.has(key)) return { ok: false, error: tr('routine.error.duplicateTime') };
    seen.add(key);
    parsed.push(time);
  }
  parsed.sort((a, b) => a.hour - b.hour || a.minute - b.minute);
  const tz = input.tz.trim() || deviceTimeZone();
  if (tz.length > 64) return { ok: false, error: tr('routine.error.timezone') };
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    return { ok: false, error: tr('routine.error.timezone') };
  }
  return {
    ok: true,
    value: {
      kind: 'weekly',
      days,
      times: parsed.map((time) => ({ hour: time.hour, minute: time.minute })),
      tz,
    },
  };
}

export function buildEverySchedule(
  amountRaw: string,
  unit: IntervalUnit,
  tr: T,
): Validation<Extract<Schedule, { kind: 'every' }>> {
  const amount = amountRaw.trim();
  if (!/^\d+$/.test(amount)) return { ok: false, error: tr('routine.error.interval') };
  const value = Number(amount);
  if (!Number.isInteger(value) || value < 1) return { ok: false, error: tr('routine.error.interval') };
  const minutes = unit === 'hours' ? value * 60 : value;
  if (minutes > 10_080) return { ok: false, error: tr('routine.error.maxWeek') };
  return { ok: true, value: { kind: 'every', minutes } };
}

export function buildOnceSchedule(
  localText: string,
  now: number,
  tr: T,
): Validation<Extract<Schedule, { kind: 'once' }>> {
  const value = localText.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (match === null) return { ok: false, error: tr('routine.error.dateTime') };
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (hour > 23 || minute > 59 || month < 1 || month > 12 || day < 1 || day > 31) {
    return { ok: false, error: tr('routine.error.dateTime') };
  }
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return { ok: false, error: tr('routine.error.dateTime') };
  }
  const ms = date.getTime();
  if (!Number.isFinite(ms) || ms <= now) return { ok: false, error: tr('routine.error.future') };
  return { ok: true, value: { kind: 'once', at: date.toISOString() } };
}

export type RoutineInput = {
  readonly name: string;
  readonly prompt: string;
  readonly schedule: Schedule;
};

export function buildRoutineInput(
  draft: RoutineDraft,
  now: number,
  tr: T,
): Validation<RoutineInput> {
  const name = draft.name.trim();
  if (name.length === 0) return { ok: false, error: tr('routine.error.name') };
  if (name.length > 200) return { ok: false, error: tr('routine.error.nameTooLong') };
  const prompt = draft.prompt.trim();
  if (prompt.length === 0) return { ok: false, error: tr('routine.error.prompt') };
  const schedule =
    draft.kind === 'weekly'
      ? buildWeeklySchedule({ days: draft.days, times: draft.times, tz: draft.tz }, tr)
      : draft.kind === 'every'
        ? buildEverySchedule(draft.intervalAmount, draft.intervalUnit, tr)
        : buildOnceSchedule(draft.onceAt, now, tr);
  if (!schedule.ok) return { ok: false, error: schedule.error };
  return { ok: true, value: { name, prompt, schedule: schedule.value } };
}
