import { CATCH_UP_AWAY_MINUTES, type CatchUp } from '@chaeyn/classify-protocol'
import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CatchUpApi } from '../../shared/catch-up'
import { useServerFeature } from '../update/useServerFeature'
import { awayClock } from './away'
import { AssistantContext } from './context'
import { isFake } from './demoMode'
import { createFakeCatchUpApi, type FakeCatchUpKind } from './fakeCatchUp'

let override: CatchUpApi | null = null
let awayOverride: (() => number) | null = null
let returnsOverride: ((listener: (minutes: number) => void) => () => void) | null = null
let fake: CatchUpApi | null = null

const noopSubscribe = () => () => undefined

export function setCatchUpApi(
  api: CatchUpApi | null,
  awayMinutes: (() => number) | null = null,
  subscribeReturns: ((listener: (minutes: number) => void) => () => void) | null = null,
): void {
  override = api
  awayOverride = awayMinutes
  returnsOverride = subscribeReturns
}

function fakeCatchUpKind(): FakeCatchUpKind | null {
  if (typeof window === 'undefined') return null
  const query = new URLSearchParams(window.location.search)
  if (!isFake(query.get('fake'))) return null
  const kind = query.get('fakeCatchUp')
  return kind === 'model' || kind === 'structure' ? kind : null
}

function catchUpApi(): CatchUpApi | null {
  if (override) return override
  const kind = fakeCatchUpKind()
  if (kind) return (fake ??= createFakeCatchUpApi(kind))
  return window.classify?.catchUp ?? null
}

function awayMinutes(): number {
  if (awayOverride) return awayOverride()
  if (fakeCatchUpKind()) return 95
  return awayClock().awayMinutes()
}

function subscribeReturns(listener: (minutes: number) => void): () => void {
  if (returnsOverride) return returnsOverride(listener)
  if (awayOverride || fakeCatchUpKind()) return () => undefined
  return awayClock().onReturn(listener)
}

function useSessionReadSeq(sessionKey: string | null): number | null {
  const environment = useContext(AssistantContext)
  const store = environment?.store ?? null
  return useSyncExternalStore(store ? store.subscribe : noopSubscribe, () => {
    if (!store || sessionKey === null) return null
    return (
      store.getState().index.sessions.find((session) => session.key === sessionKey)?.readSeq ?? null
    )
  })
}

type Target = { readonly key: string; readonly after: number }

export function useCatchUp(
  sessionKey: string | null,
  after: number | null,
): { view: CatchUp | null; dismiss(): void } {
  const ready = useServerFeature('conversation.catchUp').kind === 'ready'
  const serverReadSeq = useSessionReadSeq(sessionKey)
  const [target, setTarget] = useState<Target | null>(null)
  const [shown, setShown] = useState<(Target & { view: CatchUp }) | null>(null)
  const [position, setPosition] = useState<Target | null>(null)
  const [previous, setPrevious] = useState<{ key: string | null; after: number | null }>({
    key: null,
    after: null,
  })
  const [trigger, setTrigger] = useState(0)
  const positionRef = useRef<Target | null>(null)
  const frozenRef = useRef<Target | null>(null)

  if (previous.key !== sessionKey) {
    const initial = after ?? serverReadSeq
    const next =
      sessionKey !== null && initial !== null ? { key: sessionKey, after: initial } : null
    setPrevious({ key: sessionKey, after })
    setPosition(next)
    setTarget(next)
    setShown(null)
  } else if (after !== previous.after) {
    setPrevious({ key: sessionKey, after })
    if (
      after !== null &&
      sessionKey !== null &&
      (target?.key !== sessionKey || target.after !== after)
    ) {
      const next = { key: sessionKey, after }
      setPosition(next)
      setTarget(next)
      setShown(null)
    }
  } else if (
    sessionKey !== null &&
    (position === null || position.key !== sessionKey) &&
    serverReadSeq !== null
  ) {
    const next = { key: sessionKey, after: serverReadSeq }
    setPosition(next)
    setTarget(next)
    setShown(null)
  } else if (
    sessionKey !== null &&
    serverReadSeq !== null &&
    position?.key === sessionKey &&
    serverReadSeq > position.after
  ) {
    setPosition({ key: sessionKey, after: serverReadSeq })
  }

  useEffect(() => {
    positionRef.current = position
  }, [position])

  useEffect(() => {
    frozenRef.current = null
  }, [sessionKey])

  useEffect(() => {
    if (sessionKey === null) return
    const key = sessionKey
    return subscribeReturns((minutes) => {
      if (minutes < CATCH_UP_AWAY_MINUTES) return
      const base =
        (frozenRef.current?.key === key ? frozenRef.current : null) ??
        (positionRef.current?.key === key ? positionRef.current : null)
      frozenRef.current = null
      if (!base) return
      setTarget(base)
      setShown((current) =>
        current && current.key === base.key && current.after === base.after ? current : null,
      )
      setTrigger((count) => count + 1)
    })
  }, [sessionKey])

  useEffect(() => {
    if (sessionKey === null) return
    const key = sessionKey
    const onBlur = () => {
      if (positionRef.current?.key === key) frozenRef.current = positionRef.current
    }
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [sessionKey])

  useEffect(() => {
    const onFocus = () => {
      frozenRef.current = null
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  useEffect(() => {
    const api = catchUpApi()
    if (!ready || !target || !api) return
    const away = awayMinutes()
    if (away < CATCH_UP_AWAY_MINUTES) return
    let live = true
    void api.get(target.key, target.after, away).then((result) => {
      if (live && result.ok && result.value) setShown({ ...target, view: result.value })
    })
    return () => {
      live = false
    }
  }, [ready, target, trigger])

  const dismiss = useCallback(() => {
    if (!shown) return
    setShown(null)
    void catchUpApi()?.dismiss(shown.key, shown.after)
  }, [shown])

  const current =
    shown &&
    target &&
    shown.key === sessionKey &&
    shown.key === target.key &&
    shown.after === target.after
  return { view: current ? shown.view : null, dismiss }
}
