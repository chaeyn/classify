import { randomUUID } from 'node:crypto'
import type {
  MemoryConsolidateLogInput,
  MemoryExportAddInput,
  MemoryHistoryQuery,
  MemoryManagementServerApi,
  MemorySearchQuery,
  MemorySettingsPatch,
  MemorySourceAddInput,
  MemorySourceSetInput,
  MemoryRecordsResult,
} from '../../shared/memoryManagement'
import {
  MEMORY_RECORDS_OFFLINE,
  memoryRecordsFailure,
  type MemoryRecordsSource,
} from './memoryRecords'

export function createMemoryManagementService(
  source: MemoryRecordsSource,
  newKey: () => string = randomUUID,
): MemoryManagementServerApi {
  const run = async <T>(work: () => Promise<T>): Promise<MemoryRecordsResult<T>> => {
    if (!source.isConnected()) return MEMORY_RECORDS_OFFLINE
    try {
      return { ok: true, value: await work() }
    } catch (error) {
      return memoryRecordsFailure(error)
    }
  }

  return {
    status: () => run(() => source.call('memory.status', {})),
    reindex: () => run(() => source.call('memory.reindex', {})),
    tree: () => run(() => source.call('memory.tree', {})),
    search: (query: MemorySearchQuery) => run(() => source.call('memory.search', query)),
    documentGet: (input) => run(() => source.call('memory.document.get', input)),
    documentSave: (input) => run(() => source.call('memory.document.save', input)),
    sources: () => run(() => source.call('memory.source.list', {})),
    sourceAdd: (input: MemorySourceAddInput) => run(() => source.call('memory.source.add', input)),
    sourceSet: (input: MemorySourceSetInput) => run(() => source.call('memory.source.set', input)),
    sourceRemove: (id: string) => run(() => source.call('memory.source.remove', { id })),
    sourceSync: (id?: string) =>
      run(() => source.call('memory.source.sync', id === undefined ? {} : { id })),
    sourceProviders: (device: string) =>
      run(() => source.call('memory.source.providers', { device })),
    sourceTree: (sourceId: string) => run(() => source.call('memory.source.tree', { sourceId })),
    sourceRead: (sourceId: string, path: string) =>
      run(() => source.call('memory.source.read', { sourceId, path })),
    exports: () => run(() => source.call('memory.export.list', {})),
    exportAdd: (input: MemoryExportAddInput) => run(() => source.call('memory.export.add', input)),
    exportRun: (id?: string) =>
      run(() => source.call('memory.export.run', id === undefined ? {} : { id })),
    exportRemove: (id: string) => run(() => source.call('memory.export.remove', { id })),
    history: (query: MemoryHistoryQuery) => run(() => source.call('memory.history', query)),
    consolidateRun: () => run(() => source.call('memory.consolidate.run', {})),
    consolidateStatus: () => run(() => source.call('memory.consolidate.status', {})),
    consolidateLog: (input: MemoryConsolidateLogInput) =>
      run(() => source.call('memory.consolidate.log', input)),
    consolidateUndo: (id: string) =>
      run(() => source.call('memory.consolidate.undo', { runId: id })),
    settingsGet: () => run(() => source.call('memory.settings.get', {})),
    settingsUpdate: (patch: MemorySettingsPatch) =>
      run(() => source.call('memory.settings.update', patch)),
    tokenList: () => run(() => source.call('mcp.token.list', {})),
    tokenAdd: (input) => {
      const readOnly = input.readOnly === true
      return run(() =>
        source.call('mcp.token.add', {
          name: input.name,
          key: newKey(),
          ...(readOnly ? { readOnly: true } : {}),
        }),
      )
    },
    tokenRemove: (id: string) => run(() => source.call('mcp.token.remove', { id, key: newKey() })),
    agentEndpoint: () => run(() => source.call('memory.agent.endpoint', {})),
  }
}
