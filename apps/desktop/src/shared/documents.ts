import type { DocumentRecord } from '@chaeyn/classify-protocol'
import type { DocumentBacklinkAnswer, DocumentSearchHit } from './document-links'

export type DocumentCreateInput = {
  readonly id: string
  readonly kind: DocumentRecord['kind']
  readonly parent: string | null
  readonly position: string
  readonly key: string
  readonly title?: string
  readonly body?: string
  readonly props?: Record<string, unknown>
}

export type DocumentMoveInput = {
  readonly id: string
  readonly parent: string | null
  readonly position: string
  readonly key: string
}

export type DocumentIdInput = {
  readonly id: string
  readonly key: string
}

export type DocumentMutation =
  { ok: true; document: DocumentRecord } | { ok: false; message: string }

export const DOCUMENTS_CHANNELS = {
  state: 'documents:state',
  apply: 'documents:apply',
  save: 'documents:save',
  index: 'documents:index',
  open: 'documents:open',
  close: 'documents:close',
  create: 'documents:create',
  move: 'documents:move',
  trash: 'documents:trash',
  restore: 'documents:restore',
  stageMedia: 'documents:stage-media',
  search: 'documents:search',
  backlinks: 'documents:backlinks',
  readPendingMedia: 'documents:read-pending-media',
  quarantine: 'documents:quarantine',
  quarantineState: 'documents:quarantine-state',
  revisions: 'documents:revisions',
  revert: 'documents:revert',
  exportMarkdown: 'documents:export-markdown',
  update: 'documents:update',
  saveChanged: 'documents:save-changed',
  indexChanged: 'documents:index-changed',
} as const

export type DocumentSaveLevel = 'device' | 'server' | 'backed-up'

export type DocumentsBackup = {
  readonly at: string | null
  readonly documentSeq: number
  readonly sameDisk?: boolean
}

export type DocumentSave = {
  readonly id: string
  readonly level: DocumentSaveLevel
  readonly pending: number
  readonly offline: boolean
  readonly trashedOn?: string | null
}

export type DocumentRevision = {
  readonly id: string
  readonly author: string
  readonly created: string
  readonly body: string
  readonly props: unknown
}

export type DocumentRevertInput = {
  readonly id: string
  readonly revision: string
  readonly key: string
}

export type DocumentRevertResult = { ok: true } | { ok: false; message: string }

export type DocumentSearchAnswer =
  | { readonly offline: false; readonly documents: readonly DocumentSearchHit[] }
  | { readonly offline: true }

export type DocumentsSnapshot = {
  readonly dataId: string | null
  readonly offline: boolean
  readonly eventSeq: number
  readonly backup: DocumentsBackup
  readonly documents: readonly DocumentRecord[]
  readonly saves: readonly DocumentSave[]
}

export type QuarantinedDocument = {
  readonly dataId: string
  readonly id: string
  readonly reason: string
}

export interface DocumentsApi {
  state(id: string): Promise<Uint8Array | null>
  apply(id: string, update: Uint8Array): Promise<DocumentSave>
  save(id: string): Promise<DocumentSave>
  index(): Promise<DocumentsSnapshot>
  open(id: string): Promise<void>
  close(id: string): Promise<void>
  create(input: DocumentCreateInput): Promise<DocumentMutation>
  move(input: DocumentMoveInput): Promise<DocumentMutation>
  trash(input: DocumentIdInput): Promise<DocumentMutation>
  restore(input: DocumentIdInput): Promise<DocumentMutation>
  stageMedia(name: string, type: string, bytes: Uint8Array): Promise<string>
  search(query: string): Promise<DocumentSearchAnswer>
  backlinks(id: string): Promise<DocumentBacklinkAnswer>
  readPendingMedia(id: string): Promise<{ bytes: Uint8Array; type: string } | null>
  quarantine(): Promise<QuarantinedDocument[]>
  quarantineState(dataId: string, id: string): Promise<Uint8Array | null>
  revisions(id: string): Promise<DocumentRevision[]>
  revert(input: DocumentRevertInput): Promise<DocumentRevertResult>
  exportMarkdown(name: string, markdown: string): Promise<boolean>
  onUpdate(listener: (id: string, update: Uint8Array) => void): () => void
  onSave(listener: (save: DocumentSave) => void): () => void
  onIndex(listener: (snapshot: DocumentsSnapshot) => void): () => void
}

const EMPTY_BACKUP: DocumentsBackup = { at: null, documentSeq: 0 }

export function documentSaveLevel(input: {
  readonly pending: number
  readonly updateSeq: number
  readonly ackedSeq?: number
  readonly backup: DocumentsBackup
}): DocumentSaveLevel {
  if (input.pending > 0) return 'device'
  const backup = input.backup ?? EMPTY_BACKUP
  const seq = Math.max(input.updateSeq, input.ackedSeq ?? 0)
  if (backup.at !== null && backup.sameDisk !== true && seq <= backup.documentSeq)
    return 'backed-up'
  return 'server'
}
