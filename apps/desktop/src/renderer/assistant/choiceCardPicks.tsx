import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ChoiceCard as ChoiceCardData, ChoiceOption, Message } from '../../shared/assistant'
import { useAssistant } from './context'
import { ChoiceCardPicksContext, type ChoiceCardPicks } from './choiceCardPicksContext'

const UNDO_MS = 3000

type PendingPick = {
  messageId: string
  conversation: string | undefined
  option: ChoiceOption
  label: string
  question: string
}

function keyFor(conversation: string | undefined, messageId: string): string {
  return `${conversation ?? ''}\u0000${messageId}`
}

export function ChoiceCardPicksProvider({
  conversationKey,
  answered,
  children,
}: {
  conversationKey?: string
  answered: ReadonlySet<string>
  children: ReactNode
}) {
  const { store } = useAssistant()
  const storeRef = useRef(store)
  useEffect(() => {
    storeRef.current = store
  }, [store])
  const [pending, setPending] = useState<ReadonlyMap<string, PendingPick>>(() => new Map())
  const [sent, setSent] = useState<ReadonlyMap<string, string>>(() => new Map())
  const pendingRef = useRef(pending)
  const sentRef = useRef(sent)
  const timers = useRef(new Map<string, number>())

  const commitPending = useCallback((next: Map<string, PendingPick>) => {
    pendingRef.current = next
    setPending(next)
  }, [])

  const commitSent = useCallback((next: Map<string, string>) => {
    sentRef.current = next
    setSent(next)
  }, [])

  const fire = useCallback(
    (key: string) => {
      const entry = pendingRef.current.get(key)
      if (!entry) return
      timers.current.delete(key)
      const nextPending = new Map(pendingRef.current)
      nextPending.delete(key)
      commitPending(nextPending)
      const nextSent = new Map(sentRef.current)
      nextSent.set(key, entry.option.key)
      commitSent(nextSent)
      void storeRef.current.send(entry.label, [], entry.conversation, {
        replyTo: { id: entry.messageId, text: entry.question, sender: null },
      })
    },
    [commitPending, commitSent],
  )

  const pick = useCallback(
    (message: Message, card: ChoiceCardData, option: ChoiceOption): boolean => {
      const key = keyFor(conversationKey, message.id)
      if (card.answer !== null || pendingRef.current.has(key) || sentRef.current.has(key)) {
        return false
      }
      const nextPending = new Map(pendingRef.current)
      nextPending.set(key, {
        messageId: message.id,
        conversation: conversationKey,
        option,
        label: option.label,
        question: card.question,
      })
      commitPending(nextPending)
      const previous = timers.current.get(key)
      if (previous !== undefined) window.clearTimeout(previous)
      timers.current.set(
        key,
        window.setTimeout(() => fire(key), UNDO_MS),
      )
      return true
    },
    [commitPending, conversationKey, fire],
  )

  const undo = useCallback(
    (messageId: string): boolean => {
      const key = keyFor(conversationKey, messageId)
      if (!pendingRef.current.has(key)) return false
      const timer = timers.current.get(key)
      if (timer !== undefined) window.clearTimeout(timer)
      timers.current.delete(key)
      const nextPending = new Map(pendingRef.current)
      nextPending.delete(key)
      commitPending(nextPending)
      return true
    },
    [commitPending, conversationKey],
  )

  useEffect(() => {
    let changed = false
    const nextPending = new Map(pendingRef.current)
    const nextSent = new Map(sentRef.current)
    for (const messageId of answered) {
      const key = keyFor(conversationKey, messageId)
      const timer = timers.current.get(key)
      if (timer !== undefined) {
        window.clearTimeout(timer)
        timers.current.delete(key)
      }
      if (nextPending.delete(key)) changed = true
      if (nextSent.delete(key)) changed = true
    }
    if (changed) {
      commitPending(nextPending)
      commitSent(nextSent)
    }
  }, [answered, commitPending, commitSent, conversationKey])

  useEffect(() => {
    const running = timers.current
    return () => {
      for (const timer of running.values()) window.clearTimeout(timer)
      running.clear()
      commitPending(new Map())
    }
  }, [commitPending, conversationKey])

  const pendingOptionKey = useCallback(
    (messageId: string) => pending.get(keyFor(conversationKey, messageId))?.option.key ?? null,
    [conversationKey, pending],
  )
  const sentOptionKey = useCallback(
    (messageId: string) => sent.get(keyFor(conversationKey, messageId)) ?? null,
    [conversationKey, sent],
  )
  const value = useMemo<ChoiceCardPicks>(
    () => ({ pendingOptionKey, sentOptionKey, pick, undo }),
    [pendingOptionKey, sentOptionKey, pick, undo],
  )
  return <ChoiceCardPicksContext.Provider value={value}>{children}</ChoiceCardPicksContext.Provider>
}
