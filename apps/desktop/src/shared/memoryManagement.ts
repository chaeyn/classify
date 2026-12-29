import {
  MEMORY_KINDS,
  MEMORY_SCOPE_KINDS,
  type MemoryKind,
  type MemoryRecordSummary,
  type MemoryScopeKind,
  type MemoryStatus,
} from '@chaeyn/classify-protocol'
import type { MemoryRecordsResult } from './memoryRecords'

export type { MemoryRecordsResult } from './memoryRecords'

export const MEMORY_DOCUMENTS_FEATURE = 'memory-documents'
export const MEMORY_SOURCE_KINDS_FEATURE = 'memory-source-kinds'
export const MEMORY_HISTORY_FEATURE = 'memory-history'
export const MEMORY_AGENT_MCP_FEATURE = 'memory-agent-mcp'

export type MemoryFeatureName =
  | typeof MEMORY_DOCUMENTS_FEATURE
  | typeof MEMORY_SOURCE_KINDS_FEATURE
  | typeof MEMORY_HISTORY_FEATURE
  | typeof MEMORY_AGENT_MCP_FEATURE

export const MEMORY_MANAGEMENT_CHANNELS = {
  status: 'memory-management:status',
  reindex: 'memory-management:reindex',
  tree: 'memory-management:tree',
  search: 'memory-management:search',
  documentGet: 'memory-management:document-get',
  documentSave: 'memory-management:document-save',
  sources: 'memory-management:sources',
  sourceAdd: 'memory-management:source-add',
  sourceSet: 'memory-management:source-set',
  sourceRemove: 'memory-management:source-remove',
  sourceSync: 'memory-management:source-sync',
  sourceProviders: 'memory-management:source-providers',
  sourceTree: 'memory-management:source-tree',
  sourceRead: 'memory-management:source-read',
  exports: 'memory-management:exports',
  exportAdd: 'memory-management:export-add',
  exportRun: 'memory-management:export-run',
  exportRemove: 'memory-management:export-remove',
  history: 'memory-management:history',
  consolidateRun: 'memory-management:consolidate-run',
  consolidateStatus: 'memory-management:consolidate-status',
  consolidateLog: 'memory-management:consolidate-log',
  consolidateUndo: 'memory-management:consolidate-undo',
  settingsGet: 'memory-management:settings-get',
  settingsUpdate: 'memory-management:settings-update',
  tokenList: 'memory-management:token-list',
  tokenAdd: 'memory-management:token-add',
  tokenRemove: 'memory-management:token-remove',
  agentEndpoint: 'memory-management:agent-endpoint',
  pickPath: 'memory-management:pick-path',
} as const

export type MemoryHealthProblemCode = 'index_stale' | 'source_error' | 'export_error'

export type MemoryHealthProblem = {
  readonly code: MemoryHealthProblemCode
  readonly count: number
}

export type MemoryHealth = {
  readonly ok: boolean
  readonly problems: readonly MemoryHealthProblem[]
}

export type MemoryManagementStatus = {
  readonly pendingReview: number
  readonly total: number
  readonly byStatus: Readonly<Record<MemoryStatus, number>>
  readonly byScope: readonly {
    readonly scopeKind: MemoryScopeKind
    readonly scopeRef: string
    readonly active: number
    readonly pendingReview: number
    readonly total: number
  }[]
  readonly expiringSoon: number
  readonly stale: number
  readonly lastReceipt: unknown
  readonly health?: MemoryHealth
  readonly chunkCount?: number
  readonly lastUpdatedAt?: string | null
  readonly lastRebuiltAt?: string | null
}

export type MemoryReindexResult = {
  readonly imported: number
  readonly mirrored: number
  readonly indexed: number
  readonly rebuiltAt?: string
}

export type MemoryTreeScope = {
  readonly scopeKind: MemoryScopeKind
  readonly scopeRef: string
  readonly active: number
  readonly pendingReview: number
  readonly archived: number
  readonly byKind: Readonly<Record<MemoryKind, number>>
}

export type MemoryTreeResult = {
  readonly scopes: readonly MemoryTreeScope[]
}

export const MEMORY_SEARCH_STATUSES = ['active', 'pending_review', 'archived', 'all'] as const
export type MemorySearchStatus = (typeof MEMORY_SEARCH_STATUSES)[number]

export type MemorySearchQuery = {
  readonly query: string
  readonly scopeKind?: MemoryScopeKind
  readonly scopeRef?: string
  readonly kind?: MemoryKind
  readonly status?: MemorySearchStatus
  readonly limit?: number
  readonly cursor?: string
}

export const MEMORY_SOURCE_KINDS = ['aside', 'obsidian', 'folder', 'file'] as const
export type MemorySourceKind = (typeof MEMORY_SOURCE_KINDS)[number]

export type MemorySearchExternalHit = {
  readonly id: string
  readonly sourceId: string
  readonly sourceLabel: string
  readonly sourceKind: MemorySourceKind
  readonly relPath: string
  readonly heading: string
  readonly mtime: string
  readonly excerpt: string
  readonly lastSyncedAt: string | null
}

export type MemorySearchResult = {
  readonly records: readonly MemoryRecordSummary[]
  readonly external: readonly MemorySearchExternalHit[]
  readonly hasMore: boolean
  readonly nextCursor?: string
}

export type MemoryDocumentCounts = {
  readonly active: number
  readonly pendingReview: number
  readonly archived: number
}

export type MemoryDocumentGetInput = {
  readonly scopeKind: MemoryScopeKind
  readonly scopeRef: string
  readonly kind?: MemoryKind
}

export type MemoryDocument = {
  readonly scopeKind: MemoryScopeKind
  readonly scopeRef: string
  readonly kind: MemoryKind | null
  readonly markdown: string
  readonly version: string
  readonly counts: MemoryDocumentCounts
}

export type MemoryDocumentSaveInput = {
  readonly scopeKind: MemoryScopeKind
  readonly scopeRef: string
  readonly kind?: MemoryKind
  readonly markdown: string
  readonly version: string
}

export type MemoryDocumentSaveResult = {
  readonly markdown: string
  readonly version: string
  readonly applied: {
    readonly added: number
    readonly updated: number
    readonly retired: number
  }
  readonly warnings: readonly string[]
}

export type MemorySourceStatus = 'idle' | 'syncing' | 'error'

export type MemorySource = {
  readonly id: string
  readonly kind: MemorySourceKind
  readonly label: string
  readonly deviceId: string
  readonly rootPath: string
  readonly include: readonly string[]
  readonly exclude: readonly string[]
  readonly enabled: boolean
  readonly status: MemorySourceStatus
  readonly lastAttemptAt: string | null
  readonly lastSyncAt: string | null
  readonly lastError: string | null
  readonly fileCount: number
  readonly chunkCount: number
  readonly blockedSecretCount: number
  readonly deviceOnline: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

export type MemorySourceListResult = {
  readonly sources: readonly MemorySource[]
}

export type MemorySourceAddInput = {
  readonly kind: MemorySourceKind
  readonly device: string
  readonly path: string
  readonly label?: string
}

export type MemorySourceSetInput = {
  readonly id: string
  readonly enabled: boolean
}

export type MemorySourceProviderReason = 'not_installed' | 'device_offline' | 'device_unsupported'

export type MemorySourceProvider = {
  readonly kind: MemorySourceKind
  readonly available: boolean
  readonly version: string | null
  readonly reason: MemorySourceProviderReason | null
}

export type MemorySourceProvidersResult = {
  readonly deviceId: string
  readonly checkedAt: string
  readonly kinds: readonly MemorySourceProvider[]
}

export type MemorySourceFile = {
  readonly path: string
  readonly size: number
  readonly mtime: string
  readonly chunkCount: number
}

export type MemorySourceTreeResult = {
  readonly files: readonly MemorySourceFile[]
}

export type MemorySourceReadResult = {
  readonly path: string
  readonly markdown: string
  readonly mtime: string
  readonly truncated: boolean
}

export type MemoryExportTarget = {
  readonly id: string
  readonly deviceId: string
  readonly rootPath: string
  readonly label: string
  readonly status: 'idle' | 'exporting' | 'error'
  readonly lastAttemptAt: string | null
  readonly lastExportAt: string | null
  readonly lastError: string | null
  readonly manifestHash: string | null
  readonly deviceOnline: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

export type MemoryExportListResult = {
  readonly targets: readonly MemoryExportTarget[]
}

export type MemoryExportAddInput = {
  readonly device: string
  readonly path: string
  readonly label?: string
}

export type MemoryHistoryKind = 'extraction' | 'consolidation'
export type MemoryHistoryTrigger = 'automatic' | 'manual'
export type MemoryHistoryStatus = 'completed' | 'skipped' | 'failed'

export type MemoryHistoryChanges = {
  readonly added: number
  readonly changed: number
  readonly retired: number
  readonly pending: number
}

export type MemoryHistoryRun = {
  readonly id: string
  readonly kind: MemoryHistoryKind
  readonly localDate: string
  readonly trigger: MemoryHistoryTrigger
  readonly status: MemoryHistoryStatus
  readonly startedAt: string
  readonly finishedAt: string | null
  readonly durationMs: number | null
  readonly changes: MemoryHistoryChanges
  readonly note: string | null
  readonly error: string | null
  readonly undoneAt: string | null
  readonly undoable: boolean
  readonly botId: string | null
}

export type MemoryHistoryQuery = {
  readonly kind?: MemoryHistoryKind
  readonly date?: string
  readonly limit?: number
  readonly cursor?: string
}

export type MemoryHistoryResult = {
  readonly today: string
  readonly runs: readonly MemoryHistoryRun[]
  readonly hasMore: boolean
  readonly nextCursor?: string
}

export type MemoryConsolidateStatus = {
  readonly lastRun: MemoryHistoryRun | null
  readonly nextRunAt: string | null
  readonly enabled: boolean
  readonly fastModel: boolean
  readonly running: boolean
}

export type MemoryConsolidateLogInput = {
  readonly date?: string
  readonly run?: string
}

export type MemoryConsolidateLogResult = {
  readonly markdown: string
}

export type MemoryConsolidateRunResult = {
  readonly run: MemoryHistoryRun | null
}

export type MemoryConsolidateUndoResult = {
  readonly reversed: number
  readonly skipped: number
}

export type MemorySettings = {
  readonly autoGenerate: boolean
  readonly keepDays: number | null
}

export type MemorySettingsPatch = {
  readonly autoGenerate?: boolean
  readonly keepDays?: number | null
}

export type McpTokenRecord = {
  readonly id: string
  readonly name: string
  readonly scope: 'read' | 'write'
  readonly created: string
  readonly lastUsed: string | null
  readonly revoked: string | null
}

export type McpTokenListResult = {
  readonly tokens: readonly McpTokenRecord[]
}

export type McpTokenAddInput = {
  readonly name: string
  readonly readOnly?: boolean
}

export type McpTokenAddResult = {
  readonly token: string
  readonly record: McpTokenRecord
}

export type MemoryAgentEndpoint = {
  readonly stdio: { readonly command: string; readonly args: readonly string[] } | null
  readonly httpUrl: string | null
}

export type MemoryPickPathKind = 'folder' | 'file'

export type MemoryPickPathResult =
  | { readonly ok: true; readonly path: string | null }
  | { readonly ok: false; readonly error: string }

export type MemoryManagementApi = {
  status(): Promise<MemoryRecordsResult<MemoryManagementStatus>>
  reindex(): Promise<MemoryRecordsResult<MemoryReindexResult>>
  tree(): Promise<MemoryRecordsResult<MemoryTreeResult>>
  search(query: MemorySearchQuery): Promise<MemoryRecordsResult<MemorySearchResult>>
  documentGet(input: MemoryDocumentGetInput): Promise<MemoryRecordsResult<MemoryDocument>>
  documentSave(
    input: MemoryDocumentSaveInput,
  ): Promise<MemoryRecordsResult<MemoryDocumentSaveResult>>
  sources(): Promise<MemoryRecordsResult<MemorySourceListResult>>
  sourceAdd(
    input: MemorySourceAddInput,
  ): Promise<MemoryRecordsResult<{ readonly source: MemorySource }>>
  sourceSet(
    input: MemorySourceSetInput,
  ): Promise<MemoryRecordsResult<{ readonly source: MemorySource }>>
  sourceRemove(id: string): Promise<MemoryRecordsResult<{ readonly id: string }>>
  sourceSync(
    id?: string,
  ): Promise<MemoryRecordsResult<{ readonly sources?: readonly MemorySource[] }>>
  sourceProviders(device: string): Promise<MemoryRecordsResult<MemorySourceProvidersResult>>
  sourceTree(sourceId: string): Promise<MemoryRecordsResult<MemorySourceTreeResult>>
  sourceRead(sourceId: string, path: string): Promise<MemoryRecordsResult<MemorySourceReadResult>>
  exports(): Promise<MemoryRecordsResult<MemoryExportListResult>>
  exportAdd(
    input: MemoryExportAddInput,
  ): Promise<MemoryRecordsResult<{ readonly target: MemoryExportTarget }>>
  exportRun(
    id?: string,
  ): Promise<MemoryRecordsResult<{ readonly targets?: readonly MemoryExportTarget[] }>>
  exportRemove(id: string): Promise<MemoryRecordsResult<{ readonly id: string }>>
  history(query: MemoryHistoryQuery): Promise<MemoryRecordsResult<MemoryHistoryResult>>
  consolidateRun(): Promise<MemoryRecordsResult<MemoryConsolidateRunResult>>
  consolidateStatus(): Promise<MemoryRecordsResult<MemoryConsolidateStatus>>
  consolidateLog(
    input: MemoryConsolidateLogInput,
  ): Promise<MemoryRecordsResult<MemoryConsolidateLogResult>>
  consolidateUndo(id: string): Promise<MemoryRecordsResult<MemoryConsolidateUndoResult>>
  settingsGet(): Promise<MemoryRecordsResult<MemorySettings>>
  settingsUpdate(patch: MemorySettingsPatch): Promise<MemoryRecordsResult<MemorySettings>>
  tokenList(): Promise<MemoryRecordsResult<McpTokenListResult>>
  tokenAdd(input: McpTokenAddInput): Promise<MemoryRecordsResult<McpTokenAddResult>>
  tokenRemove(id: string): Promise<MemoryRecordsResult<Record<string, never>>>
  agentEndpoint(): Promise<MemoryRecordsResult<MemoryAgentEndpoint>>
  pickPath(kind: MemoryPickPathKind): Promise<MemoryPickPathResult>
}

export type MemoryManagementServerApi = Omit<MemoryManagementApi, 'pickPath'>

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const CURSOR_MAX = 400
const PATH_MAX = 4096
const LABEL_MAX = 200
const NAME_MAX = 128
const MARKDOWN_MAX = 1_000_000
const VERSION_MAX = 2000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function identifier(value: unknown, max = 128): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    ID_PATTERN.test(value)
    ? value
    : null
}

function pathText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= PATH_MAX ? value : null
}

function labelText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= LABEL_MAX ? value : null
}

function isMemoryScopeKind(value: unknown): value is MemoryScopeKind {
  return typeof value === 'string' && (MEMORY_SCOPE_KINDS as readonly string[]).includes(value)
}

function isMemoryKind(value: unknown): value is MemoryKind {
  return typeof value === 'string' && (MEMORY_KINDS as readonly string[]).includes(value)
}

function isMemorySourceKind(value: unknown): value is MemorySourceKind {
  return typeof value === 'string' && (MEMORY_SOURCE_KINDS as readonly string[]).includes(value)
}

function isSearchStatus(value: unknown): value is MemorySearchStatus {
  return typeof value === 'string' && (MEMORY_SEARCH_STATUSES as readonly string[]).includes(value)
}

function isHistoryKind(value: unknown): value is MemoryHistoryKind {
  return value === 'extraction' || value === 'consolidation'
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && DATE_PATTERN.test(value)
}

export function parseMemorySearchQuery(raw: unknown): MemorySearchQuery | null {
  if (!isRecord(raw)) return null
  if (typeof raw.query !== 'string' || raw.query.length < 1 || raw.query.length > 400) return null
  if (raw.query.trim().length === 0) return null
  const query: {
    query: string
    scopeKind?: MemoryScopeKind
    scopeRef?: string
    kind?: MemoryKind
    status?: MemorySearchStatus
    limit?: number
    cursor?: string
  } = { query: raw.query }
  if (raw.scopeKind !== undefined) {
    if (!isMemoryScopeKind(raw.scopeKind)) return null
    query.scopeKind = raw.scopeKind
  }
  if (raw.scopeRef !== undefined) {
    const scopeRef = identifier(raw.scopeRef)
    if (scopeRef === null) return null
    query.scopeRef = scopeRef
  }
  if (raw.kind !== undefined) {
    if (!isMemoryKind(raw.kind)) return null
    query.kind = raw.kind
  }
  if (raw.status !== undefined) {
    if (!isSearchStatus(raw.status)) return null
    query.status = raw.status
  }
  if (raw.limit !== undefined) {
    if (
      typeof raw.limit !== 'number' ||
      !Number.isInteger(raw.limit) ||
      raw.limit < 1 ||
      raw.limit > 50
    ) {
      return null
    }
    query.limit = raw.limit
  }
  if (raw.cursor !== undefined) {
    if (typeof raw.cursor !== 'string' || raw.cursor.length < 1 || raw.cursor.length > CURSOR_MAX) {
      return null
    }
    query.cursor = raw.cursor
  }
  return query
}

export function parseMemoryDocumentGet(raw: unknown): MemoryDocumentGetInput | null {
  if (!isRecord(raw)) return null
  if (!isMemoryScopeKind(raw.scopeKind)) return null
  const scopeRef = identifier(raw.scopeRef)
  if (scopeRef === null) return null
  const input: { scopeKind: MemoryScopeKind; scopeRef: string; kind?: MemoryKind } = {
    scopeKind: raw.scopeKind,
    scopeRef,
  }
  if (raw.kind !== undefined) {
    if (!isMemoryKind(raw.kind)) return null
    input.kind = raw.kind
  }
  return input
}

export function parseMemoryDocumentSave(raw: unknown): MemoryDocumentSaveInput | null {
  if (!isRecord(raw)) return null
  if (!isMemoryScopeKind(raw.scopeKind)) return null
  const scopeRef = identifier(raw.scopeRef)
  if (scopeRef === null) return null
  if (typeof raw.markdown !== 'string' || raw.markdown.length > MARKDOWN_MAX) return null
  if (
    typeof raw.version !== 'string' ||
    raw.version.length < 1 ||
    raw.version.length > VERSION_MAX
  ) {
    return null
  }
  const input: {
    scopeKind: MemoryScopeKind
    scopeRef: string
    kind?: MemoryKind
    markdown: string
    version: string
  } = {
    scopeKind: raw.scopeKind,
    scopeRef,
    markdown: raw.markdown,
    version: raw.version,
  }
  if (raw.kind !== undefined) {
    if (!isMemoryKind(raw.kind)) return null
    input.kind = raw.kind
  }
  return input
}

export function parseMemorySourceAdd(raw: unknown): MemorySourceAddInput | null {
  if (!isRecord(raw)) return null
  if (!isMemorySourceKind(raw.kind)) return null
  const device = identifier(raw.device)
  if (device === null) return null
  const path = pathText(raw.path)
  if (path === null) return null
  const input: { kind: MemorySourceKind; device: string; path: string; label?: string } = {
    kind: raw.kind,
    device,
    path,
  }
  if (raw.label !== undefined) {
    const label = labelText(raw.label)
    if (label === null) return null
    input.label = label
  }
  return input
}

export function parseMemorySourceSet(raw: unknown): MemorySourceSetInput | null {
  if (!isRecord(raw)) return null
  const id = identifier(raw.id)
  if (id === null) return null
  if (typeof raw.enabled !== 'boolean') return null
  return { id, enabled: raw.enabled }
}

export function parseMemorySourceSync(raw: unknown): { readonly id?: string } | null {
  if (raw === undefined || raw === null) return {}
  if (!isRecord(raw)) return null
  if (raw.id === undefined) return {}
  const id = identifier(raw.id)
  return id === null ? null : { id }
}

export function parseMemorySourceProviders(raw: unknown): { readonly device: string } | null {
  if (!isRecord(raw)) return null
  const device = identifier(raw.device)
  return device === null ? null : { device }
}

export function parseMemorySourceTree(raw: unknown): { readonly sourceId: string } | null {
  if (!isRecord(raw)) return null
  const sourceId = identifier(raw.sourceId)
  return sourceId === null ? null : { sourceId }
}

export function parseMemorySourceRead(
  raw: unknown,
): { readonly sourceId: string; readonly path: string } | null {
  if (!isRecord(raw)) return null
  const sourceId = identifier(raw.sourceId)
  if (sourceId === null) return null
  const path = pathText(raw.path)
  return path === null ? null : { sourceId, path }
}

export function parseMemoryExportAdd(raw: unknown): MemoryExportAddInput | null {
  if (!isRecord(raw)) return null
  const device = identifier(raw.device)
  if (device === null) return null
  const path = pathText(raw.path)
  if (path === null) return null
  const input: { device: string; path: string; label?: string } = { device, path }
  if (raw.label !== undefined) {
    const label = labelText(raw.label)
    if (label === null) return null
    input.label = label
  }
  return input
}

export function parseMemoryExportRun(raw: unknown): { readonly id?: string } | null {
  if (raw === undefined || raw === null) return {}
  if (!isRecord(raw)) return null
  if (raw.id === undefined) return {}
  const id = identifier(raw.id)
  return id === null ? null : { id }
}

export function parseMemoryHistoryQuery(raw: unknown): MemoryHistoryQuery | null {
  if (raw === undefined || raw === null) return {}
  if (!isRecord(raw)) return null
  const query: {
    kind?: MemoryHistoryKind
    date?: string
    limit?: number
    cursor?: string
  } = {}
  if (raw.kind !== undefined) {
    if (!isHistoryKind(raw.kind)) return null
    query.kind = raw.kind
  }
  if (raw.date !== undefined) {
    if (!isDate(raw.date)) return null
    query.date = raw.date
  }
  if (raw.limit !== undefined) {
    if (
      typeof raw.limit !== 'number' ||
      !Number.isInteger(raw.limit) ||
      raw.limit < 1 ||
      raw.limit > 100
    ) {
      return null
    }
    query.limit = raw.limit
  }
  if (raw.cursor !== undefined) {
    if (typeof raw.cursor !== 'string' || raw.cursor.length < 1 || raw.cursor.length > CURSOR_MAX) {
      return null
    }
    query.cursor = raw.cursor
  }
  return query
}

export function parseMemoryConsolidateLog(raw: unknown): MemoryConsolidateLogInput | null {
  if (raw === undefined || raw === null) return {}
  if (!isRecord(raw)) return null
  const input: { date?: string; run?: string } = {}
  if (raw.date !== undefined) {
    if (!isDate(raw.date)) return null
    input.date = raw.date
  }
  if (raw.run !== undefined) {
    const run = identifier(raw.run)
    if (run === null) return null
    input.run = run
  }
  return input
}

export function parseMemoryConsolidateUndo(raw: unknown): { readonly id: string } | null {
  if (!isRecord(raw)) return null
  const id = identifier(raw.id)
  return id === null ? null : { id }
}

export function parseMemorySettingsUpdate(raw: unknown): MemorySettingsPatch | null {
  if (!isRecord(raw)) return null
  const patch: { autoGenerate?: boolean; keepDays?: number | null } = {}
  if (raw.autoGenerate !== undefined) {
    if (typeof raw.autoGenerate !== 'boolean') return null
    patch.autoGenerate = raw.autoGenerate
  }
  if (raw.keepDays !== undefined) {
    if (raw.keepDays !== null) {
      if (
        typeof raw.keepDays !== 'number' ||
        !Number.isInteger(raw.keepDays) ||
        raw.keepDays < 1 ||
        raw.keepDays > 3650
      ) {
        return null
      }
    }
    patch.keepDays = raw.keepDays
  }
  return patch
}

export function parseMcpTokenAdd(raw: unknown): McpTokenAddInput | null {
  if (!isRecord(raw)) return null
  const name = labelText(raw.name)
  if (name === null || name.length > NAME_MAX) return null
  const input: { name: string; readOnly?: boolean } = { name }
  if (raw.readOnly !== undefined) {
    if (raw.readOnly !== true) return null
    input.readOnly = true
  }
  return input
}

export function parseMemoryPickPath(raw: unknown): MemoryPickPathKind | null {
  return raw === 'folder' || raw === 'file' ? raw : null
}

export function memoryScopeKey(scopeKind: MemoryScopeKind, scopeRef: string): string {
  return `${scopeKind}:${scopeRef}`
}
