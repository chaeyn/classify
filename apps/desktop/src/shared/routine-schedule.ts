import { formatDateTime, t, type MessageKey } from './i18n'

export type ClockTime = { hour: number; minute: number }

export type RoutineScheduleDraft = {
  days: number[]
  times: ClockTime[]
  tz: string
}

function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

export const DEFAULT_ROUTINE_TZ = localTimeZone()

const DAYS = [0, 1, 2, 3, 4, 5, 6] as const

export const WEEKDAY_CHIPS: { day: number; labelKey: MessageKey }[] = DAYS.map((day) => ({
  day,
  labelKey: `work.schedule.day.${day}`,
}))

function parseDowToken(token: string): number | null {
  const lower = token.trim().toLowerCase()
  const named = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(lower.slice(0, 3))
  if (named >= 0) return named
  if (!/^\d+$/.test(token.trim())) return null
  const value = Number(token.trim())
  return value >= 0 && value <= 7 ? value % 7 : null
}

function expandDow(field: string): number[] | null {
  if (field === '*') return [0, 1, 2, 3, 4, 5, 6]
  const days = new Set<number>()
  for (const part of field.split(',')) {
    const [startRaw, endRaw] = part.split('-')
    const start = parseDowToken(startRaw ?? '')
    if (start === null) return null
    if (endRaw === undefined) {
      days.add(start)
      continue
    }
    const end = parseDowToken(endRaw)
    if (end === null) return null
    if (start <= end) {
      for (let day = start; day <= end; day++) days.add(day)
    } else {
      for (let day = start; day <= 6; day++) days.add(day)
      for (let day = 0; day <= end; day++) days.add(day)
    }
  }
  return [...days].sort((a, b) => a - b)
}

function expandNumberField(field: string, min: number, max: number): number[] | null {
  if (field === '*') return null
  if (field.startsWith('*/')) {
    const step = Number(field.slice(2))
    if (!Number.isInteger(step) || step <= 0) return null
    const values: number[] = []
    for (let value = min; value <= max; value += step) values.push(value)
    return values
  }
  const values = new Set<number>()
  for (const part of field.split(',')) {
    const [rangeRaw, stepRaw] = part.split('/')
    const step = stepRaw === undefined ? 1 : Number(stepRaw)
    if (!Number.isInteger(step) || step <= 0) return null
    const [startRaw, endRaw] = (rangeRaw ?? '').split('-')
    if (!/^\d+$/.test(startRaw ?? '')) return null
    const start = Number(startRaw)
    if (start < min || start > max) return null
    if (endRaw === undefined) {
      values.add(start)
      continue
    }
    if (!/^\d+$/.test(endRaw)) return null
    const end = Number(endRaw)
    if (end < min || end > max) return null
    if (start <= end) {
      for (let value = start; value <= end; value += step) values.add(value)
    } else {
      for (let value = start; value <= max; value += step) values.add(value)
      for (let value = min; value <= end; value += step) values.add(value)
    }
  }
  return [...values].sort((a, b) => a - b)
}

function clockKey(time: ClockTime): string {
  return `${time.hour}:${time.minute}`
}

function sortTimes(times: ClockTime[]): ClockTime[] {
  return [...times].sort((a, b) => a.hour - b.hour || a.minute - b.minute)
}

function uniqueTimes(times: ClockTime[]): ClockTime[] {
  const seen = new Set<string>()
  const out: ClockTime[] = []
  for (const time of sortTimes(times)) {
    const key = clockKey(time)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(time)
  }
  return out
}

export function parseCronToDraft(
  expr: string,
  tz: string | null | undefined = DEFAULT_ROUTINE_TZ,
): RoutineScheduleDraft | null {
  const parts = expr.trim().split(/\s+/)
  if (parts.length < 5) return null
  const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = parts
  if (domRaw !== '*' || monthRaw !== '*') return null
  const days = expandDow(dowRaw ?? '*')
  if (!days || days.length === 0) return null

  const minutes = expandNumberField(minuteRaw ?? '', 0, 59)
  const hours = expandNumberField(hourRaw ?? '', 0, 23)
  if (!minutes || !hours || minutes.length === 0 || hours.length === 0) return null
  if (minutes.length * hours.length > 24) return null

  const times: ClockTime[] = []
  for (const hour of hours) {
    for (const minute of minutes) times.push({ hour, minute })
  }
  return { days, times: uniqueTimes(times), tz: tz && tz !== '' ? tz : DEFAULT_ROUTINE_TZ }
}

type BuildCronResult =
  { ok: true; expr: string; tz: string; schedule: string } | { ok: false; error: string }

function formatClock(hour: number, minute: number): string {
  return formatDateTime(Date.UTC(2000, 0, 1, hour, minute), {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  }).replace(/[\u202f\u00a0]/g, ' ')
}

function describeDays(days: readonly number[]): string | null {
  const key = [...days].sort((a, b) => a - b).join(',')
  if (key === '1,2,3,4,5') return t('work.schedule.weekdays')
  if (key === '0,6') return t('work.schedule.weekends')
  if (days.length === 7) return t('work.schedule.everyDay')
  if (days.length === 0) return null
  if (days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) return null
  return days.map((day) => t(`work.schedule.days.${day}` as MessageKey)).join(', ')
}

function formatDowField(days: number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b)
  if (sorted.length === 7) return '*'
  if (sorted.join(',') === '1,2,3,4,5') return '1-5'
  if (sorted.join(',') === '0,6') return '0,6'
  const first = sorted[0]
  if (first === undefined) return '*'
  const parts: string[] = []
  let start = first
  let prev = first
  for (let i = 1; i <= sorted.length; i++) {
    const current = sorted[i]
    if (current === prev + 1) {
      prev = current
      continue
    }
    parts.push(start === prev ? String(start) : `${start}-${prev}`)
    if (current === undefined) break
    start = current
    prev = current
  }
  return parts.join(',')
}

export function humanSchedule(
  days: readonly number[],
  times: readonly ClockTime[],
  tz: string,
): string {
  const when = describeDays(days) ?? t('work.schedule.customDays')
  const clocks = times.map((time) => formatClock(time.hour, time.minute))
  if (clocks.length === 0) return t('work.schedule.daysOnly', { days: when, tz })
  return t('work.schedule.daysAt', { days: when, times: clocks.join(', '), tz })
}

export function buildCronFromDraft(draft: {
  days: number[]
  times: ClockTime[]
  tz?: string
}): BuildCronResult {
  const tz = draft.tz && draft.tz !== '' ? draft.tz : DEFAULT_ROUTINE_TZ
  const days = [...new Set(draft.days.filter((day) => day >= 0 && day <= 6))].sort((a, b) => a - b)
  if (days.length === 0) return { ok: false, error: t('work.schedule.error.pickDayOfWeek') }

  const times = uniqueTimes(
    draft.times.filter(
      (time) =>
        Number.isInteger(time.hour) &&
        Number.isInteger(time.minute) &&
        time.hour >= 0 &&
        time.hour <= 23 &&
        time.minute >= 0 &&
        time.minute <= 59,
    ),
  )
  if (times.length === 0) return { ok: false, error: t('work.schedule.error.addTime') }

  const hours = [...new Set(times.map((time) => time.hour))].sort((a, b) => a - b)
  const minutes = [...new Set(times.map((time) => time.minute))].sort((a, b) => a - b)
  const rectangle = hours.length * minutes.length
  if (times.length !== rectangle) {
    return {
      ok: false,
      error: t('work.schedule.error.grid'),
    }
  }

  const expr = `${minutes.join(',')} ${hours.join(',')} * * ${formatDowField(days)}`
  return { ok: true, expr, tz, schedule: humanSchedule(days, times, tz) }
}

export function draftFromRoutine(cronExpr: string | null, tz: string | null): RoutineScheduleDraft {
  if (cronExpr) {
    const parsed = parseCronToDraft(cronExpr, tz)
    if (parsed) return parsed
  }
  return {
    days: [1, 2, 3, 4, 5],
    times: [{ hour: 8, minute: 0 }],
    tz: tz && tz !== '' ? tz : DEFAULT_ROUTINE_TZ,
  }
}

export function buildWeeklyDraft(
  draft: RoutineScheduleDraft,
): { ok: true; schedule: string } | { ok: false; error: string } {
  if (draft.days.length === 0) return { ok: false, error: t('work.schedule.error.pickDay') }
  if (draft.times.length === 0) return { ok: false, error: t('work.schedule.error.addTime') }
  const times = uniqueTimes(draft.times)
  if (times.length !== draft.times.length)
    return { ok: false, error: t('work.schedule.error.duplicateTime') }
  return { ok: true, schedule: humanSchedule(draft.days, times, draft.tz) }
}

export function routineAllowsMultipleTimes(name: string, cronExpr: string | null): boolean {
  if (/alert|break|check|triage|digest/i.test(name)) return true
  if (!cronExpr) return false
  const draft = parseCronToDraft(cronExpr)
  return (draft?.times.length ?? 0) > 1
}

export type RoutineScheduleKind = 'cron' | 'every' | 'at' | 'other'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

export type IntervalUnit = 'minutes' | 'hours'

const INTERVAL_UNIT_MS: Record<IntervalUnit, number> = {
  minutes: MINUTE_MS,
  hours: HOUR_MS,
}

export type RoutineEditor =
  | { kind: 'weekly' }
  | { kind: 'interval'; amount: number; unit: IntervalUnit }
  | { kind: 'once'; atMs: number | null }
  | { kind: 'readonly'; reason: string }

type RoutineEditorInput = {
  name: string
  cronExpr: string | null
  scheduleKind?: RoutineScheduleKind
  everyMs?: number | null
  atMs?: number | null
  system?: boolean
  weekly?: { days: number[]; times: ClockTime[] }
}

export function intervalFromMs(everyMs: number): { amount: number; unit: IntervalUnit } | null {
  if (!Number.isInteger(everyMs) || everyMs <= 0 || everyMs % MINUTE_MS !== 0) return null
  if (everyMs % HOUR_MS === 0) return { amount: everyMs / HOUR_MS, unit: 'hours' }
  return { amount: everyMs / MINUTE_MS, unit: 'minutes' }
}

export function routineEditorFor(routine: RoutineEditorInput): RoutineEditor {
  if (routine.system) {
    return {
      kind: 'readonly',
      reason: t('work.schedule.readonly.system'),
    }
  }
  if (routine.weekly) return { kind: 'weekly' }
  const kind = routine.scheduleKind ?? (routine.cronExpr ? 'cron' : 'other')
  if (kind === 'cron') {
    if (routine.cronExpr && parseCronToDraft(routine.cronExpr)) return { kind: 'weekly' }
    return {
      kind: 'readonly',
      reason: routine.cronExpr
        ? t('work.schedule.readonly.customCron', { expr: routine.cronExpr })
        : t('work.schedule.readonly.noCron'),
    }
  }
  if (kind === 'every') {
    const interval = intervalFromMs(routine.everyMs ?? 0)
    if (interval) return { kind: 'interval', ...interval }
    return {
      kind: 'readonly',
      reason: t('work.schedule.readonly.interval'),
    }
  }
  if (kind === 'at') return { kind: 'once', atMs: routine.atMs ?? null }
  return {
    kind: 'readonly',
    reason: t('work.schedule.readonly.trigger'),
  }
}

export function describeEvery(everyMs: number): string {
  if (everyMs % HOUR_MS === 0) {
    return t('work.schedule.everyHours', { count: everyMs / HOUR_MS })
  }
  if (everyMs % MINUTE_MS === 0) {
    return t('work.schedule.everyMinutes', { count: everyMs / MINUTE_MS })
  }
  if (everyMs % 1000 === 0) {
    return t('work.schedule.everySeconds', { count: everyMs / 1000 })
  }
  return t('work.schedule.everyMs', { count: everyMs })
}

export function describeOnce(atMs: number): string {
  return t('work.schedule.onceAt', {
    time: formatDateTime(atMs, { dateStyle: 'medium', timeStyle: 'short' }),
  })
}

const INTERVAL_MAX_MS = 7 * 24 * HOUR_MS

type BuildScheduleResult<T> =
  { ok: true; value: T; schedule: string } | { ok: false; error: string }

export function buildInterval(amount: number, unit: IntervalUnit): BuildScheduleResult<number> {
  if (!Number.isInteger(amount) || amount < 1) {
    return { ok: false, error: t('work.schedule.error.wholeNumber') }
  }
  const everyMs = amount * INTERVAL_UNIT_MS[unit]
  if (everyMs > INTERVAL_MAX_MS) return { ok: false, error: t('work.schedule.error.maxWeek') }
  return { ok: true, value: everyMs, schedule: describeEvery(everyMs) }
}

export function buildOnce(atMs: number | null, now: number): BuildScheduleResult<number> {
  if (atMs === null || !Number.isFinite(atMs))
    return { ok: false, error: t('work.schedule.error.pickDateTime') }
  if (atMs <= now) return { ok: false, error: t('work.schedule.error.future') }
  return { ok: true, value: atMs, schedule: describeOnce(atMs) }
}

export function localDateTimeValue(ms: number): string {
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function parseLocalDateTime(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null
  const ms = new Date(value).getTime()
  return Number.isFinite(ms) ? ms : null
}
