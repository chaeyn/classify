import { FeatureMissingError } from '@chaeyn/classify-protocol'
import type { ReplySuggestApi, ReplySuggestResult } from '../../shared/reply-suggest'
import { conversationSessionKey } from './roster'
import type { ServerSettingsSource } from './settings'

export type ReplySuggestSource = Pick<ServerSettingsSource, 'isConnected' | 'call'> & {
  roster(): {
    readonly conversations: readonly { id: string; bot: string; kind: string; team?: string }[]
  }
}

const OFFLINE = { ok: false, code: 'offline', error: 'Classify Server is not connected.' } as const

function failure(error: unknown): ReplySuggestResult<never> {
  if (error instanceof FeatureMissingError) {
    return { ok: false, code: 'outdated', error: error.message, missing: error.missing }
  }
  return {
    ok: false,
    code: 'failed',
    error: error instanceof Error ? error.message : String(error),
  }
}

export function createReplySuggestService(source: ReplySuggestSource): ReplySuggestApi {
  const conversationOf = (sessionKey: string) =>
    source
      .roster()
      .conversations.find((conversation) => conversationSessionKey(conversation) === sessionKey)
      ?.id ?? null
  return {
    get: async (sessionKey, after) => {
      if (!source.isConnected()) return OFFLINE
      const conversation = conversationOf(sessionKey)
      if (conversation === null) return { ok: true, value: null }
      try {
        const result = await source.call('conversation.suggestReply', { conversation, after })
        return { ok: true, value: result.suggestion }
      } catch (error) {
        return failure(error)
      }
    },
    mark: async (suggestion, event, key) => {
      if (!source.isConnected()) return OFFLINE
      try {
        await source.call('conversation.suggestReply.mark', { suggestion, event, key })
        return { ok: true, value: null }
      } catch (error) {
        return failure(error)
      }
    },
  }
}
