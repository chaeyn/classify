import { useMemo, useSyncExternalStore } from 'react'
import type { BrowserHistoryEntry } from '../../shared/browser'
import { useT } from '../i18n'
import { asideLabelFor } from '../links/useAsideLabel'

type BrowserChromeSnapshot = {
  readonly history: readonly BrowserHistoryEntry[]
  readonly asideLabel: string
}

type ChromeState = {
  readonly history: readonly BrowserHistoryEntry[]
  readonly browserName: string | null
}

let snapshot: ChromeState = {
  history: [],
  browserName: null,
}
const listeners = new Set<() => void>()
let stopHistory: (() => void) | null = null
let started = false

function emit(): void {
  for (const listener of listeners) listener()
}

function ensureStarted(): void {
  if (started) return
  started = true
  const api = window.classify?.browser
  if (!api) return
  void api.historyList().then((history) => {
    snapshot = { ...snapshot, history }
    emit()
  })
  void api.defaultBrowserName().then((name) => {
    snapshot = { ...snapshot, browserName: name || null }
    emit()
  })
  stopHistory = api.onHistoryChange((history) => {
    snapshot = { ...snapshot, history }
    emit()
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  ensureStarted()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopHistory?.()
      stopHistory = null
      started = false
    }
  }
}

export function useBrowserChrome(): BrowserChromeSnapshot {
  const t = useT()
  const state = useSyncExternalStore(subscribe, () => snapshot)
  return useMemo(
    () => ({ history: state.history, asideLabel: asideLabelFor(t, state.browserName) }),
    [state, t],
  )
}

export function resetBrowserChromeStore(): void {
  stopHistory?.()
  stopHistory = null
  started = false
  listeners.clear()
  snapshot = { history: [], browserName: null }
}
