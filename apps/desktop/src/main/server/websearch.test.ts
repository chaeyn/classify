import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectClassifyServer, type ClassifyServerClient } from './client'
import { FAKE_WRONG_SEARCH_KEY, FakeClassifyServer } from './fake-server'
import { testDevice } from './test-device'
import { createWebSearchService } from './websearch'

const servers: FakeClassifyServer[] = []
const clients: ClassifyServerClient[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) client.stop()
  for (const server of servers.splice(0)) await server.close()
})

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

async function connected(prepare: (server: FakeClassifyServer) => void = () => undefined) {
  const server = await FakeClassifyServer.start()
  servers.push(server)
  prepare(server)
  const keys = testDevice()
  const client = connectClassifyServer({
    url: server.url,
    device: server.addDevice(keys.publicKey),
    sign: (text) => keys.sign(text),
    headers: () => undefined,
    onStatus: () => undefined,
    onRoster: () => undefined,
    delay: () => 5,
  })
  clients.push(client)
  await until(() => client.status().kind === 'connected')
  const service = createWebSearchService({
    isConnected: () => client.status().kind === 'connected',
    call: (method, params) => client.call(method, params),
  })
  return { server, service }
}

describe('web search service', () => {
  it('adds providers, reorders them, and removes one', async () => {
    const { service } = await connected()
    await service.set({ provider: 'exa', apiKey: 'test-exa-key-0042' })
    await service.set({ provider: 'searxng', baseUrl: 'https://search.example.com' })
    const ordered = await service.order(['searxng', 'exa'])
    expect(ordered.ok && ordered.value.providers.map((item) => item.provider)).toEqual([
      'searxng',
      'exa',
    ])
    expect(ordered.ok && ordered.value.providers[1]).toMatchObject({
      provider: 'exa',
      free: 2_500,
      last4: '0042',
    })
    const removed = await service.remove('searxng')
    expect(removed.ok && removed.value.providers.map((item) => item.provider)).toEqual(['exa'])
  })

  it('reports a refused key so the field can show it', async () => {
    const { server, service } = await connected()
    expect(await service.set({ provider: 'brave', apiKey: FAKE_WRONG_SEARCH_KEY })).toEqual({
      ok: false,
      code: 'refused',
      error: 'brave check failed: 401 Unauthorized. Nothing was saved.',
    })
    expect(server.webSearch).toEqual([])
  })

  it('lists only Google API-key accounts for the Google provider', async () => {
    const { service } = await connected((server) => {
      for (const [id, provider] of [
        ['acct-google', 'google'],
        ['acct-openai', 'openai'],
      ] as const) {
        server.setAccount({
          kind: 'api-key',
          id,
          label: `Test ${provider}`,
          status: 'ok',
          skipUntil: null,
          error: null,
          provider,
          baseUrl: null,
        })
      }
    })
    expect(await service.googleAccounts()).toEqual({
      ok: true,
      value: [{ id: 'acct-google', label: 'Test google' }],
    })
  })

  it('refuses every web search method on a server that does not list it, without sending it', async () => {
    const { server, service } = await connected((server) => {
      server.features = ['hello', 'app.version', 'bot.list', 'account.list']
    })
    const calls = [
      ['websearch.get', () => service.get()],
      ['websearch.set', () => service.set({ provider: 'exa', apiKey: 'test-key' })],
      ['websearch.remove', () => service.remove('exa')],
      ['websearch.order', () => service.order(['exa'])],
    ] as const
    for (const [method, call] of calls) {
      expect(await call()).toEqual({
        ok: false,
        code: 'outdated',
        error: 'This needs a newer Classify Server. Update Classify Server.',
        missing: { side: 'server', feature: method },
      })
    }
    expect(server.requests.some((request) => request.method.startsWith('websearch.'))).toBe(false)
  })

  it('maps unknown_method from a server that lists nothing to the update notice', async () => {
    const { service } = await connected((server) => {
      server.withoutMethods.add('websearch.get')
    })
    expect(await service.get()).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'websearch.get' },
    })
  })

  it('says it is offline without calling the server', async () => {
    const call = vi.fn()
    const service = createWebSearchService({ isConnected: () => false, call })
    expect(await service.get()).toMatchObject({ ok: false, code: 'offline' })
    expect(call).not.toHaveBeenCalled()
  })
})
