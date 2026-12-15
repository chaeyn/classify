import { randomUUID } from 'node:crypto'
import {
  botTeam,
  FeatureMissingError,
  id as protocolId,
  MAX_BOT_TEAMS,
  MAX_PINNED_BOTS,
  parse,
  type BotAppearance,
  type BotTeam as ServerBotTeam,
  type ClientPrefs,
  type EventFrame,
} from '@chaeyn/maru-protocol'
import {
  parseBotAppearanceOverride,
  type BotAppearanceMap,
  type BotAppearanceOverride,
} from '../../shared/bot-appearance'
import type { ClientPrefsSnapshot, LocalClientPrefs } from '../../shared/client-prefs'
import { maruServerReachUrl } from '../../shared/connection'
import type { BotTeam } from '../../shared/teamModel'
import type { BotAppearanceStore } from '../bot-appearance/store'
import type { SettingsFile } from '../connection/config'
import type { ServerAccountSource } from './accounts'
import type { MaruServerService } from './service'

export type ServerPrefsSource = Pick<
  ServerAccountSource,
  'url' | 'isConnected' | 'call' | 'onEvent' | 'onStatusChange'
> & {
  readonly serverKey: () => string | null
}

export type ServerPrefsService = {
  snapshot(): ClientPrefsSnapshot
  offerLocal(local: LocalClientPrefs): void
  setPins(pins: readonly string[]): Promise<void>
  setTeams(teams: readonly BotTeam[]): Promise<void>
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
}

type Remote = {
  pins: string[]
  teams: BotTeam[]
  appearance: BotAppearanceMap
}

type Markers = { version: 1; merged: string[] }

export function maruServerPrefsSource(
  service: Pick<MaruServerService, 'view' | 'paired' | 'call' | 'onEvent' | 'onView'>,
): ServerPrefsSource {
  return {
    url: () => {
      const reach = service.view().reach
      return reach ? maruServerReachUrl(reach) : null
    },
    serverKey: () => service.paired()?.device ?? null,
    isConnected: () => service.view().status.kind === 'connected',
    call: (method, params, answered) => service.call(method, params, answered),
    onEvent: (listener) => service.onEvent(listener),
    onStatusChange: (listener) => service.onView(() => listener()),
  }
}

function readMarkers(file: SettingsFile): string[] {
  const text = file.read()
  if (text === null) return []
  try {
    const stored = JSON.parse(text) as Partial<Markers>
    return Array.isArray(stored.merged)
      ? stored.merged.filter((key): key is string => typeof key === 'string')
      : []
  } catch {
    return []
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

function toRemote(prefs: ClientPrefs): Remote {
  let appearance: BotAppearanceMap = {}
  for (const row of prefs.appearance)
    appearance = withAppearance(appearance, row.bot, toOverride(row))
  return {
    pins: [...prefs.pins],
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
  let generation = 0

  const snapshot = (): ClientPrefsSnapshot =>
    remote
      ? { synced: true, pins: remote.pins, teams: remote.teams }
      : { synced: false, pins: [], teams: [] }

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
    emitChange()
    if (appearanceChanged) void emitAppearance()
  }

  const drop = () => {
    generation += 1
    if (remote === null) return
    remote = null
    emitChange()
    void emitAppearance()
  }

  const localReady = (): Promise<LocalClientPrefs> =>
    local ? Promise.resolve(local) : new Promise((resolve) => waiting.add(resolve))

  const isMerged = (key: string) => readMarkers(deps.markers).includes(key)

  const markMerged = (key: string) => {
    const merged = readMarkers(deps.markers)
    if (merged.includes(key)) return
    const stored: Markers = { version: 1, merged: [...merged, key] }
    deps.markers.write(`${JSON.stringify(stored, null, 2)}\n`)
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

  const merge = async (server: ClientPrefs, offered: LocalClientPrefs): Promise<ClientPrefs> => {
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
    return { pins, teams, groups: teams, appearance }
  }

  const hydrate = async () => {
    generation += 1
    const run = generation
    const key = serverKey
    try {
      let prefs: ClientPrefs = await source.call('prefs.get', {})
      if (key !== null && !isMerged(key)) {
        const offered = await localReady()
        if (run !== generation) return
        prefs = await merge(prefs, offered)
        markMerged(key)
        deps.log?.('merged local prefs into the server')
      }
      if (run !== generation) return
      replace(toRemote(prefs), true)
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
    if (data.change === 'hidden') return
    remote = {
      ...remote,
      appearance: withAppearance(remote.appearance, data.bot, toOverride(data)),
    }
    void emitAppearance()
  }

  const handleStatus = () => {
    const key = source.url() === null ? null : source.serverKey()
    if (key !== serverKey) {
      serverKey = key
      drop()
    }
    if (key === null) {
      connected = false
      return
    }
    const now = source.isConnected()
    if (now && !connected) void hydrate()
    connected = now
  }

  const offEvent = source.onEvent(handleEvent)
  const offStatus = source.onStatusChange(handleStatus)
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
        (current) => ({ ...current, pins: [...pins] }),
        () => source.call('prefs.pins.set', { pins: [...pins], key: newKey() }),
        'prefs.pins.set',
      ),
    setTeams: (teams) =>
      write(
        (current) => ({ ...current, teams: copyTeams(teams) }),
        () => sendTeams(teams),
        'prefs.teams.set',
      ),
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
      changeListeners.clear()
      appearanceListeners.clear()
      waiting.clear()
    },
  }
}
