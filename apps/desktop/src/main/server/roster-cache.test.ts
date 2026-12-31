import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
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
  serializeRosterSnapshot,
  type CachedRosterSnapshot,
  type RosterCacheIO,
  type RosterCacheScope,
} from './roster-cache'

const REACH: ClassifyServerReach = { kind: 'address', url: 'wss://example.com' }
const SCOPE = { device: 'device-a', reach: REACH }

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
    device: SCOPE.device,
    reach: SCOPE.reach,
    dataId: 'data-1',
    roster: cachedRosterFromLive(liveRoster()),
    prefs: { pins: ['ada', 'lead'], hidden: ['lead'] },
    ...overrides,
  }
}

function memoryIO(initial: string | null = null) {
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

function seedText(overrides: Partial<CachedRosterSnapshot> = {}): string {
  return serializeRosterSnapshot(snapshot(overrides))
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
    expect(Object.keys(parsed).sort()).toEqual([
      'dataId',
      'device',
      'prefs',
      'reach',
      'roster',
      'version',
    ])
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
      parseRosterSnapshot(serializeRosterSnapshot(valid).replace('"dataId"', '"extra":1,"dataId"')),
    ).toBeNull()
    const extraBot = serializeRosterSnapshot(valid).replace(
      '"name":"Leader"',
      '"name":"Leader","preview":"secret"',
    )
    expect(parseRosterSnapshot(extraBot)).toBeNull()
    const extraReach = serializeRosterSnapshot(valid).replace(
      '"url":"wss://example.com"',
      '"url":"wss://example.com","token":"secret"',
    )
    expect(parseRosterSnapshot(extraReach)).toBeNull()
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
  })

  it('writes cache files atomically and removes them', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'classify-roster-cache-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'nested', 'roster.json')
    const io = fileRosterCache(path)
    expect(await io.read()).toBeNull()
    await io.write('first')
    await io.write('second')
    expect(await readFile(path, 'utf8')).toBe('second')
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    await io.remove()
    expect(await io.read()).toBeNull()
    await io.remove()
  })
})

describe('roster cache scope and lifecycle', () => {
  it('shows a matching cached snapshot after loading and falls back on a miss', async () => {
    const memory = memoryIO(seedText())
    const cache = createRosterCache({ io: memory.io })
    cache.setScope(SCOPE)
    expect(cache.cachedRoster()).toBeNull()
    await cache.flush()
    expect(cache.cachedRoster()).toEqual({
      roster: cachedRosterFromLive(liveRoster()),
      dataId: 'data-1',
    })
    expect(cache.cachedPrefs()).toEqual({ pins: ['ada', 'lead'], hidden: ['lead'] })

    const miss = memoryIO(null)
    const empty = createRosterCache({ io: miss.io })
    empty.setScope(SCOPE)
    await empty.flush()
    expect(empty.cachedRoster()).toBeNull()
    expect(empty.cachedPrefs()).toBeNull()
  })

  it('discards a snapshot for another device or address', async () => {
    const memory = memoryIO(seedText())
    const cache = createRosterCache({ io: memory.io })
    cache.setScope({ device: 'device-b', reach: REACH })
    await cache.flush()
    expect(cache.cachedRoster()).toBeNull()
    expect(memory.text()).toBeNull()

    const otherReach: RosterCacheScope = {
      device: SCOPE.device,
      reach: { kind: 'address', url: 'wss://other.example.com' },
    }
    const second = memoryIO(seedText())
    const secondCache = createRosterCache({ io: second.io })
    secondCache.setScope(otherReach)
    await secondCache.flush()
    expect(secondCache.cachedRoster()).toBeNull()
    expect(second.text()).toBeNull()
  })

  it('rejects corrupt and incompatible files and removes them', async () => {
    const corrupted = memoryIO('{ broken')
    const cache = createRosterCache({ io: corrupted.io })
    cache.setScope(SCOPE)
    await cache.flush()
    expect(cache.cachedRoster()).toBeNull()
    expect(corrupted.text()).toBeNull()

    const oldVersion = memoryIO(seedText().replace('"version":1', '"version":0'))
    const oldCache = createRosterCache({ io: oldVersion.io })
    oldCache.setScope(SCOPE)
    await oldCache.flush()
    expect(oldCache.cachedRoster()).toBeNull()
    expect(oldVersion.text()).toBeNull()
  })

  it('clears on data identity mismatch or a missing data identity and keeps the match', async () => {
    const mismatch = memoryIO(seedText())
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
    expect(mismatch.text()).toBeNull()

    const unknown = memoryIO(seedText())
    const unknownCache = createRosterCache({ io: unknown.io })
    unknownCache.setScope(SCOPE)
    await unknownCache.flush()
    unknownCache.confirmDataId(null)
    await unknownCache.flush()
    expect(unknownCache.cachedRoster()).toBeNull()
    expect(unknown.text()).toBeNull()
  })

  it('supersedes cached data with live roster and prefs and writes both only together', async () => {
    const memory = memoryIO(seedText())
    const cache = createRosterCache({ io: memory.io })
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
    expect(memory.text()).toContain('Leader')
    cache.setLivePrefs({ pins: ['new'], hidden: [] })
    await cache.flush()
    expect(cache.cachedPrefs()).toBeNull()
    const written = parseRosterSnapshot(memory.text() ?? '')
    expect(written).toEqual({
      version: 1,
      device: SCOPE.device,
      reach: REACH,
      dataId: 'data-1',
      roster: next,
      prefs: { pins: ['new'], hidden: [] },
    })

    const fresh = memoryIO(null)
    const freshCache = createRosterCache({ io: fresh.io })
    freshCache.setScope(SCOPE)
    await freshCache.flush()
    freshCache.confirmDataId('data-1')
    freshCache.setLiveRoster({ bots: [{ id: 'lead', name: 'Leader' }], teams: [] })
    await freshCache.flush()
    expect(fresh.text()).toBeNull()
    freshCache.setLivePrefs({ pins: [], hidden: [] })
    await freshCache.flush()
    expect(parseRosterSnapshot(fresh.text() ?? '')).toEqual({
      version: 1,
      device: SCOPE.device,
      reach: REACH,
      dataId: 'data-1',
      roster: { bots: [{ id: 'lead', name: 'Leader' }], teams: [] },
      prefs: { pins: [], hidden: [] },
    })
  })

  it('clears the snapshot and file on clear and ignores a stale read', async () => {
    let resolveRead: (text: string | null) => void = () => undefined
    let reads = 0
    const io: RosterCacheIO = {
      read() {
        reads += 1
        return new Promise((resolve) => {
          resolveRead = resolve
        })
      },
      async write() {},
      async remove() {},
    }
    const cache = createRosterCache({ io })
    cache.setScope(SCOPE)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reads).toBe(1)
    cache.setScope({ device: 'device-b', reach: REACH })
    resolveRead(seedText())
    await cache.flush()
    expect(cache.cachedRoster()).toBeNull()
  })

  it('ignores a stale write that lands after clear', async () => {
    let text: string | null = null
    let resolveWrite: () => void = () => undefined
    const io: RosterCacheIO = {
      async read() {
        return null
      },
      write(next) {
        return new Promise<void>((resolve) => {
          text = next
          resolveWrite = resolve
        })
      },
      async remove() {
        text = null
      },
    }
    const cache = createRosterCache({ io })
    cache.setScope(SCOPE)
    cache.confirmDataId('data-1')
    cache.setLiveRoster({ bots: [{ id: 'lead', name: 'Leader' }], teams: [] })
    cache.setLivePrefs({ pins: [], hidden: [] })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(text).not.toBeNull()
    cache.clear()
    resolveWrite()
    await cache.flush()
    expect(text).toBeNull()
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
