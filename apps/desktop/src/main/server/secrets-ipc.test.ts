import { afterEach, describe, expect, it, vi } from 'vitest'
import { SECRETS_CHANNELS } from '../../shared/secrets'
import { toMessage } from './assistant'
import { connectClassifyServer, ClassifyServerCallError } from './client'
import { FakeClassifyServer } from './fake-server'
import { registerSecretsIpc } from './secrets-ipc'
import { testDevice } from './test-device'

const window = { webContents: { id: 1 } }

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function setup(call: (method: string, params: unknown) => Promise<unknown>) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
    removeHandler: (channel: string) => handlers.delete(channel),
  }
  const stop = registerSecretsIpc({
    ipc: ipc as unknown as Parameters<typeof registerSecretsIpc>[0]['ipc'],
    source: { call } as unknown as Parameters<typeof registerSecretsIpc>[0]['source'],
    getWindow: () => window,
    newKey: () => 'key-1',
  })
  const answer = (raw: unknown, sender: unknown = window.webContents) =>
    handlers.get(SECRETS_CHANNELS.answer)?.({ sender }, raw)
  return { answer, stop, handlers }
}

describe('secrets ipc', () => {
  it('sends a save to secret.answer with a fresh key and returns the outcome', async () => {
    const call = vi.fn(async () => ({
      label: 'Key',
      reason: 'Why',
      target: 'account:work',
      expiresAt: '2026-01-01T00:00:00.000Z',
      outcome: { by: 'saved', last4: 'abcd' },
    }))
    const { answer } = setup(call)
    const result = await answer({ by: 'save', message: 'm-1', value: 'sk-abcd' })
    expect(call).toHaveBeenCalledWith('secret.answer', {
      by: 'save',
      message: 'm-1',
      value: 'sk-abcd',
      key: 'key-1',
    })
    expect(result).toEqual({ ok: true, outcome: { by: 'saved', last4: 'abcd' } })
  })

  it('returns the server refusal as the message', async () => {
    const call = vi.fn(async () => {
      throw new ClassifyServerCallError('invalid_params', 'That is not an Anthropic key.')
    })
    const { answer } = setup(call)
    expect(await answer({ by: 'save', message: 'm-1', value: 'nope' })).toEqual({
      ok: false,
      message: 'That is not an Anthropic key.',
    })
  })

  it('refuses another sender and a malformed answer without calling the server', async () => {
    const call = vi.fn()
    const { answer, stop, handlers } = setup(call)
    expect(await answer({ by: 'cancel', message: 'm-1' }, { id: 2 })).toMatchObject({ ok: false })
    expect(await answer({ by: 'save', message: 'm-1', value: '' })).toMatchObject({ ok: false })
    expect(await answer({ by: 'reveal', message: 'm-1' })).toMatchObject({ ok: false })
    expect(call).not.toHaveBeenCalled()
    stop()
    expect(handlers.size).toBe(0)
  })

  it('stores the value on the server and keeps it out of every message', async () => {
    const server = await FakeClassifyServer.start()
    cleanups.push(() => server.close())
    server.createBot('scout', 'Scout')
    const keys = testDevice()
    let connected = false
    const client = connectClassifyServer({
      url: server.url,
      device: server.addDevice(keys.publicKey),
      sign: keys.sign,
      headers: () => undefined,
      onStatus: (status) => {
        connected = status.kind === 'connected'
      },
      onRoster: () => undefined,
      onEvent: () => undefined,
      delay: () => 5,
    })
    cleanups.push(() => client.stop())
    await vi.waitFor(() => expect(connected).toBe(true))
    server.requestSecret({
      id: 'secret-1',
      conversation: 'scout-main',
      label: 'Anthropic API key',
      reason: 'To answer with Claude',
      target: 'account:anthropic/work',
    })
    let keyCount = 0
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    registerSecretsIpc({
      ipc: {
        handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
        removeHandler: (channel: string) => handlers.delete(channel),
      } as unknown as Parameters<typeof registerSecretsIpc>[0]['ipc'],
      source: { call: (method, params) => client.call(method, params) },
      getWindow: () => window,
      newKey: () => `key-${String(++keyCount)}`,
    })
    const answer = (raw: unknown) =>
      handlers.get(SECRETS_CHANNELS.answer)?.({ sender: window.webContents }, raw)

    expect(await answer({ by: 'save', message: 'secret-1', value: 'sk-test-0000-abcd' })).toEqual({
      ok: true,
      outcome: { by: 'saved', last4: 'abcd' },
    })
    expect(server.secretValue('account:anthropic/work')).toBe('sk-test-0000-abcd')
    const rows = server.messages('scout-main')
    expect(JSON.stringify(rows)).not.toContain('sk-test-0000-abcd')
    const row = rows.find((each) => each.id === 'secret-1')
    expect(row && toMessage(row)?.secret).toEqual({
      label: 'Anthropic API key',
      reason: 'To answer with Claude',
      target: 'account:anthropic/work',
      expiresAt: expect.any(Number),
      outcome: { by: 'saved', last4: 'abcd' },
    })
    expect(await answer({ by: 'save', message: 'secret-1', value: 'sk-other-9999-wxyz' })).toEqual({
      ok: true,
      outcome: { by: 'saved', last4: 'abcd' },
    })
    expect(server.secretValue('account:anthropic/work')).toBe('sk-test-0000-abcd')
  })
})
