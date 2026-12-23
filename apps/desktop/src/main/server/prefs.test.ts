import { testDevice } from './test-device'
import { id as protocolId, parse, type RequestFrame } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotAppearanceMap } from '../../shared/bot-appearance'
import type { ClientPrefsSnapshot } from '../../shared/client-prefs'
import type { BotTeam } from '../../shared/teamModel'
import type { BotAppearanceStore } from '../bot-appearance/store'
import type { SettingsFile } from '../connection/config'
import { FakeClassifyServer } from './fake-server'
import {
  createServerPrefsService,
  classifyServerPrefsSource,
  type ServerPrefsService,
} from './prefs'
import { createClassifyServerService, type ClassifyServerService } from './service'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

function memoryFile(initial: string | null = null): SettingsFile & { text: () => string | null } {
  let text = initial
  return { read: () => text, write: (next) => (text = next), text: () => text }
}

function memoryAppearance(initial: BotAppearanceMap = {}): BotAppearanceStore & {
  map: () => BotAppearanceMap
} {
  let map = initial
  return {
    load: async () => map,
    async set(agentId, override) {
      const rest = Object.fromEntries(Object.entries(map).filter(([id]) => id !== agentId))
      map = override ? { ...rest, [agentId]: override } : rest
      return map
    },
    map: () => map,
  }
}

function group(id: string, name = `Group ${id}`): BotTeam {
  return {
    id,
    name,
    coordinatorId: 'main',
    memberIds: ['main', 'helper'],
    sessionKey: `agent:main:group-${id}`,
    createdAt: 1,
    updatedAt: 1,
  }
}

type Device = {
  connection: ClassifyServerService
  prefs: ServerPrefsService
  markers: ReturnType<typeof memoryFile>
  local: ReturnType<typeof memoryAppearance>
  snapshots: ClientPrefsSnapshot[]
  maps: BotAppearanceMap[]
}

function openDevice(
  options: {
    file?: ReturnType<typeof memoryFile>
    keys?: ReturnType<typeof testDevice>
    markers?: ReturnType<typeof memoryFile>
    local?: ReturnType<typeof memoryAppearance>
  } = {},
): Device & { file: ReturnType<typeof memoryFile>; keys: ReturnType<typeof testDevice> } {
  const file = options.file ?? memoryFile()
  const keys = options.keys ?? testDevice()
  const markers = options.markers ?? memoryFile()
  const local = options.local ?? memoryAppearance()
  const connection = createClassifyServerService({
    file,
    identity: {
      publicKey: keys.publicKey,
      sign: keys.sign,
    },
    headers: () => undefined,
    fetch: (url, init) => fetch(url, init),
    deviceName: 'Maru (desktop)',
    log: () => undefined,
    client: { delay: () => 5 },
  })
  const prefs = createServerPrefsService({
    source: classifyServerPrefsSource(connection),
    markers,
    local,
  })
  const snapshots: ClientPrefsSnapshot[] = []
  const maps: BotAppearanceMap[] = []
  prefs.onChange((snapshot) => snapshots.push(snapshot))
  prefs.onAppearance((map) => maps.push(map))
  cleanups.push(() => {
    prefs.stop()
    connection.stop()
  })
  return { connection, prefs, markers, local, snapshots, maps, file, keys }
}

async function startServer() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  return server
}

async function pair(server: FakeClassifyServer, device: Device) {
  const paired = await device.connection.pair({ url: server.url, code: server.issueCode() })
  expect(paired.ok).toBe(true)
}

function prefsWrites(server: FakeClassifyServer): RequestFrame[] {
  return server.requests.filter(
    (request) => request.method.startsWith('prefs.') && request.method !== 'prefs.get',
  )
}

describe('server prefs service', () => {
  it('keeps local behaviour when no server is paired', async () => {
    const device = openDevice({ local: memoryAppearance({ main: { colorSlot: 3 } }) })
    device.prefs.offerLocal({ pins: ['main'], teams: [], hidden: [] })

    expect(device.prefs.snapshot()).toEqual({ synced: false, pins: [], teams: [], hidden: null })
    await device.prefs.setPins(['main', 'helper'])
    expect(device.prefs.snapshot().synced).toBe(false)
    expect(await device.prefs.appearance.load()).toEqual({ main: { colorSlot: 3 } })
    expect(await device.prefs.appearance.set('helper', { displayName: 'Help' })).toEqual({
      main: { colorSlot: 3 },
      helper: { displayName: 'Help' },
    })
    expect(device.local.map()).toEqual({ main: { colorSlot: 3 }, helper: { displayName: 'Help' } })
    expect(device.markers.text()).toBeNull()
  })

  it('hydrates from prefs.get once paired', async () => {
    const server = await startServer()
    server.setPins(['helper', 'main'])
    server.setTeams([group('ops')])
    server.setAppearance({ bot: 'helper', avatarId: 'star', colorSlot: 2 })
    const device = openDevice()
    device.prefs.offerLocal({ pins: [], teams: [], hidden: [] })

    await pair(server, device)
    await until(() => device.prefs.snapshot().synced)

    expect(device.prefs.snapshot()).toEqual({
      synced: true,
      pins: ['helper', 'main'],
      teams: [group('ops')],
      hidden: [],
    })
    expect(await device.prefs.appearance.load()).toEqual({
      helper: { avatarId: 'star', colorSlot: 2 },
    })
    await until(() => device.maps.some((map) => 'helper' in map))
  })

  it('writes full lists with a fresh idempotency key each time', async () => {
    const server = await startServer()
    const device = openDevice()
    device.prefs.offerLocal({ pins: [], teams: [], hidden: [] })
    await pair(server, device)
    await until(() => device.prefs.snapshot().synced)
    const before = prefsWrites(server).length

    await device.prefs.setPins(['main'])
    await device.prefs.setPins(['main', 'helper'])
    await device.prefs.setHidden(['main'])
    await device.prefs.setTeams([group('ops')])
    await device.prefs.appearance.set('main', { displayName: 'Chief' })
    await device.prefs.appearance.set('main', null)

    expect(server.prefs()).toEqual({
      pins: ['helper'],
      hidden: ['main'],
      teams: [group('ops')],
      groups: [group('ops')],
      appearance: [],
    })
    const writes = prefsWrites(server).slice(before)
    expect(writes.map((request) => request.method)).toEqual([
      'prefs.pins.set',
      'prefs.pins.set',
      'prefs.hidden.set',
      'prefs.teams.set',
      'prefs.appearance.set',
      'prefs.appearance.set',
    ])
    const keys = writes.map((request) => (request.params as { key: string }).key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const key of keys) expect(parse(protocolId, key).ok).toBe(true)
    expect(device.local.map()).toEqual({})
  })

  it('falls back to the older groups method on a server without prefs.teams.set', async () => {
    const server = await startServer()
    server.withoutMethods.add('prefs.teams.set')
    server.setTeams([group('ops')])
    const device = openDevice()
    device.prefs.offerLocal({ pins: [], teams: [], hidden: [] })
    await pair(server, device)
    await until(() => device.prefs.snapshot().synced)
    expect(device.prefs.snapshot().teams).toEqual([group('ops')])

    await device.prefs.setTeams([group('ops'), group('lab')])

    expect(server.prefs().groups).toEqual([group('ops'), group('lab')])
    expect(prefsWrites(server).map((request) => request.method)).toContain('prefs.groups.set')
    expect(device.prefs.snapshot().teams).toEqual([group('ops'), group('lab')])
  })

  it('applies prefs events as a full replace of that part', async () => {
    const server = await startServer()
    const device = openDevice()
    device.prefs.offerLocal({ pins: [], teams: [], hidden: [] })
    await pair(server, device)
    await until(() => device.prefs.snapshot().synced)

    server.setPins(['a', 'b'])
    await until(() => device.prefs.snapshot().pins.join() === 'a,b')
    server.setPins(['b'])
    await until(() => device.prefs.snapshot().pins.join() === 'b')
    server.setHidden(['a', 'c'])
    await until(() => device.prefs.snapshot().hidden?.join() === 'a,c')
    server.setHidden(['a'])
    await until(() => device.prefs.snapshot().hidden?.join() === 'a')
    server.setTeams([group('one'), group('two')])
    await until(() => device.prefs.snapshot().teams.length === 2)
    server.setTeams([])
    await until(() => device.prefs.snapshot().teams.length === 0)
    server.setAppearance({ bot: 'b', colorSlot: 4, displayName: 'Bee' })
    await until(() => device.maps.at(-1)?.['b']?.displayName === 'Bee')
    server.setAppearance({ bot: 'b' })
    await until(() => device.maps.at(-1)?.['b'] === undefined)
    expect(device.snapshots.at(-1)).toEqual({
      synced: true,
      pins: ['b'],
      teams: [],
      hidden: ['a'],
    })
  })

  it('reverts an optimistic write the server refuses', async () => {
    const server = await startServer()
    const device = openDevice()
    device.prefs.offerLocal({ pins: [], teams: [], hidden: [] })
    await pair(server, device)
    await until(() => device.prefs.snapshot().synced)

    server.failNext = 'prefs.pins.set'
    await device.prefs.setPins(['main'])
    expect(device.prefs.snapshot().pins).toEqual([])
    server.failNext = 'prefs.appearance.set'
    expect(await device.prefs.appearance.set('main', { colorSlot: 2 })).toEqual({})
  })

  it('shows each client the other client’s change', async () => {
    const server = await startServer()
    const first = openDevice()
    const second = openDevice()
    first.prefs.offerLocal({ pins: [], teams: [], hidden: [] })
    second.prefs.offerLocal({ pins: [], teams: [], hidden: [] })
    await pair(server, first)
    await pair(server, second)
    await until(() => first.prefs.snapshot().synced && second.prefs.snapshot().synced)

    await first.prefs.setPins(['helper'])
    await until(() => second.prefs.snapshot().pins.join() === 'helper')
    await second.prefs.setTeams([group('ops')])
    await until(() => first.prefs.snapshot().teams.length === 1)
    await second.prefs.appearance.set('helper', { avatarId: 'gem' })
    await until(() => first.maps.at(-1)?.['helper']?.avatarId === 'gem')
    expect(await first.prefs.appearance.load()).toEqual({ helper: { avatarId: 'gem' } })
    await first.prefs.setHidden(['helper'])
    await until(() => second.prefs.snapshot().hidden?.join() === 'helper')
    expect(second.prefs.snapshot().pins).toEqual([])
    await second.prefs.setPins(['helper'])
    await until(() => first.prefs.snapshot().pins.join() === 'helper')
    await until(() => first.prefs.snapshot().hidden?.join() === '')
  })

  it('keeps pinned and hidden exclusive in both directions', async () => {
    const server = await startServer()
    const device = openDevice()
    device.prefs.offerLocal({ pins: [], teams: [], hidden: [] })
    await pair(server, device)
    await until(() => device.prefs.snapshot().synced)

    await device.prefs.setHidden(['b', 'a'])
    expect(device.prefs.snapshot().hidden).toEqual(['b', 'a'])
    expect(server.prefs().hidden).toEqual(['b', 'a'])

    await device.prefs.setPins(['a'])
    expect(device.prefs.snapshot()).toMatchObject({ pins: ['a'], hidden: ['b'] })
    expect(server.prefs()).toMatchObject({ pins: ['a'], hidden: ['b'] })

    await device.prefs.setHidden(['a'])
    expect(device.prefs.snapshot()).toMatchObject({ pins: [], hidden: ['a'] })
    expect(server.prefs()).toMatchObject({ pins: [], hidden: ['a'] })
  })

  it('keeps hidden local-only on an old server without prefs.hidden.set', async () => {
    const server = await startServer()
    server.features = ['prefs.get', 'prefs.pins.set', 'prefs.teams.set', 'prefs.appearance.set']
    server.setPins(['a'])
    const device = openDevice()
    device.prefs.offerLocal({ pins: [], teams: [], hidden: ['local'] })
    await pair(server, device)
    await until(() => device.prefs.snapshot().synced)

    expect(device.prefs.snapshot()).toEqual({
      synced: true,
      pins: ['a'],
      teams: [],
      hidden: null,
    })
    await device.prefs.setHidden(['other'])
    expect(device.prefs.snapshot().hidden).toBeNull()
    expect(server.prefs().hidden).toBeUndefined()
    expect(prefsWrites(server).map((request) => request.method)).toEqual([
      'prefs.pins.set',
      'prefs.teams.set',
    ])
  })

  it('drops back to local prefs when the server is removed', async () => {
    const server = await startServer()
    const device = openDevice({ local: memoryAppearance({ main: { colorSlot: 5 } }) })
    device.prefs.offerLocal({ pins: [], teams: [], hidden: [] })
    server.setAppearance({ bot: 'main', colorSlot: 1 })
    await pair(server, device)
    await until(() => device.prefs.snapshot().synced)

    device.connection.remove()
    expect(device.prefs.snapshot()).toEqual({ synced: false, pins: [], teams: [], hidden: null })
    expect(await device.prefs.appearance.load()).toEqual({ main: { colorSlot: 5 } })
    await until(() => device.maps.at(-1)?.['main']?.colorSlot === 5)
  })
})

describe('first connect migration', () => {
  it('merges local into the server once: server wins, missing local added, nothing deleted', async () => {
    const server = await startServer()
    server.setPins(['a', 'b'])
    server.setTeams([group('ops', 'Server ops')])
    server.setAppearance({ bot: 'a', colorSlot: 2 })
    server.setHidden(['d'])
    const local = memoryAppearance({ a: { colorSlot: 5 }, c: { displayName: 'Cee' } })
    const device = openDevice({ local })
    device.prefs.offerLocal({
      pins: ['c', 'a', 'bad id'],
      teams: [group('ops', 'Local ops'), group('lab')],
      hidden: ['e', 'bad id'],
    })

    await pair(server, device)
    await until(() => device.prefs.snapshot().synced)

    expect(server.prefs()).toEqual({
      pins: ['a', 'b', 'c'],
      hidden: ['d', 'e'],
      teams: [group('ops', 'Server ops'), group('lab')],
      groups: [group('ops', 'Server ops'), group('lab')],
      appearance: [
        { bot: 'a', colorSlot: 2 },
        { bot: 'c', displayName: 'Cee' },
      ],
    })
    expect(device.prefs.snapshot()).toEqual({
      synced: true,
      pins: ['a', 'b', 'c'],
      teams: [group('ops', 'Server ops'), group('lab')],
      hidden: ['d', 'e'],
    })
    expect(local.map()).toEqual({ a: { colorSlot: 5 }, c: { displayName: 'Cee' } })
    const paired = device.connection.paired()
    expect(JSON.parse(device.markers.text() ?? '{}')).toEqual({
      version: 1,
      merged: [paired?.device],
      hiddenMerged: [paired?.device],
    })
    expect(prefsWrites(server).map((request) => request.method)).toEqual([
      'prefs.pins.set',
      'prefs.teams.set',
      'prefs.appearance.set',
      'prefs.hidden.set',
    ])
  })

  it('does not merge again on the next start for the same server', async () => {
    const server = await startServer()
    const local = memoryAppearance({ c: { displayName: 'Cee' } })
    const first = openDevice({ local })
    first.prefs.offerLocal({ pins: ['c'], teams: [], hidden: ['d'] })
    await pair(server, first)
    await until(() => first.prefs.snapshot().synced)
    expect(first.prefs.snapshot().hidden).toEqual(['d'])
    first.prefs.stop()
    first.connection.stop()

    server.setPins([])
    server.setHidden([])
    server.setAppearance({ bot: 'c' })
    const writes = prefsWrites(server).length
    const again = openDevice({
      file: first.file,
      keys: first.keys,
      markers: first.markers,
      local,
    })
    again.prefs.offerLocal({ pins: ['c', 'd'], teams: [group('lab')], hidden: ['c', 'd'] })
    await until(() => again.prefs.snapshot().synced)

    expect(again.prefs.snapshot()).toEqual({ synced: true, pins: [], teams: [], hidden: [] })
    expect(server.prefs()).toEqual({
      pins: [],
      hidden: [],
      teams: [],
      groups: [],
      appearance: [],
    })
    expect(prefsWrites(server).length).toBe(writes)
  })

  it('waits for the local prefs before merging', async () => {
    const server = await startServer()
    server.setPins(['a'])
    const device = openDevice()
    await pair(server, device)
    await until(() => device.connection.view().status.kind === 'connected')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(device.prefs.snapshot().synced).toBe(false)
    expect(prefsWrites(server)).toEqual([])

    device.prefs.offerLocal({ pins: ['b'], teams: [], hidden: [] })
    await until(() => device.prefs.snapshot().synced)
    expect(server.prefs().pins).toEqual(['a', 'b'])
  })

  it('merges again for a different server', async () => {
    const first = await startServer()
    const second = await startServer()
    second.setPins(['x'])
    const device = openDevice()
    device.prefs.offerLocal({ pins: ['a'], teams: [], hidden: [] })
    await pair(first, device)
    await until(() => device.prefs.snapshot().pins.join() === 'a')

    await pair(second, device)
    await until(() => device.prefs.snapshot().pins.join() === 'x,a')
    expect(JSON.parse(device.markers.text() ?? '{}').merged).toHaveLength(2)
  })
})
