import { randomUUID } from 'node:crypto'
import { FeatureMissingError } from '@chaeyn/classify-protocol'
import type { SoulApi, SoulResult } from '../../shared/soul'
import type { ServerSettingsSource } from './settings'

export type SoulSource = Pick<ServerSettingsSource, 'isConnected' | 'call'>

const OFFLINE = { ok: false, code: 'offline', error: 'Classify Server is not connected.' } as const

function failure(error: unknown): SoulResult<never> {
  if (error instanceof FeatureMissingError) {
    return { ok: false, code: 'outdated', error: error.message, missing: error.missing }
  }
  const message = error instanceof Error ? error.message : String(error)
  const code = (error as { code?: unknown } | null)?.code
  return {
    ok: false,
    code: code === 'conflict' || code === 'not_found' ? code : 'failed',
    error: message,
  }
}

export function createSoulService(source: SoulSource, newKey: () => string = randomUUID): SoulApi {
  const run = async <T>(work: () => Promise<T>): Promise<SoulResult<T>> => {
    if (!source.isConnected()) return OFFLINE
    try {
      return { ok: true, value: await work() }
    } catch (error) {
      return failure(error)
    }
  }
  return {
    get: (bot) =>
      run(async () => {
        const [soul, history] = await Promise.all([
          source.call('bot.soul.get', { id: bot }),
          source.call('bot.soul.history', { id: bot }),
        ])
        return { soul, changes: history.changes }
      }),
    revert: (bot, change) =>
      run(
        async () =>
          (await source.call('bot.soul.revert', { id: bot, change, key: newKey() })).change,
      ),
    resolve: (bot, change, decision) =>
      run(
        async () =>
          (await source.call('bot.soul.resolve', { id: bot, change, decision, key: newKey() }))
            .change,
      ),
  }
}
