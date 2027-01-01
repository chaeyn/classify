import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EVENT_NAMES,
  SEND_LATENCY_EVENT,
  TERMINAL_APP_ONLY_FEATURE,
  type DeviceRequestName,
} from '@chaeyn/classify-protocol'
import { TERMINAL_APP_ONLY_GUIDANCE } from '../../shared/terminal-app'
import { connectClassifyServer, type ClassifyServerClient } from './client'
import { FakeClassifyServer } from './fake-server'
import { testDevice } from './test-device'

const servers: FakeClassifyServer[] = []
const clients: ClassifyServerClient[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) client.stop()
  for (const server of servers.splice(0)) await server.close()
})

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

async function setup(
  onAsk?: (name: DeviceRequestName, params: unknown, signal: AbortSignal) => Promise<unknown>,
  features: readonly string[] | null = [
    'hello',
    'app.version',
    'features.report',
    'terminal.new',
    TERMINAL_APP_ONLY_FEATURE,
  ],
) {
  const server = await FakeClassifyServer.start()
  servers.push(server)
  server.features = features
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const client = connectClassifyServer({
    url: server.url,
    device,
    sign: (text) => keys.sign(text),
    headers: () => undefined,
    onStatus: () => undefined,
    onRoster: () => undefined,
    delay: () => 5,
    ...(onAsk === undefined ? {} : { onAsk }),
  })
  clients.push(client)
  await until(() => client.status().kind === 'connected')
  return { server, client, device }
}

describe('the desktop app answers server device requests', () => {
  it('advertises terminal.new only when the server advertises terminal.new and terminal-app-only', async () => {
    const events = EVENT_NAMES.filter((event) => event !== SEND_LATENCY_EVENT)
    const listed = await setup(undefined)
    await until(() =>
      listed.server.requests.some((request) => request.method === 'features.report'),
    )
    expect(
      listed.server.requests.find((request) => request.method === 'features.report')?.params,
    ).toEqual({
      events,
      deviceRequests: ['terminal.new'],
    })

    const old = await setup(undefined, ['hello', 'app.version', 'features.report', 'terminal.new'])
    await until(() => old.server.requests.some((request) => request.method === 'features.report'))
    expect(
      old.server.requests.find((request) => request.method === 'features.report')?.params,
    ).toEqual({
      events,
    })

    const absent = await setup(undefined, ['hello', 'app.version', 'features.report'])
    await until(() =>
      absent.server.requests.some((request) => request.method === 'features.report'),
    )
    expect(
      absent.server.requests.find((request) => request.method === 'features.report')?.params,
    ).toEqual({
      events,
    })
  })

  it('rejects terminal.new asks with guidance when the server lacks terminal-app-only', async () => {
    const seen = vi.fn(async () => ({}))
    const old = await setup(seen, ['hello', 'app.version', 'features.report', 'terminal.new'])
    expect(
      await old.server.ask(old.device, 'terminal.new', {
        folder: '~',
        command: ['echo', 'ok'],
      }),
    ).toEqual({
      ok: false,
      error: { code: 'unavailable', message: TERMINAL_APP_ONLY_GUIDANCE },
    })
    expect(seen).not.toHaveBeenCalled()

    const absent = await setup(seen, null)
    expect(
      await absent.server.ask(absent.device, 'terminal.new', {
        folder: '~',
        command: ['echo', 'ok'],
      }),
    ).toEqual({
      ok: false,
      error: { code: 'unavailable', message: TERMINAL_APP_ONLY_GUIDANCE },
    })
    expect(seen).not.toHaveBeenCalled()
  })

  it('runs the ask handler and answers with its result or protocol error', async () => {
    const seen: { name: string; params: unknown; signal: AbortSignal }[] = []
    const { server, device } = await setup(async (name, params, signal) => {
      seen.push({ name, params, signal })
      if ((params as { folder?: string }).folder === '~/missing') {
        throw Object.assign(new Error('That folder does not exist on This Mac.'), {
          code: 'invalid_params',
        })
      }
      return {}
    })
    expect(
      await server.ask(device, 'terminal.new', {
        folder: '~/work',
        command: ['gh', 'auth', 'login'],
      }),
    ).toEqual({ ok: true, result: {} })
    expect(seen[0]).toMatchObject({
      name: 'terminal.new',
      params: { folder: '~/work', command: ['gh', 'auth', 'login'] },
      signal: expect.any(AbortSignal) as AbortSignal,
    })
    expect(seen[0]?.signal.aborted).toBe(false)
    expect(
      await server.ask(device, 'terminal.new', { folder: '~/missing', command: ['echo', 'ok'] }),
    ).toEqual({
      ok: false,
      error: { code: 'invalid_params', message: 'That folder does not exist on This Mac.' },
    })
  })

  it('answers unknown_method when no handler is registered and aborts on stop', async () => {
    const bare = await setup()
    expect(
      await bare.server.ask(bare.device, 'terminal.new', { folder: '~', command: ['echo', 'ok'] }),
    ).toEqual({
      ok: false,
      error: { code: 'unknown_method', message: 'this app does not answer terminal.new' },
    })

    let signal: AbortSignal | null = null
    const pending = setup(async (_name, _params, received) => {
      signal = received
      await new Promise(() => undefined)
      return {}
    })
    const { server, client, device } = await pending
    const asked = server.ask(device, 'terminal.new', { folder: '~', command: ['echo', 'ok'] })
    await until(() => signal !== null)
    client.stop()
    await until(() => signal?.aborted === true)
    void asked
  })
})
