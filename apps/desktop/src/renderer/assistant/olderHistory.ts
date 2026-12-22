import type { Message, SessionHistory } from '../../shared/assistant'

export const NEAR_TOP_PX = 96

export type OlderStatus = 'hidden' | 'more' | 'loading' | 'start'

export function isNearTop(scrollTop: number, thresholdPx = NEAR_TOP_PX): boolean {
  return scrollTop <= thresholdPx
}

export function asSessionHistory(value: Message[] | SessionHistory | null | undefined): {
  messages: Message[]
  hasMore?: boolean
  replace: boolean
  keepOlder: boolean
} {
  if (!value || Array.isArray(value)) {
    return { messages: Array.isArray(value) ? value : [], replace: false, keepOlder: false }
  }
  return {
    messages: Array.isArray(value.messages) ? value.messages : [],
    hasMore: value.hasMore === true,
    replace: value.replace === true,
    keepOlder: value.keepOlder === true,
  }
}

export function prependOlderMessages(
  existing: readonly Message[],
  older: readonly Message[],
): Message[] {
  if (older.length === 0) return existing as Message[]
  const ids = new Set(existing.map((message) => message.id))
  const callIds = new Set(
    existing.flatMap((message) =>
      message.delivery?.toolCallId ? [message.delivery.toolCallId] : [],
    ),
  )
  const added: Message[] = []
  for (const message of older) {
    if (ids.has(message.id)) continue
    const callId = message.delivery?.toolCallId
    if (callId && callIds.has(callId)) continue
    ids.add(message.id)
    if (callId) callIds.add(callId)
    added.push(message)
  }
  if (added.length === 0) return existing as Message[]
  return [...added, ...existing].sort(
    (a, b) => a.timestamp - b.timestamp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
}
