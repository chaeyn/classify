import type { IpcRenderer } from 'electron'
import { MEMORY_RECORDS_CHANNELS, type MemoryRecordsApi } from '../shared/memoryRecords'

export function createMemoryRecordsApi(ipcRenderer: Pick<IpcRenderer, 'invoke'>): MemoryRecordsApi {
  return {
    list: (query) => ipcRenderer.invoke(MEMORY_RECORDS_CHANNELS.list, query),
    status: () => ipcRenderer.invoke(MEMORY_RECORDS_CHANNELS.status),
    read: (id) => ipcRenderer.invoke(MEMORY_RECORDS_CHANNELS.read, id),
    save: (input) => ipcRenderer.invoke(MEMORY_RECORDS_CHANNELS.save, input),
    correct: (input) => ipcRenderer.invoke(MEMORY_RECORDS_CHANNELS.correct, input),
    approve: (id) => ipcRenderer.invoke(MEMORY_RECORDS_CHANNELS.approve, id),
    reject: (id) => ipcRenderer.invoke(MEMORY_RECORDS_CHANNELS.reject, id),
    retire: (id, reason) => ipcRenderer.invoke(MEMORY_RECORDS_CHANNELS.retire, id, reason),
    restore: (id) => ipcRenderer.invoke(MEMORY_RECORDS_CHANNELS.restore, id),
  }
}
