import type { IpcMain } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { EventFrame, Result } from '@chaeyn/classify-protocol'
import {
  USAGE_CHANNEL,
  USAGE_EVENT_CHANNEL,
  USAGE_TOKENS_CHANNEL,
  type TokenUsageResult,
  type UsageListResult,
} from '../shared/usage'
import { ClassifyServerCallError } from './server/client'
import { registerUsageIpc } from './usageIpc'

type Handler = (event: { sender: unknown }, ...args: unknown[]) => unknown

const LIST: Result<'usage.list'> = {
  checkedAt: '2026-03-10T09:00:00.000Z',
  agents: [
    {
      agent: 'claude',
      device: 'This device',
      plan: 'Team',
      limits: [{ name: 'All models', usedPercent: 55, resetsAt: null, window: 10080 }],
      unknown: null,
      checkedAt: '2026-03-10T09:00:00.000Z',
    },
  ],
}

const TOKENS: Result<'usage.tokens'> = {
  since: '2026-03-10T00:00:00.000Z',
  until: '2026-03-10T09:00:00.000Z',
  rows: [],
}

function setup(
  call: UsageIpcDepsCall,
  onEvent?: (listener: (frame: EventFrame) => void) => () => void,
  tokens: (since: string) => Promise<Result<'usage.tokens'>> = async () => TOKENS,
) {
  const handlers = new Map<string, Handler>()
  const ipc = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  } as unknown as Pick<IpcMain, 'handle' | 'removeHandler'>
  const sent: unknown[][] = []
  const webContents = { id: 1, send: (...args: unknown[]) => sent.push(args) }
  const stop = registerUsageIpc({
    ipc,
    getWindow: () => ({ isDestroyed: () => false, webContents }),
    call,
    tokens,
    ...(onEvent ? { onEvent } : {}),
  })
  async function invoke(sender: unknown = webContents, raw?: unknown): Promise<UsageListResult> {
    const fn = handlers.get(USAGE_CHANNEL)
    if (!fn) throw new Error('missing usage handler')
    return fn({ sender }, raw) as Promise<UsageListResult>
  }
  async function invokeTokens(sender: unknown, raw: unknown): Promise<TokenUsageResult> {
    const fn = handlers.get(USAGE_TOKENS_CHANNEL)
    if (!fn) throw new Error('missing usage tokens handler')
    return fn({ sender }, raw) as Promise<TokenUsageResult>
  }
  return { stop, invoke, invokeTokens, webContents, sent, handlers }
}

type UsageIpcDepsCall = (refresh: boolean) => Promise<Result<'usage.list'>>

describe('usage ipc', () => {
  it('forwards each usage event to the window until stopped', () => {
    let listener: ((frame: EventFrame) => void) | null = null
    const unsubscribe = vi.fn()
    const t = setup(
      vi.fn(async () => LIST),
      (next) => {
        listener = next
        return unsubscribe
      },
    )
    const emit = (frame: EventFrame) => (listener as ((frame: EventFrame) => void) | null)?.(frame)
    emit({ event: 'usage', seq: 4, data: LIST })
    emit({ event: 'pin', seq: 5, data: { change: 'delete', id: 'pin-1' } } as unknown as EventFrame)
    expect(t.sent).toEqual([[USAGE_EVENT_CHANNEL, LIST]])
    t.stop()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('returns the list and asks for a fresh read only when refresh is true', async () => {
    const call = vi.fn(async () => LIST)
    const t = setup(call)
    try {
      await expect(t.invoke(t.webContents, true)).resolves.toEqual({ ok: true, list: LIST })
      await expect(t.invoke(t.webContents, false)).resolves.toEqual({ ok: true, list: LIST })
      await expect(t.invoke(t.webContents, { refresh: true })).resolves.toEqual({
        ok: true,
        list: LIST,
      })
      expect(call.mock.calls).toEqual([[true], [false], [false]])
    } finally {
      t.stop()
    }
  })

  it('hides a disconnected server and an unknown sender', async () => {
    const call = vi.fn(async () => {
      throw new ClassifyServerCallError('unavailable', 'Classify Server is not connected')
    })
    const t = setup(call)
    try {
      await expect(t.invoke()).resolves.toEqual({
        ok: false,
        reason: 'Classify Server is not connected',
      })
      await expect(t.invoke({ id: 99 }, true)).resolves.toEqual({
        ok: false,
        reason: 'Usage is not available',
      })
      expect(call).toHaveBeenCalledTimes(1)
    } finally {
      t.stop()
    }
  })

  it('hides a server that does not have the method', async () => {
    const call = vi.fn(async () => {
      throw new ClassifyServerCallError('unknown_method', 'unknown method')
    })
    const t = setup(call)
    try {
      await expect(t.invoke(t.webContents, true)).resolves.toEqual({
        ok: false,
        reason: 'unknown method',
      })
    } finally {
      t.stop()
    }
  })

  it('reads token usage from a start time for the app window only, and removes the handler on stop', async () => {
    const tokens = vi.fn(async () => TOKENS)
    const t = setup(
      vi.fn(async () => LIST),
      undefined,
      tokens,
    )
    await expect(t.invokeTokens(t.webContents, TOKENS.since)).resolves.toEqual({
      ok: true,
      usage: TOKENS,
    })
    await expect(t.invokeTokens({ id: 99 }, TOKENS.since)).resolves.toEqual({
      ok: false,
      reason: 'Usage is not available',
    })
    await expect(t.invokeTokens(t.webContents, 42)).resolves.toEqual({
      ok: false,
      reason: 'Usage is not available',
    })
    expect(tokens.mock.calls).toEqual([[TOKENS.since]])
    t.stop()
    expect(t.handlers.has(USAGE_TOKENS_CHANNEL)).toBe(false)
  })

  it('passes the reason of a failed token read', async () => {
    const t = setup(
      vi.fn(async () => LIST),
      undefined,
      vi.fn(async () => {
        throw new ClassifyServerCallError('unknown_method', 'unknown method usage.tokens')
      }),
    )
    try {
      await expect(t.invokeTokens(t.webContents, TOKENS.since)).resolves.toEqual({
        ok: false,
        reason: 'unknown method usage.tokens',
      })
    } finally {
      t.stop()
    }
  })

  it('keeps a file path out of a failed read', async () => {
    const call = vi.fn(async () => {
      throw new Error('failed at /opt/secret/bin')
    })
    const t = setup(call)
    try {
      const result = await t.invoke()
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.reason).toBe('failed at')
        expect(result.reason).not.toMatch(/[/\\]/)
        expect(result.reason.length).toBeLessThanOrEqual(200)
      }
    } finally {
      t.stop()
    }
  })
})
