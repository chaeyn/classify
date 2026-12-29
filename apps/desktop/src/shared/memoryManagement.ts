import {
  MEMORY_EXTERNAL_KINDS,
  MEMORY_HISTORY_KINDS,
  MEMORY_KEEP_DAYS_MAX,
  MEMORY_KINDS,
  MEMORY_SCOPE_KINDS,
  MEMORY_SEARCH_STATUSES,
  type MemoryAgentEndpoint,
  type MemoryExternalKind,
  type MemoryHistoryKind,
  type MemoryScopeKind,
  type MemorySearchStatus,
  type MemoryKind,
  type MemorySettings,
  type Params,
  type Result,
} from '@chaeyn/classify-protocol'
import type { MemoryRecordsResult } from './memoryRecords'

export type { MemoryRecordsResult } from './memoryRecords'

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

export type MemoryManagementStatus = Result<'memory.status'>

type MemoryReindexResult = Result<'memory.reindex'>

export type MemoryTreeResult = Result<'memory.tree'>

export type MemorySearchQuery = Params<'memory.search'>

export type MemorySearchResult = Result<'memory.search'>

export type MemoryDocumentGetInput = Params<'memory.document.get'>

export type MemoryDocument = Result<'memory.document.get'>

export type MemoryDocumentSaveInput = Params<'memory.document.save'>

export type MemoryDocumentSaveResult = Result<'memory.document.save'>

type MemorySourceListResult = Result<'memory.source.list'>

export type MemorySourceAddInput = Params<'memory.source.add'>

export type MemorySourceSetInput = Params<'memory.source.set'>

export type MemorySourceProvidersResult = Result<'memory.source.providers'>

export type MemorySourceTreeResult = Result<'memory.source.tree'>

export type MemorySourceReadResult = Result<'memory.source.read'>

type MemoryExportListResult = Result<'memory.export.list'>

export type MemoryExportAddInput = Params<'memory.export.add'>

export type MemoryHistoryQuery = Params<'memory.history'>

export type MemoryHistoryResult = Result<'memory.history'>

export type MemoryConsolidateStatus = Result<'memory.consolidate.status'>

export type MemoryConsolidateLogInput = Pick<Params<'memory.consolidate.log'>, 'date' | 'runId'>

type MemoryConsolidateLogResult = Result<'memory.consolidate.log'>

type MemoryConsolidateRunResult = Result<'memory.consolidate.run'>

type MemoryConsolidateUndoResult = Result<'memory.consolidate.undo'>

export type MemorySettingsPatch = Params<'memory.settings.update'>

type McpTokenListResult = Result<'mcp.token.list'>

export type McpTokenRecord = Result<'mcp.token.list'>['tokens'][number]

export type McpTokenAddInput = Omit<Params<'mcp.token.add'>, 'key'>

type McpTokenAddResult = Result<'mcp.token.add'>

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
  sourceAdd(input: MemorySourceAddInput): Promise<MemoryRecordsResult<Result<'memory.source.add'>>>
  sourceSet(input: MemorySourceSetInput): Promise<MemoryRecordsResult<Result<'memory.source.set'>>>
  sourceRemove(id: string): Promise<MemoryRecordsResult<Result<'memory.source.remove'>>>
  sourceSync(id?: string): Promise<MemoryRecordsResult<Result<'memory.source.sync'>>>
  sourceProviders(device: string): Promise<MemoryRecordsResult<MemorySourceProvidersResult>>
  sourceTree(sourceId: string): Promise<MemoryRecordsResult<MemorySourceTreeResult>>
  sourceRead(sourceId: string, path: string): Promise<MemoryRecordsResult<MemorySourceReadResult>>
  exports(): Promise<MemoryRecordsResult<MemoryExportListResult>>
  exportAdd(input: MemoryExportAddInput): Promise<MemoryRecordsResult<Result<'memory.export.add'>>>
  exportRun(id?: string): Promise<MemoryRecordsResult<Result<'memory.export.run'>>>
  exportRemove(id: string): Promise<MemoryRecordsResult<Result<'memory.export.remove'>>>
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
  tokenRemove(id: string): Promise<MemoryRecordsResult<Result<'mcp.token.remove'>>>
  agentEndpoint(): Promise<MemoryRecordsResult<MemoryAgentEndpoint>>
  pickPath(kind: MemoryPickPathKind): Promise<MemoryPickPathResult>
}

export type MemoryManagementServerApi = Omit<MemoryManagementApi, 'pickPath'>

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const CURSOR_MAX = 400
const PATH_MAX = 4096
const SOURCE_PATH_MAX = 1024
const LABEL_MAX = 200
const MARKDOWN_MAX = 200_000
const VERSION_MAX = 400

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

function isMemoryExternalKind(value: unknown): value is MemoryExternalKind {
  return typeof value === 'string' && (MEMORY_EXTERNAL_KINDS as readonly string[]).includes(value)
}

function isSearchStatus(value: unknown): value is MemorySearchStatus {
  return typeof value === 'string' && (MEMORY_SEARCH_STATUSES as readonly string[]).includes(value)
}

function isHistoryKind(value: unknown): value is MemoryHistoryKind {
  return typeof value === 'string' && (MEMORY_HISTORY_KINDS as readonly string[]).includes(value)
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
  if (!isMemoryExternalKind(raw.kind)) return null
  const device = identifier(raw.device)
  if (device === null) return null
  const path = pathText(raw.path)
  if (path === null) return null
  const input: { kind: MemoryExternalKind; device: string; path: string; label?: string } = {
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
  const path =
    typeof raw.path === 'string' && raw.path.length > 0 && raw.path.length <= SOURCE_PATH_MAX
      ? raw.path
      : null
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
  const input: { date?: string; runId?: string } = {}
  if (raw.date !== undefined) {
    if (!isDate(raw.date)) return null
    input.date = raw.date
  }
  if (raw.runId !== undefined) {
    const runId = identifier(raw.runId)
    if (runId === null) return null
    input.runId = runId
  }
  return input
}

export function parseMemoryConsolidateUndo(raw: unknown): { readonly runId: string } | null {
  if (!isRecord(raw)) return null
  const runId = identifier(raw.runId)
  return runId === null ? null : { runId }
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
        raw.keepDays > MEMORY_KEEP_DAYS_MAX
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
  if (name === null) return null
  const input: { name: string; readOnly?: true } = { name }
  if (raw.readOnly !== undefined) {
    if (raw.readOnly !== true) return null
    input.readOnly = true
  }
  return input
}

export function parseMemoryPickPath(raw: unknown): MemoryPickPathKind | null {
  return raw === 'folder' || raw === 'file' ? raw : null
}
