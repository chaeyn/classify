import type {
  MemoryKind,
  MemoryRetention,
  MemoryRetireReason,
  MemoryScopeKind,
  MemoryStatus,
} from '@chaeyn/classify-protocol'
import { formatDateTime, type MessageKey } from '../i18n'

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function formatUpdatedAt(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—'
  try {
    return formatDateTime(ms, {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
  } catch {
    return '—'
  }
}

export function formatRecordDate(value: string | null, withTime = false): string {
  if (value === null) return '—'
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return value
  return formatDateTime(
    ms,
    withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' },
  )
}

export type MemoryFileKind =
  'profile' | 'episodic' | 'site' | 'work' | 'artifacts-code' | 'artifacts-logs' | 'artifacts-cache'

export const MEMORY_FILE_KINDS: readonly MemoryFileKind[] = [
  'profile',
  'episodic',
  'site',
  'work',
  'artifacts-code',
  'artifacts-logs',
  'artifacts-cache',
]

export const MEMORY_FILE_KIND_LABEL: Record<MemoryFileKind, MessageKey> = {
  profile: 'memory.fileKind.profile',
  episodic: 'memory.fileKind.episodic',
  site: 'memory.fileKind.site',
  work: 'memory.fileKind.work',
  'artifacts-code': 'memory.fileKind.artifactsCode',
  'artifacts-logs': 'memory.fileKind.artifactsLogs',
  'artifacts-cache': 'memory.fileKind.artifactsCache',
}

export const MEMORY_FILE_KIND_DESCRIPTION: Record<MemoryFileKind, MessageKey> = {
  profile: 'memory.fileKindDescription.profile',
  episodic: 'memory.fileKindDescription.episodic',
  site: 'memory.fileKindDescription.site',
  work: 'memory.fileKindDescription.work',
  'artifacts-code': 'memory.fileKindDescription.artifactsCode',
  'artifacts-logs': 'memory.fileKindDescription.artifactsLogs',
  'artifacts-cache': 'memory.fileKindDescription.artifactsCache',
}

export const RECORD_SCOPE_LABEL: Record<MemoryScopeKind, MessageKey> = {
  global: 'memory.records.scope.global',
  bot: 'memory.records.scope.bot',
  team: 'memory.records.scope.team',
  project: 'memory.records.scope.project',
}

export const RECORD_STATUS_LABEL: Record<MemoryStatus, MessageKey> = {
  active: 'memory.records.status.active',
  pending_review: 'memory.records.status.pending',
  superseded: 'memory.records.status.superseded',
  retired: 'memory.records.status.retired',
  expired: 'memory.records.status.expired',
}

export const RECORD_KIND_LABEL: Record<MemoryKind, MessageKey> = {
  fact: 'memory.records.kind.fact',
  decision: 'memory.records.kind.decision',
  preference: 'memory.records.kind.preference',
  procedure: 'memory.records.kind.procedure',
  episode: 'memory.records.kind.episode',
}

export const RECORD_RETENTION_LABEL: Record<MemoryRetention, MessageKey> = {
  durable: 'memory.records.retentionValue.durable',
  standard: 'memory.records.retentionValue.standard',
  volatile: 'memory.records.retentionValue.volatile',
}

export const RETIRE_REASON_LABEL: Record<MemoryRetireReason, MessageKey> = {
  no_longer_true: 'memory.records.reason.noLongerTrue',
  superseded: 'memory.records.reason.superseded',
  user_asked: 'memory.records.reason.userAsked',
  consolidation_undo: 'memory.records.reason.consolidationUndo',
}
