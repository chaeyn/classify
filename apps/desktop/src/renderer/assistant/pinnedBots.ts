import { readMigrated } from './migratedStorage'
export const PINNED_BOTS_KEY = 'maru.pinned-bots'
const LEGACY_PINNED_BOTS_KEY = 'maru.pinned-agents'

type Listener = () => void

const listeners = new Set<Listener>()
let cached: string[] | null = null
let serverWrite: ((ids: string[]) => void) | null = null
let readOnly = false

function read(): string[] {
  try {
    const raw = readMigrated(PINNED_BOTS_KEY, LEGACY_PINNED_BOTS_KEY)
    if (raw == null || raw === '') return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((id): id is string => typeof id === 'string' && id.trim() !== '')
  } catch {
    return []
  }
}

function emit(): void {
  for (const listener of listeners) listener()
}

export function loadPinnedBots(): string[] {
  if (cached === null) cached = read()
  return cached
}

export function localPinnedBots(): string[] {
  return read()
}

export function followServerPins(ids: readonly string[], write: (ids: string[]) => void): void {
  readOnly = false
  serverWrite = write
  cached = [...ids]
  emit()
}

export function showCachedPins(ids: readonly string[]): void {
  readOnly = true
  serverWrite = null
  cached = [...ids]
  emit()
}

export function followLocalPins(): void {
  if (serverWrite === null && !readOnly) return
  readOnly = false
  serverWrite = null
  cached = read()
  emit()
}

export function savePinnedBots(ids: readonly string[]): void {
  if (readOnly) return
  cached = [...ids]
  if (serverWrite) {
    serverWrite(cached)
    emit()
    return
  }
  try {
    window.localStorage.setItem(PINNED_BOTS_KEY, JSON.stringify(cached))
  } catch {} // oxlint-disable-line no-empty
  emit()
}

export function isPinned(agentId: string): boolean {
  return loadPinnedBots().includes(agentId)
}

export function pinBot(agentId: string): void {
  const current = loadPinnedBots()
  if (current.includes(agentId)) return
  savePinnedBots([...current, agentId])
}

export function unpinBot(agentId: string): void {
  savePinnedBots(loadPinnedBots().filter((id) => id !== agentId))
}

export function clearPinnedBot(agentId: string): void {
  unpinBot(agentId)
}

export function subscribePinnedBots(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function resetPinnedBotsCache(): void {
  cached = null
  serverWrite = null
  readOnly = false
}
