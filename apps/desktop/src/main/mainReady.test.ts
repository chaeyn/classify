import type { IpcMain, IpcRenderer } from 'electron'
import { describe, expect, it } from 'vitest'
import { MAIN_READY_CHANNEL } from '../shared/main-ready'
import { gateIpcRenderer } from '../preload/mainReady'
import { createMainReady } from './mainReady'

describe('main ready gate', () => {
  it('keeps a request made before services are registered pending until they are ready', async () => {
    let listener: (() => Promise<void>) | null = null
    const ipcMain = {
      handle: (channel: string, handler: () => Promise<void>) => {
        if (channel === MAIN_READY_CHANNEL) listener = handler
      },
    } as unknown as Pick<IpcMain, 'handle'>
    const mainReady = createMainReady(ipcMain)
    expect(listener).not.toBeNull()

    const calls: string[] = []
    const ipcRenderer = {
      invoke: (channel: string) => {
        calls.push(channel)
        if (channel === MAIN_READY_CHANNEL) return (listener as () => Promise<void>)()
        return Promise.resolve('snapshot')
      },
      send: () => undefined,
      on: () => undefined,
      removeListener: () => undefined,
    } as unknown as IpcRenderer
    const ipc = gateIpcRenderer(ipcRenderer)

    let resolved = false
    const request = ipc.invoke('assistant:snapshot').then((value: unknown) => {
      resolved = true
      return value
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(resolved).toBe(false)
    expect(calls).toEqual([MAIN_READY_CHANNEL])

    mainReady.ready()
    await expect(request).resolves.toBe('snapshot')
    expect(resolved).toBe(true)
    expect(calls).toEqual([MAIN_READY_CHANNEL, 'assistant:snapshot'])
  })
})
