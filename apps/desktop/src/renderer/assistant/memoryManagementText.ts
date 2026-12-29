import type { MemoryKind, MemoryScopeKind } from '@chaeyn/classify-protocol'
import type {
  MemoryHistoryRun,
  MemoryHistoryStatus,
  MemorySourceKind,
  MemorySourceProviderReason,
} from '../../shared/memoryManagement'
import { formatDateTime, formatRelativeTime, t, type MessageKey } from '../i18n'

export const SOURCE_KIND_LABEL: Record<MemorySourceKind, MessageKey> = {
  aside: 'memory.management.sourceKind.aside',
  obsidian: 'memory.management.sourceKind.obsidian',
  folder: 'memory.management.sourceKind.folder',
  file: 'memory.management.sourceKind.file',
}

export const SOURCE_KIND_DESCRIPTION: Record<MemorySourceKind, MessageKey> = {
  aside: 'memory.management.sourceKindDescription.aside',
  obsidian: 'memory.management.sourceKindDescription.obsidian',
  folder: 'memory.management.sourceKindDescription.folder',
  file: 'memory.management.sourceKindDescription.file',
}

export const KIND_PLURAL_LABEL: Record<MemoryKind, MessageKey> = {
  fact: 'memory.management.kindPlural.fact',
  decision: 'memory.management.kindPlural.decision',
  preference: 'memory.management.kindPlural.preference',
  procedure: 'memory.management.kindPlural.procedure',
  episode: 'memory.management.kindPlural.episode',
}

export const SCOPE_TITLE_LABEL: Record<MemoryScopeKind, MessageKey> = {
  global: 'memory.management.scope.global',
  bot: 'memory.management.scope.bot',
  team: 'memory.management.scope.team',
  project: 'memory.management.scope.project',
}

export const PROVIDER_REASON_LABEL: Record<MemorySourceProviderReason, MessageKey> = {
  not_installed: 'memory.management.providerReason.notInstalled',
  device_offline: 'memory.management.providerReason.deviceOffline',
  device_unsupported: 'memory.management.providerReason.deviceUnsupported',
}

export const HISTORY_STATUS_LABEL: Record<MemoryHistoryStatus, MessageKey> = {
  completed: 'memory.management.history.status.completed',
  skipped: 'memory.management.history.status.skipped',
  failed: 'memory.management.history.status.failed',
}

export function formatRelative(timestamp: string | null, now = Date.now()): string | null {
  if (timestamp === null) return null
  const ms = Date.parse(timestamp)
  if (!Number.isFinite(ms)) return timestamp
  const diff = ms - now
  const abs = Math.abs(diff)
  if (abs < 45_000) return t('memory.management.time.justNow')
  const units: readonly [Intl.RelativeTimeFormatUnit, number][] = [
    ['minute', 60_000],
    ['hour', 3_600_000],
    ['day', 86_400_000],
    ['week', 604_800_000],
    ['month', 2_592_000_000],
    ['year', 31_536_000_000],
  ]
  const first = units[0]
  if (!first) return timestamp
  let chosen: [Intl.RelativeTimeFormatUnit, number] = first
  for (const unit of units) {
    if (abs >= unit[1]) chosen = unit
  }
  return formatRelativeTime(Math.round(diff / chosen[1]), chosen[0])
}

export function formatRunDuration(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return null
  if (ms < 1000) return t('memory.management.duration.ms', { count: Math.round(ms) })
  if (ms < 60_000) return t('memory.management.duration.seconds', { count: Math.round(ms / 1000) })
  if (ms < 3_600_000) {
    return t('memory.management.duration.minutes', {
      minutes: Math.floor(ms / 60_000),
      seconds: Math.round((ms % 60_000) / 1000),
    })
  }
  return t('memory.management.duration.hours', {
    hours: Math.floor(ms / 3_600_000),
    minutes: Math.floor((ms % 3_600_000) / 60_000),
  })
}

export function formatTimeOfDay(timestamp: string): string {
  const ms = Date.parse(timestamp)
  if (!Number.isFinite(ms)) return timestamp
  return formatDateTime(ms, { hour: 'numeric', minute: '2-digit' })
}

function dateParts(localDate: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function formatLocalDate(localDate: string): string {
  const parts = dateParts(localDate)
  if (!parts) return localDate
  return formatDateTime(new Date(parts[0], parts[1] - 1, parts[2]), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

function previousLocalDate(localDate: string): string | null {
  const parts = dateParts(localDate)
  if (!parts) return null
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] - 1))
  const year = String(date.getUTCFullYear()).padStart(4, '0')
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function formatDayLabel(localDate: string, today: string): string {
  if (localDate === today) return t('memory.management.history.today')
  if (localDate === previousLocalDate(today)) return t('memory.management.history.yesterday')
  return formatLocalDate(localDate)
}

export function deviceLabel(
  devices: readonly { readonly id: string; readonly name: string }[],
  deviceId: string,
): string {
  return devices.find((device) => device.id === deviceId)?.name ?? deviceId
}

export function keepDaysValueLabel(keepDays: number | null): string {
  if (keepDays === null) return t('memory.management.settings.keepForever')
  return t('memory.management.days', { count: keepDays })
}

export function historyRunTitle(run: Pick<MemoryHistoryRun, 'kind' | 'trigger'>): string {
  if (run.kind === 'extraction') return t('memory.management.history.autoExtraction')
  return run.trigger === 'manual'
    ? t('memory.management.history.manualCleanup')
    : t('memory.management.history.dailyCleanup')
}
