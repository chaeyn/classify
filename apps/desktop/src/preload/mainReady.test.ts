import type { IpcRenderer } from 'electron'
import { describe, expect, it } from 'vitest'
import { MAIN_READY_CHANNEL } from '../shared/main-ready'
import { gateIpcRenderer } from './mainReady'

describe('gateIpcRenderer', () => {
  it('waits once on main:ready before the first request and then releases queued requests', async () => {
    let release: () => void = () => undefined
    const ready = new Promise<void>((resolve) => {
      release = resolve
    })
    const calls: Array<{ channel: string; args: unknown[] }> = []
    const ipcRenderer = {
      invoke: (channel: string, ...args: unknown[]) => {
        calls.push({ channel, args })
        return channel === MAIN_READY_CHANNEL ? ready : Promise.resolve(args[0] ?? null)
      },
      send: (channel: string, ...args: unknown[]) => {
        calls.push({ channel, args })
      },
      on: () => undefined,
      removeListener: () => undefined,
    } as unknown as IpcRenderer
    const ipc = gateIpcRenderer(ipcRenderer)

    const first = ipc.invoke('assistant:readSession', 'one')
    const second = ipc.invoke('assistant:openSession', 'two')
    ipc.send('runs:detach', 'three')
    await Promise.resolve()
    expect(calls).toEqual([{ channel: MAIN_READY_CHANNEL, args: [] }])

    release()
    await expect(first).resolves.toBe('one')
    await expect(second).resolves.toBe('two')
    await Promise.resolve()
    expect(calls).toEqual([
      { channel: MAIN_READY_CHANNEL, args: [] },
      { channel: 'assistant:readSession', args: ['one'] },
      { channel: 'assistant:openSession', args: ['two'] },
      { channel: 'runs:detach', args: ['three'] },
    ])
  })

  it('passes listener registration through without waiting', () => {
    const registered: string[] = []
    const ipcRenderer = {
      invoke: () => Promise.resolve(),
      send: () => undefined,
      on: (channel: string) => registered.push(channel),
      removeListener: () => undefined,
    } as unknown as IpcRenderer
    const ipc = gateIpcRenderer(ipcRenderer)
    const listener = () => undefined
    ipc.on('assistant:push', listener)
    expect(registered).toEqual(['assistant:push'])
    ipc.removeListener('assistant:push', listener)
  })
})
