import { readMigrated } from './migratedStorage'
export const HIDDEN_BOTS_KEY = 'maru.hidden-bots'
const LEGACY_HIDDEN_BOTS_KEY = 'maru.hidden-agents'

type Listener = () => void

const listeners = new Set<Listener>()
let cached: string[] | null = null
let serverWrite: ((ids: string[]) => void) | null = null
let readOnly = false

function read(): string[] {
  try {
    const raw = readMigrated(HIDDEN_BOTS_KEY, LEGACY_HIDDEN_BOTS_KEY)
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

export function loadHiddenBots(): string[] {
  if (cached === null) cached = read()
  return cached
}

export function localHiddenBots(): string[] {
  return read()
}

export function followServerHidden(ids: readonly string[], write: (ids: string[]) => void): void {
  readOnly = false
  serverWrite = write
  cached = [...ids]
  emit()
}

export function showCachedHidden(ids: readonly string[]): void {
  readOnly = true
  serverWrite = null
  cached = [...ids]
  emit()
}

export function followLocalHidden(): void {
  if (serverWrite === null && !readOnly) return
  readOnly = false
  serverWrite = null
  cached = read()
  emit()
}

export function saveHiddenBots(ids: readonly string[]): void {
  if (readOnly) return
  cached = [...ids]
  if (serverWrite) {
    serverWrite(cached)
    emit()
    return
  }
  try {
    window.localStorage.setItem(HIDDEN_BOTS_KEY, JSON.stringify(cached))
  } catch {} // oxlint-disable-line no-empty
  emit()
}

export function isHidden(agentId: string): boolean {
  return loadHiddenBots().includes(agentId)
}

export function hideBot(agentId: string): void {
  const current = loadHiddenBots()
  if (current.includes(agentId)) return
  saveHiddenBots([...current, agentId])
}

export function unhideBot(agentId: string): void {
  saveHiddenBots(loadHiddenBots().filter((id) => id !== agentId))
}

export function clearHiddenBot(agentId: string): void {
  unhideBot(agentId)
}

export function subscribeHiddenBots(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function resetHiddenBotsCache(): void {
  cached = null
  serverWrite = null
  readOnly = false
}
