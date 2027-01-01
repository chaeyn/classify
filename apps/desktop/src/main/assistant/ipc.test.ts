import { afterEach, describe, expect, it, vi } from 'vitest'
import { ASSISTANT_CHANNELS } from '../../shared/assistant'
import { NOTIFICATION_DEFAULTS } from '../../shared/notifications'
import type { ServerRoster } from '../server/client'
import type { CachedRosterView } from '../server/roster-cache'
import { testBot } from '../server/fake-server'

const harness = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const cleanup: (() => void)[] = []
  return {
    handlers,
    cleanup,
    app: {
      on: (event: string, listener: () => void) => {
        if (event === 'will-quit') cleanup.push(listener)
      },
      once: (event: string, listener: () => void) => {
        if (event === 'before-quit') cleanup.push(listener)
      },
    },
    ipcMain: {
      handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, handler)
      },
      on: () => undefined,
    },
    Notification: { isSupported: () => false },
    powerMonitor: { on: () => undefined, off: () => undefined, getSystemIdleTime: () => 0 },
    BrowserWindow: { getAllWindows: () => [] },
  }
})

vi.mock('electron', () => ({
  app: harness.app,
  ipcMain: harness.ipcMain,
  Notification: harness.Notification,
  powerMonitor: harness.powerMonitor,
  BrowserWindow: harness.BrowserWindow,
}))

import { startAssistant } from './ipc'

const KEY = 'agent:scout:main'

function start() {
  const bot = testBot('scout', 'Scout')
  const roster: ServerRoster = {
    bots: [bot.bot],
    conversations: [{ ...bot.conversation, lastSeq: 5, readSeq: 0, unread: 2 }],
  }
  const calls: { method: string; params: unknown }[] = []
  const server = {
    roster: () => roster,
    view: () => ({ status: { kind: 'connected' } }),
    target: () => null,
    hello: () => null,
    call: vi.fn(async (method: string, params: unknown) => {
      calls.push({ method, params })
      return method === 'routine.list' ? { routines: [] } : {}
    }),
    onRoster: () => () => undefined,
    onEvent: () => () => undefined,
    onView: () => () => undefined,
  }
  const window = {
    isDestroyed: () => false,
    isFocused: () => true,
    webContents: { send: () => undefined, isDestroyed: () => false },
  }
  startAssistant(() => window as never, {
    notificationSettings: {
      current: () => ({ ...NOTIFICATION_DEFAULTS, enabled: false }),
    } as never,
    dockBadge: { set: () => undefined },
    server: server as never,
    warn: () => undefined,
  })
  return { calls }
}

afterEach(() => {
  for (const listener of harness.cleanup.splice(0).reverse()) listener()
  harness.handlers.clear()
})

describe('assistant IPC noteOpen', () => {
  it('opens a cached session and marks it read without reading history', async () => {
    const { calls } = start()
    const noteOpen = harness.handlers.get(ASSISTANT_CHANNELS.noteOpen)
    const reading = harness.handlers.get(ASSISTANT_CHANNELS.reading)
    expect(noteOpen).toBeDefined()
    expect(reading).toBeDefined()

    noteOpen?.({}, KEY, 5)
    reading?.({}, KEY, true)
    await vi.waitFor(() =>
      expect(calls).toContainEqual({
        method: 'conversation.markRead',
        params: { conversation: 'scout-main', seq: 5 },
      }),
    )
    expect(calls.some((call) => call.method === 'conversation.read')).toBe(false)
  })

  it('releases the open session when noteOpen is called with null', async () => {
    const { calls } = start()
    const noteOpen = harness.handlers.get(ASSISTANT_CHANNELS.noteOpen)
    const reading = harness.handlers.get(ASSISTANT_CHANNELS.reading)

    noteOpen?.({}, KEY, 5)
    reading?.({}, KEY, true)
    await vi.waitFor(() =>
      expect(calls.some((call) => call.method === 'conversation.markRead')).toBe(true),
    )
    noteOpen?.({}, null)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const before = calls.filter((call) => call.method === 'conversation.markRead').length

    reading?.({}, KEY, true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls.filter((call) => call.method === 'conversation.markRead')).toHaveLength(before)
    expect(calls.some((call) => call.method === 'conversation.read')).toBe(false)
  })
})

describe('assistant IPC cached roster', () => {
  it('returns a read-only cached index while the roster is still loading', async () => {
    const cached: CachedRosterView = {
      dataId: 'data-1',
      roster: {
        bots: [
          { id: 'lead', name: 'Leader' },
          { id: 'ada', name: 'Ada' },
        ],
        teams: [{ id: 'desk', name: 'Desk', coordinatorId: 'lead', memberIds: ['lead', 'ada'] }],
      },
    }
    const server = {
      roster: () => ({ bots: [], conversations: [] }),
      cachedRoster: () => cached,
      onCachedRoster: () => () => undefined,
      view: () => ({ status: { kind: 'connecting' } }),
      target: () => null,
      hello: () => null,
      call: vi.fn(async (method: string) => (method === 'routine.list' ? { routines: [] } : {})),
      onRoster: () => () => undefined,
      onEvent: () => () => undefined,
      onView: () => () => undefined,
    }
    const window = {
      isDestroyed: () => false,
      isFocused: () => true,
      webContents: { send: () => undefined, isDestroyed: () => false },
    }
    startAssistant(() => window as never, {
      notificationSettings: {
        current: () => ({ ...NOTIFICATION_DEFAULTS, enabled: false }),
      } as never,
      dockBadge: { set: () => undefined },
      server: server as never,
      warn: () => undefined,
    })
    const snapshot = harness.handlers.get(ASSISTANT_CHANNELS.snapshot)
    const result = (await snapshot?.({})) as {
      index: {
        rosterCached?: boolean
        serverDataId?: string
        server?: { kind: string }
        agents: { id: string }[]
        serverTeams?: { id: string }[]
      }
    }
    expect(result.index.rosterCached).toBe(true)
    expect(result.index.server?.kind).toBe('connecting')
    expect(result.index.serverDataId).toBe('data-1')
    expect(result.index.agents.map((agent) => agent.id)).toEqual(['lead', 'ada'])
    expect(result.index.serverTeams?.map((team) => team.id)).toEqual(['desk'])
  })
})
