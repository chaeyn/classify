import { t } from '../i18n'
import type { UsageAgentName, UsageAgentView, UsageLimitView } from '../../shared/usage'

export const AGENT_LABEL: Record<UsageAgentName, string> = {
  claude: 'Claude',
  codex: 'Codex',
  grok: 'Grok Build',
  antigravity: 'Antigravity',
}

const USAGE_SORTS = ['used', 'resets', 'name'] as const
export type UsageSort = (typeof USAGE_SORTS)[number]

export const WARNING_AT = 90

const GENERIC = new Set(['all models', 'claude', 'codex', 'grok', 'antigravity', 'usage'])

const FIVE_HOURS = 300
const DAY = 1_440
const WEEK = 10_080
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY_MS = 24 * HOUR

export function roundPercent(value: number): number {
  return Math.round(value)
}

export function countdown(resetsAt: string | null, now: number): string | null {
  if (resetsAt === null) return null
  const at = Date.parse(resetsAt)
  if (!Number.isFinite(at)) return null
  const ms = at - now
  if (ms <= 0) return null
  if (ms < MINUTE) return t('usage.accounts.soon')
  const minutes = Math.floor(ms / MINUTE)
  if (ms < HOUR) return t('usage.accounts.minutes', { count: minutes })
  const hours = Math.floor(ms / HOUR)
  const mins = Math.floor((ms % HOUR) / MINUTE)
  if (ms < DAY_MS)
    return mins === 0
      ? t('usage.accounts.hours', { count: hours })
      : t('usage.accounts.hm', { hours, mins })
  let days = Math.floor(ms / DAY_MS)
  let hrs = Math.round((ms % DAY_MS) / HOUR)
  if (hrs === 24) {
    days += 1
    hrs = 0
  }
  return hrs === 0
    ? t('usage.accounts.days', { count: days })
    : t('usage.accounts.dh', { days, hrs })
}

export function windowLabel(minutes: number | null): string | null {
  if (minutes === null) return null
  if (minutes === FIVE_HOURS) return '5-hour'
  if (minutes === DAY) return 'daily'
  if (minutes === WEEK) return 'weekly'
  if (minutes % WEEK === 0) return `${minutes / WEEK}-week`
  if (minutes % DAY === 0) return `${minutes / DAY}-day`
  if (minutes % 60 === 0) return `${minutes / 60}-hour`
  return `${minutes} min`
}

export function barLabel(limit: UsageLimitView, siblings: readonly UsageLimitView[]): string {
  const family = limit.name.replace(/ and /gi, '/')
  const win = shortWindow(limit.window)
  if (isGeneric(limit.name)) return win ?? family
  const same = siblings.filter((item) => item.name === limit.name).length
  if (same > 1 && win) return `${family} ${win}`
  return family
}

export function topLimit(agent: UsageAgentView): UsageLimitView | null {
  if (agent.unknown !== null || agent.limits.length === 0) return null
  return fullest(agent.limits)
}

export function nextResetAt(
  resetsAt: string | null,
  windowMinutes: number | null,
  now: number,
): number | null {
  if (resetsAt === null) return null
  const at = Date.parse(resetsAt)
  if (!Number.isFinite(at)) return null
  if (at > now) return at
  if (windowMinutes === null || windowMinutes < 1) return null
  const windowMs = windowMinutes * MINUTE
  const steps = Math.floor((now - at) / windowMs) + 1
  const next = at + steps * windowMs
  return next > now ? next : null
}

export function resetsIn(limits: readonly UsageLimitView[], now: number): string | null {
  const left = formatReset(soonestNext(limits, now), now)
  if (left === null) return null
  return t('usage.accounts.reset', { left })
}

export function limitCaption(
  limit: UsageLimitView,
  siblings: readonly UsageLimitView[],
  now: number,
): string {
  const name = barLabel(limit, siblings)
  const left = formatReset(nextResetAt(limit.resetsAt, limit.window, now), now)
  if (left === null) return name
  return t('usage.accounts.limit', { left, name })
}

function formatReset(at: number | null, now: number): string | null {
  if (at === null) return null
  return countdown(new Date(at).toISOString(), now)
}

export function updatedLabel(checkedAt: string, now: number): string {
  const at = Date.parse(checkedAt)
  if (!Number.isFinite(at)) return t('usage.accounts.updated')
  const age = Math.max(0, now - at)
  if (age < MINUTE) return t('usage.accounts.just')
  const left = countdown(new Date(now + age).toISOString(), now)
  return left ? t('usage.accounts.ago', { left }) : t('usage.accounts.just')
}

function shortWindow(minutes: number | null): string | null {
  if (minutes === FIVE_HOURS) return t('usage.accounts.five')
  if (minutes === DAY) return t('usage.accounts.day')
  if (minutes === WEEK) return t('usage.accounts.week')
  return windowLabel(minutes)
}

export function sortAgents(
  agents: readonly UsageAgentView[],
  sort: UsageSort,
  now: number,
): UsageAgentView[] {
  const copy = [...agents]
  copy.sort((a, b) => {
    if (sort === 'name') return label(a).localeCompare(label(b))
    if (sort === 'used') {
      const used = usedRank(b) - usedRank(a)
      return used !== 0 ? used : label(a).localeCompare(label(b))
    }
    const left = resetRank(a, now)
    const right = resetRank(b, now)
    if (left !== right) return left < right ? -1 : 1
    return label(a).localeCompare(label(b))
  })
  return copy
}

function soonestNext(limits: readonly UsageLimitView[], now: number): number | null {
  let best: number | null = null
  for (const limit of limits) {
    const at = nextResetAt(limit.resetsAt, limit.window, now)
    if (at === null) continue
    if (best === null || at < best) best = at
  }
  return best
}

function label(agent: UsageAgentView): string {
  return AGENT_LABEL[agent.agent]
}

function isGeneric(name: string): boolean {
  return GENERIC.has(name.toLowerCase())
}

function fullest(limits: readonly UsageLimitView[]): UsageLimitView | null {
  let best: UsageLimitView | null = null
  for (const limit of limits) {
    if (best === null || hotter(limit, best)) best = limit
  }
  return best
}

function hotter(a: UsageLimitView, b: UsageLimitView): boolean {
  const used = roundPercent(a.usedPercent) - roundPercent(b.usedPercent)
  if (used !== 0) return used > 0
  return resetTime(a) < resetTime(b)
}

function resetTime(limit: UsageLimitView): number {
  if (limit.resetsAt === null) return Number.POSITIVE_INFINITY
  const at = Date.parse(limit.resetsAt)
  return Number.isFinite(at) ? at : Number.POSITIVE_INFINITY
}

function usedRank(agent: UsageAgentView): number {
  if (agent.unknown !== null || agent.limits.length === 0) return -1
  const top = fullest(agent.limits)
  return top === null ? -1 : roundPercent(top.usedPercent)
}

function resetRank(agent: UsageAgentView, now: number): number {
  return soonestNext(agent.limits, now) ?? Number.POSITIVE_INFINITY
}

export function seatDevices(seat: UsageAgentView): string {
  const names = seat.devices && seat.devices.length > 0 ? seat.devices : [seat.device]
  return names.map((name) => (name === 'This device' ? t('usage.accounts.here') : name)).join(', ')
}

export function seatName(seat: UsageAgentView): string {
  return seat.name ?? AGENT_LABEL[seat.agent]
}

export function seatWhere(seat: UsageAgentView): string {
  const devices = seatDevices(seat)
  const named = seat.name !== undefined && seat.name !== seat.account
  return seat.account && (named || seat.name === undefined)
    ? `${seat.account} · ${devices}`
    : devices
}

export function offlineLabel(seat: UsageAgentView, now: number): string | null {
  if (seat.offline !== true) return null
  if (seat.unknown !== null && seat.limits.length === 0) return null
  const at = Date.parse(seat.checkedAt)
  const age = Number.isFinite(at) ? Math.max(0, now - at) : 0
  if (age < MINUTE) return t('usage.accounts.awayJust')
  const left = countdown(new Date(now + age).toISOString(), now)
  return left ? t('usage.accounts.awayAgo', { left }) : t('usage.accounts.away')
}

type UsageGroup = {
  readonly agent: UsageAgentName
  readonly seats: readonly UsageAgentView[]
}

export function groupSeats(seats: readonly UsageAgentView[]): UsageGroup[] {
  const groups = new Map<UsageAgentName, UsageAgentView[]>()
  for (const seat of seats) {
    const group = groups.get(seat.agent)
    if (group) group.push(seat)
    else groups.set(seat.agent, [seat])
  }
  return [...groups].map(([agent, list]) => ({ agent, seats: list }))
}
