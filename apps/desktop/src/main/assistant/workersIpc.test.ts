import type { IpcMain } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { WORKERS_CHANNELS } from '../../shared/jobs'
import type { ServerWorkers } from '../server/workers'
import { registerWorkersIpc } from './workersIpc'

type Handler = (event: unknown, ...args: unknown[]) => unknown

function setup() {
  const handlers = new Map<string, Handler>()
  const destroyed = new Set<() => void>()
  const sender = {
    id: 1,
    isDestroyed: () => false,
    once: (event: string, listener: () => void) => {
      if (event === 'destroyed') destroyed.add(listener)
    },
    removeListener: (event: string, listener: () => void) => {
      if (event === 'destroyed') destroyed.delete(listener)
    },
    send: () => undefined,
  }
  const unwatch = vi.fn()
  const start = vi.fn(async () => ({ ok: false as const, error: 'stub' }))
  const startModels = vi.fn(async () => ({
    models: { ok: false as const, error: 'stub' },
    defaults: { ok: false as const, error: 'stub' },
    settings: { ok: false as const, error: 'stub' },
  }))
  const workers = {
    watch: vi.fn(() => unwatch),
    start,
    startModels,
  } as unknown as ServerWorkers
  const ipc = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    on: (channel: string, handler: Handler) => handlers.set(channel, handler),
  } as unknown as Pick<IpcMain, 'handle' | 'on'>
  registerWorkersIpc(ipc, workers)
  const invoke = (channel: string, payload: unknown) => handlers.get(channel)?.({ sender }, payload)
  return { invoke, destroyed, unwatch, start, startModels }
}

describe('registerWorkersIpc watches', () => {
  it('removes the destroyed listener when a watch stops', () => {
    const h = setup()
    h.invoke(WORKERS_CHANNELS.watch, { agentId: 'chief', watchId: 'w1' })
    expect(h.destroyed.size).toBe(1)
    h.invoke(WORKERS_CHANNELS.watchStop, 'w1')
    expect(h.unwatch).toHaveBeenCalledTimes(1)
    expect(h.destroyed.size).toBe(0)
  })

  it('replaces the destroyed listener when the same watch id starts again', () => {
    const h = setup()
    h.invoke(WORKERS_CHANNELS.watch, { agentId: 'chief', watchId: 'w1' })
    h.invoke(WORKERS_CHANNELS.watch, { agentId: 'chief', watchId: 'w1' })
    expect(h.unwatch).toHaveBeenCalledTimes(1)
    expect(h.destroyed.size).toBe(1)
  })
})

describe('registerWorkersIpc starts', () => {
  it('accepts a model on a worker start and rejects an empty or non-string one', async () => {
    const h = setup()
    await h.invoke(WORKERS_CHANNELS.start, {
      agentId: 'chief',
      prompt: 'Inspect logs',
      engine: 'dsh',
      account: 'key-openai',
      model: 'deepseek-chat',
    })
    expect(h.start).toHaveBeenCalledWith({
      agentId: 'chief',
      prompt: 'Inspect logs',
      engine: 'dsh',
      account: 'key-openai',
      model: 'deepseek-chat',
    })
    await expect(
      h.invoke(WORKERS_CHANNELS.start, {
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'dsh',
        account: 'key-openai',
        model: '  ',
      }),
    ).resolves.toEqual({ ok: false, error: 'Invalid worker start' })
    await expect(
      h.invoke(WORKERS_CHANNELS.start, {
        agentId: 'chief',
        prompt: 'Inspect logs',
        engine: 'dsh',
        account: 'key-openai',
        model: 42,
      }),
    ).resolves.toEqual({ ok: false, error: 'Invalid worker start' })
    expect(h.start).toHaveBeenCalledTimes(1)
  })

  it('forwards a start models request to the server workers', async () => {
    const h = setup()
    await h.invoke(WORKERS_CHANNELS.startModels)
    expect(h.startModels).toHaveBeenCalledTimes(1)
  })
})
