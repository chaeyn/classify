import { isBotTeam, type BotTeam } from './teamModel'

export type ClientPrefsSnapshot = {
  synced: boolean
  cached?: boolean
  pins: string[]
  teams: BotTeam[]
  hidden: string[] | null
}

export type LocalClientPrefs = {
  pins: string[]
  teams: BotTeam[]
  hidden: string[]
}

export const CLIENT_PREFS_CHANNELS = {
  start: 'client-prefs:start',
  setPins: 'client-prefs:set-pins',
  setTeams: 'client-prefs:set-teams',
  setHidden: 'client-prefs:set-hidden',
  changed: 'client-prefs:changed',
} as const

export type ClientPrefsApi = {
  start(local: LocalClientPrefs): Promise<ClientPrefsSnapshot>
  setPins(pins: readonly string[]): Promise<void>
  setTeams(teams: readonly BotTeam[]): Promise<void>
  setHidden(hidden: readonly string[]): Promise<void>
  onChange(listener: (snapshot: ClientPrefsSnapshot) => void): () => void
}

export function parsePins(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  if (!raw.every((id): id is string => typeof id === 'string' && id.trim() !== '')) return null
  return [...raw]
}

export function parseHidden(raw: unknown): string[] | null {
  return parsePins(raw)
}

export function parseTeams(raw: unknown): BotTeam[] | null {
  if (!Array.isArray(raw) || !raw.every(isBotTeam)) return null
  return raw.map((group) => ({ ...group, memberIds: [...group.memberIds] }))
}

export function parseLocalClientPrefs(raw: unknown): LocalClientPrefs | null {
  if (typeof raw !== 'object' || raw === null) return null
  const value = raw as Record<string, unknown>
  const pins = parsePins(value.pins)
  const teams = parseTeams(value.teams)
  const hidden = parseHidden(value.hidden)
  return pins && teams && hidden ? { pins, teams, hidden } : null
}
