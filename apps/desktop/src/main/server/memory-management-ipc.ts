import type { BrowserWindow, IpcMain } from 'electron'
import {
  MEMORY_MANAGEMENT_CHANNELS,
  parseMcpTokenAdd,
  parseMemoryConsolidateLog,
  parseMemoryConsolidateUndo,
  parseMemoryDocumentGet,
  parseMemoryDocumentSave,
  parseMemoryExportAdd,
  parseMemoryExportRun,
  parseMemoryHistoryQuery,
  parseMemoryPickPath,
  parseMemorySearchQuery,
  parseMemorySettingsUpdate,
  parseMemorySourceAdd,
  parseMemorySourceProviders,
  parseMemorySourceRead,
  parseMemorySourceSet,
  parseMemorySourceSync,
  parseMemorySourceTree,
  type MemoryManagementServerApi,
  type MemoryPickPathResult,
  type MemoryRecordsResult,
} from '../../shared/memoryManagement'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

export type MemoryManagementDialogs = {
  showOpenDialog(options: {
    properties?: string[]
    filters?: { name: string; extensions: string[] }[]
  }): Promise<{ canceled: boolean; filePaths: string[] }>
}

function invalid(what: string): MemoryRecordsResult<never> {
  return { ok: false, code: 'invalid_params', error: `Invalid ${what}.` }
}

function fromWindow(sender: unknown): boolean {
  try {
    return (sender as { getType?: () => string }).getType?.() === 'window'
  } catch {
    return false
  }
}

function recordId(value: unknown): string | null {
  return typeof value === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value) &&
    value.length <= 128
    ? value
    : null
}

export function registerMemoryManagementIpc({
  ipc,
  service,
  dialog,
  getWindow,
}: {
  ipc: IpcMainLike
  service: MemoryManagementServerApi
  dialog?: MemoryManagementDialogs
  getWindow?: () => BrowserWindow | null
}): () => void {
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.status, (event) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    return service.status()
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.reindex, (event) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    return service.reindex()
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.tree, (event) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    return service.tree()
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.search, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const query = parseMemorySearchQuery(raw)
    return query === null ? invalid('memory search query') : service.search(query)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.documentGet, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMemoryDocumentGet(raw)
    return input === null ? invalid('memory document request') : service.documentGet(input)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.documentSave, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMemoryDocumentSave(raw)
    return input === null ? invalid('memory document save request') : service.documentSave(input)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.sources, (event) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    return service.sources()
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.sourceAdd, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMemorySourceAdd(raw)
    return input === null ? invalid('memory source request') : service.sourceAdd(input)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.sourceSet, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMemorySourceSet(raw)
    return input === null ? invalid('memory source toggle request') : service.sourceSet(input)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.sourceRemove, (event, id: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const sourceId = recordId(id)
    return sourceId === null ? invalid('memory source id') : service.sourceRemove(sourceId)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.sourceSync, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMemorySourceSync(raw)
    return input === null ? invalid('memory source sync request') : service.sourceSync(input.id)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.sourceProviders, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMemorySourceProviders(raw)
    return input === null
      ? invalid('memory source providers request')
      : service.sourceProviders(input.device)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.sourceTree, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMemorySourceTree(raw)
    return input === null
      ? invalid('memory source tree request')
      : service.sourceTree(input.sourceId)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.sourceRead, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMemorySourceRead(raw)
    return input === null
      ? invalid('memory source read request')
      : service.sourceRead(input.sourceId, input.path)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.exports, (event) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    return service.exports()
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.exportAdd, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMemoryExportAdd(raw)
    return input === null ? invalid('memory export request') : service.exportAdd(input)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.exportRun, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMemoryExportRun(raw)
    return input === null ? invalid('memory export run request') : service.exportRun(input.id)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.exportRemove, (event, id: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const targetId = recordId(id)
    return targetId === null ? invalid('memory export id') : service.exportRemove(targetId)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.history, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const query = parseMemoryHistoryQuery(raw)
    return query === null ? invalid('memory history query') : service.history(query)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.consolidateRun, (event) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    return service.consolidateRun()
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.consolidateStatus, (event) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    return service.consolidateStatus()
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.consolidateLog, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMemoryConsolidateLog(raw)
    return input === null ? invalid('memory cleanup log request') : service.consolidateLog(input)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.consolidateUndo, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMemoryConsolidateUndo(raw)
    return input === null
      ? invalid('memory cleanup undo request')
      : service.consolidateUndo(input.id)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.settingsGet, (event) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    return service.settingsGet()
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.settingsUpdate, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const patch = parseMemorySettingsUpdate(raw)
    return patch === null ? invalid('memory settings request') : service.settingsUpdate(patch)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.tokenList, (event) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    return service.tokenList()
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.tokenAdd, (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const input = parseMcpTokenAdd(raw)
    return input === null ? invalid('access token request') : service.tokenAdd(input)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.tokenRemove, (event, id: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const tokenId = recordId(id)
    return tokenId === null ? invalid('access token id') : service.tokenRemove(tokenId)
  })
  ipc.handle(MEMORY_MANAGEMENT_CHANNELS.agentEndpoint, (event) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    return service.agentEndpoint()
  })
  ipc.handle(
    MEMORY_MANAGEMENT_CHANNELS.pickPath,
    async (event, raw: unknown): Promise<MemoryPickPathResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      const kind = parseMemoryPickPath(raw)
      if (kind === null) return { ok: false, error: 'Invalid path kind.' }
      if (!dialog) return { ok: false, error: 'The file picker is not available.' }
      const options =
        kind === 'file'
          ? {
              properties: ['openFile'],
              filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
            }
          : { properties: ['openDirectory'] }
      const picked = await dialog.showOpenDialog(options)
      if (picked.canceled) return { ok: true, path: null }
      const path = picked.filePaths[0]
      return { ok: true, path: path === undefined || path.length === 0 ? null : path }
    },
  )
  return () => {
    for (const channel of Object.values(MEMORY_MANAGEMENT_CHANNELS)) ipc.removeHandler(channel)
  }
}
