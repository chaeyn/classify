import { FeatureMissingError, type ReplySuggestion } from '@chaeyn/classify-protocol'
import { describe, expect, it, vi } from 'vitest'
import { REPLY_SUGGEST_CHANNELS, type ReplySuggestApi } from '../../shared/reply-suggest'
import { createReplySuggestService, type ReplySuggestSource } from './reply-suggest'
import { registerReplySuggestIpc } from './reply-suggest-ipc'

const suggestion: ReplySuggestion = {
  id: 'sug-1',
  after: 4,
  text: '베타 올려',
  cuts: [5],
  kind: 'go',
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
    } as unknown as ReplySuggestSource,
  }
}

describe('reply suggestion service', () => {
  it('reads the suggestion of the conversation behind a session key', async () => {
    const { call, source: server } = source(() => ({ suggestion }))
    const result = await createReplySuggestService(server).get('agent:chief:main', 4)
    expect(result).toEqual({ ok: true, value: suggestion })
    expect(call).toHaveBeenCalledWith('conversation.suggestReply', {
      conversation: 'conv-main',
      after: 4,
    })
  })

  it('answers nothing for a session that is not a server conversation', async () => {
    const { call, source: server } = source(() => ({ suggestion }))
    expect(await createReplySuggestService(server).get('agent:chief:local', 4)).toEqual({
      ok: true,
      value: null,
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('marks a suggestion event by its idempotency key', async () => {
    const { call, source: server } = source(() => ({}))
    expect(await createReplySuggestService(server).mark('sug-1', 'shown', 'k-1')).toEqual({
      ok: true,
      value: null,
    })
    expect(call).toHaveBeenCalledWith('conversation.suggestReply.mark', {
      suggestion: 'sug-1',
      event: 'shown',
      key: 'k-1',
    })
  })

  it('reports an old server without the methods as outdated', async () => {
    const missing = { side: 'server', feature: 'conversation.suggestReply' } as const
    const { source: server } = source(() => {
      throw new FeatureMissingError(missing)
    })
    const service = createReplySuggestService(server)
    expect(await service.get('agent:chief:main', 4)).toMatchObject({
      ok: false,
      code: 'outdated',
      missing,
    })
    expect(await service.mark('sug-1', 'used', 'k-2')).toMatchObject({
      ok: false,
      code: 'outdated',
      missing,
    })
  })

  it('answers offline without calling a disconnected server', async () => {
    const { call, source: server } = source(() => ({ suggestion }), false)
    const service = createReplySuggestService(server)
    expect(await service.get('agent:chief:main', 4)).toMatchObject({
      ok: false,
      code: 'offline',
    })
    expect(await service.mark('sug-1', 'used', 'k-2')).toMatchObject({
      ok: false,
      code: 'offline',
    })
    expect(call).not.toHaveBeenCalled()
  })
})

describe('reply suggestion IPC', () => {
  it('passes valid arguments and refuses bad ones', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipc = {
      handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
        handlers.set(channel, handler),
      removeHandler: (channel: string) => handlers.delete(channel),
    }
    const service: ReplySuggestApi = {
      get: vi.fn(async () => ({ ok: true as const, value: null })),
      mark: vi.fn(async () => ({ ok: true as const, value: null })),
    }
    const stop = registerReplySuggestIpc({ ipc: ipc as never, service })
    const window = { sender: { getType: () => 'window' } }
    await handlers.get(REPLY_SUGGEST_CHANNELS.get)?.(window, 'agent:chief:main', 4)
    expect(service.get).toHaveBeenCalledWith('agent:chief:main', 4)
    expect(
      await handlers.get(REPLY_SUGGEST_CHANNELS.get)?.(window, 'agent:chief:main', -1),
    ).toMatchObject({ ok: false })
    expect(
      await handlers.get(REPLY_SUGGEST_CHANNELS.get)?.(
        { sender: { getType: () => 'webview' } },
        'agent:chief:main',
        4,
      ),
    ).toMatchObject({ ok: false })
    await handlers.get(REPLY_SUGGEST_CHANNELS.mark)?.(window, 'sug-1', 'shown', 'k-1')
    expect(service.mark).toHaveBeenCalledWith('sug-1', 'shown', 'k-1')
    expect(
      await handlers.get(REPLY_SUGGEST_CHANNELS.mark)?.(window, 'sug-1', 'other', 'k-1'),
    ).toMatchObject({ ok: false })
    expect(
      await handlers.get(REPLY_SUGGEST_CHANNELS.mark)?.(window, 'bad id', 'shown', 'k-1'),
    ).toMatchObject({ ok: false })
    expect(
      await handlers.get(REPLY_SUGGEST_CHANNELS.mark)?.(window, 'sug-1', 'shown', 'bad key'),
    ).toMatchObject({ ok: false })
    stop()
    expect(handlers.size).toBe(0)
  })
})
