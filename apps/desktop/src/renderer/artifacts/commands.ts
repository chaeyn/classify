import { useSyncExternalStore } from 'react'
import { nextPosition } from '../../shared/document-tree'
import {
  filePreviewRef,
  filePreviewTargetFromRef,
  type FilePreviewTarget,
} from '../../shared/file-preview'
import { createPane, findPaneByRef, listPanes } from '../workspace/splitTree'
import {
  focusPane,
  getWorkspaceState,
  openPaneAsTab,
  whenWorkspaceHydrated,
} from '../workspace/workspaceStore'
import { listDocuments } from './catalog'
import { getDocumentsApi } from './client'

export const DOCUMENT_DRAG = 'application/x-classify-document'

let alertMessage: string | null = null
const alertListeners = new Set<() => void>()

function emitAlert(): void {
  for (const listener of alertListeners) listener()
}

export function documentAlert(): string | null {
  return alertMessage
}

export function setDocumentAlert(message: string | null): void {
  if (alertMessage === message) return
  alertMessage = message
  emitAlert()
}

export function useDocumentAlert(): string | null {
  return useSyncExternalStore(
    (listener) => {
      alertListeners.add(listener)
      return () => alertListeners.delete(listener)
    },
    documentAlert,
    documentAlert,
  )
}

export function newDocumentId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `document-${hex}`
}

export function openDocumentTab(id: string, duplicate = false): string {
  if (!duplicate) {
    const existing = findPaneByRef(getWorkspaceState().tree, `doc:${id}`, 'artifact')
    if (existing) {
      focusPane(existing.id)
      return existing.id
    }
  }
  return openPaneAsTab(createPane('artifact', `doc:${id}`))
}

export function openFilePreview(target: FilePreviewTarget): string {
  const existing = listPanes(getWorkspaceState().tree).find(
    (pane) =>
      pane.kind === 'artifact' && filePreviewTargetFromRef(pane.ref)?.mediaId === target.mediaId,
  )
  if (existing) {
    focusPane(existing.id)
    return existing.id
  }
  return openPaneAsTab(createPane('artifact', filePreviewRef(target)))
}

export function openArtifactsHome(): string {
  const existing = listPanes(getWorkspaceState().tree).find(
    (pane) => pane.kind === 'artifact' && pane.ref === 'list',
  )
  if (existing) {
    focusPane(existing.id)
    return existing.id
  }
  return openPaneAsTab(createPane('artifact', 'list'))
}

export async function openArtifactsHomeWhenReady(): Promise<string> {
  await whenWorkspaceHydrated()
  return openArtifactsHome()
}

export async function openFilePreviewWhenReady(target: FilePreviewTarget): Promise<string> {
  await whenWorkspaceHydrated()
  return openFilePreview(target)
}

export async function openDocumentWhenReady(id: string): Promise<string> {
  await whenWorkspaceHydrated()
  return openDocumentTab(id)
}

export async function createAndOpenDocument(): Promise<void> {
  const id = newDocumentId()
  const result = await getDocumentsApi().create({
    id,
    kind: 'page',
    parent: null,
    position: nextPosition(listDocuments(), null),
    key: crypto.randomUUID(),
    title: '',
  })
  if (!result.ok) {
    setDocumentAlert(result.message)
    openArtifactsHome()
    return
  }
  setDocumentAlert(null)
  openDocumentTab(id)
}

export async function placeDocument(id: string, parent: string | null): Promise<void> {
  const result = await getDocumentsApi().move({
    id,
    parent,
    position: nextPosition(
      listDocuments().filter((document) => document.id !== id),
      parent,
    ),
    key: crypto.randomUUID(),
  })
  setDocumentAlert(result.ok ? null : result.message)
}

export async function trashDocument(id: string): Promise<void> {
  const result = await getDocumentsApi().trash({ id, key: crypto.randomUUID() })
  setDocumentAlert(result.ok ? null : result.message)
}

export async function restoreDocument(id: string): Promise<void> {
  const result = await getDocumentsApi().restore({ id, key: crypto.randomUUID() })
  setDocumentAlert(result.ok ? null : result.message)
}

const FILTER_FOCUS_TIMEOUT_MS = 3000

function focusListFilter(paneId: string): void {
  if (typeof document === 'undefined') return
  const selector = `[data-pane-id="${CSS.escape(paneId)}"] .documents-search`
  const focusFilter = () => {
    const field = document.querySelector<HTMLElement>(selector)
    field?.focus()
    return field !== null && field === document.activeElement
  }
  if (focusFilter()) return

  const stop = () => {
    observer.disconnect()
    window.clearTimeout(timeout)
  }
  const observer = new MutationObserver(() => {
    if (getWorkspaceState().focusedPaneId !== paneId || focusFilter()) stop()
  })
  const timeout = window.setTimeout(stop, FILTER_FOCUS_TIMEOUT_MS)
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributeFilter: ['data-tab-hidden', 'data-concealed'],
  })
}

export function searchDocuments(): void {
  focusListFilter(openArtifactsHome())
}
