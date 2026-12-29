import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Run } from '../../shared/assistant'
import type { ClassifyBridge } from '../../shared/bridge'
import type { ConnectionApi } from '../../shared/connection'
import type { WorkersApi } from '../../shared/jobs'
import type { MemoryApi } from '../../shared/memory'
import type { ServerConnectorsApi } from '../../shared/server-connectors'
import type { ServerSettingsApi } from '../../shared/server-settings'
import type { SubscriptionsApi } from '../../shared/subscriptions'
import type { TaskModelsApi } from '../../shared/task-models'
import type { WorkspaceLayoutApi } from '../../shared/workspace-layout'
import type { AssistantState, AssistantStore, SteadyAssistantState } from './store'
import { sameValue } from './stableItems'

export type AssistantEnvironment = {
  store: AssistantStore
  platform: string
  versions: ClassifyBridge['versions'] | null
  hasApprovals: boolean
  connection: ConnectionApi | null
  memory: MemoryApi | null
  workers: WorkersApi | null
  subscriptions?: SubscriptionsApi | null
  serverSettings?: ServerSettingsApi | null
  taskModels?: TaskModelsApi | null
  serverConnectors?: ServerConnectorsApi | null
  workspaceLayout: WorkspaceLayoutApi | null
}

export const AssistantContext = createContext<AssistantEnvironment | null>(null)

export function useAssistant(): AssistantEnvironment {
  const environment = useContext(AssistantContext)
  if (!environment) throw new Error('useAssistant needs an AssistantContext provider')
  return environment
}

export function useAssistantState(): AssistantState {
  const { store } = useAssistant()
  return useSyncExternalStore(store.subscribe, store.getState)
}

function sameBesidesRuns(a: AssistantState, b: AssistantState): boolean {
  for (const key of Object.keys(b) as (keyof AssistantState)[]) {
    if (key !== 'runs' && a[key] !== b[key]) return false
  }
  return true
}

export function useSteadyAssistantState(): SteadyAssistantState {
  const { store } = useAssistant()
  const held = useRef<AssistantState | null>(null)
  return useSyncExternalStore(store.subscribe, () => {
    const next = store.getState()
    if (held.current && sameBesidesRuns(held.current, next)) return held.current
    held.current = next
    return next
  })
}

function sameRunWithoutDraftGrowth(a: Run, b: Run): boolean {
  if (a === b) return true
  for (const key of Object.keys(b) as (keyof Run)[]) {
    if (key === 'draft') continue
    if (key === 'steps') {
      if (!sameValue(a.steps, b.steps)) return false
      continue
    }
    if (a[key] !== b[key]) return false
  }
  const aHasDraft = a.draft.trim() !== ''
  const bHasDraft = b.draft.trim() !== ''
  if (aHasDraft !== bHasDraft) return false
  return !aHasDraft || b.draft.startsWith(a.draft)
}

function sameBesidesDraftGrowth(a: AssistantState, b: AssistantState): boolean {
  for (const key of Object.keys(b) as (keyof AssistantState)[]) {
    if (key === 'runs') continue
    if (a[key] !== b[key]) return false
  }
  const aRuns = Object.keys(a.runs)
  if (aRuns.length !== Object.keys(b.runs).length) return false
  for (const runId of aRuns) {
    const current = a.runs[runId]
    const next = b.runs[runId]
    if (!current || !next || !sameRunWithoutDraftGrowth(current, next)) return false
  }
  return true
}

export function useDraftAssistantState(): AssistantState {
  const { store } = useAssistant()
  const held = useRef<AssistantState | null>(null)
  return useSyncExternalStore(store.subscribe, () => {
    const next = store.getState()
    if (held.current && sameBesidesDraftGrowth(held.current, next)) return held.current
    held.current = next
    return next
  })
}

export function useAssistantSelector<T>(select: (state: AssistantState) => T): T {
  const { store } = useAssistant()
  return useSyncExternalStore(store.subscribe, () => select(store.getState()))
}

function wallClock(): number {
  return Date.now()
}

export function useNow(live: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => wallClock())
  useEffect(() => {
    if (!live) return
    const timer = window.setInterval(() => setNow(wallClock()), intervalMs)
    return () => window.clearInterval(timer)
  }, [live, intervalMs])
  return live ? wallClock() : now
}

export const PortalContainer = createContext<HTMLElement | null>(null)

export function usePortalContainer(): HTMLElement | null {
  return useContext(PortalContainer)
}

export const AGENT_SHORTCUT_COUNT = 9

function isMac(platform: string): boolean {
  return platform === 'darwin'
}

export function shortcutLabel(platform: string, key: string): string {
  return isMac(platform) ? `⌘${key}` : `Ctrl+${key}`
}

export function botShortcutLabel(platform: string, slot: number): string {
  return isMac(platform) ? `⌘⌥${slot}` : `Ctrl+Alt+${slot}`
}
