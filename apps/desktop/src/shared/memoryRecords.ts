import type { FeatureMissing } from '@chaeyn/classify-protocol'

export const MEMORY_RECORDS_CHANNELS = {
  list: 'memory-records:list',
  status: 'memory-records:status',
  read: 'memory-records:read',
  save: 'memory-records:save',
  correct: 'memory-records:correct',
  approve: 'memory-records:approve',
  reject: 'memory-records:reject',
  retire: 'memory-records:retire',
  restore: 'memory-records:restore',
} as const

export const MEMORY_SCOPE_KINDS = ['global', 'bot', 'team', 'project'] as const
const MEMORY_STATUSES = ['active', 'pending_review', 'superseded', 'retired', 'expired'] as const
export const MEMORY_KINDS = ['fact', 'decision', 'preference', 'procedure', 'episode'] as const
export const MEMORY_RETENTIONS = ['durable', 'standard', 'volatile'] as const
export const MEMORY_RETIRE_REASONS = ['no_longer_true', 'superseded', 'user_asked'] as const

export type MemoryScopeKind = (typeof MEMORY_SCOPE_KINDS)[number]
export type MemoryStatus = (typeof MEMORY_STATUSES)[number]
export type MemoryKind = (typeof MEMORY_KINDS)[number]
export type MemoryRetention = (typeof MEMORY_RETENTIONS)[number]
export type MemoryRetireReason = (typeof MEMORY_RETIRE_REASONS)[number]
export type MemoryAdmission = 'auto_safe' | 'manual_approved' | 'imported' | 'compaction'

export type MemoryRecordSummary = {
  readonly id: string
  readonly scopeKind: MemoryScopeKind
  readonly scopeRef: string
  readonly botId: string | null
  readonly kind: MemoryKind
  readonly subject: string | null
  readonly summary: string
  readonly tags: readonly string[]
  readonly status: MemoryStatus
  readonly retention: MemoryRetention
  readonly admission: MemoryAdmission
  readonly supersededBy: string | null
  readonly retireReason: string | null
  readonly pinned: boolean
  readonly recallCount: number
  readonly lastRecalledAt: string | null
  readonly expiresAt: string | null
  readonly reviewDueAt: string | null
  readonly hasDetail: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

export type MemoryRecord = MemoryRecordSummary & {
  readonly detail: string | null
  readonly sourceConversationId: string | null
  readonly sourceTurnId: string | null
}

export type MemoryListQuery = {
  readonly scopeKind?: MemoryScopeKind
  readonly scopeRef?: string
  readonly status?: MemoryStatus
  readonly kind?: MemoryKind
  readonly botId?: string
  readonly limit?: number
  readonly cursor?: string
}

export type MemoryListResult = {
  readonly records: readonly MemoryRecordSummary[]
  readonly nextCursor?: string | null
  readonly hasMore: boolean
}

type MemoryScopeStatus = {
  readonly scopeKind: MemoryScopeKind
  readonly scopeRef: string
  readonly active: number
  readonly pendingReview: number
  readonly total: number
}

type MemoryLastReceipt = {
  readonly id: string
  readonly turnId: string
  readonly botId: string
  readonly trigger: string
  readonly selected: unknown
  readonly rendered: unknown
  readonly createdAt: string
}

export type MemoryStatusResult = {
  readonly pendingReview: number
  readonly total: number
  readonly byStatus: Readonly<Record<MemoryStatus, number>>
  readonly byScope: readonly MemoryScopeStatus[]
  readonly expiringSoon: number
  readonly stale: number
  readonly lastReceipt: MemoryLastReceipt | null
}

export type MemoryReadResult = { readonly record: MemoryRecord }

export type MemoryRecordResult = { readonly record: MemoryRecord }

export type MemorySaveInput = {
  readonly summary: string
  readonly kind?: MemoryKind
  readonly scopeKind?: MemoryScopeKind
  readonly scopeRef?: string
  readonly botId?: string
  readonly subject?: string
  readonly tags?: readonly string[]
  readonly retention?: MemoryRetention
  readonly detail?: string
  readonly expiresDays?: number
  readonly replaces?: string
  readonly pinned?: boolean
}

export type MemorySaveResult = {
  readonly record: MemoryRecord
  readonly status: 'saved' | 'already_remembered' | 'pending_review'
  readonly duplicateOf?: string | null
  readonly subjectHeldBy?: string | null
  readonly similarRecordId?: string | null
  readonly warnings?: readonly string[]
}

export type MemoryCorrectInput = {
  readonly id: string
  readonly summary?: string
  readonly subject?: string
  readonly tags?: readonly string[]
  readonly detail?: string
  readonly kind?: MemoryKind
  readonly retention?: MemoryRetention
  readonly scopeKind?: MemoryScopeKind
  readonly scopeRef?: string
  readonly pinned?: boolean
}

export type MemoryCorrectResult = {
  readonly record: MemoryRecord
  readonly previous: MemoryRecordSummary
  readonly warnings?: readonly string[]
}

type MemoryRecordsErrorCode =
  'offline' | 'failed' | 'conflict' | 'forbidden' | 'not_found' | 'invalid_params'

export type MemoryRecordsResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false
      readonly code: MemoryRecordsErrorCode
      readonly error: string
    }
  | {
      readonly ok: false
      readonly code: 'outdated'
      readonly error: string
      readonly missing: FeatureMissing
    }

export type MemoryRecordsApi = {
  list(query: MemoryListQuery): Promise<MemoryRecordsResult<MemoryListResult>>
  status(): Promise<MemoryRecordsResult<MemoryStatusResult>>
  read(id: string): Promise<MemoryRecordsResult<MemoryReadResult>>
  save(input: MemorySaveInput): Promise<MemoryRecordsResult<MemorySaveResult>>
  correct(input: MemoryCorrectInput): Promise<MemoryRecordsResult<MemoryCorrectResult>>
  approve(id: string): Promise<MemoryRecordsResult<MemoryRecordResult>>
  reject(id: string): Promise<MemoryRecordsResult<MemoryRecordResult>>
  retire(id: string, reason: MemoryRetireReason): Promise<MemoryRecordsResult<MemoryRecordResult>>
  restore(id: string): Promise<MemoryRecordsResult<MemoryRecordResult>>
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/
const SUMMARY_MAX = 300
const DETAIL_MAX = 4000
const SUBJECT_MAX = 48
const TAG_MAX = 32
const TAGS_MAX = 8
const CURSOR_MAX = 1024

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMemoryScopeKind(value: unknown): value is MemoryScopeKind {
  return typeof value === 'string' && (MEMORY_SCOPE_KINDS as readonly string[]).includes(value)
}

function isMemoryStatus(value: unknown): value is MemoryStatus {
  return typeof value === 'string' && (MEMORY_STATUSES as readonly string[]).includes(value)
}

function isMemoryKind(value: unknown): value is MemoryKind {
  return typeof value === 'string' && (MEMORY_KINDS as readonly string[]).includes(value)
}

function isMemoryRetention(value: unknown): value is MemoryRetention {
  return typeof value === 'string' && (MEMORY_RETENTIONS as readonly string[]).includes(value)
}

export function isMemoryRetireReason(value: unknown): value is MemoryRetireReason {
  return typeof value === 'string' && (MEMORY_RETIRE_REASONS as readonly string[]).includes(value)
}

function identifier(value: unknown, max = 128): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    ID_PATTERN.test(value)
    ? value
    : null
}

export function parseMemoryRecordId(value: unknown): string | null {
  return identifier(value)
}

function text(value: unknown, max: number, allowEmpty = false): string | null {
  if (typeof value !== 'string' || value.length > max) return null
  if (!allowEmpty && value.trim().length === 0) return null
  return value
}

function tagsOf(value: unknown): readonly string[] | null {
  if (!Array.isArray(value) || value.length > TAGS_MAX) return null
  const seen = new Set<string>()
  const tags: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') return null
    const tag = item.trim()
    if (tag.length === 0 || tag.length > TAG_MAX) return null
    if (seen.has(tag)) continue
    seen.add(tag)
    tags.push(tag)
  }
  return tags
}

export function parseMemoryListQuery(raw: unknown): MemoryListQuery | null {
  if (!isRecord(raw)) return null
  const query: {
    scopeKind?: MemoryScopeKind
    scopeRef?: string
    status?: MemoryStatus
    kind?: MemoryKind
    botId?: string
    limit?: number
    cursor?: string
  } = {}
  if (raw.scopeKind !== undefined) {
    if (!isMemoryScopeKind(raw.scopeKind)) return null
    query.scopeKind = raw.scopeKind
  }
  if (raw.scopeRef !== undefined) {
    const scopeRef = identifier(raw.scopeRef)
    if (scopeRef === null) return null
    query.scopeRef = scopeRef
  }
  if (raw.status !== undefined) {
    if (!isMemoryStatus(raw.status)) return null
    query.status = raw.status
  }
  if (raw.kind !== undefined) {
    if (!isMemoryKind(raw.kind)) return null
    query.kind = raw.kind
  }
  if (raw.botId !== undefined) {
    const botId = identifier(raw.botId)
    if (botId === null) return null
    query.botId = botId
  }
  if (raw.limit !== undefined) {
    if (
      typeof raw.limit !== 'number' ||
      !Number.isInteger(raw.limit) ||
      raw.limit < 1 ||
      raw.limit > 200
    ) {
      return null
    }
    query.limit = raw.limit
  }
  if (raw.cursor !== undefined) {
    const cursor = text(raw.cursor, CURSOR_MAX)
    if (cursor === null) return null
    query.cursor = cursor
  }
  return query
}

export function parseMemorySaveInput(raw: unknown): MemorySaveInput | null {
  if (!isRecord(raw)) return null
  const summary = text(raw.summary, SUMMARY_MAX)
  if (summary === null) return null
  const input: {
    summary: string
    kind?: MemoryKind
    scopeKind?: MemoryScopeKind
    scopeRef?: string
    botId?: string
    subject?: string
    tags?: readonly string[]
    retention?: MemoryRetention
    detail?: string
    expiresDays?: number
    replaces?: string
    pinned?: boolean
  } = { summary }
  if (raw.kind !== undefined) {
    if (!isMemoryKind(raw.kind)) return null
    input.kind = raw.kind
  }
  if (raw.scopeKind !== undefined) {
    if (!isMemoryScopeKind(raw.scopeKind)) return null
    input.scopeKind = raw.scopeKind
  }
  if (raw.scopeRef !== undefined) {
    const scopeRef = identifier(raw.scopeRef)
    if (scopeRef === null) return null
    input.scopeRef = scopeRef
  }
  if (raw.botId !== undefined) {
    const botId = identifier(raw.botId)
    if (botId === null) return null
    input.botId = botId
  }
  if (raw.subject !== undefined) {
    const subject = text(raw.subject, SUBJECT_MAX, true)
    if (subject === null) return null
    input.subject = subject
  }
  if (raw.tags !== undefined) {
    const tags = tagsOf(raw.tags)
    if (tags === null) return null
    input.tags = tags
  }
  if (raw.retention !== undefined) {
    if (!isMemoryRetention(raw.retention)) return null
    input.retention = raw.retention
  }
  if (raw.detail !== undefined) {
    const detail = text(raw.detail, DETAIL_MAX, true)
    if (detail === null) return null
    input.detail = detail
  }
  if (raw.expiresDays !== undefined) {
    if (
      typeof raw.expiresDays !== 'number' ||
      !Number.isInteger(raw.expiresDays) ||
      raw.expiresDays < 1 ||
      raw.expiresDays > 7
    ) {
      return null
    }
    input.expiresDays = raw.expiresDays
  }
  if (raw.replaces !== undefined) {
    const replaces = identifier(raw.replaces)
    if (replaces === null) return null
    input.replaces = replaces
  }
  if (raw.pinned !== undefined) {
    if (typeof raw.pinned !== 'boolean') return null
    input.pinned = raw.pinned
  }
  return input
}

export function parseMemoryCorrectInput(raw: unknown): MemoryCorrectInput | null {
  if (!isRecord(raw)) return null
  const id = identifier(raw.id)
  if (id === null) return null
  const input: {
    id: string
    summary?: string
    subject?: string
    tags?: readonly string[]
    detail?: string
    kind?: MemoryKind
    retention?: MemoryRetention
    scopeKind?: MemoryScopeKind
    scopeRef?: string
    pinned?: boolean
  } = { id }
  if (raw.summary !== undefined) {
    const summary = text(raw.summary, SUMMARY_MAX)
    if (summary === null) return null
    input.summary = summary
  }
  if (raw.subject !== undefined) {
    const subject = text(raw.subject, SUBJECT_MAX, true)
    if (subject === null) return null
    input.subject = subject
  }
  if (raw.tags !== undefined) {
    const tags = tagsOf(raw.tags)
    if (tags === null) return null
    input.tags = tags
  }
  if (raw.detail !== undefined) {
    const detail = text(raw.detail, DETAIL_MAX, true)
    if (detail === null) return null
    input.detail = detail
  }
  if (raw.kind !== undefined) {
    if (!isMemoryKind(raw.kind)) return null
    input.kind = raw.kind
  }
  if (raw.retention !== undefined) {
    if (!isMemoryRetention(raw.retention)) return null
    input.retention = raw.retention
  }
  if (raw.scopeKind !== undefined) {
    if (!isMemoryScopeKind(raw.scopeKind)) return null
    input.scopeKind = raw.scopeKind
  }
  if (raw.scopeRef !== undefined) {
    const scopeRef = identifier(raw.scopeRef)
    if (scopeRef === null) return null
    input.scopeRef = scopeRef
  }
  if (raw.pinned !== undefined) {
    if (typeof raw.pinned !== 'boolean') return null
    input.pinned = raw.pinned
  }
  return input
}
