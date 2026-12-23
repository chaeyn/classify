import { useSyncExternalStore } from 'react'
import type { DocumentRecord } from '@chaeyn/classify-protocol'
import type { DocumentsApi, DocumentsSnapshot } from '../../shared/documents'
import { artifactPaneBranch, documentIdFromRef } from '../../shared/artifact-ref'
import { filePreviewTargetFromRef } from '../../shared/file-preview'
import { notesPaneTitle } from '../notes/title'
import { firstLine } from '../../shared/document-tree'
import { t, useT } from '../i18n'

const EMPTY: DocumentsSnapshot = {
  dataId: null,
  offline: true,
  eventSeq: 0,
  backup: { at: null, documentSeq: 0 },
  documents: [],
  saves: [],
}

let snapshot: DocumentsSnapshot = EMPTY
let revision = 0
const liveTitles = new Map<string, string>()
const listeners = new Set<() => void>()
let stopIndex: (() => void) | null = null

function emit(): void {
  revision += 1
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function clearLiveTitles(): void {
  if (liveTitles.size === 0) return
  liveTitles.clear()
  emit()
}

export function publishDocumentTitle(id: string, value: string): void {
  const title = firstLine(value)
  if (liveTitles.get(id) === title) return
  liveTitles.set(id, title)
  emit()
}

export function documentRawTitle(id: string): string {
  const live = liveTitles.get(id)
  if (live !== undefined) return live
  const row = snapshot.documents.find((document) => document.id === id)
  return row?.title ?? ''
}

export function documentTabTitle(id: string | null): string {
  if (!id) return t('artifacts.untitled')
  const live = liveTitles.get(id)
  if (live !== undefined && live.trim() !== '') return live
  const row = snapshot.documents.find((document) => document.id === id)
  if (row && row.title.trim() !== '') return row.title
  return t('artifacts.untitled')
}

export function listDocuments(): readonly DocumentRecord[] {
  return snapshot.documents
}

export function listPaletteDocuments(): { id: string; title: string }[] {
  return snapshot.documents
    .filter((document) => document.trashedAt === null)
    .map((document) => ({ id: document.id, title: documentTabTitle(document.id) }))
}

export function useDocumentsSnapshot(): DocumentsSnapshot {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  )
}

export function useDocumentsRevision(): number {
  return useSyncExternalStore(
    subscribe,
    () => revision,
    () => revision,
  )
}

export function useArtifactPaneTitle(pane: { kind: string; ref: string | null }): string {
  useT()
  useDocumentsRevision()
  const branch = artifactPaneBranch(pane)
  if (branch === 'list') return t('artifacts.menu.title')
  if (branch === 'document') return documentTabTitle(documentIdFromRef(pane.ref))
  if (branch === 'file') return t('artifacts.page')
  if (branch === 'attachment')
    return filePreviewTargetFromRef(pane.ref)?.name ?? t('artifacts.document')
  if (branch === 'notes') return notesPaneTitle(pane.ref)
  return t('artifacts.document')
}

export function startCatalog(api: DocumentsApi): () => void {
  stopIndex?.()
  const onIndex = (next: DocumentsSnapshot) => {
    snapshot = next
    emit()
  }
  stopIndex = api.onIndex(onIndex)
  void api.index().then(onIndex, () => undefined)
  return () => {
    stopIndex?.()
    stopIndex = null
  }
}

export function resetCatalog(): void {
  stopIndex?.()
  stopIndex = null
  snapshot = EMPTY
  liveTitles.clear()
  emit()
}
