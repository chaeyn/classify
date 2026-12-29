import {
  MEMORY_KINDS,
  type MemoryAgentEndpoint,
  type MemoryConsolidationRun,
  type MemoryExportTarget,
  type MemoryExternalHit,
  type MemoryExternalSource,
  type MemoryHistoryRun,
  type MemoryKind,
  type MemoryProviderKind,
  type MemoryRecord,
  type MemoryRecordSummary,
  type MemoryScopeKind,
  type MemorySettings,
  type MemoryTreeScope,
} from '@chaeyn/classify-protocol'
import type { MemoryListQuery, MemoryRecordsApi } from '../../shared/memoryRecords'
import type {
  MemoryConsolidateLogInput,
  MemoryConsolidateStatus,
  MemoryDocument,
  MemoryDocumentGetInput,
  MemoryDocumentSaveInput,
  MemoryDocumentSaveResult,
  MemoryExportAddInput,
  MemoryHistoryQuery,
  MemoryHistoryResult,
  MemoryManagementApi,
  MemoryManagementStatus,
  MemoryRecordsResult,
  MemorySearchQuery,
  MemorySearchResult,
  MemorySettingsPatch,
  MemorySourceAddInput,
  MemorySourceReadResult,
  MemorySourceSetInput,
  MemorySourceTreeResult,
  McpTokenRecord,
} from '../../shared/memoryManagement'

export type FakeMemoryManagementVariant =
  | 'full'
  | 'attention'
  | 'empty'
  | 'no-aside'
  | 'save-conflict'
  | 'save-invalid'
  | 'history-failed'
  | 'no-fast-model'
  | 'stdio-only'

export function fakeManagementVariantOf(value: string | null): FakeMemoryManagementVariant | null {
  const variants: readonly FakeMemoryManagementVariant[] = [
    'full',
    'attention',
    'empty',
    'no-aside',
    'save-conflict',
    'save-invalid',
    'history-failed',
    'no-fast-model',
    'stdio-only',
  ]
  return value === null ? null : (variants.find((variant) => variant === value) ?? null)
}

const TODAY = '2030-01-15'
const AT = '2030-01-15T09:00:00.000Z'

function ok<T>(value: T): MemoryRecordsResult<T> {
  return { ok: true, value }
}

function failure<T>(
  code: 'conflict' | 'not_found' | 'invalid_params' | 'failed',
  error: string,
): MemoryRecordsResult<T> {
  return { ok: false, code, error }
}

function emptyStatus(): MemoryManagementStatus {
  return {
    pendingReview: 0,
    total: 0,
    byStatus: { active: 0, pending_review: 0, superseded: 0, retired: 0, expired: 0 },
    byScope: [],
    expiringSoon: 0,
    stale: 0,
    lastReceipt: null,
    health: { ok: true, problems: [] },
    chunkCount: 0,
    lastUpdatedAt: null,
    lastRebuiltAt: null,
  }
}

const SCOPE_TITLE: Record<MemoryScopeKind, string> = {
  global: 'Global memory',
  bot: 'Bot memory',
  team: 'Team memory',
  project: 'Project memory',
}

const KIND_SECTION: Record<MemoryKind, string> = {
  fact: 'Facts',
  decision: 'Decisions',
  preference: 'Preferences',
  procedure: 'Procedures',
  episode: 'Episodes',
}

function metaLine(record: {
  kind: MemoryKind
  subject: string | null
  tags: readonly string[]
  retention: string
  pinned: boolean
}): string {
  const meta: Record<string, unknown> = { kind: record.kind }
  if (record.subject !== null && record.subject !== '') meta.subject = record.subject
  if (record.tags.length > 0) meta.tags = record.tags
  meta.retention = record.retention
  meta.pinned = record.pinned
  return `  ${JSON.stringify(meta)}`
}

function renderDocument(
  scopeKind: MemoryScopeKind,
  scopeRef: string,
  kind: MemoryKind | undefined,
  records: readonly MemoryRecord[],
): string {
  const lines: string[] = [`# ${SCOPE_TITLE[scopeKind]}`, '']
  const ordered = records
    .slice()
    .sort(
      (a, b) =>
        MEMORY_KINDS.indexOf(a.kind) - MEMORY_KINDS.indexOf(b.kind) ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        a.id.localeCompare(b.id),
    )
  const kinds = kind === undefined ? MEMORY_KINDS : [kind]
  for (const entryKind of kinds) {
    const entries = ordered.filter((record) => record.kind === entryKind)
    if (entries.length === 0) continue
    lines.push(`## ${KIND_SECTION[entryKind]}`, '')
    for (const record of entries) {
      lines.push(`- \`${record.id}\` ${record.summary}`)
      lines.push(metaLine(record))
      if (record.detail !== null) {
        for (const detailLine of record.detail.split('\n')) {
          lines.push(detailLine === '' ? '  >' : `  > ${detailLine}`)
        }
      }
      lines.push('')
    }
  }
  return lines.join('\n').trimEnd() + '\n'
}

function documentVersion(
  scopeKind: MemoryScopeKind,
  scopeRef: string,
  kind: MemoryKind | undefined,
  records: readonly MemoryRecord[],
): string {
  const pairs = records
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((record) => `${record.id}@${record.updatedAt}`)
  return `${scopeKind}:${scopeRef}:${kind ?? 'all'}:${pairs.join(',')}`
}

type ParsedBullet = {
  readonly line: number
  readonly id: string | null
  readonly summary: string
  readonly meta: {
    kind: MemoryKind
    subject: string | null
    tags: readonly string[]
    retention: string
    pinned: boolean
  }
  readonly detail: string | null
}

type ParseFailure = { readonly line: number; readonly message: string }

function parseDocument(markdown: string): { bullets: ParsedBullet[] } | { failure: ParseFailure } {
  const lines = markdown.split('\n')
  const bullets: ParsedBullet[] = []
  let current: {
    line: number
    id: string | null
    summary: string
    meta: ParsedBullet['meta'] | null
    detail: string[]
  } | null = null
  const finish = (): ParseFailure | null => {
    if (current === null) return null
    if (current.meta === null) {
      return { line: current.line + 1, message: 'This memory is missing its metadata line.' }
    }
    bullets.push({
      line: current.line,
      id: current.id,
      summary: current.summary,
      meta: current.meta,
      detail: current.detail.length > 0 ? current.detail.join('\n') : null,
    })
    current = null
    return null
  }
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? ''
    const line = index + 1
    if (raw.trim() === '' || raw.startsWith('#')) {
      const problem = finish()
      if (problem) return { failure: problem }
      continue
    }
    if (raw.startsWith('- ')) {
      const problem = finish()
      if (problem) return { failure: problem }
      const match = /^- `([^`]+)` (.+)$/.exec(raw) ?? /^- (.+)$/.exec(raw)
      if (!match) return { failure: { line, message: 'This line is not a memory entry.' } }
      if (raw.startsWith('- `')) {
        current = {
          line,
          id: match[1] ?? null,
          summary: (match[2] ?? '').trim(),
          meta: null,
          detail: [],
        }
      } else {
        current = {
          line,
          id: null,
          summary: (match[1] ?? '').trim(),
          meta: null,
          detail: [],
        }
      }
      continue
    }
    if (raw.startsWith('  ') && !raw.startsWith('  >')) {
      if (current === null)
        return { failure: { line, message: 'Metadata line without a memory entry.' } }
      if (current.meta !== null)
        return { failure: { line, message: 'Only one metadata line is allowed per memory.' } }
      try {
        const parsed = JSON.parse(raw.trim()) as Record<string, unknown>
        if (
          typeof parsed.kind !== 'string' ||
          !(MEMORY_KINDS as readonly string[]).includes(parsed.kind)
        ) {
          return { failure: { line, message: 'Unknown memory kind in metadata.' } }
        }
        const kind = parsed.kind as MemoryKind
        const subject = typeof parsed.subject === 'string' ? parsed.subject : null
        const tags = Array.isArray(parsed.tags)
          ? parsed.tags.filter((tag): tag is string => typeof tag === 'string')
          : []
        const retention = typeof parsed.retention === 'string' ? parsed.retention : 'durable'
        const pinned = typeof parsed.pinned === 'boolean' ? parsed.pinned : false
        current.meta = { kind, subject, tags, retention, pinned }
      } catch {
        return { failure: { line, message: 'Metadata is not valid JSON.' } }
      }
      continue
    }
    if (raw.startsWith('  >')) {
      if (current === null)
        return { failure: { line, message: 'Detail line without a memory entry.' } }
      current.detail.push(raw === '  >' ? '' : raw.slice(4))
      continue
    }
    return { failure: { line, message: 'This line is not a memory entry.' } }
  }
  const problem = finish()
  if (problem) return { failure: problem }
  return { bullets }
}

function historyRun(
  patch: Partial<MemoryHistoryRun> & Pick<MemoryHistoryRun, 'id' | 'kind' | 'localDate' | 'status'>,
): MemoryHistoryRun {
  return {
    trigger: 'automatic',
    startedAt: `${patch.localDate}T08:00:00.000Z`,
    finishedAt: `${patch.localDate}T08:00:04.000Z`,
    durationMs: 4000,
    changes: { added: 0, changed: 0, retired: 0, pending: 0 },
    note: null,
    error: null,
    undoneAt: null,
    undoable: false,
    botId: null,
    ...patch,
  }
}

function consolidationRunOf(run: MemoryHistoryRun): MemoryConsolidationRun {
  return {
    id: run.id,
    localDate: run.localDate,
    status: run.status,
    trigger: run.trigger === 'manual' ? 'manual' : 'schedule',
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    windowStart: null,
    windowEnd: null,
    sourceConversationIds: [],
    reviewedRecordIds: [],
    inputTokens: 0,
    outputTokens: 0,
    error: run.error,
    logPath: null,
    undoneAt: run.undoneAt,
    createdAt: run.startedAt,
  }
}

function seedHistory(): MemoryHistoryRun[] {
  return [
    historyRun({
      id: 'run-ext-1',
      kind: 'extraction',
      localDate: TODAY,
      status: 'completed',
      startedAt: '2030-01-15T09:20:00.000Z',
      finishedAt: '2030-01-15T09:20:02.400Z',
      durationMs: 2400,
      changes: { added: 2, changed: 0, retired: 1, pending: 0 },
      botId: 'chief',
    }),
    historyRun({
      id: 'run-con-1',
      kind: 'consolidation',
      localDate: TODAY,
      trigger: 'manual',
      status: 'completed',
      startedAt: '2030-01-15T08:05:00.000Z',
      finishedAt: '2030-01-15T08:05:05.000Z',
      durationMs: 5000,
      changes: { added: 1, changed: 2, retired: 0, pending: 1 },
      undoable: true,
    }),
    historyRun({
      id: 'run-con-2',
      kind: 'consolidation',
      localDate: '2030-01-14',
      status: 'skipped',
      note: 'No new activity since the last cleanup.',
    }),
    historyRun({
      id: 'run-ext-2',
      kind: 'extraction',
      localDate: '2030-01-14',
      status: 'failed',
      startedAt: '2030-01-14T12:10:00.000Z',
      finishedAt: '2030-01-14T12:10:30.000Z',
      durationMs: 30000,
      error: 'The model took too long to answer.',
      botId: 'research',
    }),
    historyRun({
      id: 'run-con-3',
      kind: 'consolidation',
      localDate: '2030-01-13',
      status: 'completed',
      changes: { added: 1, changed: 0, retired: 1, pending: 0 },
      undoneAt: '2030-01-13T11:00:00.000Z',
    }),
    historyRun({
      id: 'run-ext-3',
      kind: 'extraction',
      localDate: '2030-01-13',
      status: 'completed',
      changes: { added: 1, changed: 0, retired: 0, pending: 0 },
      botId: 'chief',
    }),
    historyRun({
      id: 'run-con-4',
      kind: 'consolidation',
      localDate: '2030-01-11',
      status: 'completed',
      changes: { added: 0, changed: 1, retired: 0, pending: 0 },
      undoable: true,
    }),
  ]
}

function seedSources(variant: FakeMemoryManagementVariant): MemoryExternalSource[] {
  if (variant === 'empty') return []
  const errorSource = variant === 'attention'
  return [
    {
      id: 'src-aside',
      kind: 'aside',
      label: 'Aside',
      deviceId: 'dev-primary',
      rootPath: '~/Documents/Aside',
      include: [],
      exclude: [],
      enabled: true,
      status: errorSource ? 'error' : 'idle',
      lastAttemptAt: '2030-01-15T08:35:00.000Z',
      lastSyncAt: '2030-01-15T08:30:00.000Z',
      lastError: errorSource ? 'The folder could not be read.' : null,
      fileCount: 12,
      chunkCount: 34,
      blockedSecretCount: 1,
      deviceOnline: true,
      createdAt: '2030-01-02T09:00:00.000Z',
      updatedAt: '2030-01-15T08:30:00.000Z',
    },
    {
      id: 'src-obsidian',
      kind: 'obsidian',
      label: 'Obsidian',
      deviceId: 'dev-laptop',
      rootPath: '~/Documents/Obsidian',
      include: [],
      exclude: [],
      enabled: true,
      status: 'idle',
      lastAttemptAt: '2030-01-14T20:00:00.000Z',
      lastSyncAt: '2030-01-14T20:00:00.000Z',
      lastError: null,
      fileCount: 6,
      chunkCount: 18,
      blockedSecretCount: 0,
      deviceOnline: true,
      createdAt: '2030-01-03T09:00:00.000Z',
      updatedAt: '2030-01-14T20:00:00.000Z',
    },
  ]
}

function seedExports(variant: FakeMemoryManagementVariant): MemoryExportTarget[] {
  if (variant === 'empty') return []
  const targets: MemoryExportTarget[] = [
    {
      id: 'exp-1',
      deviceId: 'dev-primary',
      rootPath: '~/Documents/AsideExport',
      label: 'Aside export',
      status: variant === 'attention' ? 'error' : 'idle',
      lastAttemptAt: '2030-01-15T08:00:00.000Z',
      lastExportAt: '2030-01-15T08:00:00.000Z',
      lastError: variant === 'attention' ? 'The export folder is not writable.' : null,
      manifestHash: null,
      deviceOnline: true,
      createdAt: '2030-01-04T09:00:00.000Z',
      updatedAt: '2030-01-15T08:00:00.000Z',
    },
  ]
  if (variant === 'full') {
    targets.push({
      id: 'exp-2',
      deviceId: 'dev-laptop',
      rootPath: '~/Documents/Classify Export',
      label: 'Laptop export',
      status: 'idle',
      lastAttemptAt: '2030-01-14T21:00:00.000Z',
      lastExportAt: '2030-01-14T21:00:00.000Z',
      lastError: null,
      manifestHash: null,
      deviceOnline: true,
      createdAt: '2030-01-05T09:00:00.000Z',
      updatedAt: '2030-01-14T21:00:00.000Z',
    })
  }
  return targets
}

function seedTokens(variant: FakeMemoryManagementVariant): McpTokenRecord[] {
  if (variant === 'empty') return []
  return [
    {
      id: 'mcp1',
      name: 'Memory',
      scope: 'read',
      created: '2030-01-10T09:00:00.000Z',
      lastUsed: '2030-01-15T08:00:00.000Z',
      revoked: null,
    },
  ]
}

export function createFakeMemoryManagement(
  variant: FakeMemoryManagementVariant = 'full',
  records: MemoryRecordsApi | null = null,
): MemoryManagementApi {
  let sources = seedSources(variant)
  let exports = seedExports(variant)
  let tokens = seedTokens(variant)
  let settings: MemorySettings =
    variant === 'attention'
      ? { autoGenerate: false, keepDays: 90 }
      : { autoGenerate: true, keepDays: null }
  let history = variant === 'empty' ? [] : seedHistory()
  let lastRebuiltAt: string | null = variant === 'empty' ? null : '2030-01-14T10:00:00.000Z'
  let running = false
  let seq = 100

  const sourceFiles = (
    sourceId: string,
  ): readonly {
    path: string
    size: number
    mtime: string
    chunkCount: number
    markdown: string
  }[] => {
    if (
      sourceId === 'src-aside' &&
      sources.some((source) => source.id === 'src-aside' && source.enabled)
    ) {
      return [
        {
          path: 'deploy/checklist.md',
          size: 1240,
          mtime: '2030-01-15T08:30:00.000Z',
          chunkCount: 3,
          markdown:
            '# Staging checklist\n\nRun the staging smoke test on test-box before every deploy.\n\nPost the result in the release channel.\n',
        },
        {
          path: 'notes.md',
          size: 680,
          mtime: '2030-01-14T18:00:00.000Z',
          chunkCount: 2,
          markdown: '# Notes\n\nWeekly report goes out Mondays at 09:00.\n',
        },
      ]
    }
    if (
      sourceId === 'src-obsidian' &&
      sources.some((source) => source.id === 'src-obsidian' && source.enabled)
    ) {
      return [
        {
          path: 'North site/gauge.md',
          size: 420,
          mtime: '2030-01-14T20:00:00.000Z',
          chunkCount: 1,
          markdown: '# River gauge\n\nNorth site river gauge reads every hour.\n',
        },
      ]
    }
    return []
  }

  const provisioned = (device: string, kind: string): boolean => {
    if (kind !== 'aside' && kind !== 'obsidian') return true
    if (device === 'dev-laptop' && kind === 'aside') return false
    if (variant === 'no-aside' && kind === 'aside') return false
    return true
  }

  const recordsOf = async (query: MemoryListQuery): Promise<MemoryRecordSummary[]> => {
    if (!records) return []
    const result = await records.list(query)
    return result.ok ? [...result.value.records] : []
  }

  const activeRecords = async (input: MemoryDocumentGetInput): Promise<MemoryRecord[]> => {
    const summaries = await recordsOf({
      scopeKind: input.scopeKind,
      scopeRef: input.scopeRef,
      status: 'active',
      ...(input.kind === undefined ? {} : { kind: input.kind }),
      limit: 200,
    })
    const full: MemoryRecord[] = []
    for (const summary of summaries) {
      if (!records) continue
      const result = await records.read(summary.id)
      if (result.ok) full.push(result.value.record)
    }
    return full
  }

  const buildDocument = async (input: MemoryDocumentGetInput): Promise<MemoryDocument> => {
    const full = await activeRecords(input)
    const all = await recordsOf({
      scopeKind: input.scopeKind,
      scopeRef: input.scopeRef,
      limit: 200,
    })
    const counts = {
      active: all.filter((record) => record.status === 'active').length,
      pendingReview: all.filter((record) => record.status === 'pending_review').length,
      archived: all.filter(
        (record) =>
          record.status === 'superseded' ||
          record.status === 'retired' ||
          record.status === 'expired',
      ).length,
    }
    return {
      scopeKind: input.scopeKind,
      scopeRef: input.scopeRef,
      kind: input.kind ?? null,
      markdown: renderDocument(input.scopeKind, input.scopeRef, input.kind, full),
      version: documentVersion(input.scopeKind, input.scopeRef, input.kind, full),
      counts,
    }
  }

  const status = async (): Promise<MemoryRecordsResult<MemoryManagementStatus>> => {
    const base = records ? await records.status() : { ok: true as const, value: null }
    if (base.ok && base.value && variant !== 'empty') {
      const value = base.value
      return ok({
        pendingReview: value.pendingReview,
        total: value.total,
        byStatus: value.byStatus,
        byScope: value.byScope,
        expiringSoon: value.expiringSoon,
        stale: value.stale,
        lastReceipt: value.lastReceipt,
        health:
          variant === 'attention'
            ? {
                ok: false,
                problems: [
                  { code: 'index_stale' as const, count: 1 },
                  { code: 'source_error' as const, count: 1 },
                ],
              }
            : { ok: true, problems: [] },
        chunkCount: 52,
        lastUpdatedAt: new Date().toISOString(),
        lastRebuiltAt,
      })
    }
    return ok({
      ...emptyStatus(),
      ...(variant === 'empty' ? {} : { lastRebuiltAt }),
    })
  }

  return {
    status,
    async reindex() {
      lastRebuiltAt = AT
      return ok({ imported: 0, mirrored: 0, indexed: 12, rebuiltAt: AT })
    },
    async tree() {
      const summaries = await recordsOf({ limit: 200 })
      const scopes = new Map<string, MemoryTreeScope>()
      for (const record of summaries) {
        const key = `${record.scopeKind}:${record.scopeRef}`
        const existing: MemoryTreeScope = scopes.get(key) ?? {
          scopeKind: record.scopeKind,
          scopeRef: record.scopeRef,
          active: 0,
          pendingReview: 0,
          archived: 0,
          byKind: { fact: 0, decision: 0, preference: 0, procedure: 0, episode: 0 },
        }
        const byKind = { ...existing.byKind }
        if (record.status === 'active') {
          byKind[record.kind] += 1
          scopes.set(key, {
            ...existing,
            active: existing.active + 1,
            byKind,
          })
        } else if (record.status === 'pending_review') {
          scopes.set(key, { ...existing, pendingReview: existing.pendingReview + 1 })
        } else {
          scopes.set(key, { ...existing, archived: existing.archived + 1 })
        }
      }
      return ok({ scopes: [...scopes.values()] })
    },
    async search(query: MemorySearchQuery): Promise<MemoryRecordsResult<MemorySearchResult>> {
      const wanted = query.status ?? 'active'
      const summaries =
        wanted === 'archived'
          ? (
              await Promise.all(
                ['superseded', 'retired', 'expired'].map((status) =>
                  recordsOf({
                    ...(query.scopeKind === undefined ? {} : { scopeKind: query.scopeKind }),
                    ...(query.scopeRef === undefined ? {} : { scopeRef: query.scopeRef }),
                    ...(query.kind === undefined ? {} : { kind: query.kind }),
                    status: status as 'superseded' | 'retired' | 'expired',
                    limit: 50,
                  }),
                ),
              )
            ).flat()
          : await recordsOf({
              ...(query.scopeKind === undefined ? {} : { scopeKind: query.scopeKind }),
              ...(query.scopeRef === undefined ? {} : { scopeRef: query.scopeRef }),
              ...(query.kind === undefined ? {} : { kind: query.kind }),
              ...(wanted === 'all'
                ? {}
                : { status: wanted === 'pending_review' ? 'pending_review' : 'active' }),
              limit: 50,
            })
      const term = query.query.trim().toLocaleLowerCase()
      const matched = summaries
        .filter(
          (record) =>
            record.summary.toLocaleLowerCase().includes(term) ||
            term.split(/\s+/).every((word) => record.summary.toLocaleLowerCase().includes(word)),
        )
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      const external: MemoryExternalHit[] = []
      if (wanted !== 'archived') {
        for (const source of sources) {
          if (!source.enabled) continue
          for (const file of sourceFiles(source.id)) {
            const firstWords = term.split(/\s+/)
            if (firstWords.every((word) => file.markdown.toLocaleLowerCase().includes(word))) {
              external.push({
                id: `hit-${source.id}-${file.path}`,
                sourceId: source.id,
                sourceLabel: source.label,
                sourceKind: source.kind,
                relPath: file.path,
                heading: file.markdown.split('\n')[0]?.replace(/^#\s*/, '') ?? '',
                mtime: file.mtime,
                excerpt: 'Run the staging smoke test on test-box before every deploy.',
                lastSyncedAt: source.lastSyncAt,
              })
            }
          }
        }
      }
      return ok({ records: matched, external, hasMore: false })
    },
    async documentGet(input: MemoryDocumentGetInput) {
      return ok(await buildDocument(input))
    },
    async documentSave(
      input: MemoryDocumentSaveInput,
    ): Promise<MemoryRecordsResult<MemoryDocumentSaveResult>> {
      if (variant === 'save-conflict') {
        return failure('conflict', 'This memory document changed on Classify Server.')
      }
      if (variant === 'save-invalid') {
        return failure('invalid_params', 'Line 4: this line is not a memory entry.')
      }
      const parsed = parseDocument(input.markdown)
      if ('failure' in parsed) {
        return failure('invalid_params', `Line ${parsed.failure.line}: ${parsed.failure.message}`)
      }
      if (!records) return failure('failed', 'Memory records are not available.')
      const existing = await activeRecords(input)
      const byId = new Map(existing.map((record) => [record.id, record]))
      const seen = new Set<string>()
      for (const bullet of parsed.bullets) {
        if (bullet.id === null) continue
        if (!byId.has(bullet.id)) {
          return failure('invalid_params', `Line ${bullet.line}: unknown memory id ${bullet.id}.`)
        }
        if (seen.has(bullet.id)) {
          return failure('invalid_params', `Line ${bullet.line}: duplicate memory id ${bullet.id}.`)
        }
        seen.add(bullet.id)
      }
      let added = 0
      let updated = 0
      let retired = 0
      const warnings: string[] = []
      for (const bullet of parsed.bullets) {
        if (bullet.id !== null) {
          const original = byId.get(bullet.id)
          if (!original) continue
          const detail = bullet.detail
          const changed =
            original.summary !== bullet.summary ||
            (original.detail ?? null) !== detail ||
            original.kind !== bullet.meta.kind ||
            (original.subject ?? null) !== bullet.meta.subject ||
            original.tags.join(',') !== bullet.meta.tags.join(',') ||
            original.retention !== bullet.meta.retention ||
            original.pinned !== bullet.meta.pinned
          if (!changed) continue
          const corrected = await records.correct({
            id: original.id,
            summary: bullet.summary,
            detail: detail === null ? '' : detail,
            subject: bullet.meta.subject ?? '',
            tags: bullet.meta.tags,
            kind: bullet.meta.kind,
            retention: bullet.meta.retention as MemoryRecord['retention'],
            pinned: bullet.meta.pinned,
          })
          if (!corrected.ok) return failure('failed', corrected.error)
          updated += 1
          continue
        }
        const saved = await records.save({
          summary: bullet.summary,
          kind: bullet.meta.kind,
          scopeKind: input.scopeKind,
          ...(input.scopeKind === 'global' ? {} : { scopeRef: input.scopeRef }),
          ...(bullet.meta.subject === null ? {} : { subject: bullet.meta.subject }),
          ...(bullet.meta.tags.length === 0 ? {} : { tags: bullet.meta.tags }),
          retention: bullet.meta.retention as MemoryRecord['retention'],
          pinned: bullet.meta.pinned,
          ...(bullet.detail === null ? {} : { detail: bullet.detail }),
        })
        if (!saved.ok) return failure('failed', saved.error)
        if (saved.value.status === 'already_remembered') {
          warnings.push(`Already remembered: ${bullet.summary}`)
        } else {
          added += 1
        }
      }
      for (const record of existing) {
        if (seen.has(record.id)) continue
        const retiredResult = await records.retire(record.id, 'user_asked')
        if (!retiredResult.ok) return failure('failed', retiredResult.error)
        retired += 1
      }
      const next = await buildDocument(input)
      return ok({
        markdown: next.markdown,
        version: next.version,
        applied: { added, updated, retired },
        warnings,
      })
    },
    async sources() {
      return ok({ sources: [...sources] })
    },
    async sourceAdd(input: MemorySourceAddInput) {
      if (!provisioned(input.device, input.kind)) {
        return failure(
          'invalid_params',
          `${input.kind === 'aside' ? 'Aside' : 'Obsidian'} is not installed on this device.`,
        )
      }
      const source: MemoryExternalSource = {
        id: `src-${++seq}`,
        kind: input.kind,
        label:
          input.label ??
          (input.kind === 'aside'
            ? 'Aside'
            : input.kind === 'obsidian'
              ? 'Obsidian'
              : input.kind === 'folder'
                ? 'Folder'
                : 'File'),
        deviceId: input.device,
        rootPath: input.path,
        include: [],
        exclude: [],
        enabled: true,
        status: 'idle',
        lastAttemptAt: AT,
        lastSyncAt: AT,
        lastError: null,
        fileCount: 0,
        chunkCount: 0,
        blockedSecretCount: 0,
        deviceOnline: true,
        createdAt: AT,
        updatedAt: AT,
      }
      sources = [...sources, source]
      return ok({ source })
    },
    async sourceSet(input: MemorySourceSetInput) {
      const current = sources.find((source) => source.id === input.id)
      if (!current) return failure('not_found', 'Memory source not found.')
      const next: MemoryExternalSource = input.enabled
        ? { ...current, enabled: true, status: 'idle', deviceOnline: true }
        : {
            ...current,
            enabled: false,
            status: 'idle',
            fileCount: 0,
            chunkCount: 0,
            blockedSecretCount: 0,
            lastError: null,
          }
      sources = sources.map((source) => (source.id === input.id ? next : source))
      return ok({ source: next })
    },
    async sourceRemove(id: string) {
      if (!sources.some((source) => source.id === id)) {
        return failure('not_found', 'Memory source not found.')
      }
      sources = sources.filter((source) => source.id !== id)
      return ok({ id })
    },
    async sourceSync(id?: string) {
      const targets = id === undefined ? sources : sources.filter((source) => source.id === id)
      if (id !== undefined && targets.length === 0) {
        return failure('not_found', 'Memory source not found.')
      }
      for (const source of targets) {
        if (!source.enabled) return failure('conflict', 'Turn this source on before syncing.')
      }
      sources = sources.map((source) =>
        targets.some((target) => target.id === source.id)
          ? {
              ...source,
              status: 'idle' as const,
              lastSyncAt: AT,
              lastError: null,
              deviceOnline: true,
            }
          : source,
      )
      return ok({ sources: [...sources] })
    },
    async sourceProviders(device: string) {
      const kinds: MemoryProviderKind[] = [
        {
          kind: 'aside',
          available: provisioned(device, 'aside'),
          version: provisioned(device, 'aside') ? '1.2.0' : null,
          reason: provisioned(device, 'aside') ? null : 'not_installed',
        },
        { kind: 'obsidian', available: true, version: null, reason: null },
        { kind: 'folder', available: true, version: null, reason: null },
        { kind: 'file', available: true, version: null, reason: null },
      ]
      return ok({ deviceId: device, checkedAt: AT, kinds })
    },
    async sourceTree(sourceId: string) {
      const source = sources.find((entry) => entry.id === sourceId)
      if (!source) return failure('not_found', 'Memory source not found.')
      const files = sourceFiles(sourceId).map(({ path, size, mtime, chunkCount }) => ({
        path,
        size,
        mtime,
        chunkCount,
      }))
      if (!source.enabled) {
        return ok<MemorySourceTreeResult>({ files: [] })
      }
      return ok<MemorySourceTreeResult>({ files })
    },
    async sourceRead(sourceId: string, path: string) {
      const file = sourceFiles(sourceId).find((entry) => entry.path === path)
      if (!file) return failure('not_found', 'Source file not found.')
      return ok<MemorySourceReadResult>({
        path: file.path,
        markdown: file.markdown,
        mtime: file.mtime,
        truncated: false,
      })
    },
    async exports() {
      return ok({ targets: [...exports] })
    },
    async exportAdd(input: MemoryExportAddInput) {
      const target: MemoryExportTarget = {
        id: `exp-${++seq}`,
        deviceId: input.device,
        rootPath: input.path,
        label: input.label ?? 'Classify export',
        status: 'idle',
        lastAttemptAt: AT,
        lastExportAt: null,
        lastError: null,
        manifestHash: null,
        deviceOnline: true,
        createdAt: AT,
        updatedAt: AT,
      }
      exports = [...exports, target]
      return ok({ target })
    },
    async exportRun(id?: string) {
      const targets = id === undefined ? exports : exports.filter((target) => target.id === id)
      if (id !== undefined && targets.length === 0) {
        return failure('not_found', 'Memory export not found.')
      }
      exports = exports.map((target) =>
        targets.some((entry) => entry.id === target.id)
          ? {
              ...target,
              status: 'idle' as const,
              lastExportAt: AT,
              lastAttemptAt: AT,
              lastError: null,
            }
          : target,
      )
      return ok({ targets: [...exports] })
    },
    async exportRemove(id: string) {
      if (!exports.some((target) => target.id === id)) {
        return failure('not_found', 'Memory export not found.')
      }
      exports = exports.filter((target) => target.id !== id)
      return ok({ id })
    },
    async history(query: MemoryHistoryQuery): Promise<MemoryRecordsResult<MemoryHistoryResult>> {
      const limit = query.limit ?? 30
      const filtered =
        query.kind === undefined ? history : history.filter((run) => run.kind === query.kind)
      const start = query.cursor === 'page-2' ? 5 : 0
      const pageSize = query.cursor === undefined ? Math.min(limit, 5) : limit
      const page = filtered.slice(start, start + pageSize)
      const end = start + page.length
      return ok({
        today: TODAY,
        runs: page,
        hasMore: end < filtered.length,
        ...(end < filtered.length ? { nextCursor: 'page-2' } : {}),
      })
    },
    async consolidateRun() {
      if (variant === 'no-fast-model') {
        return failure('conflict', 'Configure a fast model before running cleanup.')
      }
      if (running) return failure('conflict', 'Memory cleanup is already running.')
      running = true
      if (variant === 'history-failed') {
        const run: MemoryHistoryRun = {
          ...historyRun({
            id: `run-manual-${++seq}`,
            kind: 'consolidation',
            localDate: TODAY,
            trigger: 'manual',
            status: 'failed',
          }),
          error: 'The model could not merge these memories.',
          finishedAt: AT,
        }
        history = [run, ...history]
        running = false
        return ok({
          dryRun: false,
          run: consolidationRunOf(run),
          changes: [],
          historyRun: run,
        })
      }
      const run: MemoryHistoryRun = historyRun({
        id: `run-manual-${++seq}`,
        kind: 'consolidation',
        localDate: TODAY,
        trigger: 'manual',
        status: 'completed',
        changes: { added: 1, changed: 0, retired: 0, pending: 0 },
        undoable: true,
        finishedAt: AT,
        durationMs: 1200,
      })
      history = [run, ...history]
      running = false
      return ok({
        dryRun: false,
        run: consolidationRunOf(run),
        changes: [],
        historyRun: run,
      })
    },
    async consolidateStatus(): Promise<MemoryRecordsResult<MemoryConsolidateStatus>> {
      const latestHistory = history.find((run) => run.kind === 'consolidation') ?? null
      const lastRun = latestHistory === null ? null : consolidationRunOf(latestHistory)
      const lastChangeCount = latestHistory?.changes.changed ?? 0
      const pendingCount = latestHistory?.changes.pending ?? 0
      if (variant === 'no-fast-model') {
        return ok({
          enabled: false,
          lastRun,
          nextScheduledAt: null,
          fastModelConfigured: false,
          lastChangeCount,
          pendingCount,
          nextRunAt: null,
          fastModel: false,
          running,
          lastHistoryRun: latestHistory,
        })
      }
      if (variant === 'empty') {
        return ok({
          enabled: false,
          lastRun: null,
          nextScheduledAt: null,
          fastModelConfigured: true,
          lastChangeCount: 0,
          pendingCount: 0,
          nextRunAt: null,
          fastModel: true,
          running,
          lastHistoryRun: null,
        })
      }
      return ok({
        enabled: settings.autoGenerate,
        lastRun,
        nextScheduledAt: '2030-01-16T04:00:00.000Z',
        fastModelConfigured: true,
        lastChangeCount,
        pendingCount,
        nextRunAt: '2030-01-16T04:00:00.000Z',
        fastModel: true,
        running,
        lastHistoryRun: latestHistory,
      })
    },
    async consolidateLog(input: MemoryConsolidateLogInput) {
      const run =
        input.runId === undefined
          ? history.find((entry) => entry.kind === 'consolidation')
          : history.find((entry) => entry.id === input.runId)
      if (!run) return failure('not_found', 'No cleanup log for that run.')
      const text = `# Memory cleanup ${run.localDate}\n\nReviewed records and merged similar entries. Run ${run.id} finished with ${run.changes.changed} changes.\n`
      return ok({
        date: run.localDate,
        runId: run.id,
        logPath: null,
        text,
        markdown: text,
      })
    },
    async consolidateUndo(id: string) {
      const run = history.find((entry) => entry.id === id)
      if (!run || run.kind !== 'consolidation')
        return failure('not_found', 'Cleanup run not found.')
      if (!run.undoable || run.undoneAt !== null) {
        return failure('conflict', 'This cleanup cannot be undone.')
      }
      history = history.map((entry) =>
        entry.id === id ? { ...entry, undoneAt: AT, undoable: false } : entry,
      )
      return ok({
        runId: id,
        reversed: 2,
        skipped: 1,
        skippedRecordIds: [],
        undoneAt: AT,
      })
    },
    async settingsGet() {
      return ok({ ...settings })
    },
    async settingsUpdate(patch: MemorySettingsPatch) {
      settings = {
        autoGenerate: patch.autoGenerate ?? settings.autoGenerate,
        keepDays: patch.keepDays === undefined ? settings.keepDays : patch.keepDays,
      }
      return ok({ ...settings })
    },
    async tokenList() {
      return ok({ tokens: [...tokens] })
    },
    async tokenAdd(input) {
      const record: McpTokenRecord = {
        id: `mcp-${++seq}`,
        name: input.name,
        scope: input.readOnly === true ? 'read' : 'write',
        created: AT,
        lastUsed: null,
        revoked: null,
      }
      tokens = [...tokens, record]
      return ok({ token: `classify_mcp_${'A'.repeat(43)}`, record })
    },
    async tokenRemove(id: string) {
      if (!tokens.some((token) => token.id === id)) return failure('not_found', 'Token not found.')
      tokens = tokens.map((token) =>
        token.id === id && token.revoked === null ? { ...token, revoked: AT } : token,
      )
      return ok({})
    },
    async agentEndpoint(): Promise<MemoryRecordsResult<MemoryAgentEndpoint>> {
      if (variant === 'stdio-only') {
        return ok({ stdio: { command: 'classify', args: ['mcp', 'serve'] }, httpUrl: null })
      }
      return ok({
        stdio: { command: 'classify', args: ['mcp', 'serve'] },
        httpUrl: 'http://test-box.example.com:8787/mcp',
      })
    },
    async pickPath(kind) {
      return {
        ok: true,
        path: kind === 'file' ? '/Users/Test/Documents/notes.md' : '/Users/Test/Documents/Notes',
      }
    },
  }
}
