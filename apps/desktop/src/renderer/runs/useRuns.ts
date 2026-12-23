import { useSyncExternalStore } from 'react'
import type { RunsListing, SessionKey } from '../../shared/runs'

const POLL_MS_LOCAL = 30_000
const POLL_MS_SSH = 5_000

interface RunsSnapshot {
  readonly listing: RunsListing | null
  readonly error: boolean
  readonly opening: ReadonlySet<SessionKey>
}

const NONE: ReadonlySet<SessionKey> = new Set()
let snapshot: RunsSnapshot = { listing: null, error: false, opening: NONE }
const listeners = new Set<() => void>()
let poller: { kind: 'idle' } | { kind: 'polling' } | { kind: 'waiting'; timer: number } = {
  kind: 'idle',
}
let pollAgain = false
let pollSeq = 0
const openedAfterPoll = new Map<SessionKey, number>()
let stopChanged: (() => void) | null = null

function openingKeys(): ReadonlySet<SessionKey> {
  return openedAfterPoll.size === 0 ? NONE : new Set(openedAfterPoll.keys())
}

function notify(): void {
  for (const listener of listeners) listener()
}

function pollDelayMs(): number {
  const locations = snapshot.listing?.locations ?? []
  return locations.some((location) => location.kind === 'ssh') ? POLL_MS_SSH : POLL_MS_LOCAL
}

async function poll(): Promise<void> {
  poller = { kind: 'polling' }
  pollAgain = false
  const seq = ++pollSeq
  try {
    const listing = await window.classify.runs.list()
    for (const [key, before] of openedAfterPoll) if (before < seq) openedAfterPoll.delete(key)
    snapshot = { listing, error: false, opening: openingKeys() }
  } catch {
    snapshot = { ...snapshot, error: true }
  }
  notify()
  if (pollAgain) {
    void poll()
    return
  }
  poller =
    listeners.size > 0
      ? { kind: 'waiting', timer: window.setTimeout(() => void poll(), pollDelayMs()) }
      : { kind: 'idle' }
}

export function refreshRuns(): void {
  if (poller.kind === 'waiting') clearTimeout(poller.timer)
  if (poller.kind === 'polling') {
    pollAgain = true
    return
  }
  void poll()
}

export function sessionOpened(key: SessionKey): void {
  openedAfterPoll.set(key, pollSeq)
  snapshot = { ...snapshot, opening: openingKeys() }
  notify()
  refreshRuns()
}

export function resetRunsForTests(): void {
  if (poller.kind === 'waiting') clearTimeout(poller.timer)
  poller = { kind: 'idle' }
  pollAgain = false
  pollSeq = 0
  openedAfterPoll.clear()
  snapshot = { listing: null, error: false, opening: NONE }
  listeners.clear()
  stopChanged?.()
  stopChanged = null
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    stopChanged = window.classify?.runs.onChanged(() => refreshRuns()) ?? null
  }
  if (poller.kind === 'idle') void poll()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopChanged?.()
      stopChanged = null
      if (poller.kind === 'waiting') {
        clearTimeout(poller.timer)
        poller = { kind: 'idle' }
      }
    }
  }
}

export function useRuns(): RunsSnapshot {
  return useSyncExternalStore(subscribe, () => snapshot)
}
