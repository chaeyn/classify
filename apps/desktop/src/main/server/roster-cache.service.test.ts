import { testDevice } from './test-device'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotAppearanceMap } from '../../shared/bot-appearance'
import { parseClassifyServerReach, type ClassifyServerReach } from '../../shared/connection'
import type { BotAppearanceStore } from '../bot-appearance/store'
import type { SettingsFile } from '../connection/config'
import { FakeClassifyServer } from './fake-server'
import { classifyServerPrefsSource, createServerPrefsService } from './prefs'
import { cachedServerIndex } from './roster'
import {
  createRosterCache,
  parseRosterSnapshot,
  serializeRosterSnapshot,
  type CachedRosterSnapshot,
  type RosterCache,
  type RosterCacheIO,
} from './roster-cache'
import { createClassifyServerService } from './service'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

function memoryFile(initial: string | null = null): SettingsFile & { text: () => string | null } {
  let text = initial
  return { read: () => text, write: (next) => (text = next), text: () => text }
}

function memoryAppearance(initial: BotAppearanceMap = {}): BotAppearanceStore {
  let map = initial
  return {
    load: async () => map,
    async set(agentId, override) {
      const rest = Object.fromEntries(Object.entries(map).filter(([id]) => id !== agentId))
      map = override ? { ...rest, [agentId]: override } : rest
      return map
    },
  }
}

function memoryCacheIO(initial: string | null = null) {
  let text = initial
  return {
    text: () => text,
    io: {
      async read() {
        return text
      },
      async write(next: string) {
        text = next
      },
      async remove() {
        text = null
      },
    } satisfies RosterCacheIO,
  }
}

type DeviceOptions = {
  file?: ReturnType<typeof memoryFile>
  keys?: ReturnType<typeof testDevice>
  markers?: ReturnType<typeof memoryFile>
  local?: BotAppearanceStore
  cache?: RosterCache
  delay?: (attempt: number) => number
}

function openDevice(options: DeviceOptions = {}) {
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
    client: { delay: options.delay ?? (() => 5) },
    ...(options.cache ? { rosterCache: options.cache } : {}),
  })
  const prefs = createServerPrefsService({
    source: classifyServerPrefsSource(connection),
    markers,
    local,
    ...(options.cache ? { cache: options.cache } : {}),
  })
  cleanups.push(() => {
    prefs.stop()
    connection.stop()
  })
  return { connection, prefs, file, keys, markers, local }
}

function startCache(io: RosterCacheIO): RosterCache {
  return createRosterCache({ io })
}

async function startServer() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  return server
}

async function pair(server: FakeClassifyServer, device: ReturnType<typeof openDevice>) {
  device.prefs.offerLocal({ pins: [], teams: [], hidden: [] })
  const paired = await device.connection.pair({ url: server.url, code: server.issueCode() })
  expect(paired.ok).toBe(true)
}

function seededSnapshot(
  server: FakeClassifyServer,
  deviceId: string,
  overrides: Partial<CachedRosterSnapshot> = {},
): CachedRosterSnapshot {
  const reach = parseClassifyServerReach({
    kind: 'address',
    url: server.url,
  }) as ClassifyServerReach
  return {
    version: 1,
    device: deviceId,
    reach,
    dataId: server.documents.dataId,
    roster: {
      bots: [{ id: 'cached-bot', name: 'Cached Bot' }],
      teams: [],
    },
    prefs: { pins: ['cached-bot'], hidden: [] },
    ...overrides,
  }
}

describe('desktop roster cache on cold start', () => {
  it('shows cached bots, teams, pins and hidden while bot.list and prefs.get are delayed', async () => {
    const server = await startServer()
    server.createBot('lead', 'Leader')
    server.createBot('ada', 'Ada')
    server.createBot('ghost', 'Ghost')
    server.createTeam('desk', 'Desk', 'lead', ['ada'])
    server.setPins(['ada', 'lead'])
    server.setHidden(['ghost'])
    const file = memoryFile()
    const markers = memoryFile()
    const keys = testDevice()
    const firstIO = memoryCacheIO()
    const first = openDevice({ file, markers, keys, cache: startCache(firstIO.io) })
    await pair(server, first)
    await until(() => first.prefs.snapshot().synced)
    await until(() => firstIO.text() !== null)
    const deviceId = first.connection.paired()?.device ?? ''
    expect(deviceId).not.toBe('')
    const saved = parseRosterSnapshot(firstIO.text() ?? '')
    expect(saved?.roster.bots.map((bot) => bot.id)).toEqual(['lead', 'ada', 'ghost'])
    expect(saved?.roster.teams).toEqual([
      { id: 'desk', name: 'Desk', coordinatorId: 'lead', memberIds: ['lead', 'ada'] },
    ])
    expect(saved?.prefs).toEqual({ pins: ['ada', 'lead'], hidden: ['ghost'] })
    first.prefs.stop()
    first.connection.stop()

    server.hold('bot.list')
    server.hold('prefs.get')
    const requestsBefore = server.requests.length
    const secondIO = memoryCacheIO(firstIO.text())
    const cache = startCache(secondIO.io)
    const second = openDevice({ file, markers, keys, cache })
    second.prefs.offerLocal({ pins: [], teams: [], hidden: [] })
    await until(() => cache.cachedRoster() !== null)
    const cached = cache.cachedRoster()
    expect(cached?.roster).toEqual({
      bots: [
        { id: 'lead', name: 'Leader' },
        { id: 'ada', name: 'Ada' },
        { id: 'ghost', name: 'Ghost' },
      ],
      teams: [{ id: 'desk', name: 'Desk', coordinatorId: 'lead', memberIds: ['lead', 'ada'] }],
    })
    expect(cache.cachedPrefs()).toEqual({ pins: ['ada', 'lead'], hidden: ['ghost'] })
    expect(second.prefs.snapshot()).toEqual({
      synced: true,
      cached: true,
      pins: ['ada', 'lead'],
      teams: [],
      hidden: ['ghost'],
    })
    const cachedIndex = cachedServerIndex(
      cached?.roster ?? { bots: [], teams: [] },
      second.connection.view().status,
      cached?.dataId,
    )
    expect(cachedIndex.index.rosterCached).toBe(true)
    expect(cachedIndex.index.agents.map((agent) => agent.id)).toEqual(['lead', 'ada', 'ghost'])
    expect(cachedIndex.index.serverTeams?.map((team) => team.id)).toEqual(['desk'])
    expect(cachedIndex.index.server?.kind).not.toBe('connected')

    await until(
      () =>
        server.requests.slice(requestsBefore).some((request) => request.method === 'bot.list') &&
        server.requests.slice(requestsBefore).some((request) => request.method === 'prefs.get'),
    )
    expect(second.connection.roster().bots).toEqual([])
    expect(second.prefs.snapshot()).toMatchObject({ cached: true, pins: ['ada', 'lead'] })

    await second.prefs.setPins(['other'])
    await second.prefs.setHidden(['other'])
    expect(
      server.requests
        .slice(requestsBefore)
        .filter((request) => request.method.startsWith('prefs.') && request.method !== 'prefs.get'),
    ).toEqual([])
    expect(second.prefs.snapshot()).toMatchObject({ cached: true, pins: ['ada', 'lead'] })

    server.release('prefs.get')
    server.release('bot.list')
    await until(() => second.connection.view().status.kind === 'connected')
    await until(() => second.connection.roster().bots.length === 3)
    await until(() => !second.prefs.snapshot().cached && second.prefs.snapshot().synced)
    await until(() => cache.cachedRoster() === null)
    expect(second.connection.cachedRoster()).toBeNull()
    expect(second.prefs.snapshot()).toEqual({
      synced: true,
      pins: ['ada', 'lead'],
      teams: [],
      hidden: ['ghost'],
    })
    const live = cachedServerIndex(
      {
        bots: second.connection.roster().bots.map((bot) => ({ id: bot.id, name: bot.name })),
        teams: [],
      },
      second.connection.view().status,
    )
    expect(live.index.agents.map((agent) => agent.id)).toEqual(['lead', 'ada', 'ghost'])
    await until(() => {
      const stored = parseRosterSnapshot(secondIO.text() ?? '')
      return stored?.roster.bots.map((bot) => bot.id).join() === 'lead,ada,ghost'
    })
  })

  it('keeps first-run behavior on a cache miss and fetches prefs.get alongside bot.list', async () => {
    const server = await startServer()
    server.createBot('lead', 'Leader')
    server.hold('bot.list')
    server.hold('prefs.get')
    const io = memoryCacheIO(null)
    const cache = startCache(io.io)
    const device = openDevice({ cache })
    await pair(server, device)
    await until(() => device.connection.view().status.kind === 'connected')
    expect(device.connection.cachedRoster()).toBeNull()
    expect(cache.cachedRoster()).toBeNull()
    expect(device.prefs.snapshot()).toEqual({ synced: false, pins: [], teams: [], hidden: null })
    await until(
      () =>
        server.requests.some((request) => request.method === 'bot.list') &&
        server.requests.some((request) => request.method === 'prefs.get'),
    )
    server.release('prefs.get')
    server.release('bot.list')
    await until(() => device.connection.roster().bots.length === 1)
    await until(() => device.prefs.snapshot().synced)
    await until(() => parseRosterSnapshot(io.text() ?? '') !== null)
    expect(io.text()).not.toBeNull()
  })

  it('falls back without showing a cached roster when the server data identity does not match', async () => {
    const server = await startServer()
    server.createBot('old', 'Old')
    const keys = testDevice()
    const file = memoryFile()
    const firstIO = memoryCacheIO()
    const first = openDevice({ file, keys, cache: startCache(firstIO.io) })
    await pair(server, first)
    await until(() => firstIO.text() !== null)
    const deviceId = first.connection.paired()?.device ?? ''
    first.prefs.stop()
    first.connection.stop()

    server.deleteBot('old')
    server.createBot('new', 'New')
    server.setPins(['new'])
    server.documents.dataId = 'data-2'
    let resolveRead: (text: string | null) => void = () => undefined
    const staleIO: RosterCacheIO = {
      read: () =>
        new Promise((resolve) => {
          resolveRead = resolve
        }),
      write: async () => undefined,
      remove: async () => undefined,
    }
    const cache = startCache(staleIO)
    const second = openDevice({ file, keys, cache })
    await until(() => second.connection.view().status.kind === 'connected')
    expect(second.connection.hello()?.dataId).toBe('data-2')
    resolveRead(
      serializeRosterSnapshot(
        seededSnapshot(server, deviceId, {
          roster: { bots: [{ id: 'old', name: 'Old' }], teams: [] },
        }),
      ),
    )
    await cache.flush()
    expect(cache.cachedRoster()).toBeNull()
    expect(second.connection.cachedRoster()).toBeNull()
    await until(() => second.connection.roster().bots.some((bot) => bot.id === 'new'))
    expect(second.connection.roster().bots.map((bot) => bot.id)).toEqual(['new'])
  })

  it('ignores a missing server data identity and does not persist a snapshot', async () => {
    const server = await startServer()
    server.createBot('lead', 'Leader')
    server.documents.dataId = undefined as never
    const io = memoryCacheIO(null)
    const cache = startCache(io.io)
    const device = openDevice({ cache })
    await pair(server, device)
    await until(() => device.connection.view().status.kind === 'connected')
    await until(() => device.connection.roster().bots.length === 1)
    await cache.flush()
    expect(device.connection.cachedRoster()).toBeNull()
    expect(io.text()).toBeNull()
  })
})

describe('desktop roster cache isolation and invalidation', () => {
  it('clears the cache on unpair and never flashes old server items after a switch', async () => {
    const firstServer = await startServer()
    firstServer.createBot('old', 'Old Server Bot')
    firstServer.createBot('mate', 'Old Mate')
    firstServer.createTeam('old-team', 'Old Team', 'old', ['mate'])
    const file = memoryFile()
    const markers = memoryFile()
    const keys = testDevice()
    const io = memoryCacheIO()
    const first = openDevice({ file, markers, keys, cache: startCache(io.io) })
    await pair(firstServer, first)
    await until(() => io.text() !== null)
    first.prefs.stop()
    first.connection.stop()

    const secondServer = await startServer()
    secondServer.createBot('new', 'New Server Bot')
    secondServer.hold('bot.list')
    const switchedFile = memoryFile(null)
    const switchedIO = memoryCacheIO(io.text())
    const switchedCache = startCache(switchedIO.io)
    const shown: string[] = []
    switchedCache.onChange(() => {
      const cached = switchedCache.cachedRoster()
      for (const bot of cached?.roster.bots ?? []) shown.push(bot.id)
    })
    const switched = openDevice({
      file: switchedFile,
      markers,
      keys,
      cache: switchedCache,
      local: memoryAppearance(),
    })
    await pair(secondServer, switched)
    expect(switchedCache.cachedRoster()).toBeNull()
    expect(switched.connection.cachedRoster()).toBeNull()
    secondServer.release('bot.list')
    await until(() => switched.connection.roster().bots.some((bot) => bot.id === 'new'))
    expect(switched.connection.roster().bots.map((bot) => bot.id)).toEqual(['new'])
    expect(switchedIO.text()).not.toContain('Old Server Bot')
    expect(shown).not.toContain('old')
    expect(shown).not.toContain('mate')

    await switched.connection.remove()
    await switchedCache.flush()
    expect(switchedIO.text()).toBeNull()
    expect(switchedCache.cachedRoster()).toBeNull()
    expect(switched.connection.cachedRoster()).toBeNull()
  })

  it('discards a cached file from another pairing or address on restart', async () => {
    const server = await startServer()
    server.createBot('lead', 'Leader')
    const keys = testDevice()
    const file = memoryFile()
    const firstIO = memoryCacheIO()
    const first = openDevice({ file, keys, cache: startCache(firstIO.io) })
    await pair(server, first)
    await until(() => firstIO.text() !== null)
    const deviceId = first.connection.paired()?.device ?? ''
    first.prefs.stop()
    first.connection.stop()

    const otherReach = serializeRosterSnapshot(
      seededSnapshot(server, deviceId, {
        reach: { kind: 'address', url: 'wss://other.example.com' },
        roster: { bots: [{ id: 'foreign', name: 'Foreign' }], teams: [] },
      }),
    )
    const foreignIO = memoryCacheIO(otherReach)
    const cache = startCache(foreignIO.io)
    const second = openDevice({ file, keys, cache })
    await until(() => second.connection.view().status.kind === 'connected')
    await cache.flush()
    expect(cache.cachedRoster()).toBeNull()
    expect(second.connection.cachedRoster()).toBeNull()
    expect(foreignIO.text()).toBeNull()

    const otherDevice = serializeRosterSnapshot(
      seededSnapshot(server, 'device-other', {
        roster: { bots: [{ id: 'foreign', name: 'Foreign' }], teams: [] },
      }),
    )
    const deviceIO = memoryCacheIO(otherDevice)
    const deviceCache = startCache(deviceIO.io)
    const third = openDevice({ file, keys, cache: deviceCache })
    await until(() => third.connection.view().status.kind === 'connected')
    await deviceCache.flush()
    expect(deviceCache.cachedRoster()).toBeNull()
    expect(deviceIO.text()).toBeNull()
  })

  it('does not migrate cached pins, hidden ids or teams into the server', async () => {
    const server = await startServer()
    server.createBot('lead', 'Leader')
    server.createBot('ada', 'Ada')
    server.setPins(['lead'])
    server.setHidden([])
    const keys = testDevice()
    const deviceId = server.addDevice(keys.publicKey)
    const serverReach = parseClassifyServerReach({ kind: 'address', url: server.url })
    expect(serverReach).not.toBeNull()
    const pairingFile = memoryFile(
      JSON.stringify({
        version: 3,
        server: {
          reach: serverReach,
          reaches: [serverReach],
          device: deviceId,
          previous: null,
          handover: null,
        },
      }),
    )
    const markers = memoryFile()
    const io = memoryCacheIO(
      serializeRosterSnapshot(
        seededSnapshot(server, deviceId, {
          prefs: { pins: ['ada'], hidden: ['ada', 'lead'] },
        }),
      ),
    )
    const cache = startCache(io.io)
    const device = openDevice({ file: pairingFile, keys, markers, cache })
    await until(() => device.prefs.snapshot().cached === true)
    await until(() => device.connection.view().status.kind === 'connected')
    expect(device.prefs.snapshot().pins).toEqual(['ada'])
    expect(device.prefs.snapshot().hidden).toEqual(['ada', 'lead'])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(server.prefs().pins).toEqual(['lead'])
    expect(
      server.requests.filter(
        (request) => request.method.startsWith('prefs.') && request.method !== 'prefs.get',
      ),
    ).toEqual([])
    device.prefs.offerLocal({ pins: ['local'], teams: [], hidden: ['local-hidden'] })
    await until(() => markers.text() !== null)
    await until(() => device.prefs.snapshot().synced && !device.prefs.snapshot().cached)
    expect(server.prefs().pins).toEqual(['lead', 'local'])
    expect(server.prefs().hidden).toEqual(['local-hidden'])
    expect(server.prefs().pins).not.toContain('ada')
    expect(server.prefs().hidden).not.toContain('ada')
    expect(io.text()).not.toBeNull()
  })

  it('clears the cache and reloads the roster when the server data identity changes on reconnect', async () => {
    const server = await startServer()
    server.createBot('old', 'Old')
    const io = memoryCacheIO()
    const cache = startCache(io.io)
    const device = openDevice({ cache })
    await pair(server, device)
    await until(() => parseRosterSnapshot(io.text() ?? '')?.dataId === 'data-1')
    server.deleteBot('old')
    server.createBot('next', 'Next')
    server.setPins(['next'])
    server.documents.dataId = 'data-2'
    server.cut()
    await until(
      () =>
        device.connection.hello()?.dataId === 'data-2' &&
        device.connection.roster().bots.length > 0,
    )
    await until(
      () =>
        device.connection
          .roster()
          .bots.map((bot) => bot.id)
          .join() === 'next',
    )
    await until(() => parseRosterSnapshot(io.text() ?? '')?.dataId === 'data-2')
    expect(device.connection.roster().bots.map((bot) => bot.id)).toEqual(['next'])
    expect(parseRosterSnapshot(io.text() ?? '')?.roster.bots).toEqual([
      { id: 'next', name: 'Next' },
    ])
    expect(io.text()).not.toContain('Old')
  })

  it('updates the cached snapshot from live events and restores it on the next start', async () => {
    const server = await startServer()
    server.createBot('lead', 'Leader')
    server.createBot('ada', 'Ada')
    const io = memoryCacheIO()
    const cache = startCache(io.io)
    const file = memoryFile()
    const markers = memoryFile()
    const keys = testDevice()
    const device = openDevice({ file, markers, keys, cache })
    await pair(server, device)
    await until(() => cache.cachedRoster() === null && io.text() !== null)
    server.createBot('new', 'New Bot')
    await until(() => device.connection.roster().bots.length === 3)
    await until(() => {
      const stored = parseRosterSnapshot(io.text() ?? '')
      return stored?.roster.bots.some((bot) => bot.id === 'new') === true
    })
    expect(storedBots(io.text())).toEqual(['lead', 'ada', 'new'])
    device.prefs.stop()
    device.connection.stop()

    server.hold('bot.list')
    const nextCache = startCache(io.io)
    const next = openDevice({ file, markers, keys, cache: nextCache })
    await until(() => nextCache.cachedRoster() !== null)
    expect(next.connection.cachedRoster()?.roster.bots.map((bot) => bot.id)).toEqual([
      'lead',
      'ada',
      'new',
    ])
    server.release('bot.list')
  })
})

function storedBots(text: string | null): string[] {
  return parseRosterSnapshot(text ?? '')?.roster.bots.map((bot) => bot.id) ?? []
}
