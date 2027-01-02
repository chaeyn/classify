import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { ThreadItem } from '../assistant/Thread'
import { callAudioActive, subscribeCallAudio } from './audioOwner'
import type { ReadAloud } from './readAloud'
import { useReadRepliesAloud } from './voicePrefs'

type ReadableReply = { readonly id: string; readonly text: string }

function readableReplies(items: readonly ThreadItem[]): ReadableReply[] {
  const replies: ReadableReply[] = []
  for (const item of items) {
    if (
      item.kind === 'bubble' &&
      item.delivery.state === 'delivered' &&
      item.message.role === 'assistant' &&
      !item.message.error &&
      !item.message.progressNote &&
      !item.message.failure &&
      item.message.text.trim() !== ''
    ) {
      replies.push({ id: item.message.id, text: item.message.text })
    }
  }
  return replies
}

export function useAutoReadAloud(
  items: readonly ThreadItem[],
  readAloud: ReadAloud | null,
  visible: boolean,
): void {
  const enabled = useReadRepliesAloud()
  const callActive = useSyncExternalStore(subscribeCallAudio, callAudioActive, callAudioActive)
  const seenRef = useRef<Set<string> | null>(null)
  const wasEnabledRef = useRef(enabled)

  useEffect(() => {
    const replies = readableReplies(items)
    if (seenRef.current === null) {
      seenRef.current = new Set(replies.map((reply) => reply.id))
      return
    }
    const seen = seenRef.current
    const newest = replies.at(-1)
    const isFreshTail = newest !== undefined && !seen.has(newest.id)
    for (const reply of replies) seen.add(reply.id)
    if (isFreshTail && enabled && visible && readAloud && !callActive) {
      readAloud.play(newest.id, newest.text)
    }
  }, [items, enabled, visible, readAloud, callActive])

  useEffect(() => {
    if (wasEnabledRef.current && !enabled) readAloud?.stop()
    wasEnabledRef.current = enabled
  }, [enabled, readAloud])
}
