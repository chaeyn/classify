import { useSyncExternalStore } from 'react'

export type CallPresence = {
  readonly active: boolean
  readonly failed: boolean
  readonly sessionKey: string | null
}

const IDLE: CallPresence = { active: false, failed: false, sessionKey: null }
let current = IDLE
const listeners = new Set<() => void>()

export function reportCallPresence(next: CallPresence): void {
  if (
    current.active === next.active &&
    current.failed === next.failed &&
    current.sessionKey === next.sessionKey
  ) {
    return
  }
  current = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function snapshot(): CallPresence {
  return current
}

export function useCallPresence(): CallPresence {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
