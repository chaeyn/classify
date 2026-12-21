import { describe, expect, it, vi } from 'vitest'
import { LOCAL_LOCATION, RUNS_CHANNEL, sessionKey, type RunId } from '../../shared/runs'
import { askError, createTerminalNewHandler, type TerminalNewWindow } from './deviceTerminal'

const KEY = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'term-1' as RunId })

function fakeWindow(overrides: Partial<TerminalNewWindow> = {}): TerminalNewWindow & {
  readonly sent: [string, ...unknown[]][]
  readonly shown: () => boolean
  readonly focused: () => boolean
} {
  const sent: [string, ...unknown[]][] = []
  let shown = false
  let focused = false
  const window = {
    webContents: {
      isDestroyed: () => false,
      send: (channel: string, ...args: unknown[]) => sent.push([channel, ...args]),
    },
    isDestroyed: () => false,
    isMinimized: () => false,
    show: () => {
      shown = true
    },
    focus: () => {
      focused = true
    },
    sent,
    shown: () => shown,
    focused: () => focused,
    ...overrides,
  }
  return window as unknown as TerminalNewWindow & {
    readonly sent: [string, ...unknown[]][]
    readonly shown: () => boolean
    readonly focused: () => boolean
  }
}

const ok = {
  ok: true as const,
  shellMs: 5,
  terminal: {
    key: KEY,
    location: LOCAL_LOCATION,
    name: 'work',
    cwd: '/home/test/work',
    persistent: true,
  },
}

describe('the desktop terminal.new handler', () => {
  it('opens a local terminal tab with the folder and command, sends its key to the window, and focuses the app', async () => {
    const window = fakeWindow()
    const openTerminal = vi.fn(async () => ok)
    const handler = createTerminalNewHandler({ openTerminal, window: () => window })
    await expect(handler({ folder: '~/work', command: ['gh', 'auth', 'login'] })).resolves.toEqual(
      {},
    )
    expect(openTerminal).toHaveBeenCalledWith({ location: LOCAL_LOCATION, folder: '~/work' }, [
      'gh',
      'auth',
      'login',
    ])
    expect(window.sent).toEqual([[RUNS_CHANNEL.requestedTerminal, KEY]])
    expect(window.shown()).toBe(true)
    expect(window.focused()).toBe(true)
  })

  it('restores a minimized window before showing it', async () => {
    const order: string[] = []
    const window = fakeWindow({
      isMinimized: () => true,
      restore: () => void order.push('restore'),
      show: () => void order.push('show'),
      focus: () => void order.push('focus'),
    })
    const handler = createTerminalNewHandler({
      openTerminal: async () => ok,
      window: () => window,
    })
    await handler({ folder: '~', command: ['echo', 'ok'] })
    expect(order).toEqual(['restore', 'show', 'focus'])
  })

  it('fails when the window is closed, the app cannot open the tab, or the request is cancelled', async () => {
    const closed = createTerminalNewHandler({
      openTerminal: async () => ok,
      window: () => null,
    })
    await expect(closed({ folder: '~', command: ['echo', 'ok'] })).rejects.toMatchObject({
      code: 'unavailable',
      message: 'The Classify window is not open on this device.',
    })

    const failed = createTerminalNewHandler({
      openTerminal: async () => ({
        ok: false,
        reason: 'That folder does not exist on This Mac.',
      }),
      window: () => fakeWindow(),
    })
    await expect(failed({ folder: '~/missing', command: ['echo', 'ok'] })).rejects.toMatchObject({
      code: 'unavailable',
      message: 'That folder does not exist on This Mac.',
    })

    const openTerminal = vi.fn(async () => ok)
    const controller = new AbortController()
    controller.abort()
    const cancelled = createTerminalNewHandler({ openTerminal, window: () => fakeWindow() })
    await expect(
      cancelled({ folder: '~', command: ['echo', 'ok'] }, controller.signal),
    ).rejects.toEqual(askError('unavailable', 'the terminal request was cancelled'))
    expect(openTerminal).not.toHaveBeenCalled()
  })
})
