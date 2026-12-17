import { useContext, useEffect, useRef, useState } from 'react'
import { streamGapMs } from '../../shared/stream-pace'
import { AssistantContext } from './context'

const REVEAL_CHARS_PER_SECOND = 90
export const REVEAL_CATCH_UP_MS = 300

type PacedText = string | { runId: string; fallback: string }

export function nextShown(shown: number, text: string, elapsedMs: number): number {
  const behind = text.length - shown
  if (behind <= 0) return text.length
  const perMs = Math.max(REVEAL_CHARS_PER_SECOND / 1000, behind / REVEAL_CATCH_UP_MS)
  const reach = Math.min(text.length, shown + Math.max(1, Math.round(perMs * elapsedMs)))
  const space = text.slice(reach).search(/\s/)
  return space === -1 ? text.length : reach + space
}

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

export function usePacedText(source: PacedText, paused = false): string {
  const environment = useContext(AssistantContext)
  const store = typeof source === 'string' ? null : (environment?.store ?? null)
  const runId = typeof source === 'string' ? null : source.runId
  const storedDraft = () =>
    store && runId !== null ? store.getState().runs?.[runId]?.draft : undefined
  const storeHasRun = store !== null && runId !== null && storedDraft() !== undefined
  const text = typeof source === 'string' ? source : storeHasRun ? null : source.fallback
  const [paced, setPaced] = useState<{ text: string; shown: number }>(() => {
    const initial = typeof source === 'string' ? source : (storedDraft() ?? source.fallback)
    return { text: initial, shown: initial.length }
  })
  const pacedRef = useRef(paced)
  useEffect(() => {
    pacedRef.current = paced
  }, [paced])
  let current = paced
  if (!paused && text !== null && paced.text !== text) {
    current = {
      text,
      shown: text.startsWith(paced.text.slice(0, paced.shown)) ? paced.shown : 0,
    }
    setPaced(current)
  }
  const instant = reducedMotion()
  const behind = !paused && text !== null && !instant && current.shown < text.length
  const gap = text !== null ? streamGapMs(text.length) : 0
  useEffect(() => {
    if (paused || text === null || !behind) return
    const timer = setTimeout(() => {
      setPaced((state) => {
        const next = { ...state, shown: nextShown(state.shown, state.text, gap) }
        pacedRef.current = next
        return next
      })
    }, gap)
    return () => clearTimeout(timer)
  }, [paused, behind, current.shown, gap, text])
  useEffect(() => {
    if (paused || text !== null || !store || runId === null) return
    let cancelled = false
    let timer = 0
    const read = () => store.getState().runs?.[runId]?.draft ?? ''
    const step = () => {
      timer = 0
      if (cancelled) return
      const draft = read()
      const state = pacedRef.current
      if (reducedMotion()) {
        if (state.text !== draft || state.shown !== draft.length) {
          pacedRef.current = { text: draft, shown: draft.length }
          setPaced(pacedRef.current)
        }
        return
      }
      const shown = nextShown(state.shown, draft, streamGapMs(draft.length))
      if (shown !== state.shown || draft !== state.text) {
        pacedRef.current = { text: draft, shown }
        setPaced(pacedRef.current)
      }
      schedule()
    }
    const schedule = () => {
      if (cancelled || timer) return
      const draft = read()
      const state = pacedRef.current
      if (reducedMotion()) {
        if (state.text !== draft || state.shown !== draft.length) {
          pacedRef.current = { text: draft, shown: draft.length }
          setPaced(pacedRef.current)
        }
        return
      }
      if (state.shown >= draft.length) return
      timer = window.setTimeout(step, streamGapMs(draft.length))
    }
    const sync = () => {
      if (cancelled) return
      const draft = read()
      const state = pacedRef.current
      if (reducedMotion()) {
        if (state.text !== draft || state.shown !== draft.length) {
          pacedRef.current = { text: draft, shown: draft.length }
          setPaced(pacedRef.current)
        }
        return
      }
      if (!draft.startsWith(state.text.slice(0, state.shown))) {
        pacedRef.current = { text: draft, shown: 0 }
        setPaced(pacedRef.current)
      }
      schedule()
    }
    sync()
    const unsubscribe = store.subscribe(sync)
    return () => {
      cancelled = true
      unsubscribe()
      window.clearTimeout(timer)
    }
  }, [paused, store, runId, text])
  if (paused) return current.text.slice(0, current.shown)
  if (text !== null) return instant ? text : current.text.slice(0, current.shown)
  return paced.text.slice(0, paced.shown)
}
