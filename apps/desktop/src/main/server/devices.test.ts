import { generateKeyPairSync, sign } from 'node:crypto'
import { FeatureMissingError, parsePairingLink } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ServerDevicesSnapshot } from '../../shared/server-devices'
import { classifyServerAccountSource } from './accounts'
import { ClassifyServerCallError } from './client'
import { createServerDevicesService, type ServerDevicesService } from './devices'
import { FakeClassifyServer } from './fake-server'
import { createClassifyServerService, type ClassifyServerService } from './service'
import type { ServerSettingsSource } from './settings'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const step of cleanups.splice(0).reverse()) await step()
})

function identity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: String(publicKey.export({ format: 'jwk' }).x),
    sign: (text: string) => sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64url'),
  }
}

type Client = {
  connection: ClassifyServerService
  devices: ServerDevicesService
  snapshots: ServerDevicesSnapshot[]
}

function openClient(log: (message: string) => void = () => undefined): Client {
  let text: string | null = null
  const connection = createClassifyServerService({
    file: { read: () => text, write: (next) => (text = next) },
    identity: identity(),
    headers: () => undefined,
    fetch: (url, init) => fetch(url, init),
    deviceName: 'Maru (desktop)',
    log,
    client: { delay: () => 5 },
  })
  const devices = createServerDevicesService({
    source: classifyServerAccountSource(connection),
    server: connection,
    exec: () => {
      throw new Error('no shell in this test')
    },
    log,
  })
  const snapshots: ServerDevicesSnapshot[] = []
  devices.onChange((snapshot) => snapshots.push(snapshot))
  cleanups.push(() => {
    devices.stop()
    connection.stop()
  })
  return { connection, devices, snapshots }
}

async function startServer() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.setPrimaryDevice('home-server', 'primary')
  return server
}

async function pair(server: FakeClassifyServer, client: Client) {
  const paired = await client.connection.pair({ url: server.url, code: server.issueCode() })
  expect(paired.ok).toBe(true)
  await vi.waitFor(() => expect(client.devices.snapshot().state).toBe('ready'))
}

function listed(client: Client) {
  const snapshot = client.devices.snapshot()
  return snapshot.state === 'ready' ? snapshot.devices : []
}

type Call = { readonly method: string; readonly params: unknown }

function serviceWithCall(answer: (method: string, params: unknown) => unknown) {
  const calls: Call[] = []
  const source = {
    url: () => 'wss://classify.example.com',
    isConnected: () => true,
    call: (method: string, params: unknown) => {
      calls.push({ method, params })
      return Promise.resolve().then(() => answer(method, params))
    },
    onEvent: () => () => undefined,
    onStatusChange: () => () => undefined,
  } as unknown as ServerSettingsSource
  const server = {
    stored: () => null,
    move: async () => ({ ok: true }),
    forgetHandover: () => undefined,
  } as unknown as ClassifyServerService
  const devices = createServerDevicesService({
    source,
    server,
    exec: () => {
      throw new Error('no shell in this test')
    },
  })
  cleanups.push(() => devices.stop())
  return { devices, calls }
}

function machine(name: string, reportedAt: string) {
  return {
    id: 'm-1',
    name,
    merged: false,
    state: 'online' as const,
    version: null,
    self: false,
    app: null,
    daemon: {
      id: 'd-1',
      kind: 'joined' as const,
      lastSeenAt: null,
      state: 'online' as const,
      version: null,
      sshAlias: null,
      capacity: {
        cores: 4,
        load: 1,
        totalMemory: 8 * 1024 ** 3,
        freeMemory: 4 * 1024 ** 3,
        workers: 0,
        reportedAt,
      },
    },
  }
}

async function readyDevices(
  answer: (method: string, params: unknown) => unknown,
): Promise<{ devices: ServerDevicesService; calls: Call[] }> {
  const opened = serviceWithCall((method, params) => {
    if (method === 'device.list') return { devices: [] }
    if (method === 'primary.status') return { move: null }
    return answer(method, params)
  })
  await vi.waitFor(() => expect(opened.devices.snapshot().state).toBe('ready'))
  opened.calls.length = 0
  return opened
}

describe('server devices service', () => {
  it('is off until a server is paired', () => {
    expect(openClient().devices.snapshot()).toEqual({ state: 'off' })
  })

  it('lists the primary first, marks this device, and leaves out revoked devices', async () => {
    const server = await startServer()
    server.addSshDevice('Build box', 'build-box', 'ssh-1')
    const old = server.addSshDevice('Old box', 'old-box', 'ssh-2')
    server.setDevice({ ...old, revoked: true })
    const client = openClient()
    await pair(server, client)
    const self = client.connection.paired()?.device ?? ''
    server.setDevice({
      id: self,
      kind: 'client',
      name: 'Laptop',
      pairedAt: null,
      lastSeenAt: null,
      revoked: false,
    })

    await vi.waitFor(() => expect(listed(client)).toHaveLength(3))
    expect(listed(client).map((device) => [device.name, device.kind, device.self])).toEqual([
      ['home-server', 'primary', false],
      ['Build box', 'ssh', false],
      ['Laptop', 'client', true],
    ])
    expect(listed(client)[1]?.sshAlias).toBe('build-box')
  })

  it('adds an ssh device by host alias', async () => {
    const server = await startServer()
    const client = openClient()
    await pair(server, client)

    expect(await client.devices.add({ name: 'Build box', host: 'build-box' })).toEqual({ ok: true })

    const request = server.requests.find((frame) => frame.method === 'device.add')
    expect(request?.params).toEqual({
      kind: 'ssh',
      name: 'Build box',
      host: 'build-box',
      key: expect.any(String),
    })
    expect(listed(client).map((device) => device.sshAlias)).toEqual([null, 'build-box'])
  })

  it('returns the probe failure class and adds nothing', async () => {
    const server = await startServer()
    server.probeFailures.set('far-box', 'host-key-unknown: far-box: host key is not known')
    const client = openClient()
    await pair(server, client)

    expect(await client.devices.add({ name: 'far-box', host: 'far-box' })).toEqual({
      ok: false,
      problem: 'host-key-unknown',
      error: 'far-box: host key is not known',
    })
    expect(listed(client)).toHaveLength(1)
  })

  it('renames and revokes a device', async () => {
    const server = await startServer()
    server.addSshDevice('Build box', 'build-box', 'ssh-1')
    const client = openClient()
    await pair(server, client)

    expect(await client.devices.rename({ id: 'ssh-1', name: 'GPU box' })).toEqual({ ok: true })
    expect(listed(client)[1]?.name).toBe('GPU box')

    expect(await client.devices.revoke('ssh-1')).toEqual({ ok: true })
    expect(server.devices().find((device) => device.id === 'ssh-1')?.revoked).toBe(true)
    expect(listed(client).map((device) => device.id)).toEqual(['primary'])
  })

  it('names an older Classify Server that has no computer use, and does not call it', async () => {
    const server = await startServer()
    server.features = ['device.list', 'device.rename', 'device.revoke', 'primary.status']
    const client = openClient()
    await pair(server, client)

    const status = await client.devices.computer('primary')
    expect(status).toEqual({
      ok: false,
      error: 'This needs a newer Classify Server. Update Classify Server.',
      missing: true,
    })
    expect(await client.devices.grant('primary')).toEqual({
      ok: false,
      text: 'This needs a newer Classify Server. Update Classify Server.',
    })
  })

  it('shows a refused revoke as an error', async () => {
    const server = await startServer()
    const client = openClient()
    await pair(server, client)

    expect(await client.devices.revoke('primary')).toEqual({
      ok: false,
      error: 'the main device cannot be revoked',
      problem: null,
    })
  })

  it('updates the list from device events sent by another client', async () => {
    const server = await startServer()
    const first = openClient()
    const second = openClient()
    await pair(server, first)
    await pair(server, second)

    await first.devices.add({ name: 'Build box', host: 'build-box' })
    await vi.waitFor(() =>
      expect(listed(second).map((device) => device.name)).toContain('Build box'),
    )

    const added = listed(second).find((device) => device.name === 'Build box')?.id ?? ''
    await first.devices.rename({ id: added, name: 'GPU box' })
    await vi.waitFor(() => expect(listed(second).map((device) => device.name)).toContain('GPU box'))

    await first.devices.revoke(added)
    await vi.waitFor(() => expect(listed(second).map((device) => device.id)).toEqual(['primary']))
  })

  it('refuses changes while the server is offline', async () => {
    const server = await startServer()
    const client = openClient()
    await pair(server, client)
    await server.close()
    await vi.waitFor(() => expect(client.devices.snapshot().state).toBe('offline'))

    expect(await client.devices.add({ name: 'x', host: 'x' })).toEqual({
      ok: false,
      error: 'Classify Server is not connected.',
      problem: null,
    })
  })

  it('goes off again when the server is removed', async () => {
    const server = await startServer()
    const client = openClient()
    await pair(server, client)
    client.connection.remove()
    expect(client.devices.snapshot()).toEqual({ state: 'off' })
  })

  it('groups machines from machine.list, revokes a machine, and stops only the daemon', async () => {
    const server = await startServer()
    const machineId = 'a'.repeat(64)
    server.setDevice({
      id: 'mac-daemon',
      kind: 'joined',
      name: 'mac',
      pairedAt: null,
      lastSeenAt: null,
      revoked: false,
      state: 'online',
      version: '20261204.1.0',
    })
    server.setMachineId('mac-daemon', machineId)
    const client = openClient()
    await pair(server, client)
    const self = client.connection.paired()?.device ?? ''
    server.setDevice({
      id: self,
      kind: 'client',
      name: 'Maru (desktop)',
      pairedAt: null,
      lastSeenAt: null,
      revoked: false,
      version: '20261204.1.0',
    })
    server.setMachineId(self, machineId)

    await vi.waitFor(() => {
      const snap = client.devices.snapshot()
      expect(snap.state).toBe('ready')
      if (snap.state !== 'ready') return
      expect(snap.machines?.find((m) => m.id === machineId)?.merged).toBe(true)
    })

    const snap = client.devices.snapshot()
    if (snap.state !== 'ready') throw new Error('expected ready')
    const mac = snap.machines?.find((m) => m.id === machineId)
    expect(mac).toMatchObject({
      id: machineId,
      name: 'mac',
      merged: true,
      self: true,
      state: 'online',
      version: '20261204.1.0',
    })

    expect(await client.devices.stopDaemon(machineId)).toEqual({ ok: true })
    expect(server.devices().find((d) => d.id === 'mac-daemon')?.revoked).toBe(true)
    expect(server.devices().find((d) => d.id === self)?.revoked).toBe(false)
    await vi.waitFor(() => {
      const next = client.devices.snapshot()
      expect(next.state).toBe('ready')
      if (next.state !== 'ready') return
      const updated = next.machines?.find((m) => m.id === machineId)
      expect(updated?.daemon).toBeNull()
      expect(updated?.app?.id).toBe(self)
    })

    server.addSshDevice('Build box', 'build-box', 'ssh-1')
    await vi.waitFor(() => {
      const next = client.devices.snapshot()
      expect(next.state === 'ready' && next.machines?.some((m) => m.id === 'ssh-1')).toBe(true)
    })
    expect(await client.devices.revokeMachine('ssh-1')).toEqual({ ok: true })
    expect(server.devices().find((d) => d.id === 'ssh-1')?.revoked).toBe(true)
  })

  it('sets machines to null when an older server does not list machine.list', async () => {
    const server = await startServer()
    server.features = ['device.list', 'device.rename', 'device.revoke', 'primary.status']
    const client = openClient()
    await pair(server, client)

    const snap = client.devices.snapshot()
    expect(snap.state).toBe('ready')
    if (snap.state !== 'ready') throw new Error('expected ready')
    expect(snap.machines).toBeNull()
    expect(snap.devices).toHaveLength(1)
  })

  it('requests refreshed capacity and emits the updated machines', async () => {
    const freshAt = new Date().toISOString()
    const { devices, calls } = await readyDevices((method, params) => {
      if (method !== 'machine.list') return {}
      const refresh = (params as { refresh?: boolean }).refresh === true
      return { machines: [machine(refresh ? 'Fresh server' : 'Old server', freshAt)] }
    })

    expect(await devices.refresh()).toEqual({ ok: true })
    expect(calls).toEqual([{ method: 'machine.list', params: { refresh: true } }])
    const snap = devices.snapshot()
    if (snap.state !== 'ready') throw new Error('expected ready')
    expect(snap.machines?.map((item) => item.name)).toEqual(['Fresh server'])
    expect(snap.machines?.[0]?.daemon?.capacity?.reportedAt).toBe(freshAt)
  })

  it('falls back to plain machine.list when a server rejects refresh', async () => {
    const { devices, calls } = await readyDevices((method, params) => {
      if (method !== 'machine.list') return {}
      if ((params as { refresh?: boolean }).refresh === true) {
        throw new ClassifyServerCallError('invalid_params', 'unknown field refresh')
      }
      return { machines: [machine('Old server', '2020-01-01T00:00:00.000Z')] }
    })

    expect(await devices.refresh()).toEqual({ ok: true })
    expect(calls).toEqual([
      { method: 'machine.list', params: { refresh: true } },
      { method: 'machine.list', params: {} },
    ])
  })

  it('falls back to device.list on a server without machine.list', async () => {
    const { devices, calls } = await readyDevices((method) => {
      if (method === 'machine.list') {
        throw new FeatureMissingError({ side: 'server', feature: 'machine.list' })
      }
      return {}
    })

    expect(await devices.refresh()).toEqual({ ok: true })
    expect(calls.map((call) => call.method)).toEqual([
      'machine.list',
      'machine.list',
      'device.list',
    ])
  })

  it('returns other refresh failures instead of falling back', async () => {
    const { devices, calls } = await readyDevices((method, params) => {
      if (method !== 'machine.list') return {}
      if ((params as { refresh?: boolean }).refresh === true) {
        throw new ClassifyServerCallError('conflict', 'busy')
      }
      return { machines: [machine('Old server', '2020-01-01T00:00:00.000Z')] }
    })

    expect(await devices.refresh()).toEqual({ ok: false, error: 'busy' })
    expect(calls).toEqual([{ method: 'machine.list', params: { refresh: true } }])
  })
})

describe('phone pairing', () => {
  it('makes an address link for a client device without asking for a relay', async () => {
    const server = await startServer()
    const logs: string[] = []
    const client = openClient((message) => logs.push(message))
    await pair(server, client)
    server.requests.length = 0

    const created = await client.devices.createPairing({
      name: ' iPhone ',
      address: ' wss://classify.example.com ',
    })
    expect(created).toMatchObject({ ok: true, kind: 'address' })
    if (!created.ok) throw new Error('expected a pairing link')
    expect(created.link.startsWith('classify://pair?')).toBe(true)
    expect(Date.parse(created.expiresAt)).toBeGreaterThan(Date.now())
    const link = parsePairingLink(created.link)
    expect(link).toMatchObject({
      kind: 'address',
      address: 'wss://classify.example.com',
      name: 'iPhone',
    })
    expect(server.requests.find((frame) => frame.method === 'device.add')?.params).toEqual({
      kind: 'client',
      name: 'iPhone',
      key: expect.any(String),
    })
    expect(server.requests.some((frame) => frame.method === 'connect.info')).toBe(false)
    if (link === null) throw new Error('expected a parsed link')
    expect(logs.join(' ')).not.toContain(link.code)
    expect(logs.join(' ')).not.toContain(created.link)
  })

  it('makes a Connect key link from connect.info when no address is given', async () => {
    const server = await startServer()
    server.connectInfo = {
      server: 'abcdefghijklmnopqrstuvwxyz',
      publicKey: 'MCowBQYDK2VwAyEA',
      relays: ['https://relay.example.com'],
    }
    const client = openClient()
    await pair(server, client)

    const created = await client.devices.createPairing({ name: 'iPhone' })
    expect(created).toMatchObject({ ok: true, kind: 'key' })
    if (!created.ok) throw new Error('expected a pairing link')
    expect(created.link.startsWith('classify://pair?')).toBe(true)
    expect(parsePairingLink(created.link)).toMatchObject({
      kind: 'key',
      server: 'abcdefghijklmnopqrstuvwxyz',
      publicKey: 'MCowBQYDK2VwAyEA',
      relay: 'https://relay.example.com',
      name: 'iPhone',
    })
    expect(server.requests.some((frame) => frame.method === 'connect.info')).toBe(true)
    expect(server.requests.some((frame) => frame.method === 'device.add')).toBe(true)
  })

  it('refuses a key link when the server has no relay and issues no code', async () => {
    const server = await startServer()
    server.connectInfo = {
      server: 'abcdefghijklmnopqrstuvwxyz',
      publicKey: 'MCowBQYDK2VwAyEA',
      relays: [],
    }
    const client = openClient()
    await pair(server, client)

    expect(await client.devices.createPairing({ name: 'iPhone' })).toMatchObject({
      ok: false,
      reason: 'no-relay',
    })
    expect(server.requests.some((frame) => frame.method === 'device.add')).toBe(false)
  })

  it('rejects an empty name and unsafe addresses before calling the server', async () => {
    const server = await startServer()
    const client = openClient()
    await pair(server, client)

    expect(await client.devices.createPairing({ name: '   ' })).toMatchObject({
      ok: false,
      reason: 'invalid-name',
    })
    expect(await client.devices.createPairing({ name: 'a'.repeat(65) })).toMatchObject({
      ok: false,
      reason: 'invalid-name',
    })
    for (const address of [
      'http://classify.example.com',
      'WSS://classify.example.com',
      'wss://user:pass@classify.example.com',
      'wss://classify.example.com/#fragment',
      'not a url',
    ]) {
      expect(await client.devices.createPairing({ name: 'iPhone', address })).toMatchObject({
        ok: false,
        reason: 'invalid-address',
      })
    }
    expect(server.requests.some((frame) => frame.method === 'device.add')).toBe(false)
  })

  it('says the server is not connected when offline', async () => {
    const server = await startServer()
    const client = openClient()
    await pair(server, client)
    await server.close()
    await vi.waitFor(() => expect(client.devices.snapshot().state).toBe('offline'))

    expect(await client.devices.createPairing({ name: 'iPhone' })).toEqual({
      ok: false,
      reason: 'not-connected',
      error: 'Classify Server is not connected.',
    })
  })

  it('reports a server without connect.info as a failed key link', async () => {
    const server = await startServer()
    server.connectInfo = {
      server: 'abcdefghijklmnopqrstuvwxyz',
      publicKey: 'MCowBQYDK2VwAyEA',
      relays: ['https://relay.example.com'],
    }
    server.withoutMethods.add('connect.info')
    const client = openClient()
    await pair(server, client)

    const created = await client.devices.createPairing({ name: 'iPhone' })
    expect(created).toMatchObject({ ok: false, reason: 'failed' })
    if (created.ok) throw new Error('expected an error')
    expect(created.error).not.toBe('')
    expect(server.requests.some((frame) => frame.method === 'device.add')).toBe(false)
  })
})
