import { useState, useSyncExternalStore } from 'react'
import type { UsageListView } from '../../shared/usage'
import { readFakeUsage } from './fixture'

let current: UsageListView | null = null
let stopEvents: (() => void) | null = null
const listeners = new Set<() => void>()

export function publishUsage(list: UsageListView): void {
  current = list
  for (const listener of listeners) listener()
}

export function reloadUsageFeed(): void {
  const usage = window.classify?.usage
  if (!usage) return
  void usage.list(false).then(
    (result) => {
      if (result.ok) publishUsage(result.list)
    },
    () => undefined,
  )
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (stopEvents === null && window.classify?.usage) {
    stopEvents = window.classify.usage.onList(publishUsage)
    reloadUsageFeed()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    stopEvents?.()
    stopEvents = null
  }
}

function snapshot(): UsageListView | null {
  return current
}

export function useUsageFeed(): UsageListView | null {
  const live = useSyncExternalStore(subscribe, snapshot)
  const [fake] = useState(() => {
    const load = readFakeUsage(window.location.search, Date.now())
    return load?.ok ? load.list : null
  })
  return fake ?? live
}
