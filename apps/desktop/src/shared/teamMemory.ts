import type { FeatureMissing, TeamMemoryRule } from '@chaeyn/maru-protocol'

export const TEAM_MEMORY_CHANNELS = {
  read: 'team-memory:read',
  change: 'team-memory:change',
} as const

export const TEAM_MEMORY_TEXT_MAX = 240

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/

export type TeamMemoryView = {
  rules: readonly TeamMemoryRule[]
  tokens: number
  cap: number
}

export type TeamMemoryChangeResult = TeamMemoryView & { message: string }

export type TeamMemoryChangeInput =
  | { op: 'add'; text: string }
  | { op: 'edit'; old: string; text: string }
  | { op: 'remove'; old: string }
  | { op: 'clear' }
  | { op: 'undo'; message: string }

export type TeamMemoryResult<T> =
  | { ok: true; value: T }
  | {
      ok: false
      code: 'offline' | 'failed' | 'conflict' | 'forbidden' | 'not_found' | 'invalid_params'
      error: string
    }
  | { ok: false; code: 'outdated'; error: string; missing: FeatureMissing }

export type TeamMemoryApi = {
  read(team: string): Promise<TeamMemoryResult<TeamMemoryView>>
  change(
    team: string,
    change: TeamMemoryChangeInput,
  ): Promise<TeamMemoryResult<TeamMemoryChangeResult>>
}

export function parseTeamMemoryTeam(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    ID_PATTERN.test(value)
    ? value
    : null
}

function ruleText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= TEAM_MEMORY_TEXT_MAX
    ? value
    : null
}

export function parseTeamMemoryChange(raw: unknown): TeamMemoryChangeInput | null {
  if (typeof raw !== 'object' || raw === null) return null
  const value = raw as Record<string, unknown>
  switch (value.op) {
    case 'add': {
      const text = ruleText(value.text)
      return text === null ? null : { op: 'add', text }
    }
    case 'edit': {
      const old = ruleText(value.old)
      const text = ruleText(value.text)
      return old === null || text === null ? null : { op: 'edit', old, text }
    }
    case 'remove': {
      const old = ruleText(value.old)
      return old === null ? null : { op: 'remove', old }
    }
    case 'clear':
      return { op: 'clear' }
    case 'undo': {
      const message = parseTeamMemoryTeam(value.message)
      return message === null ? null : { op: 'undo', message }
    }
    default:
      return null
  }
}
