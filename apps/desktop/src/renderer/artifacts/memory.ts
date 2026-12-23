import { applyTextDiff, isRecord, type DocumentRecord } from '@chaeyn/classify-protocol'
import * as Y from 'yjs'
import type {
  DocumentIdInput,
  DocumentMutation,
  DocumentRevertInput,
  DocumentRevertResult,
  DocumentRevision,
  DocumentSave,
  DocumentsApi,
  DocumentsBackup,
  DocumentsSnapshot,
  QuarantinedDocument,
} from '../../shared/documents'
import { firstLine, leavesCollection, makesCycle } from '../../shared/document-tree'
import { backlinksIn, searchCached, type CachedDocument } from '../../shared/document-links'
import { textAfterRevert } from '../../shared/text-revert'
import { clearLiveTitles } from './catalog'
import { readArray, readMap, replaceArray, replaceMap } from './collections/yjson'

export type SeedDocument = {
  readonly id: string
  readonly title: string
  readonly parent?: string | null
  readonly body?: string
  readonly props?: Record<string, unknown>
  readonly schema?: DocumentRecord['schema']
  readonly views?: readonly unknown[]
  readonly kind?: DocumentRecord['kind']
  readonly trashed?: boolean
  readonly position?: string
  readonly conversation?: string | null
  readonly name?: string | null
  readonly updated?: string
}

export type DocumentStatusSeed = {
  readonly id: string
  readonly level?: DocumentSave['level']
  readonly pending?: number
  readonly offline?: boolean
  readonly backup?: DocumentsBackup
  readonly trashedOn?: string | null
  readonly revision?: {
    readonly id: string
    readonly author: string
    readonly created: string
    readonly body: string
    readonly after: string
  } | null
  readonly quarantine?: readonly (QuarantinedDocument & {
    readonly title?: string
    readonly body?: string
  })[]
}

export type DocumentsMemory = DocumentsApi & {
  reset(): void
  seed(documents: readonly SeedDocument[]): void
  show(status: DocumentStatusSeed): void
  readonly exports: { name: string; markdown: string }[]
}

type Row = {
  record: DocumentRecord
  doc: Y.Doc
}

const REFUSAL = 'a document cannot move into its own subtree'
const LEAVES = 'a row cannot leave its collection'

export function createDocumentsMemory(): DocumentsMemory {
  const rows = new Map<string, Row>()
  const keys = new Map<string, string>()
  let eventSeq = 0
  let offline = false
  let backup: DocumentsBackup = { at: null, documentSeq: 0 }
  let saves: DocumentSave[] = []
  const revisionRows = new Map<string, DocumentRevision[]>()
  const revisionAfter = new Map<string, string>()
  let quarantined: QuarantinedDocument[] = []
  const quarantineBodies = new Map<string, Uint8Array>()
  const exports: { name: string; markdown: string }[] = []
  const updateListeners = new Set<(id: string, update: Uint8Array) => void>()
  const saveListeners = new Set<(save: DocumentSave) => void>()
  const indexListeners = new Set<(snapshot: DocumentsSnapshot) => void>()

  function now(): string {
    return new Date().toISOString()
  }

  function records(): DocumentRecord[] {
    return [...rows.values()].map((row) => row.record)
  }

  function cachedRows(): CachedDocument[] {
    return [...rows.values()].map((row) => ({
      id: row.record.id,
      title: row.record.title,
      body: row.doc.getText('body').toString(),
      parent: row.record.parent,
      updated: row.record.updated,
      trashed: row.record.trashedAt !== null,
      props: row.record.props,
    }))
  }

  function snapshot(): DocumentsSnapshot {
    return {
      dataId: 'memory',
      offline,
      eventSeq,
      backup,
      documents: records(),
      saves,
    }
  }

  function emitIndex(): void {
    eventSeq += 1
    const next = snapshot()
    for (const listener of indexListeners) listener(next)
  }

  function saveOf(id: string): DocumentSave {
    return { id, level: 'device', pending: 0, offline: false }
  }

  function missing(id: string): DocumentMutation {
    return { ok: false, message: `no document ${id}` }
  }

  function rememberKey(key: string): DocumentRecord | null {
    const existingId = keys.get(key)
    return existingId ? (rows.get(existingId)?.record ?? null) : null
  }

  function writeDoc(
    doc: Y.Doc,
    title: string,
    body: string,
    props: Record<string, unknown> | null,
    schema: Record<string, unknown> | null = null,
    views: readonly unknown[] | null = null,
  ): void {
    doc.transact(() => {
      if (title) doc.getText('title').insert(0, title)
      if (body) doc.getText('body').insert(0, body)
      if (props) replaceMap(doc.getMap('props'), props)
      if (schema) replaceMap(doc.getMap('schema'), schema)
      if (views) replaceArray(doc.getArray('views'), [...views])
    })
  }

  function put(record: DocumentRecord, doc: Y.Doc): DocumentRecord {
    rows.set(record.id, { record, doc })
    emitIndex()
    return record
  }

  function subtree(id: string, seen = new Set<string>()): string[] {
    if (seen.has(id)) return []
    seen.add(id)
    const ids = [id]
    for (const [other, row] of rows) {
      if (row.record.parent === id) ids.push(...subtree(other, seen))
    }
    return ids
  }

  const api: DocumentsMemory = {
    async state(id) {
      const row = rows.get(id)
      return row ? Y.encodeStateAsUpdate(row.doc) : null
    },
    async apply(id, update) {
      const row = rows.get(id)
      if (!row) return saveOf(id)
      if (update.byteLength > 0) Y.applyUpdate(row.doc, update)
      const title = firstLine(row.doc.getText('title').toString())
      row.record = {
        ...row.record,
        title,
        props: row.doc.share.has('props') ? readMap(row.doc, 'props') : row.record.props,
        schema: row.doc.share.has('schema') ? readMap(row.doc, 'schema') : row.record.schema,
        views: row.doc.share.has('views') ? readArray(row.doc, 'views') : row.record.views,
        updated: now(),
        updateSeq: row.record.updateSeq + 1,
      }
      emitIndex()
      const save = saveOf(id)
      for (const listener of saveListeners) listener(save)
      return save
    },
    async save(id) {
      return saveOf(id)
    },
    async index() {
      return snapshot()
    },
    async open() {
      return undefined
    },
    async close() {
      return undefined
    },
    async create(input) {
      const previous = rememberKey(input.key)
      if (previous) return { ok: true, document: previous }
      if (input.parent !== null && !rows.has(input.parent)) return missing(input.parent)
      const doc = new Y.Doc()
      const props = isRecord(input.props) ? input.props : null
      writeDoc(doc, input.title ?? '', input.body ?? '', props)
      const record: DocumentRecord = {
        id: input.id,
        kind: input.kind,
        parent: input.parent,
        position: input.position,
        title: firstLine(input.title ?? ''),
        props,
        schema: null,
        views: null,
        updateSeq: 0,
        updated: now(),
        trashedAt: null,
      }
      keys.set(input.key, input.id)
      return { ok: true, document: put(record, doc) }
    },
    async move(input) {
      const previous = rememberKey(input.key)
      if (previous) return { ok: true, document: previous }
      const row = rows.get(input.id)
      if (!row) return missing(input.id)
      if (input.parent !== null && !rows.has(input.parent)) return missing(input.parent)
      const current = records()
      if (makesCycle(current, input.id, input.parent)) return { ok: false, message: REFUSAL }
      if (leavesCollection(current, input.id, input.parent)) return { ok: false, message: LEAVES }
      row.record = { ...row.record, parent: input.parent, position: input.position, updated: now() }
      keys.set(input.key, input.id)
      emitIndex()
      return { ok: true, document: row.record }
    },
    async trash(input) {
      return mark(input, true)
    },
    async restore(input) {
      return mark(input, false)
    },
    async search(query) {
      if (offline) return { offline: true }
      return { offline: false, documents: searchCached(cachedRows(), query) }
    },
    async backlinks(id) {
      return backlinksIn(id, cachedRows())
    },
    async stageMedia(_name, _type, bytes) {
      const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
      return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
    },
    async readPendingMedia() {
      return null
    },
    async quarantine() {
      return quarantined
    },
    async quarantineState(dataId, id) {
      return quarantineBodies.get(`${dataId}:${id}`) ?? null
    },
    async revisions(id) {
      return revisionRows.get(id) ?? []
    },
    async revert(input) {
      return revertTo(input)
    },
    async exportMarkdown(name, markdown) {
      exports.push({ name, markdown })
      return true
    },
    onUpdate(listener) {
      updateListeners.add(listener)
      return () => updateListeners.delete(listener)
    },
    onSave(listener) {
      saveListeners.add(listener)
      return () => saveListeners.delete(listener)
    },
    onIndex(listener) {
      indexListeners.add(listener)
      return () => indexListeners.delete(listener)
    },
    reset() {
      for (const row of rows.values()) row.doc.destroy()
      rows.clear()
      keys.clear()
      eventSeq = 0
      offline = false
      backup = { at: null, documentSeq: 0 }
      saves = []
      revisionRows.clear()
      revisionAfter.clear()
      quarantined = []
      quarantineBodies.clear()
      exports.splice(0)
      clearLiveTitles()
      emitIndex()
    },
    show(status) {
      if (status.offline !== undefined) offline = status.offline
      if (status.backup) backup = status.backup
      const previous = saves.find((row) => row.id === status.id)
      const next: DocumentSave = {
        id: status.id,
        level: status.level ?? previous?.level ?? 'server',
        pending: status.pending ?? previous?.pending ?? 0,
        offline: status.offline ?? offline,
        trashedOn:
          status.trashedOn === undefined ? (previous?.trashedOn ?? null) : status.trashedOn,
      }
      saves = [...saves.filter((row) => row.id !== status.id), next]
      if (status.revision) {
        revisionRows.set(status.id, [
          {
            id: status.revision.id,
            author: status.revision.author,
            created: status.revision.created,
            body: status.revision.body,
            props: {},
          },
        ])
        revisionAfter.set(status.revision.id, status.revision.after)
      } else if (status.revision === null) {
        revisionRows.delete(status.id)
      }
      if (status.quarantine) {
        quarantined = status.quarantine.map((item) => ({
          dataId: item.dataId,
          id: item.id,
          reason: item.reason,
        }))
        quarantineBodies.clear()
        for (const item of status.quarantine) {
          const doc = new Y.Doc()
          writeDoc(doc, item.title ?? '', item.body ?? '', null)
          quarantineBodies.set(`${item.dataId}:${item.id}`, Y.encodeStateAsUpdate(doc))
          doc.destroy()
        }
      }
      emitIndex()
    },
    exports,
    seed(documents) {
      for (const document of documents) {
        const doc = new Y.Doc()
        const props = isRecord(document.props) ? document.props : null
        const schema = isRecord(document.schema) ? document.schema : null
        const views = Array.isArray(document.views) ? document.views : null
        writeDoc(doc, document.title, document.body ?? '', props, schema, views)
        const record: DocumentRecord = {
          id: document.id,
          kind: document.kind ?? 'page',
          parent: document.parent ?? null,
          position: document.position ?? 'a0',
          title: firstLine(document.title),
          props,
          schema: document.schema ?? null,
          views,
          updateSeq: 0,
          updated: document.updated ?? now(),
          trashedAt: document.trashed ? (document.updated ?? now()) : null,
          ...(document.conversation !== undefined ? { conversation: document.conversation } : {}),
          ...(document.name !== undefined ? { name: document.name } : {}),
        }
        rows.set(document.id, { record, doc })
      }
      emitIndex()
    },
  }

  function mark(input: DocumentIdInput, trashing: boolean): DocumentMutation {
    const previous = rememberKey(input.key)
    if (previous) return { ok: true, document: previous }
    if (!rows.has(input.id)) return missing(input.id)
    const at = now()
    let root: DocumentRecord | null = null
    for (const id of subtree(input.id)) {
      const row = rows.get(id)
      if (!row) continue
      const already = row.record.trashedAt !== null
      if (trashing ? already : !already) {
        if (id === input.id) root = row.record
        continue
      }
      row.record = { ...row.record, trashedAt: trashing ? at : null, updated: at }
      if (id === input.id) root = row.record
    }
    const document = rows.get(input.id)
    if (!document || root === null) return missing(input.id)
    keys.set(input.key, input.id)
    if (!trashing) {
      saves = saves.map((row) => (row.id === input.id ? { ...row, trashedOn: null } : row))
    }
    emitIndex()
    return { ok: true, document: root }
  }

  function revertTo(input: DocumentRevertInput): DocumentRevertResult {
    const row = rows.get(input.id)
    const revision = (revisionRows.get(input.id) ?? []).find((item) => item.id === input.revision)
    if (!row || !revision) return { ok: false, message: `no revision ${input.revision}` }
    const body = row.doc.getText('body')
    const next = textAfterRevert(
      revision.body,
      revisionAfter.get(revision.id) ?? null,
      body.toString(),
    )
    const vector = Y.encodeStateVector(row.doc)
    row.doc.transact(() => applyTextDiff(body, next))
    const update = Y.encodeStateAsUpdate(row.doc, vector)
    if (update.byteLength > 0) {
      for (const listener of updateListeners) listener(input.id, update)
    }
    return { ok: true }
  }

  return api
}

export const documentsMemory = createDocumentsMemory()
