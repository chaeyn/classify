import { FeatureMissingError, type CatchUp } from '@chaeyn/classify-protocol'
import { describe, expect, it, vi } from 'vitest'
import { CATCH_UP_CHANNELS, type CatchUpApi } from '../../shared/catch-up'
import { createCatchUpService, type CatchUpSource } from './catch-up'
import { registerCatchUpIpc } from './catch-up-ipc'

const view: CatchUp = {
  after: 4,
  through: 9,
  count: 5,
  source: 'model',
  done: [{ message: 'msg-6', kind: 'note', text: 'Merged the docs pull request.' }],
  decide: [{ message: 'msg-8', kind: 'ask', text: 'Which launch date?' }],
}

const roster = {
  conversations: [
    { id: 'conv-main', bot: 'chief', kind: 'main' },
    { id: 'conv-team', bot: 'chief', kind: 'team' },
  ],
}

function source(answer: (method: string, params: unknown) => unknown, connected = true) {
  const call = vi.fn(async (method: string, params: unknown) => answer(method, params))
  return {
    call,
    source: {
      isConnected: () => connected,
      call,
      roster: () => roster,
    } as unknown as CatchUpSource,
  }
}

describe('catch-up service', () => {
  it('reads the catch-up of the conversation behind a session key', async () => {
    const { call, source: server } = source(() => ({ catchUp: view }))
    const result = await createCatchUpService(server).get('agent:chief:main', 4, 95)
    expect(result).toEqual({ ok: true, value: view })
    expect(call).toHaveBeenCalledWith('conversation.catchUp', {
      conversation: 'conv-main',
      after: 4,
      awayMinutes: 95,
    })
  })

  it('answers nothing for a session that is not a server conversation', async () => {
    const { call, source: server } = source(() => ({ catchUp: view }))
    expect(await createCatchUpService(server).get('agent:chief:local', 4, 95)).toEqual({
      ok: true,
      value: null,
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('dismisses the catch-up for the read position', async () => {
    const { call, source: server } = source(() => ({}))
    expect(await createCatchUpService(server).dismiss('agent:chief:main', 4)).toEqual({
      ok: true,
      value: null,
    })
    expect(call).toHaveBeenCalledWith('conversation.catchUp.dismiss', {
      conversation: 'conv-main',
      after: 4,
    })
  })

  it('reports an old server without the method as outdated', async () => {
    const missing = { side: 'server', feature: 'conversation.catchUp' } as const
    const { source: server } = source(() => {
      throw new FeatureMissingError(missing)
    })
    expect(await createCatchUpService(server).get('agent:chief:main', 4, 95)).toMatchObject({
      ok: false,
      code: 'outdated',
      missing,
    })
  })

  it('answers offline without calling a disconnected server', async () => {
    const { call, source: server } = source(() => ({ catchUp: view }), false)
    expect(await createCatchUpService(server).get('agent:chief:main', 4, 95)).toMatchObject({
      ok: false,
      code: 'offline',
    })
    expect(call).not.toHaveBeenCalled()
  })
})

describe('catch-up IPC', () => {
  it('passes valid arguments and refuses bad ones', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipc = {
      handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
        handlers.set(channel, handler),
      removeHandler: (channel: string) => handlers.delete(channel),
    }
    const service: CatchUpApi = {
      get: vi.fn(async () => ({ ok: true as const, value: null })),
      dismiss: vi.fn(async () => ({ ok: true as const, value: null })),
    }
    const stop = registerCatchUpIpc({ ipc: ipc as never, service })
    const window = { sender: { getType: () => 'window' } }
    await handlers.get(CATCH_UP_CHANNELS.get)?.(window, 'agent:chief:main', 4, 95)
    expect(service.get).toHaveBeenCalledWith('agent:chief:main', 4, 95)
    expect(
      await handlers.get(CATCH_UP_CHANNELS.get)?.(window, 'agent:chief:main', -1, 95),
    ).toMatchObject({
      ok: false,
    })
    expect(
      await handlers.get(CATCH_UP_CHANNELS.get)?.(window, 'agent:chief:main', 4, 1.5),
    ).toMatchObject({
      ok: false,
    })
    await handlers.get(CATCH_UP_CHANNELS.dismiss)?.(window, 'agent:chief:main', 4)
    expect(service.dismiss).toHaveBeenCalledWith('agent:chief:main', 4)
    expect(
      await handlers.get(CATCH_UP_CHANNELS.dismiss)?.(
        { sender: { getType: () => 'webview' } },
        'agent:chief:main',
        4,
      ),
    ).toMatchObject({ ok: false })
    stop()
    expect(handlers.size).toBe(0)
  })
})
