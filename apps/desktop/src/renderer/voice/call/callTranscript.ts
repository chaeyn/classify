import { useSyncExternalStore } from 'react'

let open = true
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function callTranscriptOpen(): boolean {
  return open
}

export function setCallTranscriptOpen(next: boolean): void {
  if (open === next) return
  open = next
  emit()
}

export function toggleCallTranscript(): void {
  setCallTranscriptOpen(!open)
}

function subscribeCallTranscript(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useCallTranscriptOpen(): boolean {
  return useSyncExternalStore(subscribeCallTranscript, callTranscriptOpen, callTranscriptOpen)
}
