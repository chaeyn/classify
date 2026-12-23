/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_LOCATION, sessionKey, type RunId } from '../../shared/runs'
import { openNewTerminal } from './newTerminal'
import { terminalOpenFor } from './terminal/terminalOpenTiming'

const preload = vi.hoisted(() => vi.fn(() => Promise.resolve()))

vi.mock('./terminal/ghosttyModule', () => ({
  preloadGhosttyModule: () => preload(),
}))

vi.mock('../workspace/workspaceStore', () => ({
  openSessionInPane: vi.fn(),
}))

vi.mock('./useRuns', () => ({
  sessionOpened: vi.fn(),
}))

const KEY = sessionKey({ kind: 'term', location: LOCAL_LOCATION, id: 'fresh' as RunId })

beforeEach(() => {
  preload.mockClear()
  window.localStorage.clear()
})

describe('openNewTerminal', () => {
  it('starts the WASM preload before the open IPC returns', async () => {
    let release: (value: unknown) => void = () => undefined
    const pending = new Promise((resolve) => {
      release = resolve
    })
    let started = false
    Object.assign(window, {
      classify: {
        runs: {
          openTerminal: vi.fn(() => {
            started = preload.mock.calls.length > 0
            return pending
          }),
        },
      },
    })

    const opening = openNewTerminal()
    expect(started).toBe(true)
    release({
      ok: true,
      shellMs: 12,
      terminal: {
        key: KEY,
        location: LOCAL_LOCATION,
        name: 'fresh',
        cwd: '~',
        persistent: true,
      },
    })
    await expect(opening).resolves.toEqual({ ok: true, key: KEY })
    const trace = terminalOpenFor(KEY)
    expect(trace?.marks.shellDone).toBe((trace?.marks.ipcStart ?? 0) + 12)
    expect(trace?.marks.keyPress).toBeLessThanOrEqual(trace?.marks.ipcStart ?? 0)
  })
})
