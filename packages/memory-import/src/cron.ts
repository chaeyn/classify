export type Clock = { readonly hour: number; readonly minute: number };

export type ClassifySchedule =
  | { readonly kind: "weekly"; readonly days: number[]; readonly times: Clock[]; readonly tz: string }
  | { readonly kind: "every"; readonly minutes: number };

export type CronResult =
  | { readonly ok: true; readonly schedule: ClassifySchedule }
  | { readonly ok: false; readonly reason: string };

type Bounds = { readonly min: number; readonly max: number };

const MINUTE: Bounds = { min: 0, max: 59 };
const HOUR: Bounds = { min: 0, max: 23 };
const WEEKDAY: Bounds = { min: 0, max: 7 };
const CLOCK_LIMIT = 24;

const DIGITS = /^\d+$/;
const SEPARATOR = /\s+/;

function expand(text: string, bounds: Bounds): number[] | null {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const pieces = part.split("/");
    if (pieces.length > 2) return null;
    const body = pieces[0] ?? "";
    const stepText = pieces[1];
    if (stepText !== undefined && !DIGITS.test(stepText)) return null;
    const step = stepText === undefined ? 1 : Number(stepText);
    if (step < 1) return null;
    let low: number;
    let high: number;
    if (body === "*") {
      low = bounds.min;
      high = bounds.max;
    } else if (body.includes("-")) {
      const ends = body.split("-");
      const from = ends[0] ?? "";
      const to = ends[1] ?? "";
      if (ends.length !== 2 || !DIGITS.test(from) || !DIGITS.test(to)) return null;
      low = Number(from);
      high = Number(to);
      if (low > high) return null;
    } else if (DIGITS.test(body)) {
      low = Number(body);
      high = low;
    } else {
      return null;
    }
    if (low < bounds.min || high > bounds.max) return null;
    for (let value = low; value <= high; value += step) values.add(value);
  }
  return values.size === 0 ? null : [...values].sort((left, right) => left - right);
}

function isZone(tz: string): boolean {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

export function cronToSchedule(expression: string, timezone: string): CronResult {
  const fields = expression.trim().split(SEPARATOR).filter((field) => field.length > 0);
  const [minuteText, hourText, dayText, monthText, weekdayText] = fields;
  if (
    fields.length !== 5 ||
    minuteText === undefined ||
    hourText === undefined ||
    dayText === undefined ||
    monthText === undefined ||
    weekdayText === undefined
  ) {
    return { ok: false, reason: "not a five-field cron expression" };
  }
  if (dayText !== "*" || monthText !== "*") {
    return { ok: false, reason: "a day-of-month or month rule has no Classify form" };
  }
  const minutes = expand(minuteText, MINUTE);
  const hours = expand(hourText, HOUR);
  const weekdays = expand(weekdayText, WEEKDAY);
  if (minutes === null || hours === null || weekdays === null) {
    return { ok: false, reason: "a field of this expression cannot be read" };
  }
  if (hourText === "*" && weekdayText === "*" && (minuteText === "*" || minuteText.startsWith("*/"))) {
    const every = minuteText === "*" ? 1 : Number(minuteText.slice(2));
    if (every < 1 || 60 % every !== 0) {
      return { ok: false, reason: "an interval that does not divide an hour has no Classify form" };
    }
    return { ok: true, schedule: { kind: "every", minutes: every } };
  }
  if (hourText.includes("*")) return { ok: false, reason: "a rule that fires every hour has no Classify form" };
  if (minuteText.includes("*")) return { ok: false, reason: "a rule that fires every minute has no Classify form" };
  const times: Clock[] = [];
  for (const hour of hours) for (const minute of minutes) times.push({ hour, minute });
  if (times.length > CLOCK_LIMIT) return { ok: false, reason: "more times than a Classify schedule holds" };
  const tz = timezone.trim();
  if (tz.length === 0) return { ok: false, reason: "the export names no time zone" };
  if (!isZone(tz)) return { ok: false, reason: "the export's time zone is not an IANA name" };
  const days = [...new Set(weekdays.map((day) => (day === 7 ? 0 : day)))].sort((left, right) => left - right);
  return { ok: true, schedule: { kind: "weekly", days, times, tz } };
}
