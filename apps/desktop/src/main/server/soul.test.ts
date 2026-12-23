import { FeatureMissingError } from '@chaeyn/classify-protocol'
import { describe, expect, it, vi } from 'vitest'
import { createSoulService, type SoulSource } from './soul'

function source(answer: (method: string, params: unknown) => unknown, connected = true) {
  const call = vi.fn(async (method: string, params: unknown) => answer(method, params))
  return { call, source: { isConnected: () => connected, call } as unknown as SoulSource }
}

describe('SOUL service', () => {
  it('reads the SOUL and its history together', async () => {
    const soul = { text: '## Role\n', sections: {}, extra: '', bytes: 8, cap: 4096 }
    const { call, source: server } = source((method) =>
      method === 'bot.soul.get' ? soul : { changes: [] },
    )
    expect(await createSoulService(server).get('bot-1')).toEqual({
      ok: true,
      value: { soul, changes: [] },
    })
    expect(call).toHaveBeenCalledWith('bot.soul.get', { id: 'bot-1' })
    expect(call).toHaveBeenCalledWith('bot.soul.history', { id: 'bot-1' })
  })

  it('reverts with a fresh key', async () => {
    const { call, source: server } = source(() => ({ change: { id: 'soul-2' } }))
    const result = await createSoulService(server, () => 'k-1').revert('bot-1', 'soul-1')
    expect(result).toEqual({ ok: true, value: { id: 'soul-2' } })
    expect(call).toHaveBeenCalledWith('bot.soul.revert', {
      id: 'bot-1',
      change: 'soul-1',
      key: 'k-1',
    })
  })

  it('says the server is offline without calling it', async () => {
    const { call, source: server } = source(() => null, false)
    expect(await createSoulService(server).get('bot-1')).toMatchObject({
      ok: false,
      code: 'offline',
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('tells the person to update an older server instead of passing on its error', async () => {
    const { source: server } = source((method) => {
      throw new FeatureMissingError({ side: 'server', feature: method })
    })
    expect(await createSoulService(server).get('bot-1')).toMatchObject({
      ok: false,
      code: 'outdated',
      error: 'This needs a newer Classify Server. Update Classify Server.',
    })
  })
})
