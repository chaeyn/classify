import { randomUUID } from 'node:crypto'
import type {
  MemoryDocument,
  MemoryDocumentGetInput,
  MemoryDocumentSaveInput,
  MemoryDocumentSaveResult,
  MemoryExportAddInput,
  MemoryExportListResult,
  MemoryExportTarget,
  MemoryHistoryQuery,
  MemoryHistoryResult,
  MemoryManagementServerApi,
  MemoryManagementStatus,
  MemoryReindexResult,
  MemorySearchQuery,
  MemorySearchResult,
  MemorySettings,
  MemorySettingsPatch,
  MemorySource,
  MemorySourceAddInput,
  MemorySourceListResult,
  MemorySourceProvidersResult,
  MemorySourceReadResult,
  MemorySourceSetInput,
  MemorySourceTreeResult,
  MemoryTreeResult,
  McpTokenAddInput,
  McpTokenAddResult,
  McpTokenListResult,
  MemoryAgentEndpoint,
  MemoryConsolidateLogInput,
  MemoryConsolidateLogResult,
  MemoryConsolidateRunResult,
  MemoryConsolidateStatus,
  MemoryConsolidateUndoResult,
  MemoryRecordsResult,
} from '../../shared/memoryManagement'
import {
  MEMORY_RECORDS_OFFLINE,
  memoryRecordsFailure,
  type MemoryRecordsSource,
} from './memoryRecords'

type RawSource = {
  readonly isConnected: () => boolean
  readonly call: (method: string, params: unknown) => Promise<unknown>
}

export function createMemoryManagementService(
  source: MemoryRecordsSource,
  newKey: () => string = randomUUID,
): MemoryManagementServerApi {
  const raw = source as unknown as RawSource
  const run = async <T>(method: string, params: unknown): Promise<MemoryRecordsResult<T>> => {
    if (!raw.isConnected()) return MEMORY_RECORDS_OFFLINE
    try {
      return { ok: true, value: (await raw.call(method, params)) as T }
    } catch (error) {
      return memoryRecordsFailure(error)
    }
  }

  return {
    status: () => run<MemoryManagementStatus>('memory.status', {}),
    reindex: () => run<MemoryReindexResult>('memory.reindex', {}),
    tree: () => run<MemoryTreeResult>('memory.tree', {}),
    search: (query: MemorySearchQuery) => run<MemorySearchResult>('memory.search', query),
    documentGet: (input: MemoryDocumentGetInput) =>
      run<MemoryDocument>('memory.document.get', input),
    documentSave: (input: MemoryDocumentSaveInput) =>
      run<MemoryDocumentSaveResult>('memory.document.save', input),
    sources: () => run<MemorySourceListResult>('memory.source.list', {}),
    sourceAdd: (input: MemorySourceAddInput) =>
      run<{ readonly source: MemorySource }>('memory.source.add', input),
    sourceSet: (input: MemorySourceSetInput) =>
      run<{ readonly source: MemorySource }>('memory.source.set', input),
    sourceRemove: (id: string) => run<{ readonly id: string }>('memory.source.remove', { id }),
    sourceSync: (id?: string) =>
      run<{ readonly sources?: readonly MemorySource[] }>(
        'memory.source.sync',
        id === undefined ? {} : { id },
      ),
    sourceProviders: (device: string) =>
      run<MemorySourceProvidersResult>('memory.source.providers', { device }),
    sourceTree: (sourceId: string) =>
      run<MemorySourceTreeResult>('memory.source.tree', { sourceId }),
    sourceRead: (sourceId: string, path: string) =>
      run<MemorySourceReadResult>('memory.source.read', { sourceId, path }),
    exports: () => run<MemoryExportListResult>('memory.export.list', {}),
    exportAdd: (input: MemoryExportAddInput) =>
      run<{ readonly target: MemoryExportTarget }>('memory.export.add', input),
    exportRun: (id?: string) =>
      run<{ readonly targets?: readonly MemoryExportTarget[] }>(
        'memory.export.run',
        id === undefined ? {} : { id },
      ),
    exportRemove: (id: string) => run<{ readonly id: string }>('memory.export.remove', { id }),
    history: (query: MemoryHistoryQuery) => run<MemoryHistoryResult>('memory.history', query),
    consolidateRun: () => run<MemoryConsolidateRunResult>('memory.consolidate.run', {}),
    consolidateStatus: () => run<MemoryConsolidateStatus>('memory.consolidate.status', {}),
    consolidateLog: (input: MemoryConsolidateLogInput) =>
      run<MemoryConsolidateLogResult>('memory.consolidate.log', input),
    consolidateUndo: (id: string) =>
      run<MemoryConsolidateUndoResult>('memory.consolidate.undo', { id }),
    settingsGet: () => run<MemorySettings>('memory.settings.get', {}),
    settingsUpdate: (patch: MemorySettingsPatch) =>
      run<MemorySettings>('memory.settings.update', patch),
    tokenList: () => run<McpTokenListResult>('mcp.token.list', {}),
    tokenAdd: (input: McpTokenAddInput) =>
      run<McpTokenAddResult>('mcp.token.add', {
        name: input.name,
        key: newKey(),
        ...(input.readOnly === true ? { readOnly: true } : {}),
      }),
    tokenRemove: (id: string) =>
      run<Record<string, never>>('mcp.token.remove', { id, key: newKey() }),
    agentEndpoint: () => run<MemoryAgentEndpoint>('memory.agent.endpoint', {}),
  }
}
