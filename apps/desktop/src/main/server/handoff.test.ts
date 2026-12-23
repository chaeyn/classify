import { FeatureMissingError, type HandoffRoute } from '@chaeyn/classify-protocol'
import { describe, expect, it, vi } from 'vitest'
import { HANDOFF_CHANNELS, type HandoffApi } from '../../shared/handoff'
import { createHandoffService, type HandoffSource } from './handoff'
import { registerHandoffIpc } from './handoff-ipc'

const route: HandoffRoute = {
  message: 'msg-user',
  mode: 'ask',
  parts: [
    { bot: 'study', name: 'Study', topic: 'homework', reason: 'School work', state: 'handed' },
  ],
}

function source(answer: (method: string, params: unknown) => unknown, connected = true) {
  const call = vi.fn(async (method: string, params: unknown) => answer(method, params))
  return { call, source: { isConnected: () => connected, call } as unknown as HandoffSource }
}

describe('hand-off service', () => {
  it('answers the card for the message with a fresh key and returns the new route', async () => {
    const { call, source: server } = source(() => ({ route }))
    const result = await createHandoffService(server, () => 'k-1').answer('msg-user', 'hand')
    expect(result).toEqual({ ok: true, value: route })
    expect(call).toHaveBeenCalledWith('handoff.answer', {
      message: 'msg-user',
      choice: 'hand',
      key: 'k-1',
    })
  })

  it('undoes the part handed to one bot', async () => {
    const { call, source: server } = source(() => ({ route }))
    await createHandoffService(server, () => 'k-2').undo('msg-user', 'study')
    expect(call).toHaveBeenCalledWith('handoff.undo', {
      message: 'msg-user',
      bot: 'study',
      key: 'k-2',
    })
  })

  it('pauses and restarts the countdown of a card', async () => {
    const { call, source: server } = source(() => ({ route }))
    const service = createHandoffService(server, () => 'k-4')
    await service.hold('msg-user', true)
    expect(call).toHaveBeenLastCalledWith('handoff.hold', {
      message: 'msg-user',
      hold: true,
      key: 'k-4',
    })
    await service.hold('msg-user', false)
    expect(call).toHaveBeenLastCalledWith('handoff.hold', {
      message: 'msg-user',
      hold: false,
      key: 'k-4',
    })
  })

  it('turns the countdown of one bot on or off through bot.update', async () => {
    const { call, source: server } = source((_method, params) => {
      const { handoffCountdown } = params as { handoffCountdown: boolean }
      return {
        id: 'study',
        name: 'Study',
        ...(handoffCountdown ? {} : { handoffCountdown: false }),
      }
    })
    const service = createHandoffService(server, () => 'k-5')
    expect(await service.setCountdown('study', false)).toEqual({ ok: true, value: false })
    expect(await service.setCountdown('study', true)).toEqual({ ok: true, value: true })
    expect(call).toHaveBeenLastCalledWith('bot.update', {
      id: 'study',
      key: 'k-5',
      handoffCountdown: true,
    })
  })

  it('tells the person to update an older server that has no countdown', async () => {
    const { source: server } = source((method) => {
      throw new FeatureMissingError({ side: 'server', feature: method })
    })
    expect(await createHandoffService(server).hold('msg-user', false)).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'handoff.hold' },
    })
  })

  it('sets and clears the per-bot mode through bot.update', async () => {
    const { call, source: server } = source((_method, params) => {
      const { handoff } = params as { handoff: string | null }
      return { id: 'study', name: 'Study', ...(handoff === null ? {} : { handoff }) }
    })
    const service = createHandoffService(server, () => 'k-3')
    expect(await service.setMode('study', 'auto')).toEqual({ ok: true, value: 'auto' })
    expect(await service.setMode('study', null)).toEqual({ ok: true, value: null })
    expect(call).toHaveBeenLastCalledWith('bot.update', { id: 'study', key: 'k-3', handoff: null })
  })

  it('says the server is offline without calling it', async () => {
    const { call, source: server } = source(() => null, false)
    expect(await createHandoffService(server).answer('msg-user', 'keep')).toMatchObject({
      ok: false,
      code: 'offline',
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('tells the person to update an older server instead of passing on its error', async () => {
    const { source: server } = source((method) => {
      throw new FeatureMissingError({ side: 'server', feature: method })
    })
    expect(await createHandoffService(server).answer('msg-user', 'hand')).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'handoff.answer' },
    })
  })
})

describe('hand-off IPC', () => {
  function register() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipc = {
      handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
        handlers.set(channel, handler),
      removeHandler: (channel: string) => handlers.delete(channel),
    }
    const service = {
      answer: vi.fn(async () => ({ ok: true as const, value: route })),
      undo: vi.fn(async () => ({ ok: true as const, value: route })),
      hold: vi.fn(async () => ({ ok: true as const, value: route })),
      setCountdown: vi.fn(async () => ({ ok: true as const, value: true })),
      setMode: vi.fn(async () => ({ ok: true as const, value: null })),
    } satisfies HandoffApi
    const stop = registerHandoffIpc({ ipc: ipc as never, service })
    const window = { sender: { getType: () => 'window' } }
    const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)?.(window, ...args)
    return { handlers, service, stop, invoke }
  }

  it('passes checked arguments to the service', async () => {
    const { service, invoke } = register()
    await invoke(HANDOFF_CHANNELS.answer, 'msg-user', 'keep')
    await invoke(HANDOFF_CHANNELS.undo, 'msg-user', 'study')
    await invoke(HANDOFF_CHANNELS.setMode, 'study', null)
    await invoke(HANDOFF_CHANNELS.hold, 'msg-user', true)
    await invoke(HANDOFF_CHANNELS.setCountdown, 'study', false)
    expect(service.hold).toHaveBeenCalledWith('msg-user', true)
    expect(service.setCountdown).toHaveBeenCalledWith('study', false)
    expect(service.answer).toHaveBeenCalledWith('msg-user', 'keep')
    expect(service.undo).toHaveBeenCalledWith('msg-user', 'study')
    expect(service.setMode).toHaveBeenCalledWith('study', null)
  })

  it('refuses bad arguments and callers that are not a window', async () => {
    const { handlers, service, stop, invoke } = register()
    expect(await invoke(HANDOFF_CHANNELS.answer, 'msg-user', 'maybe')).toMatchObject({ ok: false })
    expect(await invoke(HANDOFF_CHANNELS.setMode, 'study', 'sometimes')).toMatchObject({
      ok: false,
    })
    expect(await invoke(HANDOFF_CHANNELS.hold, 'msg-user', 'yes')).toMatchObject({ ok: false })
    expect(service.hold).not.toHaveBeenCalled()
    const fromView = handlers.get(HANDOFF_CHANNELS.undo)?.(
      { sender: { getType: () => 'webview' } },
      'msg-user',
      'study',
    )
    expect(await fromView).toMatchObject({ ok: false })
    expect(service.answer).not.toHaveBeenCalled()
    expect(service.undo).not.toHaveBeenCalled()
    expect(service.setMode).not.toHaveBeenCalled()
    stop()
    expect(handlers.size).toBe(0)
  })
})
