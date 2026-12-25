import type { IpcMain } from 'electron'
import { TODOS_CHANNELS, TODOS_MAX_TEXT, type TodoSource } from '../shared/todos'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

const SOURCES: ReadonlySet<string> = new Set<TodoSource>(['home', 'chat', 'brief'])

type TodosIpcDeps = {
  ipc: IpcMainLike
  getWindow: () => {
    isDestroyed(): boolean
    webContents: unknown
  } | null
  list: (date: string | undefined) => Promise<unknown>
  add: (input: { text: string; source?: TodoSource }) => Promise<unknown>
  set: (input: { id: string; done?: boolean; text?: string }) => Promise<unknown>
}

function fromAppWindow(getWindow: TodosIpcDeps['getWindow'], sender: unknown): boolean {
  const window = getWindow()
  if (window && !window.isDestroyed() && sender === window.webContents) return true
  try {
    return (sender as { getType?: () => string }).getType?.() === 'window'
  } catch {
    return false
  }
}

function unavailable(): Error {
  return new Error('Todos are not available')
}

export function registerTodosIpc(deps: TodosIpcDeps): () => void {
  deps.ipc.handle(TODOS_CHANNELS.list, (event, date: unknown) => {
    if (!fromAppWindow(deps.getWindow, event.sender)) throw unavailable()
    if (date !== undefined && (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))) {
      throw new Error('Invalid todo date')
    }
    return deps.list(date)
  })
  deps.ipc.handle(TODOS_CHANNELS.add, (event, text: unknown, source: unknown) => {
    if (!fromAppWindow(deps.getWindow, event.sender)) throw unavailable()
    if (typeof text !== 'string' || text.length < 1 || text.length > TODOS_MAX_TEXT) {
      throw new Error('Invalid todo text')
    }
    if (source !== undefined && !SOURCES.has(source as string)) {
      throw new Error('Invalid todo source')
    }
    return deps.add(source === undefined ? { text } : { text, source: source as TodoSource })
  })
  deps.ipc.handle(TODOS_CHANNELS.set, (event, id: unknown, patch: unknown) => {
    if (!fromAppWindow(deps.getWindow, event.sender)) throw unavailable()
    if (typeof id !== 'string' || id.length === 0) throw new Error('Invalid todo id')
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
      throw new Error('Invalid todo update')
    }
    const record = patch as Record<string, unknown>
    if (record['done'] !== undefined && typeof record['done'] !== 'boolean') {
      throw new Error('Invalid todo update')
    }
    if (
      record['text'] !== undefined &&
      (typeof record['text'] !== 'string' ||
        record['text'].length < 1 ||
        record['text'].length > TODOS_MAX_TEXT)
    ) {
      throw new Error('Invalid todo update')
    }
    return deps.set({
      id,
      ...(record['done'] !== undefined ? { done: record['done'] as boolean } : {}),
      ...(record['text'] !== undefined ? { text: record['text'] as string } : {}),
    })
  })
  return () => {
    deps.ipc.removeHandler(TODOS_CHANNELS.list)
    deps.ipc.removeHandler(TODOS_CHANNELS.add)
    deps.ipc.removeHandler(TODOS_CHANNELS.set)
  }
}
