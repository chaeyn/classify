import {
  featureMissingText,
  type FeatureMissing,
  type MemoryAdmission,
  type MemoryKind,
  type MemoryRecord,
  type MemoryRecordSummary,
  type MemoryRetention,
  type MemoryRetireReason,
  type MemoryScopeKind,
  type MemoryStatus,
} from '@chaeyn/classify-protocol'
import {
  type MemoryCorrectInput,
  type MemoryCorrectResult,
  type MemoryListQuery,
  type MemoryListResult,
  type MemoryReadResult,
  type MemoryRecordResult,
  type MemoryRecordsApi,
  type MemoryRecordsResult,
  type MemorySaveInput,
  type MemorySaveResult,
  type MemoryStatusResult,
} from '../../shared/memoryRecords'
import { isFake } from './demoMode'

export type FakeMemoryRecordsVariant = 'outdated' | 'records' | 'pending' | 'empty' | 'many'

const PROJECT_REF = 'repo:11111111111111111111111111111111'
const TEAM_REF = 'design-review'

function variantOf(value: string | null): FakeMemoryRecordsVariant {
  return value === 'records' || value === 'pending' || value === 'empty' || value === 'many'
    ? value
    : 'outdated'
}

function outdatedResult<T>(): MemoryRecordsResult<T> {
  const missing: FeatureMissing = { side: 'server', feature: 'memory.list' }
  return { ok: false, code: 'outdated', error: featureMissingText(missing), missing }
}

function errorResult<T>(
  code: 'conflict' | 'not_found' | 'invalid_params',
  error: string,
): MemoryRecordsResult<T> {
  return { ok: false, code, error }
}

function recordId(n: number): string {
  return `mem_${n.toString(16).padStart(16, '0')}`
}

type Seed = {
  id: string
  scopeKind: MemoryScopeKind
  scopeRef: string
  botId?: string | null
  kind: MemoryKind
  subject?: string | null
  summary: string
  tags?: readonly string[]
  status?: MemoryStatus
  retention?: MemoryRetention
  admission?: MemoryAdmission
  supersededBy?: string | null
  retireReason?: MemoryRetireReason | null
  pinned?: boolean
  recallCount?: number
  lastRecalledAt?: string | null
  expiresAt?: string | null
  reviewDueAt?: string | null
  detail?: string | null
  createdAt: string
  updatedAt: string
}

function recordOf(seed: Seed): MemoryRecord {
  const detail = seed.detail ?? null
  return {
    id: seed.id,
    scopeKind: seed.scopeKind,
    scopeRef: seed.scopeRef,
    botId: seed.botId ?? null,
    kind: seed.kind,
    subject: seed.subject ?? null,
    summary: seed.summary,
    tags: seed.tags ?? [],
    status: seed.status ?? 'active',
    retention: seed.retention ?? 'durable',
    admission: seed.admission ?? 'auto_safe',
    supersededBy: seed.supersededBy ?? null,
    retireReason: seed.retireReason ?? null,
    pinned: seed.pinned ?? false,
    recallCount: seed.recallCount ?? 0,
    lastRecalledAt: seed.lastRecalledAt ?? null,
    expiresAt: seed.expiresAt ?? null,
    reviewDueAt: seed.reviewDueAt ?? null,
    hasDetail: detail !== null,
    createdAt: seed.createdAt,
    updatedAt: seed.updatedAt,
    detail,
    sourceConversationId: detail === null ? null : 'conv-fake-1',
    sourceTurnId: detail === null ? null : 'turn-fake-2',
  }
}

function summaryOf(record: MemoryRecord): MemoryRecordSummary {
  return {
    id: record.id,
    scopeKind: record.scopeKind,
    scopeRef: record.scopeRef,
    botId: record.botId,
    kind: record.kind,
    subject: record.subject,
    summary: record.summary,
    tags: record.tags,
    status: record.status,
    retention: record.retention,
    admission: record.admission,
    supersededBy: record.supersededBy,
    retireReason: record.retireReason,
    pinned: record.pinned,
    recallCount: record.recallCount,
    lastRecalledAt: record.lastRecalledAt,
    expiresAt: record.expiresAt,
    reviewDueAt: record.reviewDueAt,
    hasDetail: record.hasDetail,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

function seedRecords(): MemoryRecord[] {
  const seeds: Seed[] = [
    {
      id: recordId(1),
      scopeKind: 'bot',
      scopeRef: 'chief',
      botId: 'chief',
      kind: 'fact',
      subject: 'staging-host',
      summary: 'Staging server hostname is test-box.',
      tags: ['staging', 'deploy'],
      retention: 'durable',
      admission: 'imported',
      pinned: true,
      recallCount: 4,
      lastRecalledAt: '2030-01-12T08:00:00.000Z',
      detail:
        'Use test-box for staging checks. Never point staging traffic at the production host.',
      createdAt: '2030-01-02T09:00:00.000Z',
      updatedAt: '2030-01-10T09:00:00.000Z',
    },
    {
      id: recordId(2),
      scopeKind: 'bot',
      scopeRef: 'chief',
      botId: 'chief',
      kind: 'decision',
      summary: 'Release notes use plain words and name an owner for every blocked task.',
      tags: ['release', 'docs'],
      createdAt: '2030-01-03T09:00:00.000Z',
      updatedAt: '2030-01-09T10:00:00.000Z',
    },
    {
      id: recordId(3),
      scopeKind: 'bot',
      scopeRef: 'chief',
      botId: 'chief',
      kind: 'preference',
      subject: 'weekly-plan',
      summary: 'Weekly plan draft is due Wednesday.',
      tags: ['schedule'],
      retention: 'standard',
      reviewDueAt: '2030-04-09T00:00:00.000Z',
      createdAt: '2030-01-05T09:00:00.000Z',
      updatedAt: '2030-01-08T11:00:00.000Z',
    },
    {
      id: recordId(4),
      scopeKind: 'bot',
      scopeRef: 'chief',
      botId: 'chief',
      kind: 'procedure',
      subject: 'deploy-check',
      summary:
        'Before deploying, run the staging status check and post the result in the release channel.',
      tags: ['deploy'],
      detail:
        'Run classify status. Paste the output next to the release note. Wait for a green status before the deploy.',
      createdAt: '2030-01-04T09:00:00.000Z',
      updatedAt: '2030-01-07T09:00:00.000Z',
    },
    {
      id: recordId(5),
      scopeKind: 'bot',
      scopeRef: 'chief',
      botId: 'chief',
      kind: 'fact',
      subject: 'north-gauge',
      summary: 'North site river gauge reads every hour.',
      tags: ['north-site', 'gauge'],
      retention: 'volatile',
      expiresAt: '2030-02-01T00:00:00.000Z',
      createdAt: '2030-01-01T09:00:00.000Z',
      updatedAt: '2030-01-06T09:00:00.000Z',
    },
    {
      id: recordId(6),
      scopeKind: 'global',
      scopeRef: 'default',
      kind: 'preference',
      summary: 'Call the owner Test Person in reports.',
      tags: ['reports'],
      pinned: true,
      createdAt: '2030-01-01T09:00:00.000Z',
      updatedAt: '2030-01-05T09:00:00.000Z',
    },
    {
      id: recordId(7),
      scopeKind: 'team',
      scopeRef: TEAM_REF,
      kind: 'decision',
      summary: 'Workers commit once per finished step.',
      tags: ['git', 'workers'],
      createdAt: '2030-01-02T09:00:00.000Z',
      updatedAt: '2030-01-04T09:00:00.000Z',
    },
    {
      id: recordId(8),
      scopeKind: 'project',
      scopeRef: PROJECT_REF,
      kind: 'decision',
      summary: 'Keep the old parts catalog until the new one is checked.',
      tags: ['catalog'],
      createdAt: '2030-01-02T09:00:00.000Z',
      updatedAt: '2030-01-03T09:00:00.000Z',
    },
    {
      id: recordId(9),
      scopeKind: 'bot',
      scopeRef: 'chief',
      botId: 'chief',
      kind: 'fact',
      summary: 'Staging runs use the spare test account.',
      tags: ['staging', 'account'],
      status: 'pending_review',
      admission: 'compaction',
      createdAt: '2030-01-11T09:00:00.000Z',
      updatedAt: '2030-01-11T09:00:00.000Z',
    },
    {
      id: recordId(10),
      scopeKind: 'bot',
      scopeRef: 'chief',
      botId: 'chief',
      kind: 'procedure',
      summary: 'Routine summaries go out at 09:00.',
      tags: ['routine', 'schedule'],
      status: 'pending_review',
      admission: 'compaction',
      detail: 'Routine runs send the morning summary to the team channel at 09:00 local time.',
      createdAt: '2030-01-11T08:00:00.000Z',
      updatedAt: '2030-01-11T08:00:00.000Z',
    },
    {
      id: recordId(11),
      scopeKind: 'bot',
      scopeRef: 'chief',
      botId: 'chief',
      kind: 'preference',
      subject: 'weekly-plan',
      summary: 'Weekly plan draft is due Tuesday.',
      tags: ['schedule'],
      status: 'superseded',
      supersededBy: recordId(3),
      admission: 'imported',
      createdAt: '2029-12-10T09:00:00.000Z',
      updatedAt: '2030-01-02T09:00:00.000Z',
    },
    {
      id: recordId(12),
      scopeKind: 'bot',
      scopeRef: 'chief',
      botId: 'chief',
      kind: 'fact',
      subject: 'staging-host',
      summary: 'Staging server hostname is old-box.',
      tags: ['staging', 'deploy'],
      status: 'retired',
      retireReason: 'no_longer_true',
      admission: 'imported',
      createdAt: '2029-12-01T09:00:00.000Z',
      updatedAt: '2029-12-30T09:00:00.000Z',
    },
    {
      id: recordId(13),
      scopeKind: 'bot',
      scopeRef: 'chief',
      botId: 'chief',
      kind: 'episode',
      summary: 'North site inventory review finished at 14:00.',
      tags: ['north-site'],
      status: 'expired',
      retention: 'standard',
      expiresAt: '2030-01-01T00:00:00.000Z',
      createdAt: '2029-12-20T09:00:00.000Z',
      updatedAt: '2029-12-20T09:00:00.000Z',
    },
  ]
  return seeds.map(recordOf)
}

function manyRecords(): MemoryRecord[] {
  return Array.from({ length: 65 }, (_, at) => {
    const day = String(28 - (at % 28)).padStart(2, '0')
    const month = String(3 - Math.floor(at / 28)).padStart(2, '0')
    return recordOf({
      id: recordId(100 + at),
      scopeKind: 'bot',
      scopeRef: 'chief',
      botId: 'chief',
      kind: 'fact',
      summary: `Site note ${String(at + 1)}: the north site keeps the spare pump, filter set, and river gauge checked before each weekly report.`,
      tags: ['north-site', 'check'],
      createdAt: `2030-${month}-${day}T09:00:00.000Z`,
      updatedAt: `2030-${month}-${day}T09:00:00.000Z`,
    })
  })
}

function normalizeSummary(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, ' ')
}

function words(value: string): Set<string> {
  return new Set(
    normalizeSummary(value)
      .split(/[^a-z0-9]+/u)
      .filter(Boolean),
  )
}

function similar(a: string, b: string): boolean {
  const left = words(a)
  const right = words(b)
  let shared = 0
  for (const word of left) if (right.has(word)) shared += 1
  const total = left.size + right.size - shared
  return total > 0 && shared / total >= 0.6
}

function defaultScopeRef(scopeKind: MemoryScopeKind): string {
  return scopeKind === 'global' ? 'default' : ''
}

function defaultRetention(kind: MemoryKind): MemoryRetention {
  return kind === 'episode' ? 'standard' : 'durable'
}

function isoAt(base: string, days: number): string {
  return new Date(Date.parse(base) + days * 24 * 60 * 60 * 1000).toISOString()
}

function relativeTimeWarnings(summary: string): readonly string[] {
  return /\b(?:tomorrow|yesterday|today|next week|last week)\b/i.test(summary)
    ? ['Relative time phrase: use an absolute date instead.']
    : []
}

export function createFakeMemoryRecords(
  variant: FakeMemoryRecordsVariant = 'records',
): MemoryRecordsApi {
  if (variant === 'outdated') {
    return {
      list: async () => outdatedResult(),
      status: async () => outdatedResult(),
      read: async () => outdatedResult(),
      save: async () => outdatedResult(),
      correct: async () => outdatedResult(),
      approve: async () => outdatedResult(),
      reject: async () => outdatedResult(),
      retire: async () => outdatedResult(),
      restore: async () => outdatedResult(),
    }
  }

  let records = variant === 'empty' ? [] : variant === 'many' ? manyRecords() : seedRecords()
  let nextSeq = 1000
  const now = '2030-01-15T09:00:00.000Z'
  const nextId = () => recordId(++nextSeq)
  const find = (id: string) => records.find((record) => record.id === id)
  const replace = (record: MemoryRecord) => {
    records = records.map((entry) => (entry.id === record.id ? record : entry))
  }

  const scoped = (
    query: { scopeKind?: MemoryScopeKind; scopeRef?: string },
    record: MemoryRecord,
  ) =>
    (query.scopeKind === undefined || record.scopeKind === query.scopeKind) &&
    (query.scopeRef === undefined || record.scopeRef === query.scopeRef)

  const statusOf = (): MemoryStatusResult => {
    const byStatus: Record<MemoryStatus, number> = {
      active: 0,
      pending_review: 0,
      superseded: 0,
      retired: 0,
      expired: 0,
    }
    type ScopeCount = {
      scopeKind: MemoryScopeKind
      scopeRef: string
      active: number
      pendingReview: number
      total: number
    }
    const scopes = new Map<string, ScopeCount>()
    for (const record of records) {
      byStatus[record.status] += 1
      const key = `${record.scopeKind}:${record.scopeRef}`
      const current = scopes.get(key) ?? {
        scopeKind: record.scopeKind,
        scopeRef: record.scopeRef,
        active: 0,
        pendingReview: 0,
        total: 0,
      }
      if (record.status === 'active') current.active += 1
      if (record.status === 'pending_review') current.pendingReview += 1
      current.total += 1
      scopes.set(key, current)
    }
    return {
      pendingReview: byStatus.pending_review,
      total: records.length,
      byStatus,
      byScope: [...scopes.values()],
      expiringSoon: 0,
      stale: 0,
      lastReceipt: null,
    }
  }

  return {
    async list(query: MemoryListQuery): Promise<MemoryRecordsResult<MemoryListResult>> {
      const filtered = records
        .filter(
          (record) =>
            scoped(query, record) &&
            (query.status === undefined || record.status === query.status) &&
            (query.kind === undefined || record.kind === query.kind) &&
            (query.botId === undefined || record.botId === query.botId),
        )
        .slice()
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
      const offset = query.cursor === undefined ? 0 : Number(query.cursor)
      const start = Number.isInteger(offset) && offset >= 0 ? offset : 0
      const limit = query.limit ?? 50
      const page = filtered.slice(start, start + limit)
      const end = start + page.length
      return {
        ok: true,
        value: {
          records: page.map(summaryOf),
          nextCursor: end < filtered.length ? String(end) : undefined,
          hasMore: end < filtered.length,
        },
      }
    },
    async status() {
      return { ok: true, value: statusOf() }
    },
    async read(id: string): Promise<MemoryRecordsResult<MemoryReadResult>> {
      const record = find(id)
      if (!record) return errorResult('not_found', 'Memory record not found.')
      return { ok: true, value: { record: structuredClone(record) } }
    },
    async save(input: MemorySaveInput): Promise<MemoryRecordsResult<MemorySaveResult>> {
      const scopeKind = input.scopeKind ?? 'global'
      const scopeRef = input.scopeRef ?? defaultScopeRef(scopeKind)
      const sameScope = records.filter(
        (record) => record.scopeKind === scopeKind && record.scopeRef === scopeRef,
      )
      const active = sameScope.filter((record) => record.status === 'active')
      const duplicate = active.find(
        (record) => normalizeSummary(record.summary) === normalizeSummary(input.summary),
      )
      if (duplicate && input.replaces === undefined) {
        return {
          ok: true,
          value: {
            record: structuredClone(duplicate),
            status: 'already_remembered',
            duplicateOf: duplicate.id,
          },
        }
      }
      const subject = input.subject?.trim() || null
      const subjectHeldBy =
        subject === null ? null : (active.find((record) => record.subject === subject) ?? null)
      const similarRecordId =
        subjectHeldBy === null
          ? (active.find((record) => similar(record.summary, input.summary)) ?? null)
          : null
      const kind = input.kind ?? 'fact'
      const retention = input.retention ?? defaultRetention(kind)
      const detail = input.detail?.trim() ? input.detail : null
      const warnings = relativeTimeWarnings(input.summary)
      const record = recordOf({
        id: nextId(),
        scopeKind,
        scopeRef,
        botId: input.botId ?? null,
        kind,
        subject,
        summary: input.summary.trim(),
        tags: (input.tags ?? []).map((tag) => tag.trim()).filter(Boolean),
        retention,
        pinned: input.pinned ?? false,
        expiresAt:
          retention === 'volatile'
            ? isoAt(now, input.expiresDays ?? 7)
            : kind === 'episode'
              ? isoAt(now, 30)
              : null,
        reviewDueAt: retention === 'standard' && kind !== 'episode' ? isoAt(now, 90) : null,
        detail,
        createdAt: now,
        updatedAt: now,
      })
      records = [...records, record]
      if (input.replaces !== undefined) {
        const old = find(input.replaces)
        if (old && old.id !== record.id) {
          replace({ ...old, status: 'superseded', supersededBy: record.id, updatedAt: now })
        }
      }
      return {
        ok: true,
        value: {
          record: structuredClone(record),
          status: 'saved',
          ...(subjectHeldBy ? { subjectHeldBy: subjectHeldBy.id } : {}),
          ...(similarRecordId ? { similarRecordId: similarRecordId.id } : {}),
          ...(warnings.length ? { warnings } : {}),
        },
      }
    },
    async correct(input: MemoryCorrectInput): Promise<MemoryRecordsResult<MemoryCorrectResult>> {
      const old = find(input.id)
      if (!old) return errorResult('not_found', 'Memory record not found.')
      const kind = input.kind ?? old.kind
      const retention = input.retention ?? old.retention
      const scopeKind = input.scopeKind ?? old.scopeKind
      const scopeRef =
        input.scopeRef ?? (scopeKind === old.scopeKind ? old.scopeRef : defaultScopeRef(scopeKind))
      const subject =
        input.subject === undefined
          ? old.subject
          : input.subject.trim() === ''
            ? null
            : input.subject.trim()
      const detail =
        input.detail === undefined ? old.detail : input.detail.trim() === '' ? null : input.detail
      const successor = recordOf({
        id: nextId(),
        scopeKind,
        scopeRef,
        botId: old.botId,
        kind,
        subject,
        summary: input.summary === undefined ? old.summary : input.summary.trim(),
        tags: input.tags === undefined ? old.tags : input.tags,
        retention,
        pinned: input.pinned ?? old.pinned,
        expiresAt:
          retention === 'volatile' ? isoAt(now, 7) : kind === 'episode' ? isoAt(now, 30) : null,
        reviewDueAt: retention === 'standard' && kind !== 'episode' ? isoAt(now, 90) : null,
        detail,
        createdAt: now,
        updatedAt: now,
      })
      const previous: MemoryRecord = {
        ...old,
        status: 'superseded',
        supersededBy: successor.id,
        updatedAt: now,
      }
      records = [...records.map((entry) => (entry.id === old.id ? previous : entry)), successor]
      const warnings = relativeTimeWarnings(successor.summary)
      return {
        ok: true,
        value: {
          record: structuredClone(successor),
          previous: structuredClone(previous),
          ...(warnings.length ? { warnings } : {}),
        },
      }
    },
    async approve(id: string): Promise<MemoryRecordsResult<MemoryRecordResult>> {
      const record = find(id)
      if (!record) return errorResult('not_found', 'Memory record not found.')
      if (record.status !== 'pending_review') {
        return errorResult('conflict', 'Only memories waiting for review can be approved.')
      }
      const next: MemoryRecord = {
        ...record,
        status: 'active',
        admission: 'manual_approved',
        updatedAt: now,
      }
      replace(next)
      return { ok: true, value: { record: structuredClone(next) } }
    },
    async reject(id: string): Promise<MemoryRecordsResult<MemoryRecordResult>> {
      const record = find(id)
      if (!record) return errorResult('not_found', 'Memory record not found.')
      if (record.status !== 'pending_review') {
        return errorResult('conflict', 'Only memories waiting for review can be rejected.')
      }
      const next: MemoryRecord = {
        ...record,
        status: 'retired',
        retireReason: 'user_asked',
        updatedAt: now,
      }
      replace(next)
      return { ok: true, value: { record: structuredClone(next) } }
    },
    async retire(
      id: string,
      reason: MemoryRetireReason,
    ): Promise<MemoryRecordsResult<MemoryRecordResult>> {
      const record = find(id)
      if (!record) return errorResult('not_found', 'Memory record not found.')
      const next: MemoryRecord = {
        ...record,
        status: 'retired',
        retireReason: reason,
        updatedAt: now,
      }
      replace(next)
      return { ok: true, value: { record: structuredClone(next) } }
    },
    async restore(id: string): Promise<MemoryRecordsResult<MemoryRecordResult>> {
      const record = find(id)
      if (!record) return errorResult('not_found', 'Memory record not found.')
      if (record.status !== 'retired' && record.status !== 'expired') {
        return errorResult('conflict', 'Only retired or expired memories can be restored.')
      }
      const next: MemoryRecord = {
        ...record,
        status: 'active',
        retireReason: null,
        expiresAt: null,
        admission: 'manual_approved',
        updatedAt: now,
      }
      replace(next)
      return { ok: true, value: { record: structuredClone(next) } }
    },
  }
}

let fake: { variant: FakeMemoryRecordsVariant; api: MemoryRecordsApi } | null = null
let override: MemoryRecordsApi | null = null

export function setMemoryRecordsApi(api: MemoryRecordsApi | null): void {
  override = api
}

export function getMemoryRecordsApi(): MemoryRecordsApi | null {
  if (override) return override
  if (typeof window !== 'undefined') {
    const query = new URLSearchParams(window.location.search)
    if (isFake(query.get('fake'))) {
      const variant = variantOf(query.get('fakeMemoryRecords'))
      if (fake?.variant === variant) return fake.api
      const api = createFakeMemoryRecords(variant)
      fake = { variant, api }
      return api
    }
  }
  return window.classify?.memoryRecords ?? null
}
