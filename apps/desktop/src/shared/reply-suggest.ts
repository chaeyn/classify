import type { FeatureMissing, ReplySuggestion, SuggestionEvent } from '@chaeyn/maru-protocol'

export const REPLY_SUGGEST_CHANNELS = {
  get: 'reply-suggest:get',
  mark: 'reply-suggest:mark',
} as const

export type ReplySuggestResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'offline' | 'failed'; error: string }
  | { ok: false; code: 'outdated'; error: string; missing: FeatureMissing }

export type ReplySuggestApi = {
  get(sessionKey: string, after: number): Promise<ReplySuggestResult<ReplySuggestion | null>>
  mark(suggestion: string, event: SuggestionEvent, key: string): Promise<ReplySuggestResult<null>>
}

const ID_TEXT = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/

export function isReplySuggestId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length >= 1 && value.length <= 128 && ID_TEXT.test(value)
  )
}

export function isSuggestionCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function parseReplySuggestTarget(
  sessionKey: unknown,
  after: unknown,
): { sessionKey: string; after: number } | null {
  if (!isSuggestionCount(after)) return null
  if (typeof sessionKey !== 'string' || sessionKey.length === 0 || sessionKey.length > 400) {
    return null
  }
  return { sessionKey, after }
}

export function parseReplySuggestMark(
  suggestion: unknown,
  event: unknown,
  key: unknown,
): { suggestion: string; event: SuggestionEvent; key: string } | null {
  if (!isReplySuggestId(suggestion) || !isReplySuggestId(key)) return null
  if (event !== 'shown' && event !== 'used' && event !== 'dismissed') return null
  return { suggestion, event, key }
}
