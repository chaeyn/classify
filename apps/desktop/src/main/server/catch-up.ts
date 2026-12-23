import { FeatureMissingError } from '@chaeyn/classify-protocol'
import type { CatchUpApi, CatchUpResult } from '../../shared/catch-up'
import { conversationSessionKey } from './roster'
import type { ServerSettingsSource } from './settings'

export type CatchUpSource = Pick<ServerSettingsSource, 'isConnected' | 'call'> & {
  roster(): {
    readonly conversations: readonly { id: string; bot: string; kind: string; team?: string }[]
  }
}

const OFFLINE = { ok: false, code: 'offline', error: 'Classify Server is not connected.' } as const

function failure(error: unknown): CatchUpResult<never> {
  if (error instanceof FeatureMissingError) {
    return { ok: false, code: 'outdated', error: error.message, missing: error.missing }
  }
  return {
    ok: false,
    code: 'failed',
    error: error instanceof Error ? error.message : String(error),
  }
}

export function createCatchUpService(source: CatchUpSource): CatchUpApi {
  const conversationOf = (sessionKey: string) =>
    source
      .roster()
      .conversations.find((conversation) => conversationSessionKey(conversation) === sessionKey)
      ?.id ?? null
  const run = async <T>(
    sessionKey: string,
    work: (conversation: string) => Promise<T>,
  ): Promise<CatchUpResult<T | null>> => {
    if (!source.isConnected()) return OFFLINE
    const conversation = conversationOf(sessionKey)
    if (conversation === null) return { ok: true, value: null }
    try {
      return { ok: true, value: await work(conversation) }
    } catch (error) {
      return failure(error)
    }
  }
  return {
    get: (sessionKey, after, awayMinutes) =>
      run(
        sessionKey,
        async (conversation) =>
          (await source.call('conversation.catchUp', { conversation, after, awayMinutes })).catchUp,
      ),
    dismiss: (sessionKey, after) =>
      run(sessionKey, async (conversation) => {
        await source.call('conversation.catchUp.dismiss', { conversation, after })
        return null
      }),
  }
}
