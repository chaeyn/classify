import { testDevice } from './test-device'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerStatus } from '../../shared/connection'
import {
  connectClassifyServer,
  ClassifyServerCallError,
  type ClassifyServerClient,
  type ClassifyServerClientOptions,
  type ServerRoster,
  UNREADABLE_TEXT,
} from './client'
import { FakeClassifyServer } from './fake-server'

const servers: FakeClassifyServer[] = []
const clients: ClassifyServerClient[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) client.stop()
  for (const server of servers.splice(0)) await server.close()
})

function identity() {
  const keys = testDevice()
  return {
    publicKey: keys.publicKey,
    sign: (text: string) => keys.sign(text),
  }
}

async function setup(options: Partial<ClassifyServerClientOptions> = {}) {
  const server = await FakeClassifyServer.start()
  servers.push(server)
  const key = identity()
  const device = server.addDevice(key.publicKey)
  const statuses: ClassifyServerStatus[] = []
  const rosters: ServerRoster[] = []
  const delays: number[] = []
  const client = connectClassifyServer({
    url: server.url,
    device,
    sign: key.sign,
    headers: () => undefined,
    onStatus: (status) => statuses.push(status),
    onRoster: (roster) => rosters.push(roster),
    delay: (attempt) => {
      delays.push(attempt)
      return 5
    },
    ...options,
  })
  clients.push(client)
  const names = () =>
    client
      .roster()
      .bots.map((bot) => bot.id)
      .sort()
  return { server, client, device, statuses, rosters, delays, names }
}

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

describe('Classify Server client', () => {
  it('answers the challenge with a signed hello and reads the roster', async () => {
    const h = await setup()
    h.server.createBot('alpha')
    await until(() => h.client.status().kind === 'connected')
    await until(() => h.names().length === 1)
    expect(h.server.hellos).toEqual([{ device: h.device, lastSeq: null }])
    expect(h.statuses.map((status) => status.kind)).toEqual(['connecting', 'connected'])
    expect(h.client.roster().conversations.map((c) => c.id)).toEqual(['alpha-main'])
  })

  it('applies bot and read events while connected', async () => {
    const h = await setup()
    await until(() => h.client.status().kind === 'connected')
    await until(() => h.server.requests.some((r) => r.method === 'bot.list'))
    h.server.createBot('alpha')
    h.server.createBot('beta')
    h.server.setUnread('beta-main', 3)
    h.server.deleteBot('alpha')
    await until(() => h.names().join() === 'beta')
    await until(() => h.client.roster().conversations[0]?.unread === 3)
    expect(h.client.roster().conversations.map((c) => c.id)).toEqual(['beta-main'])
  })

  it('resumes from the last applied seq after a cut and receives every event once', async () => {
    const h = await setup()
    await until(() => h.client.status().kind === 'connected')
    h.server.createBot('alpha')
    h.server.createBot('beta')
    await until(() => h.client.roster().conversations.length === 2)
    const before = h.server.newestSeq()

    h.server.cut()
    h.server.createBot('gamma')
    h.server.deleteBot('alpha')
    await until(() => h.server.hellos.length === 2 && h.client.status().kind === 'connected')
    await until(() => h.names().join() === 'beta,gamma')

    expect(h.server.hellos[1]).toEqual({ device: h.device, lastSeq: before })
    const sent = h.server.sentSeqs()
    expect(new Set(sent).size).toBe(sent.length)
    expect(sent).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(h.server.requests.filter((r) => r.method === 'bot.list')).toHaveLength(1)
  })

  it('reads the roster again after a reset', async () => {
    const h = await setup()
    await until(() => h.client.status().kind === 'connected')
    h.server.createBot('alpha')
    await until(() => h.names().length === 1)

    h.server.cut()
    h.server.createBot('beta')
    h.server.deleteBot('alpha')
    h.server.trim()
    await until(() => h.names().join() === 'beta')
    expect(h.server.requests.filter((r) => r.method === 'bot.list')).toHaveLength(2)

    h.server.createBot('gamma')
    await until(() => h.client.roster().conversations.length === 2)
    h.server.cut()
    h.server.createBot('delta')
    await until(() => h.names().join() === 'beta,delta,gamma')
    expect(h.server.hellos.at(-1)?.lastSeq).toBe(h.server.newestSeq() - 2)
  })

  it('backs off with a growing attempt count and starts over after a hello succeeds', async () => {
    const h = await setup()
    await until(() => h.client.status().kind === 'connected')
    h.server.dropNext = 3
    h.server.cut()
    await until(() => h.server.hellos.length === 2 && h.client.status().kind === 'connected')
    expect(h.delays).toEqual([0, 1, 2, 3])
    expect(h.statuses).toContainEqual(
      expect.objectContaining({ kind: 'reconnecting', retryInMs: 5 }),
    )

    h.server.cut()
    await until(() => h.server.hellos.length === 3)
    expect(h.delays).toEqual([0, 1, 2, 3, 0])
  })

  it.each([
    ['unauthorized', 'does not know this device'],
    ['revoked', 'was revoked'],
    ['version_mismatch', 'different protocol versions'],
  ] as const)('stops on a %s hello and does not retry', async (code, reason) => {
    const h = await setup()
    await until(() => h.client.status().kind === 'connected')
    h.server.failHello = code
    h.server.cut()
    await until(() => h.client.status().kind === 'refused')
    expect(h.client.status()).toEqual({
      kind: 'refused',
      code,
      reason: expect.stringContaining(reason),
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(h.server.hellos).toHaveLength(2)
    h.client.wake()
    expect(h.server.liveCount()).toBe(0)
  })

  it('refuses an unknown device', async () => {
    const h = await setup({ device: 'not-paired' })
    await until(() => h.client.status().kind === 'refused')
    expect(h.client.status()).toMatchObject({ code: 'unauthorized' })
    expect(h.delays).toEqual([])
  })

  it('stops when the device is revoked while connected', async () => {
    const h = await setup()
    await until(() => h.client.status().kind === 'connected')
    await until(() => h.server.liveCount() === 1)
    h.server.revoke(h.device)
    await until(() => h.client.status().kind === 'refused')
    expect(h.client.status()).toMatchObject({ code: 'revoked' })
    expect(h.delays).toEqual([])
  })

  it('reconnects at once on wake and resumes from the last seq', async () => {
    const h = await setup()
    await until(() => h.client.status().kind === 'connected')
    h.server.createBot('alpha')
    await until(() => h.client.roster().conversations.length === 1)
    h.client.wake()
    await until(() => h.server.hellos.length === 2 && h.client.status().kind === 'connected')
    expect(h.server.hellos[1]?.lastSeq).toBe(2)
    expect(h.delays).toEqual([])
  })

  it('drops a silent connection, as after a sleep', async () => {
    const h = await setup({ silenceMs: 50 })
    await until(() => h.client.status().kind === 'connected')
    await until(() => h.server.hellos.length >= 2)
    expect(h.statuses).toContainEqual(
      expect.objectContaining({ kind: 'reconnecting', reason: 'the server stopped answering' }),
    )
  })

  it('schedules one reconnect when the server hangs on hello', async () => {
    const h = await setup({ silenceMs: 100 })
    await until(() => h.client.status().kind === 'connected')
    h.server.ignoreHello = true
    h.client.wake()
    await until(() => h.server.hellos.length === 3 && h.client.status().kind === 'connected')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(h.delays).toEqual([0])
    expect(h.server.liveCount()).toBe(1)
  })

  it('stays connected when a newer server adds fields and events this app does not know', async () => {
    const h = await setup()
    await until(() => h.client.status().kind === 'connected')
    h.server.createBot('alpha')
    await until(() => h.names().length === 1)
    const bot = h.client.roster().bots[0]
    const seq = h.server.newestSeq()
    h.server.sendRaw(
      JSON.stringify({
        event: 'bot',
        seq: seq + 1,
        data: {
          change: 'upsert',
          bot: { ...bot, name: 'Renamed', account: { id: 'x' } },
          origin: 'later',
        },
        trace: 'later',
      }),
    )
    h.server.sendRaw(JSON.stringify({ event: 'later.thing', seq: seq + 2, data: { any: 1 } }))
    await until(() => h.client.roster().bots[0]?.name === 'Renamed')
    await expect(h.client.call('bot.list', {})).resolves.toMatchObject({ bots: [{ id: 'alpha' }] })
    expect(h.server.hellos).toHaveLength(1)
    expect(h.statuses.map((status) => status.kind)).toEqual(['connecting', 'connected'])
  })

  it('stops reconnecting and asks for an update when a frame still cannot be read', async () => {
    const h = await setup()
    await until(() => h.client.status().kind === 'connected')
    await until(() => h.server.liveCount() === 1)
    const pending = h.client.call('bot.list', {}).catch((error: unknown) => error)
    h.server.sendRaw(JSON.stringify({ event: 'bot', seq: 9, data: { change: 'upsert' } }))
    await until(() => h.client.status().kind === 'refused')
    expect(h.client.status()).toEqual({
      kind: 'refused',
      code: 'version_mismatch',
      reason: UNREADABLE_TEXT,
    })
    await expect(pending).resolves.toMatchObject({ code: 'unavailable', message: UNREADABLE_TEXT })
    h.client.wake()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(h.server.hellos).toHaveLength(1)
    expect(h.delays).toEqual([])
  })

  it('returns call results and turns error responses into coded errors', async () => {
    const h = await setup()
    await until(() => h.client.status().kind === 'connected')
    h.server.createBot('alpha')
    await expect(h.client.call('bot.list', {})).resolves.toMatchObject({
      bots: [expect.objectContaining({ id: 'alpha' })],
    })
    const error = await h.client.call('device.list', {}).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ClassifyServerCallError)
    expect(error).toMatchObject({ code: 'not_found' })
    h.client.stop()
    await expect(h.client.call('bot.list', {})).rejects.toMatchObject({ code: 'unavailable' })
    expect(h.client.status()).toEqual({ kind: 'off' })
  })

  it('sends the Cloudflare Access headers on every upgrade', async () => {
    const h = await setup({
      headers: () => ({ 'CF-Access-Client-Id': 'synthetic-id', 'CF-Access-Client-Secret': 'x' }),
    })
    await until(() => h.client.status().kind === 'connected')
    h.server.cut()
    await until(() => h.server.hellos.length === 2)
    expect(h.server.upgradeHeaders.map((headers) => headers['cf-access-client-id'])).toEqual([
      'synthetic-id',
      'synthetic-id',
    ])
  })
})
