import { randomUUID } from 'node:crypto'
import { FeatureMissingError } from '@chaeyn/classify-protocol'
import type {
  TeamMemoryApi,
  TeamMemoryChangeInput,
  TeamMemoryChangeResult,
  TeamMemoryResult,
} from '../../shared/teamMemory'
import type { ServerSettingsSource } from './settings'

export type TeamMemorySource = Pick<ServerSettingsSource, 'isConnected' | 'call'>

const OFFLINE = { ok: false, code: 'offline', error: 'Classify Server is not connected.' } as const

function failure(error: unknown): TeamMemoryResult<never> {
  if (error instanceof FeatureMissingError) {
    return { ok: false, code: 'outdated', error: error.message, missing: error.missing }
  }
  const message = error instanceof Error ? error.message : String(error)
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'unavailable') return { ok: false, code: 'offline', error: message }
  if (
    code === 'conflict' ||
    code === 'forbidden' ||
    code === 'not_found' ||
    code === 'invalid_params'
  ) {
    return { ok: false, code, error: message }
  }
  return { ok: false, code: 'failed', error: message }
}

export function createTeamMemoryService(
  source: TeamMemorySource,
  newKey: () => string = randomUUID,
): TeamMemoryApi {
  const run = async <T>(work: () => Promise<T>): Promise<TeamMemoryResult<T>> => {
    if (!source.isConnected()) return OFFLINE
    try {
      return { ok: true, value: await work() }
    } catch (error) {
      return failure(error)
    }
  }

  const change = (
    team: string,
    input: TeamMemoryChangeInput,
  ): Promise<TeamMemoryResult<TeamMemoryChangeResult>> =>
    run(async () => {
      const key = newKey()
      switch (input.op) {
        case 'add':
          return source.call('team.memory.change', {
            op: 'add',
            team,
            key,
            text: input.text,
          })
        case 'edit':
          return source.call('team.memory.change', {
            op: 'edit',
            team,
            key,
            old: input.old,
            text: input.text,
          })
        case 'remove':
          return source.call('team.memory.change', {
            op: 'remove',
            team,
            key,
            old: input.old,
          })
        case 'clear':
          return source.call('team.memory.change', { op: 'clear', team, key })
        case 'undo':
          return source.call('team.memory.change', {
            op: 'undo',
            team,
            key,
            message: input.message,
          })
      }
    })

  return {
    read: (team) => run(() => source.call('team.memory.read', { team })),
    change,
  }
}
