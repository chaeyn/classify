import type { DocumentsApi } from '../../shared/documents'
import { documentsMemory, type DocumentsMemory } from './memory'
import { isFake } from '../assistant/demoMode'

let override: DocumentsApi | null = null

export function setDocumentsApi(api: DocumentsApi | null): void {
  override = api
}

export function documentsAreFake(): boolean {
  if (typeof window === 'undefined') return false
  return isFake(new URLSearchParams(window.location.search).get('fake'))
}

export function getDocumentsApi(): DocumentsApi {
  if (override) return override
  if (typeof window === 'undefined' || documentsAreFake() || !window.classify?.documents)
    return documentsMemory
  return window.classify.documents
}

export function getDocumentsMemory(): DocumentsMemory {
  return documentsMemory
}
