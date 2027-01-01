import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  id as protocolId,
  MAX_BOT_TEAMS,
  MAX_HIDDEN_BOTS,
  MAX_PINNED_BOTS,
  parse,
  TEAM_MEMBER_LIMIT,
  type Bot,
  type Conversation,
} from '@chaeyn/classify-protocol'
import { sameReach, type ClassifyServerReach } from '../../shared/connection'

export const ROSTER_CACHE_VERSION = 1

const MAX_BOTS = 500
const MAX_NAME = 200
const MAX_DATA_ID = 200
const MAX_CACHE_BYTES = 256 * 1024
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

type CachedBot = { id: string; name: string }

type CachedTeam = {
  id: string
  name: string
  coordinatorId: string
  memberIds: string[]
}

export type CachedRoster = {
  bots: CachedBot[]
  teams: CachedTeam[]
}

export type CachedPrefs = {
  pins: string[]
  hidden: string[] | null
}

export type CachedRosterSnapshot = {
  version: typeof ROSTER_CACHE_VERSION
  savedAt: string
  dataId: string
  roster: CachedRoster
  prefs: CachedPrefs
}

export type CachedRosterView = {
  roster: CachedRoster
  dataId: string
}

export type RosterCacheScope = {
  device: string
  reach: ClassifyServerReach
}

export type RosterCacheIO = {
  read(name: string): Promise<string | null>
  write(name: string, text: string): Promise<void>
  remove(name: string): Promise<void>
  clear(): Promise<void>
}

export type RosterCache = {
  setScope(scope: RosterCacheScope | null): void
  confirmDataId(dataId: string | null): void
  setLiveRoster(roster: CachedRoster): void
  setLivePrefs(prefs: CachedPrefs): void
  cachedRoster(): CachedRosterView | null
  cachedPrefs(): CachedPrefs | null
  clear(): void
  onChange(listener: () => void): () => void
  flush(): Promise<void>
}

type RosterCacheDeps = {
  io: RosterCacheIO
  now?: () => string
  log?: (message: string) => void
}

let tempSeq = 0

function scopeText(scope: RosterCacheScope): string {
  const reach = scope.reach
  const parts =
    reach.kind === 'address'
      ? ['address', reach.url]
      : reach.kind === 'ssh'
        ? ['ssh', reach.host, String(reach.port)]
        : ['key', reach.server, reach.publicKey, [...reach.relays]]
  return JSON.stringify(['roster-cache', ROSTER_CACHE_VERSION, parts, scope.device])
}

export function rosterCacheFileName(scope: RosterCacheScope): string {
  const digest = createHash('sha256').update(scopeText(scope), 'utf8').digest('hex')
  return `roster-${digest}.json`
}

export function fileRosterCache(folder: string): RosterCacheIO {
  return {
    async read(name) {
      try {
        return await readFile(join(folder, name), 'utf8')
      } catch {
        return null
      }
    },
    async write(name, text) {
      await mkdir(folder, { recursive: true, mode: 0o700 })
      tempSeq += 1
      const temp = join(folder, `.${name}.${String(process.pid)}.${String(tempSeq)}.tmp`)
      try {
        await writeFile(temp, text, { mode: 0o600 })
        await rename(temp, join(folder, name))
      } catch (error) {
        await rm(temp, { force: true }).catch(() => undefined)
        throw error
      }
    },
    async remove(name) {
      await rm(join(folder, name), { force: true })
    },
    async clear() {
      await rm(folder, { recursive: true, force: true })
    },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key))
}

function hasRequiredKeys(value: Record<string, unknown>, required: readonly string[]): boolean {
  return required.every((key) => Object.hasOwn(value, key))
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && parse(protocolId, value).ok
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_NAME
}

function validSavedAt(value: unknown): value is string {
  return typeof value === 'string' && ISO_TIMESTAMP.test(value) && !Number.isNaN(Date.parse(value))
}

function parseBot(raw: unknown): CachedBot | null {
  if (!isRecord(raw)) return null
  if (!hasOnlyKeys(raw, ['id', 'name']) || !hasRequiredKeys(raw, ['id', 'name'])) return null
  return validId(raw.id) && validName(raw.name) ? { id: raw.id, name: raw.name } : null
}

function parseTeam(raw: unknown, bots: ReadonlySet<string>): CachedTeam | null {
  if (!isRecord(raw)) return null
  if (
    !hasOnlyKeys(raw, ['id', 'name', 'coordinatorId', 'memberIds']) ||
    !hasRequiredKeys(raw, ['id', 'name', 'coordinatorId', 'memberIds'])
  ) {
    return null
  }
  const { id, name, coordinatorId, memberIds } = raw
  if (!validId(id) || !validName(name) || !validId(coordinatorId)) return null
  if (!Array.isArray(memberIds) || memberIds.length === 0 || memberIds.length > TEAM_MEMBER_LIMIT) {
    return null
  }
  if (!memberIds.every(validId)) return null
  if (!memberIds.includes(coordinatorId)) return null
  if (new Set(memberIds).size !== memberIds.length) return null
  if (!memberIds.every((member) => bots.has(member))) return null
  return { id, name, coordinatorId, memberIds: [...memberIds] }
}

function parseIds(raw: unknown, max: number): string[] | null {
  if (!Array.isArray(raw) || raw.length > max) return null
  if (!raw.every(validId)) return null
  if (new Set(raw).size !== raw.length) return null
  return [...raw]
}

function parseSnapshotBody(raw: Record<string, unknown>): CachedRosterSnapshot | null {
  if (!hasOnlyKeys(raw, ['version', 'savedAt', 'dataId', 'roster', 'prefs'])) return null
  if (!hasRequiredKeys(raw, ['version', 'savedAt', 'dataId', 'roster', 'prefs'])) return null
  if (raw.version !== ROSTER_CACHE_VERSION) return null
  if (!validSavedAt(raw.savedAt)) return null
  if (typeof raw.dataId !== 'string' || raw.dataId === '' || raw.dataId.length > MAX_DATA_ID) {
    return null
  }
  const roster = raw.roster
  if (!isRecord(roster)) return null
  if (
    !hasOnlyKeys(roster, ['bots', 'teams']) ||
    !hasRequiredKeys(roster, ['bots', 'teams']) ||
    !Array.isArray(roster.bots) ||
    !Array.isArray(roster.teams) ||
    roster.bots.length > MAX_BOTS ||
    roster.teams.length > MAX_BOT_TEAMS
  ) {
    return null
  }
  const bots: CachedBot[] = []
  for (const entry of roster.bots) {
    const bot = parseBot(entry)
    if (!bot) return null
    bots.push(bot)
  }
  const botIds = new Set(bots.map((bot) => bot.id))
  if (botIds.size !== bots.length) return null
  const teams: CachedTeam[] = []
  const teamIds = new Set<string>()
  for (const entry of roster.teams) {
    const team = parseTeam(entry, botIds)
    if (!team || teamIds.has(team.id)) return null
    teamIds.add(team.id)
    teams.push(team)
  }
  const prefs = raw.prefs
  if (
    !isRecord(prefs) ||
    !hasOnlyKeys(prefs, ['pins', 'hidden']) ||
    !hasRequiredKeys(prefs, ['pins', 'hidden'])
  ) {
    return null
  }
  const pins = parseIds(prefs.pins, MAX_PINNED_BOTS)
  if (!pins) return null
  const hidden = prefs.hidden === null ? null : parseIds(prefs.hidden, MAX_HIDDEN_BOTS)
  if (prefs.hidden !== null && !hidden) return null
  return {
    version: ROSTER_CACHE_VERSION,
    savedAt: raw.savedAt,
    dataId: raw.dataId,
    roster: { bots, teams },
    prefs: { pins, hidden },
  }
}

export function parseRosterSnapshot(text: string): CachedRosterSnapshot | null {
  if (text.length > MAX_CACHE_BYTES) return null
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? parseSnapshotBody(value) : null
  } catch {
    return null
  }
}

export function serializeRosterSnapshot(snapshot: CachedRosterSnapshot): string {
  return JSON.stringify({
    version: ROSTER_CACHE_VERSION,
    savedAt: snapshot.savedAt,
    dataId: snapshot.dataId,
    roster: {
      bots: snapshot.roster.bots.map((bot) => ({ id: bot.id, name: bot.name })),
      teams: snapshot.roster.teams.map((team) => ({
        id: team.id,
        name: team.name,
        coordinatorId: team.coordinatorId,
        memberIds: [...team.memberIds],
      })),
    },
    prefs: {
      pins: [...snapshot.prefs.pins],
      hidden: snapshot.prefs.hidden === null ? null : [...snapshot.prefs.hidden],
    },
  })
}

export function cachedRosterFromLive(roster: {
  bots: readonly Bot[]
  conversations: readonly Conversation[]
}): CachedRoster {
  const bots = roster.bots.map((bot) => ({ id: bot.id, name: bot.name }))
  const known = new Set(roster.bots.map((bot) => bot.id))
  const teams: CachedTeam[] = []
  for (const conversation of roster.conversations) {
    const members = conversation.members
    if (conversation.kind !== 'team' || !members || !known.has(conversation.bot)) continue
    const memberIds = [
      conversation.bot,
      ...members.map((member) => member.bot).filter((id) => id !== conversation.bot),
    ].filter((id) => known.has(id))
    teams.push({
      id: conversation.id,
      name: conversation.title ?? 'Team',
      coordinatorId: conversation.bot,
      memberIds,
    })
  }
  return { bots, teams }
}

export function cachedPrefsFromLive(prefs: {
  pins: readonly string[]
  hidden: readonly string[] | null
}): CachedPrefs {
  return {
    pins: [...prefs.pins],
    hidden: prefs.hidden === null ? null : [...prefs.hidden],
  }
}

export function createRosterCache(deps: RosterCacheDeps): RosterCache {
  const now = deps.now ?? (() => new Date().toISOString())
  const listeners = new Set<() => void>()
  let scope: RosterCacheScope | null = null
  let snapshot: CachedRosterSnapshot | null = null
  let liveRoster: CachedRoster | null = null
  let livePrefs: CachedPrefs | null = null
  let confirmedDataId: string | null | undefined = undefined
  let epoch = 0
  let queue: Promise<void> = Promise.resolve()

  const notify = () => {
    for (const listener of listeners) listener()
  }
  const enqueue = (task: () => Promise<void>) => {
    queue = queue.then(task).catch((error: unknown) => {
      deps.log?.(`roster cache failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
  const enqueueRemove = (name: string) => enqueue(() => deps.io.remove(name))
  const enqueueClear = () => enqueue(() => deps.io.clear())
  const sameScope = (a: RosterCacheScope, b: RosterCacheScope) =>
    a.device === b.device && sameReach(a.reach, b.reach)

  const writeCurrent = () => {
    const currentScope = scope
    if (
      currentScope === null ||
      typeof confirmedDataId !== 'string' ||
      confirmedDataId === '' ||
      liveRoster === null ||
      livePrefs === null
    ) {
      return
    }
    const next: CachedRosterSnapshot = {
      version: ROSTER_CACHE_VERSION,
      savedAt: now(),
      dataId: confirmedDataId,
      roster: liveRoster,
      prefs: livePrefs,
    }
    const token = epoch
    const name = rosterCacheFileName(currentScope)
    const text = serializeRosterSnapshot(next)
    snapshot = next
    enqueue(async () => {
      if (token !== epoch) return
      await deps.io.write(name, text)
    })
  }

  const resetLive = () => {
    liveRoster = null
    livePrefs = null
  }

  const load = (token: number, name: string) => {
    enqueue(async () => {
      if (token !== epoch) return
      const text = await deps.io.read(name)
      if (token !== epoch) return
      if (text === null) return
      if (liveRoster !== null && livePrefs !== null) return
      const parsed = parseRosterSnapshot(text)
      if (parsed === null || (confirmedDataId !== undefined && parsed.dataId !== confirmedDataId)) {
        snapshot = null
        enqueueRemove(name)
        notify()
        return
      }
      snapshot = parsed
      notify()
    })
  }

  return {
    setScope(next) {
      const previous = scope
      if (next === null) {
        scope = null
        epoch += 1
        snapshot = null
        resetLive()
        confirmedDataId = undefined
        enqueueClear()
        notify()
        return
      }
      if (previous !== null && sameScope(previous, next)) return
      scope = next
      epoch += 1
      snapshot = null
      resetLive()
      confirmedDataId = undefined
      if (previous !== null) enqueueRemove(rosterCacheFileName(previous))
      load(epoch, rosterCacheFileName(next))
      notify()
    },
    confirmDataId(dataId) {
      const previous = confirmedDataId
      confirmedDataId = dataId
      const identityChanged = previous !== undefined && previous !== dataId
      const snapshotMismatch = snapshot !== null && (dataId === null || snapshot.dataId !== dataId)
      if (identityChanged) resetLive()
      if (snapshotMismatch) snapshot = null
      if (identityChanged || snapshotMismatch) {
        if (scope !== null) enqueueRemove(rosterCacheFileName(scope))
        notify()
        return
      }
      if (dataId === null) return
      writeCurrent()
    },
    setLiveRoster(roster) {
      const wasCached = snapshot !== null && liveRoster === null
      liveRoster = roster
      writeCurrent()
      if (wasCached) notify()
    },
    setLivePrefs(prefs) {
      const wasCached = snapshot !== null && livePrefs === null
      livePrefs = prefs
      writeCurrent()
      if (wasCached) notify()
    },
    cachedRoster() {
      if (scope === null || snapshot === null || liveRoster !== null) return null
      return { roster: snapshot.roster, dataId: snapshot.dataId }
    },
    cachedPrefs() {
      if (scope === null || snapshot === null || livePrefs !== null) return null
      return {
        pins: [...snapshot.prefs.pins],
        hidden: snapshot.prefs.hidden === null ? null : [...snapshot.prefs.hidden],
      }
    },
    clear() {
      epoch += 1
      snapshot = null
      resetLive()
      confirmedDataId = undefined
      enqueueClear()
      notify()
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    flush() {
      const drain = async () => {
        let pending = queue
        await pending
        while (pending !== queue) {
          pending = queue
          await pending
        }
      }
      return drain()
    },
  }
}
