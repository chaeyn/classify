import { EventEmitter } from 'node:events'
import type { IpcRenderer } from 'electron'
import { describe, expect, it } from 'vitest'
import { WORKERS_CHANNELS, type WorkersSnapshot, type WorkersWatchPush } from '../shared/jobs'
import { createWorkersApi } from './workersApi'

function fakeIpc() {
  const emitter = new EventEmitter()
  const invoked: Array<{ channel: string; args: unknown[] }> = []
  const sent: Array<{ channel: string; args: unknown[] }> = []
  const ipc = {
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      emitter.on(channel, listener)
      return ipc
    },
    removeListener: (channel: string, listener: (...args: unknown[]) => void) => {
      emitter.off(channel, listener)
      return ipc
    },
    invoke: async (channel: string, ...args: unknown[]) => {
      invoked.push({ channel, args })
      return { ok: true }
    },
    send: (channel: string, ...args: unknown[]) => {
      sent.push({ channel, args })
    },
  }
  return {
    ipc: ipc as unknown as Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener' | 'send'>,
    emitter,
    invoked,
    sent,
    push: (watchId: string, snapshot: WorkersSnapshot) =>
      emitter.emit(WORKERS_CHANNELS.watchPush, {}, {
        watchId,
        snapshot,
      } satisfies WorkersWatchPush),
  }
}

function snapshot(agentId: string): WorkersSnapshot {
  return { agentId, sessionKey: null, workers: [], gaps: [], fetchedAt: 0 }
}

describe('createWorkersApi watch-push listeners', () => {
  it('uses one watch-push listener for many watches and routes pushes by watch id', () => {
    const h = fakeIpc()
    const api = createWorkersApi(h.ipc)
    const seen: string[] = []
    const stops = ['chief', 'research', 'writing'].map((agentId) =>
      api.watch({ agentId }, (next) => seen.push(`${agentId}:${next.agentId}`)),
    )
    expect(h.emitter.listenerCount(WORKERS_CHANNELS.watchPush)).toBe(1)
    const watchIds = h.invoked
      .filter(({ channel }) => channel === WORKERS_CHANNELS.watch)
      .map(({ args }) => (args[0] as { watchId: string }).watchId)
    expect(watchIds).toHaveLength(3)
    h.push(watchIds[1] ?? '', snapshot('research'))
    expect(seen).toEqual(['research:research'])
    for (const stop of stops) stop()
    expect(h.sent.filter(({ channel }) => channel === WORKERS_CHANNELS.watchStop)).toHaveLength(3)
  })

  it('keeps one watch-push listener across repeated subscribe and unsubscribe cycles', () => {
    const h = fakeIpc()
    const api = createWorkersApi(h.ipc)
    for (let index = 0; index < 20; index += 1) {
      const stop = api.watch({ agentId: `bot-${String(index)}` }, () => undefined)
      stop()
    }
    expect(h.emitter.listenerCount(WORKERS_CHANNELS.watchPush)).toBe(1)
    expect(h.invoked.filter(({ channel }) => channel === WORKERS_CHANNELS.watch)).toHaveLength(20)
  })
})
