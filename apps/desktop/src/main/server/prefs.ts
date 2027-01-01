import { randomUUID } from 'node:crypto'
import {
  botTeam,
  FeatureMissingError,
  id as protocolId,
  MAX_BOT_TEAMS,
  MAX_HIDDEN_BOTS,
  MAX_PINNED_BOTS,
  parse,
  supports,
  type BotAppearance,
  type BotTeam as ServerBotTeam,
  type ClientPrefs,
  type EventFrame,
} from '@chaeyn/classify-protocol'
import {
  parseBotAppearanceOverride,
  type BotAppearanceMap,
  type BotAppearanceOverride,
} from '../../shared/bot-appearance'
import type { ClientPrefsSnapshot, LocalClientPrefs } from '../../shared/client-prefs'
import { classifyServerReachUrl } from '../../shared/connection'
import type { BotTeam } from '../../shared/teamModel'
import type { BotAppearanceStore } from '../bot-appearance/store'
import type { SettingsFile } from '../connection/config'
import type { ServerAccountSource } from './accounts'
import { cachedPrefsFromLive, type RosterCache } from './roster-cache'
import type { ClassifyServerService } from './service'

export type ServerPrefsSource = Pick<
  ServerAccountSource,
  'url' | 'isConnected' | 'call' | 'onEvent' | 'onStatusChange'
> & {
  readonly serverKey: () => string | null
  readonly supports?: (feature: string) => boolean
  readonly dataId?: () => string | null
}

export type ServerPrefsService = {
  snapshot(): ClientPrefsSnapshot
  offerLocal(local: LocalClientPrefs): void
  setPins(pins: readonly string[]): Promise<void>
  setTeams(teams: readonly BotTeam[]): Promise<void>
  setHidden(hidden: readonly string[]): Promise<void>
  readonly appearance: BotAppearanceStore
  onChange(listener: (snapshot: ClientPrefsSnapshot) => void): () => void
  onAppearance(listener: (map: BotAppearanceMap) => void): () => void
  stop(): void
}

type ServerPrefsServiceDeps = {
  source: ServerPrefsSource
  markers: SettingsFile
  local: BotAppearanceStore
  newId?: () => string
  log?: (message: string) => void
  cache?: RosterCache
}

type Remote = {
  pins: string[]
  hidden: string[] | null
  teams: BotTeam[]
  appearance: BotAppearanceMap
}

type Markers = { version: 1; merged: string[]; hiddenMerged: string[] }

type MergeResult = { prefs: ClientPrefs; hiddenSupported: boolean }

export function classifyServerPrefsSource(
  service: Pick<ClassifyServerService, 'view' | 'paired' | 'call' | 'onEvent' | 'onView' | 'hello'>,
): ServerPrefsSource {
  return {
    url: () => {
      const reach = service.view().reach
      return reach ? classifyServerReachUrl(reach) : null
    },
    serverKey: () => service.paired()?.device ?? null,
    isConnected: () => service.view().status.kind === 'connected',
    supports: (feature) => {
      const status = service.view().status
      return status.kind === 'connected' && supports(status.features ?? null, feature)
    },
    dataId: () => service.hello()?.dataId ?? null,
    call: (method, params, answered) => service.call(method, params, answered),
    onEvent: (listener) => service.onEvent(listener),
    onStatusChange: (listener) => service.onView(() => listener()),
  }
}

function readMarkers(file: SettingsFile): Markers {
  const empty: Markers = { version: 1, merged: [], hiddenMerged: [] }
  const text = file.read()
  if (text === null) return empty
  try {
    const stored = JSON.parse(text) as Partial<Markers>
    const keys = (value: unknown) =>
      Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : []
    return { version: 1, merged: keys(stored.merged), hiddenMerged: keys(stored.hiddenMerged) }
  } catch {
    return empty
  }
}

function validId(value: string): boolean {
  return parse(protocolId, value).ok
}

function validGroup(group: BotTeam): boolean {
  return (
    parse(botTeam, group).ok &&
    group.name.trim() !== '' &&
    group.memberIds.includes(group.coordinatorId) &&
    new Set(group.memberIds).size === group.memberIds.length
  )
}

function copyTeams(teams: readonly ServerBotTeam[]): BotTeam[] {
  return teams.map((team) => ({ ...team, memberIds: [...team.memberIds] }))
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

function mergeHidden(
  server: readonly string[],
  local: readonly string[],
  pins: readonly string[],
): string[] {
  const pinned = new Set(pins)
  const merged = server.filter((id) => !pinned.has(id))
  for (const id of local) {
    if (validId(id) && !pinned.has(id) && !merged.includes(id)) merged.push(id)
  }
  return merged.slice(0, MAX_HIDDEN_BOTS)
}

function mergePins(server: readonly string[], local: readonly string[]): string[] {
  const merged = [...server]
  for (const pin of local) {
    if (validId(pin) && !merged.includes(pin)) merged.push(pin)
  }
  return merged.slice(0, MAX_PINNED_BOTS)
}

function mergeTeams(server: readonly ServerBotTeam[], local: readonly BotTeam[]): BotTeam[] {
  const merged = copyTeams(server)
  for (const group of local) {
    if (validGroup(group) && !merged.some((row) => row.id === group.id)) merged.push(group)
  }
  return merged.slice(0, MAX_BOT_TEAMS)
}

function toOverride(row: BotAppearance): BotAppearanceOverride | null {
  const parsed = parseBotAppearanceOverride({
    ...(row.avatarId === undefined ? {} : { avatarId: row.avatarId }),
    ...(row.colorSlot === undefined ? {} : { colorSlot: row.colorSlot }),
    ...(row.displayName === undefined ? {} : { displayName: row.displayName }),
  })
  if (typeof parsed === 'string' || Object.keys(parsed).length === 0) return null
  return parsed
}

function withAppearance(
  map: BotAppearanceMap,
  bot: string,
  override: BotAppearanceOverride | null,
): BotAppearanceMap {
  const rest = Object.fromEntries(Object.entries(map).filter(([id]) => id !== bot))
  return override ? { ...rest, [bot]: override } : rest
}

function toRemote(prefs: ClientPrefs, hiddenSupported: boolean): Remote {
  let appearance: BotAppearanceMap = {}
  for (const row of prefs.appearance)
    appearance = withAppearance(appearance, row.bot, toOverride(row))
  return {
    pins: [...prefs.pins],
    hidden: hiddenSupported && prefs.hidden !== undefined ? [...prefs.hidden] : null,
    teams: copyTeams(prefs.teams ?? prefs.groups),
    appearance,
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createServerPrefsService(deps: ServerPrefsServiceDeps): ServerPrefsService {
  const { source } = deps
  const newKey = deps.newId ?? randomUUID
  const changeListeners = new Set<(snapshot: ClientPrefsSnapshot) => void>()
  const appearanceListeners = new Set<(map: BotAppearanceMap) => void>()
  const waiting = new Set<(local: LocalClientPrefs) => void>()
  let remote: Remote | null = null
  let local: LocalClientPrefs | null = null
  let connected = false
  let serverKey = source.serverKey()
  let lastUrl = source.url()
  let generation = 0
  let lastDataId: string | null | undefined = undefined
  const cache = deps.cache

  const snapshot = (): ClientPrefsSnapshot => {
    if (remote)
      return { synced: true, pins: remote.pins, teams: remote.teams, hidden: remote.hidden }
    const cached = serverKey === null ? null : (cache?.cachedPrefs() ?? null)
    if (cached) {
      return {
        synced: true,
        cached: true,
        pins: cached.pins,
        teams: [],
        hidden: cached.hidden,
      }
    }
    return { synced: false, pins: [], teams: [], hidden: null }
  }

  const emitChange = () => {
    const next = snapshot()
    for (const listener of changeListeners) listener(next)
  }

  const emitAppearance = async () => {
    const map = remote ? remote.appearance : await deps.local.load()
    for (const listener of appearanceListeners) listener(map)
  }

  const replace = (next: Remote, appearanceChanged: boolean) => {
    remote = next
    cache?.setLivePrefs(cachedPrefsFromLive(next))
    emitChange()
    if (appearanceChanged) void emitAppearance()
  }

  const drop = () => {
    generation += 1
    if (remote === null) return false
    remote = null
    emitChange()
    void emitAppearance()
    return true
  }

  const localReady = (): Promise<LocalClientPrefs> =>
    local ? Promise.resolve(local) : new Promise((resolve) => waiting.add(resolve))

  const markMerged = (key: string, field: 'merged' | 'hiddenMerged') => {
    const markers = readMarkers(deps.markers)
    if (markers[field].includes(key)) return
    markers[field].push(key)
    deps.markers.write(`${JSON.stringify(markers, null, 2)}\n`)
  }

  const sendTeams = async (teams: readonly BotTeam[]): Promise<readonly ServerBotTeam[]> => {
    try {
      return (await source.call('prefs.teams.set', { teams: copyTeams(teams), key: newKey() }))
        .teams
    } catch (error) {
      if (!(error instanceof FeatureMissingError)) throw error
      return (await source.call('prefs.groups.set', { groups: copyTeams(teams), key: newKey() }))
        .groups
    }
  }

  const merge = async (
    server: ClientPrefs,
    offered: LocalClientPrefs,
    hiddenSupported: boolean,
    includeHidden: boolean,
  ): Promise<MergeResult> => {
    const localAppearance = await deps.local.load()
    const { pins } = await source.call('prefs.pins.set', {
      pins: mergePins(server.pins, offered.pins),
      key: newKey(),
    })
    const teams = await sendTeams(mergeTeams(server.teams ?? server.groups, offered.teams))
    const appearance = [...server.appearance]
    for (const [bot, override] of Object.entries(localAppearance)) {
      if (!validId(bot) || appearance.some((row) => row.bot === bot)) continue
      appearance.push(
        await source.call('prefs.appearance.set', { bot, key: newKey(), ...override }),
      )
    }
    let supported = hiddenSupported
    let hidden = supported && server.hidden !== undefined ? [...server.hidden] : undefined
    if (includeHidden && hidden !== undefined && server.hidden !== undefined) {
      const next = mergeHidden(server.hidden, offered.hidden, pins)
      if (!sameIds(next, hidden)) {
        try {
          hidden = [
            ...(await source.call('prefs.hidden.set', { hidden: next, key: newKey() })).hidden,
          ]
        } catch (error) {
          if (!(error instanceof FeatureMissingError)) throw error
          supported = false
          hidden = undefined
        }
      }
    }
    return {
      prefs: {
        pins,
        teams,
        groups: teams,
        appearance,
        ...(hidden === undefined ? {} : { hidden }),
      },
      hiddenSupported: supported,
    }
  }

  const hydrate = async () => {
    generation += 1
    const run = generation
    const key = serverKey
    try {
      let prefs: ClientPrefs = await source.call('prefs.get', {})
      const markers = readMarkers(deps.markers)
      let hiddenSupported =
        prefs.hidden !== undefined && (source.supports?.('prefs.hidden.set') ?? true)
      const mergeAll = key !== null && !markers.merged.includes(key)
      const mergeHiddenOnly = key !== null && hiddenSupported && !markers.hiddenMerged.includes(key)
      if (mergeAll || mergeHiddenOnly) {
        const offered = await localReady()
        if (run !== generation) return
        if (mergeAll) {
          const merged = await merge(prefs, offered, hiddenSupported, mergeHiddenOnly)
          prefs = merged.prefs
          hiddenSupported = merged.hiddenSupported
          markMerged(key, 'merged')
          if (mergeHiddenOnly && hiddenSupported) markMerged(key, 'hiddenMerged')
          deps.log?.('merged local prefs into the server')
        } else if (mergeHiddenOnly && prefs.hidden !== undefined) {
          const next = mergeHidden(prefs.hidden, offered.hidden, prefs.pins)
          if (!sameIds(next, prefs.hidden)) {
            try {
              const result = await source.call('prefs.hidden.set', {
                hidden: next,
                key: newKey(),
              })
              prefs = { ...prefs, hidden: [...result.hidden] }
            } catch (error) {
              if (!(error instanceof FeatureMissingError)) throw error
              hiddenSupported = false
            }
          }
          if (hiddenSupported) markMerged(key, 'hiddenMerged')
        }
      }
      if (run !== generation) return
      replace(toRemote(prefs, hiddenSupported), true)
    } catch (error) {
      deps.log?.(`prefs sync failed: ${errorText(error)}`)
    }
  }

  const handleEvent = (frame: EventFrame) => {
    if (frame.event === 'reset') {
      if (source.isConnected()) void hydrate()
      return
    }
    if (frame.event !== 'prefs' || remote === null) return
    const data = frame.data
    if (data.change === 'pins') {
      replace({ ...remote, pins: [...data.pins] }, false)
      return
    }
    if (data.change === 'groups') {
      replace({ ...remote, teams: copyTeams(data.teams ?? data.groups) }, false)
      return
    }
    if (data.change === 'hidden') {
      if (remote.hidden === null) return
      replace({ ...remote, hidden: [...data.hidden] }, false)
      return
    }
    remote = {
      ...remote,
      appearance: withAppearance(remote.appearance, data.bot, toOverride(data)),
    }
    void emitAppearance()
  }

  const syncDataIdentity = (): boolean => {
    if (!source.isConnected()) return false
    const dataId = source.dataId?.() ?? null
    if (dataId === lastDataId) return false
    const changed = lastDataId !== undefined
    lastDataId = dataId
    return changed ? drop() : false
  }

  const handleStatus = () => {
    const url = source.url()
    const key = url === null ? null : source.serverKey()
    const moved = url !== lastUrl
    lastUrl = url
    if (key !== serverKey || moved) {
      serverKey = key
      lastDataId = undefined
      drop()
    }
    if (key === null) {
      connected = false
      lastDataId = undefined
      return
    }
    const now = source.isConnected()
    if (now) syncDataIdentity()
    if (now && (!connected || moved)) void hydrate()
    connected = now
  }

  const offEvent = source.onEvent(handleEvent)
  const offStatus = source.onStatusChange(handleStatus)
  const offCache =
    cache?.onChange(() => {
      if (!syncDataIdentity()) emitChange()
    }) ?? (() => undefined)
  handleStatus()

  const write = async (
    apply: (current: Remote) => Remote,
    send: () => Promise<unknown>,
    what: string,
  ) => {
    if (remote === null) return
    const before = remote
    const optimistic = apply(before)
    replace(optimistic, false)
    try {
      await send()
    } catch (error) {
      deps.log?.(`${what} failed: ${errorText(error)}`)
      if (remote === optimistic) replace(before, false)
    }
  }

  const appearance: BotAppearanceStore = {
    load: async () => (remote ? remote.appearance : deps.local.load()),
    async set(agentId, override) {
      if (remote === null) return deps.local.set(agentId, override)
      const before = remote
      const next = override && Object.keys(override).length > 0 ? override : null
      remote = { ...before, appearance: withAppearance(before.appearance, agentId, next) }
      const optimistic = remote
      try {
        await source.call('prefs.appearance.set', { bot: agentId, key: newKey(), ...next })
      } catch (error) {
        deps.log?.(`prefs.appearance.set failed: ${errorText(error)}`)
        if (remote === optimistic) remote = before
      }
      return remote ? remote.appearance : deps.local.load()
    },
  }

  return {
    snapshot,
    offerLocal(offered) {
      local = offered
      for (const resolve of waiting) resolve(offered)
      waiting.clear()
    },
    setPins: (pins) =>
      write(
        (current) => ({
          ...current,
          pins: [...pins],
          hidden:
            current.hidden === null ? null : current.hidden.filter((id) => !pins.includes(id)),
        }),
        () => source.call('prefs.pins.set', { pins: [...pins], key: newKey() }),
        'prefs.pins.set',
      ),
    setTeams: (teams) =>
      write(
        (current) => ({ ...current, teams: copyTeams(teams) }),
        () => sendTeams(teams),
        'prefs.teams.set',
      ),
    setHidden: (hidden) => {
      if (remote === null || remote.hidden === null) return Promise.resolve()
      return write(
        (current) => ({
          ...current,
          hidden: [...hidden],
          pins: current.pins.filter((id) => !hidden.includes(id)),
        }),
        () => source.call('prefs.hidden.set', { hidden: [...hidden], key: newKey() }),
        'prefs.hidden.set',
      )
    },
    appearance,
    onChange(listener) {
      changeListeners.add(listener)
      return () => changeListeners.delete(listener)
    },
    onAppearance(listener) {
      appearanceListeners.add(listener)
      return () => appearanceListeners.delete(listener)
    },
    stop() {
      generation += 1
      offEvent()
      offStatus()
      offCache()
      changeListeners.clear()
      appearanceListeners.clear()
      waiting.clear()
    },
  }
}
