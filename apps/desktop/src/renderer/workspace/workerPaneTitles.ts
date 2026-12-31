import { useSyncExternalStore } from 'react'

const titles = new Map<string, { title: string; dotKey?: string }>()
const listeners = new Set<() => void>()
let version = 0

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function setWorkerPaneTitle(paneId: string, title: string, dotKey?: string): void {
  const current = titles.get(paneId)
  if (!title || (current?.title === title && current.dotKey === dotKey)) return
  titles.set(paneId, { title, dotKey })
  emit()
}

export function forgetWorkerPaneTitle(paneId: string): void {
  if (titles.delete(paneId)) emit()
}

export function resetWorkerPaneTitles(): void {
  if (titles.size === 0) return
  titles.clear()
  emit()
}

export function workerPaneTitle(paneId: string): string | null {
  return titles.get(paneId)?.title ?? null
}

export function workerTabDotKey(paneId: string): string | undefined {
  return titles.get(paneId)?.dotKey
}

function subscribeWorkerPaneTitles(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function workerPaneTitlesVersion(): number {
  return version
}

export function useWorkerPaneTitles(): number {
  return useSyncExternalStore(
    subscribeWorkerPaneTitles,
    workerPaneTitlesVersion,
    workerPaneTitlesVersion,
  )
}
