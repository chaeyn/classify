import { stripTeamPreamble } from '../../shared/teamRouting'
import type { ThreadItem } from './Thread'

export const FIND_WINDOW_SIZE = 100
export const FIND_WINDOW_STEP = 100

export type FindEntry = {
  readonly id: string
  readonly itemKey: string
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly streaming?: true
}

export type FindSourceMessage = FindEntry

export type FindMatch = {
  readonly key: string
  readonly messageId: string
  readonly itemKey: string
  readonly streaming?: true
  readonly start: number
  readonly end: number
  readonly ordinal: number
}

export function collectFindEntries(items: readonly ThreadItem[]): FindEntry[] {
  const entries: FindEntry[] = []
  for (const item of items) {
    if (item.kind === 'bubble') {
      const { message } = item
      if (message.role !== 'user' && message.role !== 'assistant') continue
      entries.push({
        id: message.id,
        itemKey: item.key,
        role: message.role,
        text: message.role === 'user' ? stripTeamPreamble(message.text) : message.text,
      })
      continue
    }
    if (item.kind === 'streaming-run') {
      const draft = item.run.draft
      if (draft.trim() === '') continue
      entries.push({
        id: item.key,
        itemKey: item.key,
        role: 'assistant',
        text: draft,
        streaming: true,
      })
    }
  }
  return entries
}

export function findWindowMessages(
  entries: readonly FindEntry[],
  windowSize: number,
): FindSourceMessage[] {
  if (windowSize <= 0) return []
  return entries.slice(-windowSize)
}

export function buildFindMatches(
  messages: readonly FindSourceMessage[],
  query: string,
): FindMatch[] {
  if (!query) return []
  const needle = query.toLowerCase()
  const matches: FindMatch[] = []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message) continue
    const haystack = message.text.toLowerCase()
    let ordinal = 0
    let from = 0
    while (from <= haystack.length - needle.length) {
      const start = haystack.indexOf(needle, from)
      if (start < 0) break
      matches.push({
        key: `${message.id}:${String(start)}`,
        messageId: message.id,
        itemKey: message.itemKey,
        ...(message.streaming ? { streaming: true as const } : {}),
        start,
        end: start + needle.length,
        ordinal,
      })
      ordinal += 1
      from = start + Math.max(needle.length, 1)
    }
  }
  return matches
}

export function matchFindShortcut(
  event: {
    readonly key: string
    readonly code?: string
    readonly metaKey: boolean
    readonly ctrlKey: boolean
    readonly altKey: boolean
    readonly shiftKey: boolean
  },
  platform: string,
): boolean {
  if (event.altKey || event.shiftKey) return false
  if (event.key.toLowerCase() !== 'f' && event.code !== 'KeyF') return false
  if (platform === 'darwin') return event.metaKey && !event.ctrlKey
  return event.ctrlKey && !event.metaKey
}
