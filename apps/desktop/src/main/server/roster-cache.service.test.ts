import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotAppearanceMap } from '../../shared/bot-appearance'
import { parseClassifyServerReach, type ClassifyServerReach } from '../../shared/connection'
import type { BotAppearanceStore } from '../bot-appearance/store'
import type { SettingsFile } from '../connection/config'
import { FakeClassifyServer } from './fake-server'
import { fileRosterCache } from './roster-cache'
import { classifyServerPrefsSource, createServerPrefsService } from './prefs'
import { cachedServerIndex } from './roster'
import {
  createRosterCache,
  parseRosterSnapshot,
  rosterCacheFileName,
  serializeRosterSnapshot,
  type CachedRosterSnapshot,
  type RosterCache,
  type RosterCacheIO,
  type RosterCacheScope,
} from './roster-cache'
import { createClassifyServerService } from './service'
import { testDevice } from './test-device'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

const SAVED_AT = '2027-01-01T00:00:00.000Z'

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

async function tempCacheDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'classify-roster-service-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function startCache(dir: string): RosterCache {
  return createRosterCache({ io: fileRosterCache(dir), now: () => SAVED_AT })
}

function startCacheWith(io: RosterCacheIO): RosterCache {
  return createRosterCache({ io, now: () => SAVED_AT })
}

async function cacheText(dir: string, scope: RosterCacheScope): Promise<string | null> {
  try {
    return await readFile(join(dir, rosterCacheFileName(scope)), 'utf8')
  } catch {
    return null
  }
}

async function storedSnapshot(
  dir: string,
  scope: RosterCacheScope,
): Promise<CachedRosterSnapshot | null> {
  return parseRosterSnapshot((await cacheText(dir, scope)) ?? '')
}

async function untilSnapshot(
  dir: string,
  scope: RosterCacheScope,
  check: (snapshot: CachedRosterSnapshot) => boolean,
): Promise<CachedRosterSnapshot> {
  let found: CachedRosterSnapshot | null = null
  await vi.waitFor(async () => {
    found = await storedSnapshot(dir, scope)
    expect(found).not.toBeNull()
    if (found !== null) expect(check(found)).toBe(true)
  })
  if (found === null) throw new Error('no roster cache snapshot')
  return found
}

async function cacheEntries(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort()
  } catch {
    return []
  }
}

function scopeOf(server: FakeClassifyServer, deviceId: string): RosterCacheScope {
  return {
    device: deviceId,
    reach: parseClassifyServerReach({ kind: 'address', url: server.url }) as ClassifyServerReach,
  }
}

function seededSnapshot(
  server: FakeClassifyServer,
  overrides: Partial<CachedRosterSnapshot> = {},
): CachedRosterSnapshot {
  return {
    version: 1,
    savedAt: SAVED_AT,
    dataId: server.documents.dataId,
    roster: {
      bots: [{ id: 'cached-bot', name: 'Cached Bot' }],
      teams: [],
    },
    prefs: { pins: ['cached-bot'], hidden: [] },
    ...overrides,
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
    const dir = await tempCacheDir()
    const first = openDevice({ file, markers, keys, cache: startCache(dir) })
    await pair(server, first)
    await until(() => first.prefs.snapshot().synced)
    const deviceId = first.connection.paired()?.device ?? ''
    expect(deviceId).not.toBe('')
    const scope = scopeOf(server, deviceId)
    const saved = await untilSnapshot(dir, scope, () => true)
    expect(saved.dataId).toBe(server.documents.dataId)
    expect(saved.roster.bots.map((bot) => bot.id)).toEqual(['lead', 'ada', 'ghost'])
    expect(saved.roster.teams).toEqual([
      { id: 'desk', name: 'Desk', coordinatorId: 'lead', memberIds: ['lead', 'ada'] },
    ])
    expect(saved.prefs).toEqual({ pins: ['ada', 'lead'], hidden: ['ghost'] })
    const storedText = (await cacheText(dir, scope)) ?? ''
    expect(storedText).not.toContain(server.url)
    expect(storedText).not.toContain(deviceId)
    expect(await cacheEntries(dir)).toEqual([rosterCacheFileName(scope)])
    first.prefs.stop()
    first.connection.stop()

    server.hold('bot.list')
    server.hold('prefs.get')
    const requestsBefore = server.requests.length
    const cache = startCache(dir)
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
    await untilSnapshot(
      dir,
      scope,
      (snapshot) => snapshot.roster.bots.map((bot) => bot.id).join() === 'lead,ada,ghost',
    )
  })

  it('keeps first-run behavior on a cache miss and fetches prefs.get alongside bot.list', async () => {
    const server = await startServer()
    server.createBot('lead', 'Leader')
    server.hold('bot.list')
    server.hold('prefs.get')
    const dir = await tempCacheDir()
    const cache = startCache(dir)
    const device = openDevice({ cache })
    await pair(server, device)
    await until(() => device.connection.view().status.kind === 'connected')
    expect(device.connection.cachedRoster()).toBeNull()
    expect(cache.cachedRoster()).toBeNull()
    expect(device.prefs.snapshot()).toEqual({ synced: false, pins: [], teams: [], hidden: null })
    const scope = scopeOf(server, device.connection.paired()?.device ?? '')
    expect(await cacheEntries(dir)).toEqual([])
    await until(
      () =>
        server.requests.some((request) => request.method === 'bot.list') &&
        server.requests.some((request) => request.method === 'prefs.get'),
    )
    server.release('prefs.get')
    server.release('bot.list')
    await until(() => device.connection.roster().bots.length === 1)
    await until(() => device.prefs.snapshot().synced)
    await untilSnapshot(dir, scope, (snapshot) => snapshot.roster.bots.length === 1)
  })

  it('falls back without showing a cached roster when the server data identity does not match', async () => {
    const server = await startServer()
    server.createBot('old', 'Old')
    const keys = testDevice()
    const file = memoryFile()
    const dir = await tempCacheDir()
    const first = openDevice({ file, keys, cache: startCache(dir) })
    await pair(server, first)
    const deviceId = first.connection.paired()?.device ?? ''
    const scope = scopeOf(server, deviceId)
    await untilSnapshot(dir, scope, () => true)
    first.prefs.stop()
    first.connection.stop()

    server.deleteBot('old')
    server.createBot('new', 'New')
    server.setPins(['new'])
    server.documents.dataId = 'data-2'
    let releaseRead: (text: string | null) => void = () => undefined
    let readStarted = false
    const fileIO = fileRosterCache(dir)
    const staleIO: RosterCacheIO = {
      read: () => {
        readStarted = true
        return new Promise((resolve) => {
          releaseRead = resolve
        })
      },
      write: (name, text) => fileIO.write(name, text),
      remove: (name) => fileIO.remove(name),
      clear: () => fileIO.clear(),
    }
    const cache = startCacheWith(staleIO)
    const second = openDevice({ file, keys, cache })
    await until(() => second.connection.view().status.kind === 'connected')
    expect(second.connection.hello()?.dataId).toBe('data-2')
    await vi.waitFor(() => expect(readStarted).toBe(true))
    releaseRead(
      serializeRosterSnapshot(
        seededSnapshot(server, {
          dataId: 'data-1',
          roster: { bots: [{ id: 'old', name: 'Old' }], teams: [] },
        }),
      ),
    )
    await cache.flush()
    expect(cache.cachedRoster()).toBeNull()
    expect(second.connection.cachedRoster()).toBeNull()
    expect(await cacheText(dir, scope)).toBeNull()
    await until(() => second.connection.roster().bots.some((bot) => bot.id === 'new'))
    expect(second.connection.roster().bots.map((bot) => bot.id)).toEqual(['new'])
  })

  it('ignores a missing server data identity and does not persist a snapshot', async () => {
    const server = await startServer()
    server.createBot('lead', 'Leader')
    server.documents.dataId = undefined as never
    const dir = await tempCacheDir()
    const cache = startCache(dir)
    const device = openDevice({ cache })
    await pair(server, device)
    await until(() => device.connection.view().status.kind === 'connected')
    await until(() => device.connection.roster().bots.length === 1)
    await cache.flush()
    expect(device.connection.cachedRoster()).toBeNull()
    expect(cache.cachedRoster()).toBeNull()
    expect(await cacheEntries(dir)).toEqual([])
  })

  it('does not serve cached roster or prefs when hello has no data identity', async () => {
    const server = await startServer()
    server.createBot('lead', 'Leader')
    server.setPins(['lead'])
    server.setHidden([])
    const keys = testDevice()
    const deviceId = server.addDevice(keys.publicKey)
    const serverReach = parseClassifyServerReach({
      kind: 'address',
      url: server.url,
    }) as ClassifyServerReach
    const scope: RosterCacheScope = { device: deviceId, reach: serverReach }
    const dir = await tempCacheDir()
    await fileRosterCache(dir).write(
      rosterCacheFileName(scope),
      serializeRosterSnapshot(
        seededSnapshot(server, {
          prefs: { pins: ['cached-bot'], hidden: [] },
        }),
      ),
    )
    server.documents.dataId = undefined as never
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
    const cache = startCache(dir)
    const device = openDevice({ file: pairingFile, keys, markers: memoryFile(), cache })
    await until(() => device.connection.view().status.kind === 'connected')
    await cache.flush()
    expect(cache.cachedRoster()).toBeNull()
    expect(cache.cachedPrefs()).toBeNull()
    expect(device.connection.cachedRoster()).toBeNull()
    expect(device.prefs.snapshot().cached).not.toBe(true)
    expect(await cacheText(dir, scope)).toBeNull()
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
    const dir = await tempCacheDir()
    const first = openDevice({ file, markers, keys, cache: startCache(dir) })
    await pair(firstServer, first)
    const firstDevice = first.connection.paired()?.device ?? ''
    const oldScope = scopeOf(firstServer, firstDevice)
    await untilSnapshot(dir, oldScope, () => true)
    first.prefs.stop()
    first.connection.stop()

    const secondServer = await startServer()
    secondServer.createBot('new', 'New Server Bot')
    secondServer.hold('bot.list')
    const switchedFile = memoryFile(null)
    const switchedCache = startCache(dir)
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
    await vi.waitFor(async () => expect(await cacheText(dir, oldScope)).toBeNull())
    secondServer.release('bot.list')
    await until(() => switched.connection.roster().bots.some((bot) => bot.id === 'new'))
    expect(switched.connection.roster().bots.map((bot) => bot.id)).toEqual(['new'])
    const newScope = scopeOf(secondServer, switched.connection.paired()?.device ?? '')
    const stored = await untilSnapshot(dir, newScope, () => true)
    expect(stored.roster.bots.map((bot) => bot.id)).toEqual(['new'])
    expect((await cacheText(dir, newScope)) ?? '').not.toContain('Old Server Bot')
    expect(shown).not.toContain('old')
    expect(shown).not.toContain('mate')

    await switched.connection.remove()
    await switchedCache.flush()
    expect(await cacheEntries(dir)).toEqual([])
    expect(switchedCache.cachedRoster()).toBeNull()
    expect(switched.connection.cachedRoster()).toBeNull()
  })

  it('never applies foreign address, device or legacy cache files on restart and cleans them on unpair', async () => {
    const server = await startServer()
    server.createBot('lead', 'Leader')
    const keys = testDevice()
    const deviceId = server.addDevice(keys.publicKey)
    const serverReach = parseClassifyServerReach({
      kind: 'address',
      url: server.url,
    }) as ClassifyServerReach
    const dir = await tempCacheDir()
    const io = fileRosterCache(dir)
    const foreignReach: RosterCacheScope = {
      device: deviceId,
      reach: { kind: 'address', url: 'wss://other.example.com' },
    }
    const foreignDevice: RosterCacheScope = { device: 'device-other', reach: serverReach }
    for (const foreign of [foreignReach, foreignDevice]) {
      await io.write(
        rosterCacheFileName(foreign),
        serializeRosterSnapshot(
          seededSnapshot(server, {
            roster: { bots: [{ id: 'foreign', name: 'Foreign' }], teams: [] },
          }),
        ),
      )
    }
    await io.write(
      'roster.json',
      JSON.stringify({
        version: 1,
        device: deviceId,
        reach: serverReach,
        dataId: server.documents.dataId,
        roster: { bots: [{ id: 'legacy', name: 'Legacy' }], teams: [] },
        prefs: { pins: [], hidden: [] },
      }),
    )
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
    const cache = startCache(dir)
    const device = openDevice({ file: pairingFile, keys, markers: memoryFile(), cache })
    await until(() => device.connection.view().status.kind === 'connected')
    await cache.flush()
    expect(cache.cachedRoster()).toBeNull()
    expect(cache.cachedPrefs()).toBeNull()
    expect(device.connection.cachedRoster()).toBeNull()
    expect(await cacheText(dir, scopeOf(server, deviceId))).toBeNull()

    await device.connection.remove()
    await cache.flush()
    expect(await cacheEntries(dir)).toEqual([])
  })

  it('discards the old address scope on move and writes the new scope only', async () => {
    const server = await startServer()
    server.createBot('lead', 'Leader')
    server.setPins(['lead'])
    server.setHidden([])
    const dir = await tempCacheDir()
    const file = memoryFile()
    const markers = memoryFile()
    const keys = testDevice()
    const cache = startCache(dir)
    const device = openDevice({ file, markers, keys, cache })
    await pair(server, device)
    await until(() => device.prefs.snapshot().synced)
    const deviceId = device.connection.paired()?.device ?? ''
    const oldScope = scopeOf(server, deviceId)
    await untilSnapshot(dir, oldScope, () => true)
    expect(await cacheText(dir, oldScope)).not.toBeNull()

    const movedReach: ClassifyServerReach = { kind: 'address', url: `${server.url}/moved` }
    const moved = await device.connection.move(movedReach)
    expect(moved.ok).toBe(true)
    await until(() => device.connection.view().status.kind === 'connected')
    await until(() => device.connection.roster().bots.length === 1)
    const newScope: RosterCacheScope = { device: deviceId, reach: movedReach }
    await vi.waitFor(async () => expect(await cacheText(dir, oldScope)).toBeNull())
    const stored = await untilSnapshot(
      dir,
      newScope,
      (snapshot) => snapshot.roster.bots.length === 1,
    )
    expect(stored.roster.bots.map((bot) => bot.id)).toEqual(['lead'])
    expect(stored.prefs.pins).toEqual(['lead'])
    expect(await cacheEntries(dir)).toEqual([rosterCacheFileName(newScope)])
  })

  it('keeps the cached roster when a connection only learns a key reach', async () => {
    const server = await startServer()
    server.connectInfo = {
      server: 'abcdefghijklmnopqrstuvwxyz',
      publicKey: 'MCowBQYDK2VwAyEA',
      relays: ['https://relay.example.com'],
    }
    server.createBot('lead', 'Leader')
    server.setPins(['lead'])
    const file = memoryFile()
    const markers = memoryFile()
    const keys = testDevice()
    const dir = await tempCacheDir()
    const device = openDevice({ file, markers, keys, cache: startCache(dir) })
    await pair(server, device)
    await until(() => device.prefs.snapshot().synced)
    const deviceId = device.connection.paired()?.device ?? ''
    const scope = scopeOf(server, deviceId)
    await untilSnapshot(dir, scope, () => true)
    await until(() => {
      try {
        const stored = JSON.parse(file.read() ?? '{}') as {
          server?: { reaches?: { kind?: string }[] }
        }
        return stored.server?.reaches?.some((reach) => reach.kind === 'key') === true
      } catch {
        return false
      }
    })
    expect(device.connection.paired()?.reach).toEqual(scope.reach)
    expect(await cacheEntries(dir)).toEqual([rosterCacheFileName(scope)])
    device.prefs.stop()
    device.connection.stop()

    server.hold('bot.list')
    const nextCache = startCache(dir)
    const next = openDevice({ file, markers, keys, cache: nextCache })
    await until(() => nextCache.cachedRoster() !== null)
    expect(nextCache.cachedRoster()?.roster.bots).toEqual([{ id: 'lead', name: 'Leader' }])
    expect(next.connection.paired()?.reach).toEqual(scope.reach)
    server.release('bot.list')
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
    const scope: RosterCacheScope = {
      device: deviceId,
      reach: serverReach as ClassifyServerReach,
    }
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
    const dir = await tempCacheDir()
    await writeFile(
      join(dir, rosterCacheFileName(scope)),
      serializeRosterSnapshot(
        seededSnapshot(server, {
          prefs: { pins: ['ada'], hidden: ['ada', 'lead'] },
        }),
      ),
      { mode: 0o600 },
    )
    const cache = startCache(dir)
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
    await untilSnapshot(dir, scope, (snapshot) => snapshot.prefs.pins.join() === 'lead,local')
  })

  it('clears the cache and reloads the roster when the server data identity changes on reconnect', async () => {
    const server = await startServer()
    server.createBot('old', 'Old')
    const dir = await tempCacheDir()
    const cache = startCache(dir)
    const device = openDevice({ cache })
    await pair(server, device)
    const scope = scopeOf(server, device.connection.paired()?.device ?? '')
    await untilSnapshot(dir, scope, (snapshot) => snapshot.dataId === 'data-1')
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
    await untilSnapshot(dir, scope, (snapshot) => snapshot.dataId === 'data-2')
    expect(device.connection.roster().bots.map((bot) => bot.id)).toEqual(['next'])
    expect((await storedSnapshot(dir, scope))?.roster.bots).toEqual([{ id: 'next', name: 'Next' }])
    expect((await cacheText(dir, scope)) ?? '').not.toContain('Old')
  })

  it('updates the cached snapshot from live events and restores it on the next start', async () => {
    const server = await startServer()
    server.createBot('lead', 'Leader')
    server.createBot('ada', 'Ada')
    const dir = await tempCacheDir()
    const cache = startCache(dir)
    const file = memoryFile()
    const markers = memoryFile()
    const keys = testDevice()
    const device = openDevice({ file, markers, keys, cache })
    await pair(server, device)
    const scope = scopeOf(server, device.connection.paired()?.device ?? '')
    await untilSnapshot(dir, scope, () => true)
    expect(cache.cachedRoster()).toBeNull()
    server.createBot('new', 'New Bot')
    await until(() => device.connection.roster().bots.length === 3)
    await untilSnapshot(dir, scope, (snapshot) =>
      snapshot.roster.bots.some((bot) => bot.id === 'new'),
    )
    expect((await storedSnapshot(dir, scope))?.roster.bots.map((bot) => bot.id)).toEqual([
      'lead',
      'ada',
      'new',
    ])
    device.prefs.stop()
    device.connection.stop()

    server.hold('bot.list')
    const nextCache = startCache(dir)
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
