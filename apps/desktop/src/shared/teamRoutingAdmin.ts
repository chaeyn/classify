import type { FeatureMissing, TeamRoutingRule } from '@chaeyn/classify-protocol'
import { parseTeamMemoryTeam } from './teamMemory'

export const TEAM_ROUTING_CHANNELS = {
  read: 'team-routing:read',
  change: 'team-routing:change',
} as const

const ROUTING_TEXT_MAX = 2000

export type TeamRoutingView = {
  rules: readonly TeamRoutingRule[]
  tokens: number
  cap: number
  max: number
}

export type TeamRoutingChangeResult = TeamRoutingView & { message: string }

export type TeamRoutingChangeInput =
  { op: 'remove'; old: string } | { op: 'clear' } | { op: 'undo'; message: string }

export type TeamRoutingResult<T> =
  | { ok: true; value: T }
  | {
      ok: false
      code: 'offline' | 'failed' | 'conflict' | 'forbidden' | 'not_found' | 'invalid_params'
      error: string
    }
  | { ok: false; code: 'outdated'; error: string; missing: FeatureMissing }

export type TeamRoutingApi = {
  read(team: string): Promise<TeamRoutingResult<TeamRoutingView>>
  change(
    team: string,
    change: TeamRoutingChangeInput,
  ): Promise<TeamRoutingResult<TeamRoutingChangeResult>>
}

export function parseTeamRoutingTeam(value: unknown): string | null {
  return parseTeamMemoryTeam(value)
}

function routingText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= ROUTING_TEXT_MAX
    ? value
    : null
}

export function parseTeamRoutingChange(raw: unknown): TeamRoutingChangeInput | null {
  if (typeof raw !== 'object' || raw === null) return null
  const value = raw as Record<string, unknown>
  switch (value.op) {
    case 'remove': {
      const old = routingText(value.old)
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
