import { NOTES_REF, notePathFromRef, notesRef } from '../../shared/artifact-ref'
import { featureMissingText } from '@chaeyn/classify-protocol'
import type { VaultApi } from '../../shared/vault'
import { createPane, listPanes } from '../workspace/splitTree'
import {
  focusPane,
  getWorkspaceState,
  openPaneAsTab,
  setArtifactPaneRef,
  whenWorkspaceHydrated,
} from '../workspace/workspaceStore'
import { createMemoryVault, type MemoryVault } from './memory'
import { isDemo, isFake } from '../assistant/demoMode'
import { DEMO_SEED } from './demoVault'

type NotesAuditHook = {
  reset(): void
  outdated(): void
  touch(path: string): void
  open(path: string | null): Promise<string>
}

declare global {
  interface Window {
    __classifyNotes?: NotesAuditHook
  }
}

const MISSING = { side: 'server', feature: 'vault.call' } as const

const OUTDATED = {
  ok: false,
  code: 'outdated',
  error: featureMissingText(MISSING),
  missing: MISSING,
} as const

const outdatedVault: VaultApi = {
  status: async () => OUTDATED,
  use: async () => OUTDATED,
  list: async () => OUTDATED,
  read: async () => OUTDATED,
  write: async () => OUTDATED,
  search: async () => OUTDATED,
}

let override: VaultApi | null = null
let memory: MemoryVault | null = null

function fake(): boolean {
  return (
    typeof window !== 'undefined' && isFake(new URLSearchParams(window.location.search).get('fake'))
  )
}

function memoryVault(): MemoryVault {
  const query = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search)
  return (memory ??= createMemoryVault(
    isDemo(query.get('fake')) ? DEMO_SEED : undefined,
    query.get('fakeSemantic') === 'down',
  ))
}

export function setVaultApi(api: VaultApi | null): void {
  override = api
}

export function getVaultApi(): VaultApi {
  if (override) return override
  if (typeof window === 'undefined' || fake() || !window.classify?.vault) return memoryVault()
  return window.classify.vault
}

export function openNotes(path: string | null = null): string {
  const existing = listPanes(getWorkspaceState().tree).find(
    (pane) => pane.kind === 'artifact' && (pane.ref === NOTES_REF || notePathFromRef(pane.ref)),
  )
  if (existing) {
    if (path) setArtifactPaneRef(existing.id, notesRef(path))
    focusPane(existing.id)
    return existing.id
  }
  return openPaneAsTab(createPane('artifact', notesRef(path)))
}

export function bootNotes(): void {
  if (!fake() || typeof window === 'undefined') return
  window.__classifyNotes = {
    reset: () => {
      setVaultApi(null)
      memoryVault().reset()
    },
    outdated: () => setVaultApi(outdatedVault),
    touch: (path) => memoryVault().touch(path),
    async open(path) {
      await whenWorkspaceHydrated()
      return openNotes(path)
    },
  }
}
