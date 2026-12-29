import type { IpcRenderer } from 'electron'
import { MEMORY_MANAGEMENT_CHANNELS, type MemoryManagementApi } from '../shared/memoryManagement'

export function createMemoryManagementApi(
  ipcRenderer: Pick<IpcRenderer, 'invoke'>,
): MemoryManagementApi {
  return {
    status: () => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.status),
    reindex: () => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.reindex),
    tree: () => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.tree),
    search: (query) => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.search, query),
    documentGet: (input) => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.documentGet, input),
    documentSave: (input) => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.documentSave, input),
    sources: () => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.sources),
    sourceAdd: (input) => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.sourceAdd, input),
    sourceSet: (input) => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.sourceSet, input),
    sourceRemove: (id) => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.sourceRemove, id),
    sourceSync: (id) =>
      ipcRenderer.invoke(
        MEMORY_MANAGEMENT_CHANNELS.sourceSync,
        id === undefined ? undefined : { id },
      ),
    sourceProviders: (device) =>
      ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.sourceProviders, { device }),
    sourceTree: (sourceId) =>
      ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.sourceTree, { sourceId }),
    sourceRead: (sourceId, path) =>
      ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.sourceRead, { sourceId, path }),
    exports: () => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.exports),
    exportAdd: (input) => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.exportAdd, input),
    exportRun: (id) =>
      ipcRenderer.invoke(
        MEMORY_MANAGEMENT_CHANNELS.exportRun,
        id === undefined ? undefined : { id },
      ),
    exportRemove: (id) => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.exportRemove, id),
    history: (query) => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.history, query),
    consolidateRun: () => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.consolidateRun),
    consolidateStatus: () => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.consolidateStatus),
    consolidateLog: (input) => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.consolidateLog, input),
    consolidateUndo: (id) =>
      ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.consolidateUndo, { runId: id }),
    settingsGet: () => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.settingsGet),
    settingsUpdate: (patch) => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.settingsUpdate, patch),
    tokenList: () => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.tokenList),
    tokenAdd: (input) => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.tokenAdd, input),
    tokenRemove: (id) => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.tokenRemove, id),
    agentEndpoint: () => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.agentEndpoint),
    pickPath: (kind) => ipcRenderer.invoke(MEMORY_MANAGEMENT_CHANNELS.pickPath, kind),
  }
}
