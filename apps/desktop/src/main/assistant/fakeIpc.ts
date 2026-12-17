import type { IpcMain, IpcRenderer } from 'electron'

type Handler = (event: unknown, ...args: unknown[]) => unknown

export function ipcPair() {
  const handlers = new Map<string, Handler>()
  const rendererListeners = new Map<string, Set<Handler>>()
  const sender = {
    id: 1,
    isDestroyed: () => false,
    once: () => undefined,
    removeListener: () => undefined,
    send: (channel: string, ...args: unknown[]) => {
      for (const listener of rendererListeners.get(channel) ?? []) {
        listener({}, ...structuredClone(args))
      }
    },
  }
  const ipcMain = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    on: (channel: string, handler: Handler) => handlers.set(channel, handler),
  }
  const ipcRenderer = {
    invoke: async (channel: string, ...args: unknown[]) =>
      structuredClone(await handlers.get(channel)?.({ sender }, ...structuredClone(args))),
    send: (channel: string, ...args: unknown[]) => handlers.get(channel)?.({ sender }, ...args),
    on: (channel: string, listener: Handler) => {
      const set = rendererListeners.get(channel) ?? new Set()
      set.add(listener)
      rendererListeners.set(channel, set)
    },
    removeListener: (channel: string, listener: Handler) => {
      rendererListeners.get(channel)?.delete(listener)
    },
  }
  return {
    ipcMain: ipcMain as unknown as Pick<IpcMain, 'handle' | 'on'>,
    ipcRenderer: ipcRenderer as unknown as Pick<
      IpcRenderer,
      'invoke' | 'on' | 'removeListener' | 'send'
    >,
  }
}
