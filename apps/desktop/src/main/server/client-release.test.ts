import {
  EVENT_NAMES,
  SEND_LATENCY_EVENT,
  SEND_LATENCY_FEATURE,
  type EventFrame,
} from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  connectClassifyServer,
  type ClassifyServerClient,
  type ClassifyServerClientOptions,
} from './client'
import { FakeClassifyServer } from './fake-server'
import { testDevice } from './test-device'

const servers: FakeClassifyServer[] = []
const clients: ClassifyServerClient[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) client.stop()
  for (const server of servers.splice(0)) await server.close()
})

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

async function connect(
  server: FakeClassifyServer,
  patch: Partial<ClassifyServerClientOptions> = {},
  onEvent?: (frame: EventFrame) => void,
) {
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const client = connectClassifyServer({
    url: server.url,
    device,
    sign: (text) => keys.sign(text),
    headers: () => undefined,
    onStatus: () => undefined,
    onRoster: () => undefined,
    onEvent,
    delay: () => 5,
    ...patch,
  })
  clients.push(client)
  return client
}

describe('release check', () => {
  it('names the server when the server is below the desktop floor', async () => {
    const server = await FakeClassifyServer.start()
    servers.push(server)
    server.peer = { version: '0.0.9', minDesktop: '0.1.0' }
    const client = await connect(server)
    await until(() => client.status().kind === 'refused')
    expect(client.status()).toMatchObject({
      kind: 'refused',
      code: 'version_mismatch',
      reason: expect.stringContaining('Update Classify Server to 0.1.0'),
    })
  })

  it('names the app when the desktop is below the server floor', async () => {
    const server = await FakeClassifyServer.start()
    servers.push(server)
    server.peer = { version: '0.2.0', minDesktop: '0.2.0' }
    const client = await connect(server, { appVersion: '0.1.0' })
    await until(() => client.status().kind === 'refused')
    const status = client.status()
    expect(status.kind).toBe('refused')
    if (status.kind === 'refused') {
      expect(status.reason).toContain('Update Classify to 0.2.0')
      expect(status.reason).toContain('This app is 0.1.0')
    }
  })

  it('names the server when the server has no release method', async () => {
    const server = await FakeClassifyServer.start()
    servers.push(server)
    server.peer = 'missing'
    const client = await connect(server)
    await until(() => client.status().kind === 'refused')
    expect(client.status()).toMatchObject({
      code: 'version_mismatch',
      reason: expect.stringContaining('did not report a release version'),
    })
  })

  it('applies an event that arrives while the release check is in flight', async () => {
    const server = await FakeClassifyServer.start()
    servers.push(server)
    server.hold('app.version')
    const events: EventFrame[] = []
    const client = await connect(server, {}, (frame) => events.push(frame))
    await until(() => server.requests.some((request) => request.method === 'app.version'))
    server.createBot('alpha')
    server.release('app.version')
    await until(() => client.status().kind === 'connected')
    await until(() => events.some((frame) => frame.event === 'bot'))
    expect(client.roster().bots.map((bot) => bot.id)).toContain('alpha')
  })
})

describe('feature negotiation', () => {
  it('refuses a method the server does not list without sending it', async () => {
    const server = await FakeClassifyServer.start()
    servers.push(server)
    server.features = ['hello', 'app.version', 'bot.list']
    const client = await connect(server)
    await until(() => client.status().kind === 'connected')
    await expect(client.call('vault.status', {})).rejects.toMatchObject({
      name: 'FeatureMissingError',
      missing: { side: 'server', feature: 'vault.status' },
      message: 'This needs a newer Classify Server. Update Classify Server.',
    })
    expect(server.requests.some((request) => request.method === 'vault.status')).toBe(false)
  })

  it('maps unknown_method from a server that lists nothing to the same error', async () => {
    const server = await FakeClassifyServer.start()
    servers.push(server)
    server.withoutMethods.add('vault.status')
    const client = await connect(server)
    await until(() => client.status().kind === 'connected')
    await expect(client.call('vault.status', {})).rejects.toMatchObject({
      name: 'FeatureMissingError',
      message: 'This needs a newer Classify Server. Update Classify Server.',
    })
  })

  it('reports the event kinds it reads to a server that lists features.report', async () => {
    const server = await FakeClassifyServer.start()
    servers.push(server)
    server.features = ['hello', 'app.version', 'features.report', 'bot.list']
    const client = await connect(server)
    await until(() => server.requests.some((request) => request.method === 'features.report'))
    const report = server.requests.find((request) => request.method === 'features.report')
    expect(report?.params).toEqual({
      events: EVENT_NAMES.filter((event) => event !== SEND_LATENCY_EVENT),
    })
    await until(() => client.status().kind === 'connected')
    expect(client.status()).toEqual({ kind: 'connected', features: server.features })
  })

  it('reports send.latency only when the flag is on and the server lists the feature', async () => {
    const cases = [
      { enabled: true, feature: true, reports: true },
      { enabled: false, feature: true, reports: false },
      { enabled: true, feature: false, reports: false },
    ]
    for (const item of cases) {
      const server = await FakeClassifyServer.start()
      servers.push(server)
      server.features = [
        'hello',
        'app.version',
        'features.report',
        'bot.list',
        ...(item.feature ? [SEND_LATENCY_FEATURE] : []),
      ]
      await connect(server, { sendLatency: item.enabled })
      await until(() => server.requests.some((request) => request.method === 'features.report'))
      const report = server.requests.find((request) => request.method === 'features.report')
      const events = (report?.params as { events?: string[] } | undefined)?.events ?? []
      expect(events.includes(SEND_LATENCY_EVENT), JSON.stringify(item)).toBe(item.reports)
      if (!item.feature) expect(events.includes(SEND_LATENCY_EVENT)).toBe(false)
    }
  })

  it('reports the machine id and its version to a server that lists machine.report', async () => {
    const server = await FakeClassifyServer.start()
    servers.push(server)
    server.features = ['hello', 'app.version', 'machine.report']
    await connect(server, { appVersion: '1.4.0', readMachineId: async () => 'a'.repeat(64) })
    await until(() => server.requests.some((request) => request.method === 'machine.report'))
    const report = server.requests.find((request) => request.method === 'machine.report')
    expect(report?.params).toEqual({ machineId: 'a'.repeat(64), version: '1.4.0' })
  })

  it('sends no machine report to an older server, or when this computer has no machine id', async () => {
    for (const [features, id] of [
      [null, 'a'.repeat(64)],
      [['hello', 'app.version', 'features.report'], 'a'.repeat(64)],
      [['hello', 'app.version', 'machine.report'], null],
    ] as const) {
      const server = await FakeClassifyServer.start()
      servers.push(server)
      server.features = features === null ? null : [...features]
      const client = await connect(server, { readMachineId: async () => id })
      await until(() => client.status().kind === 'connected')
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(server.requests.some((request) => request.method === 'machine.report')).toBe(false)
    }
  })

  it('refuses the machine methods against a server that does not list them', async () => {
    const server = await FakeClassifyServer.start()
    servers.push(server)
    server.features = ['hello', 'app.version', 'device.list']
    const client = await connect(server)
    await until(() => client.status().kind === 'connected')
    await expect(client.call('machine.list', {})).rejects.toMatchObject({
      name: 'FeatureMissingError',
    })
    for (const method of ['machine.revoke', 'machine.daemon.stop'] as const) {
      await expect(client.call(method, { id: 'a'.repeat(64), key: 'k-1' })).rejects.toMatchObject({
        name: 'FeatureMissingError',
      })
    }
    expect(server.requests.some((request) => request.method.startsWith('machine.'))).toBe(false)
  })

  it('reports nothing to a server that does not list features.report', async () => {
    for (const features of [null, ['hello', 'app.version', 'bot.list']]) {
      const server = await FakeClassifyServer.start()
      servers.push(server)
      server.features = features
      const client = await connect(server)
      await until(() => client.status().kind === 'connected')
      expect(server.requests.some((request) => request.method === 'features.report')).toBe(false)
    }
  })
})
