import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ElicitationRequest } from '../../shared/elicitations'
import { useT } from '../i18n'
import { useNow } from '../approvals/useApprovals'
import { ElicitationCard, ElicitationResolvedCard } from './ElicitationCard'
import { outcomeOfState, type ElicitationOutcome } from './outcomes'
import { useElicitations } from './useElicitations'

const LOCAL_OUTCOME_TTL_MS = 8_000

interface LocalOutcome {
  readonly item: ElicitationRequest
  readonly outcome: ElicitationOutcome
}

export function ElicitationDock({
  sessionKeys,
  botName,
  botNames,
}: {
  readonly sessionKeys: readonly string[]
  readonly botName: string | null
  readonly botNames?: Readonly<Record<string, string>>
}) {
  const t = useT()
  const snapshot = useElicitations()
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, LocalOutcome>>>({})
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())

  useEffect(
    () => () => {
      for (const timer of timers.current.values()) clearTimeout(timer)
      timers.current.clear()
    },
    [],
  )

  const snapshotResolvedIds = useMemo(
    () => new Set((snapshot?.resolved ?? []).map((item) => item.id)),
    [snapshot],
  )

  useEffect(() => {
    setOutcomes((current) => {
      const ids = [...snapshotResolvedIds]
      if (!ids.some((id) => id in current)) return current
      const next: Record<string, LocalOutcome> = {}
      for (const [id, entry] of Object.entries(current)) {
        if (snapshotResolvedIds.has(id)) {
          const timer = timers.current.get(id)
          if (timer !== undefined) {
            clearTimeout(timer)
            timers.current.delete(id)
          }
          continue
        }
        next[id] = entry
      }
      return next
    })
  }, [snapshotResolvedIds])

  const remember = useCallback((item: ElicitationRequest, outcome: ElicitationOutcome) => {
    setOutcomes((current) => ({ ...current, [item.id]: { item, outcome } }))
    const existing = timers.current.get(item.id)
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      timers.current.delete(item.id)
      setOutcomes((current) => {
        if (!(item.id in current)) return current
        const next: Record<string, LocalOutcome> = {}
        for (const [id, entry] of Object.entries(current)) {
          if (id !== item.id) next[id] = entry
        }
        return next
      })
    }, LOCAL_OUTCOME_TTL_MS)
    timers.current.set(item.id, timer)
  }, [])

  const inChat = (item: ElicitationRequest) =>
    item.sessionKey !== null && sessionKeys.includes(item.sessionKey)
  const pending = (snapshot?.pending ?? []).filter(
    (item) => inChat(item) && !Object.hasOwn(outcomes, item.id),
  )
  const resolved = (snapshot?.resolved ?? []).filter(inChat)
  const localResolved = Object.entries(outcomes)
    .filter(([id, entry]) => !snapshotResolvedIds.has(id) && inChat(entry.item))
    .map(([, entry]) => entry)
  const now = useNow(pending.length > 0)

  if (pending.length === 0 && resolved.length === 0 && localResolved.length === 0) return null

  const nameFor = (item: ElicitationRequest) =>
    (item.agentId ? botNames?.[item.agentId] : undefined) ?? botName
  const canAnswer = snapshot?.state === 'connected'

  return (
    <div className="elicitation-dock" role="group" aria-label={t('elicitations.waiting')}>
      {pending.map((item) => (
        <ElicitationCard
          key={`pending:${item.id}`}
          item={item}
          now={now}
          canAnswer={canAnswer}
          botName={nameFor(item)}
          onOutcome={remember}
        />
      ))}
      {resolved.map((item) => {
        const outcome = outcomeOfState(item.state)
        if (outcome === null) return null
        return (
          <ElicitationResolvedCard
            key={`resolved:${item.id}`}
            item={item}
            outcome={outcome}
            botName={nameFor(item)}
          />
        )
      })}
      {localResolved.map(({ item, outcome }) => (
        <ElicitationResolvedCard
          key={`local:${item.id}`}
          item={item}
          outcome={outcome}
          botName={nameFor(item)}
        />
      ))}
    </div>
  )
}
