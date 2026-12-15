import type { IpcMain } from 'electron'
import {
  parseReplySuggestMark,
  parseReplySuggestTarget,
  REPLY_SUGGEST_CHANNELS,
  type ReplySuggestApi,
  type ReplySuggestResult,
} from '../../shared/reply-suggest'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

function invalid(what: string): ReplySuggestResult<never> {
  return { ok: false, code: 'failed', error: `Invalid ${what}.` }
}

function fromWindow(sender: unknown): boolean {
  try {
    return (sender as { getType?: () => string }).getType?.() === 'window'
  } catch {
    return false
  }
}

export function registerReplySuggestIpc({
  ipc,
  service,
}: {
  ipc: IpcMainLike
  service: ReplySuggestApi
}): () => void {
  ipc.handle(REPLY_SUGGEST_CHANNELS.get, (event, sessionKey: unknown, after: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const target = parseReplySuggestTarget(sessionKey, after)
    return target
      ? service.get(target.sessionKey, target.after)
      : invalid('reply suggestion request')
  })
  ipc.handle(
    REPLY_SUGGEST_CHANNELS.mark,
    (event, suggestion: unknown, eventName: unknown, key: unknown) => {
      if (!fromWindow(event.sender)) return invalid('sender')
      const parsed = parseReplySuggestMark(suggestion, eventName, key)
      return parsed
        ? service.mark(parsed.suggestion, parsed.event, parsed.key)
        : invalid('reply suggestion mark')
    },
  )
  return () => {
    for (const channel of Object.values(REPLY_SUGGEST_CHANNELS)) ipc.removeHandler(channel)
  }
}
