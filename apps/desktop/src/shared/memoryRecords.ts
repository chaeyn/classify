import {
  MEMORY_DETAIL_CAP,
  MEMORY_KINDS,
  MEMORY_RETENTIONS,
  MEMORY_RETIRE_REASONS,
  MEMORY_SCOPE_KINDS,
  MEMORY_STATUSES,
  MEMORY_SUMMARY_CAP,
  MEMORY_TAG_CAP,
  MEMORY_TAGS_CAP,
  type FeatureMissing,
  type MemoryKind,
  type MemoryRetention,
  type MemoryRetireReason,
  type MemoryScopeKind,
  type MemoryStatus,
  type Params,
  type Result,
} from '@chaeyn/classify-protocol'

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

export type MemoryListQuery = Params<'memory.list'>

export type MemoryListResult = Result<'memory.list'>

export type MemoryStatusResult = Result<'memory.status'>

export type MemoryReadResult = Result<'memory.read'>

export type MemoryRecordResult = Result<'memory.approve'>

export type MemorySaveInput = Params<'memory.save'>

export type MemorySaveResult = Result<'memory.save'>

export type MemoryCorrectInput = Params<'memory.correct'>

export type MemoryCorrectResult = Result<'memory.correct'>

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
const SUBJECT_MAX = 48
const CURSOR_MAX = 400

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
  if (!Array.isArray(value) || value.length > MEMORY_TAGS_CAP) return null
  const seen = new Set<string>()
  const tags: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') return null
    const tag = item.trim()
    if (tag.length === 0 || tag.length > MEMORY_TAG_CAP) return null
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
  const summary = text(raw.summary, MEMORY_SUMMARY_CAP)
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
    const detail = text(raw.detail, MEMORY_DETAIL_CAP, true)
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
    const summary = text(raw.summary, MEMORY_SUMMARY_CAP)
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
    const detail = text(raw.detail, MEMORY_DETAIL_CAP, true)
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
