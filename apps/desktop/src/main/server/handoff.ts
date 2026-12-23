import { randomUUID } from 'node:crypto'
import { FeatureMissingError } from '@chaeyn/classify-protocol'
import type { HandoffApi, HandoffResult } from '../../shared/handoff'
import type { ServerSettingsSource } from './settings'

export type HandoffSource = Pick<ServerSettingsSource, 'isConnected' | 'call'>

const OFFLINE = { ok: false, code: 'offline', error: 'Classify Server is not connected.' } as const

function failure(error: unknown): HandoffResult<never> {
  if (error instanceof FeatureMissingError) {
    return { ok: false, code: 'outdated', error: error.message, missing: error.missing }
  }
  return {
    ok: false,
    code: 'failed',
    error: error instanceof Error ? error.message : String(error),
  }
}

export function createHandoffService(
  source: HandoffSource,
  newKey: () => string = randomUUID,
): HandoffApi {
  const run = async <T>(work: () => Promise<T>): Promise<HandoffResult<T>> => {
    if (!source.isConnected()) return OFFLINE
    try {
      return { ok: true, value: await work() }
    } catch (error) {
      return failure(error)
    }
  }
  return {
    answer: (message, choice) =>
      run(
        async () => (await source.call('handoff.answer', { message, choice, key: newKey() })).route,
      ),
    undo: (message, bot) =>
      run(async () => (await source.call('handoff.undo', { message, bot, key: newKey() })).route),
    hold: (message, hold) =>
      run(async () => (await source.call('handoff.hold', { message, hold, key: newKey() })).route),
    setCountdown: (bot, on) =>
      run(
        async () =>
          (await source.call('bot.update', { id: bot, key: newKey(), handoffCountdown: on }))
            .handoffCountdown !== false,
      ),
    setMode: (bot, mode) =>
      run(
        async () =>
          (await source.call('bot.update', { id: bot, key: newKey(), handoff: mode })).handoff ??
          null,
      ),
  }
}
