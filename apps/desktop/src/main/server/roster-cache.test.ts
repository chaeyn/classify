import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Bot, Conversation } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it } from 'vitest'
import type { ClassifyServerReach } from '../../shared/connection'
import {
  cachedPrefsFromLive,
  cachedRosterFromLive,
  createRosterCache,
  fileRosterCache,
  parseRosterSnapshot,
  ROSTER_CACHE_VERSION,
  rosterCacheFileName,
  serializeRosterSnapshot,
  type CachedRosterSnapshot,
  type RosterCacheIO,
  type RosterCacheScope,
} from './roster-cache'

const REACH: ClassifyServerReach = { kind: 'address', url: 'wss://example.com' }
const SCOPE: RosterCacheScope = { device: 'device-a', reach: REACH }
const NOW = '2027-01-01T00:00:00.000Z'

function bot(id: string, name = `Bot ${id}`): Bot {
  return {
    id,
    name,
    appearance: { emoji: '🧭', role: 'Private role', color: '#123456', avatar: 'star' },
    orchestrator: true,
    chain: [{ account: 'work', model: 'secret-model' }],
    effort: 'high',
    permission: 'full',
    allowlist: ['secret/path'],
    device: 'device-secret',
    createdAt: '2026-01-01T00:00:00.000Z',
    builtIn: 'designer',
    handoff: 'ask',
    approvalMinutes: 10,
  }
}

function conversation(
  id: string,
  botId: string,
  kind: Conversation['kind'],
  extra: Partial<Conversation> = {},
): Conversation {
  return {
    id,
    bot: botId,
    kind,
    title: kind === 'team' ? 'Desk' : null,
    model: null,
    effort: null,
    permission: null,
    lastSeq: 0,
    readSeq: 0,
    unread: 0,
    preview: 'Private preview text',
    lastAt: '2026-01-02T03:04:05.000Z',
    ...extra,
  }
}

const team = conversation('desk', 'lead', 'team', {
  preview: 'Private team preview',
  members: [
    { bot: 'lead', role: 'leader' },
    { bot: 'ada', role: 'member' },
  ],
  seats: [{ bot: 'ada', conversation: 'seat-ada' }],
})

function liveRoster() {
  return {
    bots: [bot('lead', 'Leader'), bot('ada', 'Ada')],
    conversations: [
      conversation('lead-main', 'lead', 'main'),
      conversation('ada-main', 'ada', 'main'),
      team,
    ],
  }
}

function snapshot(overrides: Partial<CachedRosterSnapshot> = {}): CachedRosterSnapshot {
  return {
    version: ROSTER_CACHE_VERSION,
    savedAt: NOW,
    dataId: 'data-1',
    roster: cachedRosterFromLive(liveRoster()),
    prefs: { pins: ['ada', 'lead'], hidden: ['lead'] },
    ...overrides,
  }
}

function memoryIO(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial))
  return {
    files,
    text: (name: string) => files.get(name) ?? null,
    names: () => [...files.keys()].sort(),
    io: {
      async read(name: string) {
        return files.get(name) ?? null
      },
      async write(name: string, text: string) {
        files.set(name, text)
      },
      async remove(name: string) {
        files.delete(name)
      },
      async clear() {
        files.clear()
      },
    } satisfies RosterCacheIO,
  }
}

function seedText(overrides: Partial<CachedRosterSnapshot> = {}): string {
  return serializeRosterSnapshot(snapshot(overrides))
}

function seededFiles(
  scope: RosterCacheScope = SCOPE,
  overrides: Partial<CachedRosterSnapshot> = {},
): Record<string, string> {
  return { [rosterCacheFileName(scope)]: seedText(overrides) }
}

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

describe('cached roster snapshot', () => {
  it('serializes only the allowlisted sidebar metadata and preserves order', () => {
    const live = liveRoster()
    const cached = cachedRosterFromLive(live)
    expect(cached).toEqual({
      bots: [
        { id: 'lead', name: 'Leader' },
        { id: 'ada', name: 'Ada' },
      ],
      teams: [{ id: 'desk', name: 'Desk', coordinatorId: 'lead', memberIds: ['lead', 'ada'] }],
    })
    const text = serializeRosterSnapshot(
      snapshot({ roster: cached, prefs: cachedPrefsFromLive({ pins: ['ada'], hidden: ['lead'] }) }),
    )
    const parsed = JSON.parse(text) as Record<string, unknown>
    expect(Object.keys(parsed).sort()).toEqual(['dataId', 'prefs', 'roster', 'savedAt', 'version'])
    expect(Object.keys(parsed.roster as object).sort()).toEqual(['bots', 'teams'])
    expect(Object.keys((parsed.roster as { bots: object[] }).bots[0] as object).sort()).toEqual([
      'id',
      'name',
    ])
    expect(Object.keys((parsed.roster as { teams: object[] }).teams[0] as object).sort()).toEqual([
      'coordinatorId',
      'id',
      'memberIds',
      'name',
    ])
    for (const secret of [
      'Private role',
      'secret-model',
      'secret/path',
      'device-secret',
      'device-a',
      'wss://example.com',
      'Private preview text',
      'Private team preview',
      'seat-ada',
      'appearance',
      'approvalMinutes',
      'handoff',
      'orchestrator',
    ]) {
      expect(text).not.toContain(secret)
    }
    expect(parseRosterSnapshot(text)).toEqual(
      snapshot({
        roster: cached,
        prefs: cachedPrefsFromLive({ pins: ['ada'], hidden: ['lead'] }),
      }),
    )
  })

  it('round-trips pins and hidden ids in order, including a null hidden list', () => {
    const withHidden = snapshot({ prefs: { pins: ['ada'], hidden: ['lead', 'ada'] } })
    expect(parseRosterSnapshot(serializeRosterSnapshot(withHidden))).toEqual(withHidden)
    const withoutHidden = snapshot({ prefs: { pins: ['lead'], hidden: null } })
    expect(parseRosterSnapshot(serializeRosterSnapshot(withoutHidden))).toEqual(withoutHidden)
  })

  it('rejects corrupt, older, newer, oversized and extra-field snapshots', () => {
    expect(parseRosterSnapshot('not json')).toBeNull()
    expect(parseRosterSnapshot('[]')).toBeNull()
    const valid = snapshot()
    expect(
      parseRosterSnapshot(serializeRosterSnapshot(valid).replace('"version":1', '"version":2')),
    ).toBeNull()
    expect(
      parseRosterSnapshot(serializeRosterSnapshot(valid).replace('"version":1', '"version":0')),
    ).toBeNull()
    expect(
      parseRosterSnapshot(serializeRosterSnapshot(valid).replace('"dataId"', '"extra":1,"dataId"')),
    ).toBeNull()
    expect(
      parseRosterSnapshot(
        serializeRosterSnapshot(valid).replace('"dataId"', '"device":"device-a","dataId"'),
      ),
    ).toBeNull()
    expect(
      parseRosterSnapshot(
        serializeRosterSnapshot(valid).replace(
          '"dataId"',
          '"reach":{"kind":"address","url":"wss://example.com"},"dataId"',
        ),
      ),
    ).toBeNull()
    const extraBot = serializeRosterSnapshot(valid).replace(
      '"name":"Leader"',
      '"name":"Leader","preview":"secret"',
    )
    expect(parseRosterSnapshot(extraBot)).toBeNull()
    expect(parseRosterSnapshot('x'.repeat(300 * 1024))).toBeNull()
    expect(
      parseRosterSnapshot(
        serializeRosterSnapshot({
          ...valid,
          dataId: '',
        }),
      ),
    ).toBeNull()
    expect(
      parseRosterSnapshot(
        serializeRosterSnapshot({
          ...valid,
          savedAt: 'yesterday',
        }),
      ),
    ).toBeNull()
    expect(
      parseRosterSnapshot(
        JSON.stringify({
          version: 1,
          device: 'device-a',
          reach: { kind: 'address', url: 'wss://example.com' },
          dataId: 'data-1',
          roster: valid.roster,
          prefs: valid.prefs,
        }),
      ),
    ).toBeNull()
    expect(
      parseRosterSnapshot(
        serializeRosterSnapshot({
          ...valid,
          roster: {
            ...valid.roster,
            teams: [
              {
                id: 'desk',
                name: 'Desk',
                coordinatorId: 'lead',
                memberIds: ['lead', 'missing'],
              },
            ],
          },
        }),
      ),
    ).toBeNull()
    const duplicated = JSON.parse(serializeRosterSnapshot(valid)) as Record<string, unknown>
    ;(duplicated.prefs as { pins: string[] }).pins = ['lead', 'lead']
    expect(parseRosterSnapshot(JSON.stringify(duplicated))).toBeNull()
    const withoutTimestamp = JSON.parse(serializeRosterSnapshot(valid)) as Record<string, unknown>
    delete withoutTimestamp.savedAt
    expect(parseRosterSnapshot(JSON.stringify(withoutTimestamp))).toBeNull()
  })

  it('names files by a hash of the canonical reach and device id only', () => {
    expect(rosterCacheFileName(SCOPE)).toMatch(/^roster-[0-9a-f]{64}\.json$/)
    const keyReach: ClassifyServerReach = {
      kind: 'key',
      server: 'server-example',
      publicKey: 'public-key-example',
      relays: ['https://relay.example.com'],
    }
    const scopes: RosterCacheScope[] = [
      { device: 'device-a', reach: { kind: 'address', url: 'wss://example.com/ws?token=secret' } },
      { device: 'device-a', reach: { kind: 'ssh', host: 'test-box.example.com', port: 8787 } },
      { device: 'device-a', reach: keyReach },
    ]
    const names = scopes.map((scope) => rosterCacheFileName(scope))
    expect(new Set(names).size).toBe(scopes.length)
    for (const [index, name] of names.entries()) {
      expect(name).toMatch(/^roster-[0-9a-f]{64}\.json$/)
      const scope = scopes[index] as RosterCacheScope
      const secrets = [
        scope.device,
        scope.reach.kind === 'address'
          ? scope.reach.url
          : scope.reach.kind === 'ssh'
            ? scope.reach.host
            : scope.reach.publicKey,
        'example.com',
        'relay',
        'secret',
      ]
      for (const secret of secrets) expect(name).not.toContain(secret)
    }
    expect(
      rosterCacheFileName({
        device: 'device-a',
        reach: { ...REACH, url: 'wss://other.example.com' },
      }),
    ).not.toBe(rosterCacheFileName(SCOPE))
    expect(rosterCacheFileName({ device: 'device-b', reach: REACH })).not.toBe(
      rosterCacheFileName(SCOPE),
    )
    expect(
      rosterCacheFileName({
        device: 'device-a',
        reach: {
          kind: 'key',
          server: 'server-example',
          publicKey: 'public-key-example',
          relays: ['https://relay-two.example.com'],
        },
      }),
    ).not.toBe(names[2])
  })

  it('writes cache files atomically and removes them', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'classify-roster-cache-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const folder = join(dir, 'nested')
    const name = rosterCacheFileName(SCOPE)
    const io = fileRosterCache(folder)
    expect(await io.read(name)).toBeNull()
    await io.write(name, 'first')
    await io.write(name, 'second')
    expect(await readFile(join(folder, name), 'utf8')).toBe('second')
    expect((await stat(join(folder, name))).mode & 0o777).toBe(0o600)
    expect(await readdir(folder)).toEqual([name])
    await io.remove(name)
    expect(await io.read(name)).toBeNull()
    await io.remove(name)
    await io.write(name, 'third')
    await io.write('roster-other.json', 'fourth')
    await io.clear()
    expect(await io.read(name)).toBeNull()
    expect(await io.read('roster-other.json')).toBeNull()
    await expect(readdir(folder)).rejects.toThrow()
  })
})

describe('roster cache scope and lifecycle', () => {
  it('shows a matching cached snapshot after loading and falls back on a miss', async () => {
    const memory = memoryIO(seededFiles())
    const cache = createRosterCache({ io: memory.io })
    cache.setScope(SCOPE)
    expect(cache.cachedRoster()).toBeNull()
    await cache.flush()
    expect(cache.cachedRoster()).toEqual({
      roster: cachedRosterFromLive(liveRoster()),
      dataId: 'data-1',
    })
    expect(cache.cachedPrefs()).toEqual({ pins: ['ada', 'lead'], hidden: ['lead'] })

    const miss = memoryIO()
    const empty = createRosterCache({ io: miss.io })
    empty.setScope(SCOPE)
    await empty.flush()
    expect(empty.cachedRoster()).toBeNull()
    expect(empty.cachedPrefs()).toBeNull()
  })

  it('never applies a snapshot recorded for another device, address or pairing', async () => {
    const foreignDevice = memoryIO(seededFiles({ device: 'device-b', reach: REACH }))
    const deviceCache = createRosterCache({ io: foreignDevice.io })
    deviceCache.setScope(SCOPE)
    await deviceCache.flush()
    expect(deviceCache.cachedRoster()).toBeNull()
    expect(deviceCache.cachedPrefs()).toBeNull()
    expect(
      foreignDevice.text(rosterCacheFileName({ device: 'device-b', reach: REACH })),
    ).not.toBeNull()

    const otherReach: ClassifyServerReach = { kind: 'address', url: 'wss://other.example.com' }
    const foreignReach = memoryIO(seededFiles({ device: SCOPE.device, reach: otherReach }))
    const reachCache = createRosterCache({ io: foreignReach.io })
    reachCache.setScope(SCOPE)
    await reachCache.flush()
    expect(reachCache.cachedRoster()).toBeNull()
    expect(reachCache.cachedPrefs()).toBeNull()

    const legacy = memoryIO({
      'roster.json': JSON.stringify({
        version: 1,
        device: 'device-a',
        reach: { kind: 'address', url: 'wss://example.com' },
        dataId: 'data-1',
        roster: cachedRosterFromLive(liveRoster()),
        prefs: { pins: ['ada'], hidden: [] },
      }),
    })
    const legacyCache = createRosterCache({ io: legacy.io })
    legacyCache.setScope(SCOPE)
    await legacyCache.flush()
    expect(legacyCache.cachedRoster()).toBeNull()

    legacyCache.clear()
    await legacyCache.flush()
    expect(legacy.names()).toEqual([])
  })

  it('discards the old scope file on a scope change and keeps the new scope isolated', async () => {
    const otherReach: ClassifyServerReach = { kind: 'address', url: 'wss://other.example.com' }
    const nextScope: RosterCacheScope = { device: SCOPE.device, reach: otherReach }
    const memory = memoryIO({
      ...seededFiles(),
      ...seededFiles(nextScope, {
        dataId: 'data-2',
        roster: { bots: [{ id: 'other', name: 'Other' }], teams: [] },
      }),
    })
    const cache = createRosterCache({ io: memory.io })
    cache.setScope(SCOPE)
    await cache.flush()
    expect(cache.cachedRoster()?.roster.bots.map((bot) => bot.id)).toEqual(['lead', 'ada'])

    cache.setScope(nextScope)
    await cache.flush()
    expect(memory.text(rosterCacheFileName(SCOPE))).toBeNull()
    expect(cache.cachedRoster()).toEqual({
      roster: { bots: [{ id: 'other', name: 'Other' }], teams: [] },
      dataId: 'data-2',
    })

    cache.clear()
    await cache.flush()
    expect(memory.names()).toEqual([])
    expect(cache.cachedRoster()).toBeNull()
  })

  it('rejects corrupt and incompatible files and removes them', async () => {
    const corrupted = memoryIO({ [rosterCacheFileName(SCOPE)]: '{ broken' })
    const cache = createRosterCache({ io: corrupted.io })
    cache.setScope(SCOPE)
    await cache.flush()
    expect(cache.cachedRoster()).toBeNull()
    expect(corrupted.names()).toEqual([])

    const oldVersion = memoryIO({
      [rosterCacheFileName(SCOPE)]: seedText().replace('"version":1', '"version":0'),
    })
    const oldCache = createRosterCache({ io: oldVersion.io })
    oldCache.setScope(SCOPE)
    await oldCache.flush()
    expect(oldCache.cachedRoster()).toBeNull()
    expect(oldVersion.names()).toEqual([])
  })

  it('clears on data identity mismatch or a missing data identity and keeps the match', async () => {
    const mismatch = memoryIO(seededFiles())
    const cache = createRosterCache({ io: mismatch.io })
    cache.setScope(SCOPE)
    await cache.flush()
    expect(cache.cachedRoster()).not.toBeNull()
    cache.confirmDataId('data-1')
    await cache.flush()
    expect(cache.cachedRoster()).not.toBeNull()
    cache.confirmDataId('data-2')
    await cache.flush()
    expect(cache.cachedRoster()).toBeNull()
    expect(cache.cachedPrefs()).toBeNull()
    expect(mismatch.text(rosterCacheFileName(SCOPE))).toBeNull()

    const unknown = memoryIO(seededFiles())
    const unknownCache = createRosterCache({ io: unknown.io })
    unknownCache.setScope(SCOPE)
    await unknownCache.flush()
    unknownCache.confirmDataId(null)
    await unknownCache.flush()
    expect(unknownCache.cachedRoster()).toBeNull()
    expect(unknownCache.cachedPrefs()).toBeNull()
    expect(unknown.text(rosterCacheFileName(SCOPE))).toBeNull()
  })

  it('supersedes cached data with live roster and prefs and writes both only together', async () => {
    const memory = memoryIO(seededFiles())
    const cache = createRosterCache({ io: memory.io, now: () => NOW })
    cache.setScope(SCOPE)
    await cache.flush()
    cache.confirmDataId('data-1')
    const next = {
      bots: [
        { id: 'lead', name: 'Live Leader' },
        { id: 'ada', name: 'Ada' },
        { id: 'new', name: 'New' },
      ],
      teams: [],
    }
    cache.setLiveRoster(next)
    expect(cache.cachedRoster()).toBeNull()
    expect(cache.cachedPrefs()).not.toBeNull()
    await cache.flush()
    expect(memory.text(rosterCacheFileName(SCOPE))).toContain('Leader')
    cache.setLivePrefs({ pins: ['new'], hidden: [] })
    await cache.flush()
    expect(cache.cachedPrefs()).toBeNull()
    const written = parseRosterSnapshot(memory.text(rosterCacheFileName(SCOPE)) ?? '')
    expect(written).toEqual({
      version: 1,
      savedAt: NOW,
      dataId: 'data-1',
      roster: next,
      prefs: { pins: ['new'], hidden: [] },
    })

    const fresh = memoryIO()
    const freshCache = createRosterCache({ io: fresh.io, now: () => NOW })
    freshCache.setScope(SCOPE)
    await freshCache.flush()
    freshCache.confirmDataId('data-1')
    freshCache.setLiveRoster({ bots: [{ id: 'lead', name: 'Leader' }], teams: [] })
    await freshCache.flush()
    expect(fresh.text(rosterCacheFileName(SCOPE))).toBeNull()
    freshCache.setLivePrefs({ pins: [], hidden: [] })
    await freshCache.flush()
    expect(parseRosterSnapshot(fresh.text(rosterCacheFileName(SCOPE)) ?? '')).toEqual({
      version: 1,
      savedAt: NOW,
      dataId: 'data-1',
      roster: { bots: [{ id: 'lead', name: 'Leader' }], teams: [] },
      prefs: { pins: [], hidden: [] },
    })
  })

  it('clears the snapshot and file on clear and ignores a stale read', async () => {
    let resolveRead: (text: string | null) => void = () => undefined
    const reads: string[] = []
    const io: RosterCacheIO = {
      read(name) {
        reads.push(name)
        if (reads.length === 1) {
          return new Promise((resolve) => {
            resolveRead = resolve
          })
        }
        return Promise.resolve(null)
      },
      async write() {},
      async remove() {},
      async clear() {},
    }
    const cache = createRosterCache({ io })
    cache.setScope(SCOPE)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reads).toEqual([rosterCacheFileName(SCOPE)])
    cache.setScope({ device: 'device-b', reach: REACH })
    resolveRead(seedText())
    await cache.flush()
    expect(cache.cachedRoster()).toBeNull()
    expect(reads).toEqual([
      rosterCacheFileName(SCOPE),
      rosterCacheFileName({ device: 'device-b', reach: REACH }),
    ])
  })

  it('ignores a stale write that lands after clear', async () => {
    const files = new Map<string, string>()
    let resolveWrite: () => void = () => undefined
    const io: RosterCacheIO = {
      async read() {
        return null
      },
      write(name, text) {
        return new Promise<void>((resolve) => {
          files.set(name, text)
          resolveWrite = resolve
        })
      },
      async remove(name) {
        files.delete(name)
      },
      async clear() {
        files.clear()
      },
    }
    const cache = createRosterCache({ io })
    cache.setScope(SCOPE)
    cache.confirmDataId('data-1')
    cache.setLiveRoster({ bots: [{ id: 'lead', name: 'Leader' }], teams: [] })
    cache.setLivePrefs({ pins: [], hidden: [] })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(files.size).toBe(1)
    cache.clear()
    resolveWrite()
    await cache.flush()
    expect(files.size).toBe(0)
    expect(cache.cachedRoster()).toBeNull()
  })

  it('falls back safely when the cache file cannot be read and logs write failures', async () => {
    const errors: string[] = []
    const io: RosterCacheIO = {
      async read() {
        throw new Error('disk unreadable')
      },
      async write() {
        throw new Error('disk full')
      },
      async remove() {
        throw new Error('disk locked')
      },
      async clear() {
        throw new Error('disk locked')
      },
    }
    const cache = createRosterCache({ io, log: (message) => errors.push(message) })
    cache.setScope(SCOPE)
    cache.confirmDataId('data-1')
    cache.setLiveRoster({ bots: [{ id: 'lead', name: 'Leader' }], teams: [] })
    cache.setLivePrefs({ pins: [], hidden: [] })
    await cache.flush()
    expect(cache.cachedRoster()).toBeNull()
    expect(errors.length).toBeGreaterThan(0)
  })
})
