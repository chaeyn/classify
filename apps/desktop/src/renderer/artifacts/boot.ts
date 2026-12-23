import { startCatalog } from './catalog'
import { getDocumentsApi, getDocumentsMemory, documentsAreFake } from './client'
import {
  openDocumentWhenReady,
  openArtifactsHomeWhenReady,
  openFilePreviewWhenReady,
  setDocumentAlert,
} from './commands'
import { fixtureTarget, type FixtureKind } from './files/fixtures'
import type { DocumentStatusSeed, SeedDocument } from './memory'

type DocumentsAuditHook = {
  reset(): void
  seed(documents: SeedDocument[]): void
  openHome(): Promise<string>
  openDocument(id: string): Promise<string>
  openFile(kind: FixtureKind): Promise<string>
  show(status: DocumentStatusSeed): void
  warn(message: string): void
  typeLinks(text: string): void
}

declare global {
  interface Window {
    __classifyDocuments?: DocumentsAuditHook
  }
}

let started = false

export function bootDocuments(): void {
  if (started || typeof window === 'undefined') return
  started = true
  startCatalog(getDocumentsApi())
  if (!documentsAreFake()) return
  const memory = getDocumentsMemory()
  window.__classifyDocuments = {
    reset() {
      memory.reset()
    },
    seed(documents) {
      memory.seed(documents)
    },
    openHome() {
      return openArtifactsHomeWhenReady()
    },
    openDocument(id) {
      return openDocumentWhenReady(id)
    },
    openFile(kind) {
      return openFilePreviewWhenReady(fixtureTarget(kind))
    },
    show(status) {
      memory.show(status)
    },
    warn(message) {
      setDocumentAlert(message)
    },
    typeLinks(text) {
      void import('./editorView').then((mod) => mod.insertActiveDocumentText(text))
    },
  }
}
