import {
  applyTextDiff,
  type DocumentRecord,
  type ErrorCode,
  type EventFrame,
  type RequestFrame,
} from '@chaeyn/classify-protocol'
import type { WebSocket } from 'ws'
import * as Y from 'yjs'
import { textAfterRevert } from '../../shared/text-revert'
import { backlinksIn, searchCached, type CachedDocument } from '../../shared/document-links'
import { decodeBase64Url, encodeBase64Url } from './bytes'

const PUSH_LIMIT = 1_048_576
const SYNC_LIMIT = 4_000_000

type Stored = {
  record: DocumentRecord
  doc: Y.Doc
}

type StoredRevision = {
  id: string
  author: string
  created: string
  body: string
  props: unknown
  after: string
}

export type FakeDocumentsHost = {
  now(): string
  eventSeq(): number
  store(frame: EventFrame): number
  deliver(socket: WebSocket, frame: EventFrame): void
  device(): string
  socket: WebSocket | null
}

export class FakeDocuments {
  dataId = 'data-1'
  backup: { at: string | null; documentSeq: number } = { at: null, documentSeq: 0 }
  sameDisk = false
  readonly #documents = new Map<string, Stored>()
  readonly #revisions = new Map<string, StoredRevision[]>()
  readonly #revertKeys = new Map<string, number>()
  readonly #open = new Map<string, Set<WebSocket>>()
  readonly #pushKeys = new Map<string, number>()
  readonly #createKeys = new Map<string, string>()
  readonly #moveKeys = new Map<string, string>()
  readonly #trashKeys = new Map<string, string>()
  readonly #restoreKeys = new Map<string, string>()

  drop(socket: WebSocket): void {
    for (const open of this.#open.values()) open.delete(socket)
  }

  answer(request: RequestFrame, host: FakeDocumentsHost): object | null {
    switch (request.method) {
      case 'document.list':
        return ok({
          documents: [...this.#documents.values()].map((document) => document.record),
          eventSeq: host.eventSeq(),
          dataId: this.dataId,
          backup: this.backup,
        })
      case 'document.create':
        return this.#create(request.params, host)
      case 'document.sync':
        return this.#sync(request.params)
      case 'document.push':
        return this.#push(request.params, host)
      case 'document.open':
        return this.#openDocument(request.params.id, host)
      case 'document.close':
        return this.#closeDocument(request.params.id, host)
      case 'document.move':
        return this.#move(request.params, host)
      case 'document.trash':
        return this.#trash(request.params, host)
      case 'document.restore':
        return this.#restore(request.params, host)
      case 'document.revisions':
        return this.#revisionsOf(request.params.id)
      case 'document.search':
        return this.#search(request.params)
      case 'document.backlinks':
        return this.#backlinks(request.params.id)
      case 'document.revert':
        return this.#revert(request.params, host)
      case 'backup.status':
        return this.#backupStatus()
      default:
        return null
    }
  }

  #create(
    params: Extract<RequestFrame, { method: 'document.create' }>['params'],
    host: FakeDocumentsHost,
  ): object {
    const existingId = this.#createKeys.get(params.key)
    const existing = existingId ? this.#documents.get(existingId) : undefined
    if (existing) return ok(existing.record)
    const doc = new Y.Doc({ gc: true })
    doc.transact(() => {
      if (params.title) doc.getText('title').insert(0, params.title)
      if (params.body) doc.getText('body').insert(0, params.body)
    })
    const record: DocumentRecord = {
      id: params.id,
      kind: params.kind,
      parent: params.parent,
      position: params.position,
      title: firstLine(params.title ?? ''),
      props: params.props ?? null,
      schema: params.schema ?? null,
      views: null,
      updateSeq: 0,
      updated: host.now(),
      trashedAt: null,
    }
    this.#documents.set(params.id, { record, doc })
    this.#createKeys.set(params.key, params.id)
    host.store({ event: 'document', seq: 0, data: { change: 'upsert', document: record } })
    return ok(record)
  }

  #sync(params: Extract<RequestFrame, { method: 'document.sync' }>['params']): object {
    const documents: { id: string; update: string; stateVector: string }[] = []
    for (const item of params.documents) {
      const document = this.#documents.get(item.id)
      if (!document) return fail('not_found', `no document ${item.id}`)
      let vector: Uint8Array
      try {
        vector = decodeBase64Url(item.stateVector)
      } catch {
        return fail('invalid_params', 'stateVector is not a Yjs state vector')
      }
      let update: Uint8Array
      try {
        update =
          vector.byteLength === 0
            ? Y.encodeStateAsUpdate(document.doc)
            : Y.encodeStateAsUpdate(document.doc, vector)
      } catch {
        return fail('invalid_params', 'stateVector is not a Yjs state vector')
      }
      const entry = {
        id: item.id,
        update: encodeBase64Url(update),
        stateVector: encodeBase64Url(Y.encodeStateVector(document.doc)),
      }
      if (
        documents.length > 0 &&
        Buffer.byteLength(JSON.stringify({ documents: [...documents, entry] })) > SYNC_LIMIT
      ) {
        break
      }
      documents.push(entry)
    }
    return ok({ documents })
  }

  #push(
    params: Extract<RequestFrame, { method: 'document.push' }>['params'],
    host: FakeDocumentsHost,
  ): object {
    const remembered = this.#pushKeys.get(params.key)
    if (remembered !== undefined) return ok({ seq: remembered })
    const document = this.#documents.get(params.id)
    if (!document) return fail('not_found', `no document ${params.id}`)
    let bytes: Uint8Array
    try {
      bytes = decodeBase64Url(params.update)
    } catch {
      return fail('invalid_params', 'update is not a Yjs document update')
    }
    if (bytes.byteLength === 0) return fail('invalid_params', 'update is empty')
    if (bytes.byteLength > PUSH_LIMIT) return fail('invalid_params', 'a push is at most 1 MB')
    const trial = new Y.Doc({ gc: true })
    Y.applyUpdate(trial, Y.encodeStateAsUpdate(document.doc))
    try {
      Y.applyUpdate(trial, bytes)
    } catch {
      trial.destroy()
      return fail('invalid_params', 'update is not a Yjs document update')
    }
    trial.destroy()
    const beforeBody = document.doc.getText('body').toString()
    Y.applyUpdate(document.doc, bytes)
    const afterBody = document.doc.getText('body').toString()
    const seq = host.eventSeq() + 1
    const record: DocumentRecord = {
      ...document.record,
      title: firstLine(document.doc.getText('title').toString()) || document.record.title,
      updateSeq: seq,
      updated: host.now(),
    }
    document.record = record
    const stored = host.store({
      event: 'document',
      seq: 0,
      data: { change: 'upsert', document: record },
    })
    this.#pushKeys.set(params.key, stored)
    if (params.author && beforeBody !== afterBody) {
      const revision: StoredRevision = {
        id: `rev-${String(stored)}`,
        author: params.author,
        created: host.now(),
        body: beforeBody,
        props: {},
        after: afterBody,
      }
      this.#revisions.set(params.id, [revision, ...(this.#revisions.get(params.id) ?? [])])
    }
    this.#publish(params.id, bytes, host, stored)
    return ok({ seq: stored })
  }

  #revisionsOf(id: string): object {
    if (!this.#documents.has(id)) return fail('not_found', `no document ${id}`)
    const revisions = (this.#revisions.get(id) ?? []).map((revision) => ({
      id: revision.id,
      author: revision.author,
      created: revision.created,
      body: revision.body,
      props: revision.props,
    }))
    return ok({ revisions })
  }

  #revert(
    params: Extract<RequestFrame, { method: 'document.revert' }>['params'],
    host: FakeDocumentsHost,
  ): object {
    const remembered = this.#revertKeys.get(params.key)
    if (remembered !== undefined) return ok({ seq: remembered })
    const document = this.#documents.get(params.id)
    if (!document) return fail('not_found', `no document ${params.id}`)
    const revision = (this.#revisions.get(params.id) ?? []).find(
      (item) => item.id === params.revision,
    )
    if (!revision) return fail('not_found', `no revision ${params.revision}`)
    const current = document.doc.getText('body').toString()
    const next = textAfterRevert(revision.body, revision.after, current)
    if (next === current) {
      this.#revertKeys.set(params.key, document.record.updateSeq)
      return ok({ seq: document.record.updateSeq })
    }
    const vector = Y.encodeStateVector(document.doc)
    applyTextDiff(document.doc.getText('body'), next)
    const update = Y.encodeStateAsUpdate(document.doc, vector)
    const record: DocumentRecord = {
      ...document.record,
      updateSeq: host.eventSeq() + 1,
      updated: host.now(),
    }
    document.record = record
    const stored = host.store({
      event: 'document',
      seq: 0,
      data: { change: 'upsert', document: record },
    })
    this.#revertKeys.set(params.key, stored)
    this.#publish(params.id, update, host, stored)
    return ok({ seq: stored })
  }

  #backupStatus(): object {
    const at = this.backup.at
    const run =
      at === null
        ? null
        : {
            id: 'bak-1',
            started: at,
            finished: at,
            file: '/home/test/backups/maru-backup.tar',
            size: 1,
            documentSeq: this.backup.documentSeq,
            error: null,
          }
    const schedule =
      at !== null || this.sameDisk
        ? { folder: '/home/test/backups', at: '03:00', keep: 14, sameDisk: this.sameDisk }
        : null
    return ok({
      schedule,
      warning: this.sameDisk ? 'Backups are on the same disk as the data' : null,
      run,
    })
  }

  #publish(id: string, bytes: Uint8Array, host: FakeDocumentsHost, seq: number): void {
    const frame: EventFrame = {
      event: 'document.update',
      seq,
      data: { id, update: encodeBase64Url(bytes), origin: host.device() },
    }
    const sockets = this.#open.get(id)
    if (!sockets) return
    for (const socket of sockets) {
      if (socket === host.socket) continue
      host.deliver(socket, frame)
    }
  }

  #move(
    params: Extract<RequestFrame, { method: 'document.move' }>['params'],
    host: FakeDocumentsHost,
  ): object {
    const remembered = this.#moveKeys.get(params.key)
    const previous = remembered ? this.#documents.get(remembered) : undefined
    if (previous) return ok(previous.record)
    const document = this.#documents.get(params.id)
    if (!document) return fail('not_found', `no document ${params.id}`)
    if (params.parent !== null && !this.#documents.has(params.parent)) {
      return fail('not_found', `no document ${params.parent}`)
    }
    if (makesCycle(this.#documents, params.id, params.parent)) {
      return fail('conflict', 'a document cannot move into its own subtree')
    }
    if (leavesCollection(this.#documents, document.record, params.parent)) {
      return fail('conflict', 'a row cannot leave its collection')
    }
    const record: DocumentRecord = {
      ...document.record,
      parent: params.parent,
      position: params.position,
      updated: host.now(),
    }
    document.record = record
    this.#moveKeys.set(params.key, params.id)
    host.store({ event: 'document', seq: 0, data: { change: 'upsert', document: record } })
    return ok(record)
  }

  #trash(
    params: Extract<RequestFrame, { method: 'document.trash' }>['params'],
    host: FakeDocumentsHost,
  ): object {
    return this.#mark(params.id, params.key, this.#trashKeys, host.now(), host, true)
  }

  #restore(
    params: Extract<RequestFrame, { method: 'document.restore' }>['params'],
    host: FakeDocumentsHost,
  ): object {
    return this.#mark(params.id, params.key, this.#restoreKeys, null, host, false)
  }

  #mark(
    id: string,
    key: string,
    keys: Map<string, string>,
    trashedAt: string | null,
    host: FakeDocumentsHost,
    trashing: boolean,
  ): object {
    const remembered = keys.get(key)
    const previous = remembered ? this.#documents.get(remembered) : undefined
    if (previous) return ok(previous.record)
    if (!this.#documents.has(id)) return fail('not_found', `no document ${id}`)
    const at = host.now()
    let root: DocumentRecord | null = null
    for (const documentId of subtreeIds(this.#documents, id)) {
      const stored = this.#documents.get(documentId)
      if (!stored) continue
      const already = stored.record.trashedAt !== null
      if (trashing ? already : !already) {
        if (documentId === id) root = stored.record
        continue
      }
      const record: DocumentRecord = { ...stored.record, trashedAt, updated: at }
      stored.record = record
      host.store({ event: 'document', seq: 0, data: { change: 'upsert', document: record } })
      if (documentId === id) root = record
    }
    const document = this.#documents.get(id)
    if (!document || root === null) return fail('not_found', `no document ${id}`)
    keys.set(key, id)
    return ok(root)
  }

  #search(params: { query: string; limit?: number }): object {
    return ok({ documents: searchCached(this.#cached(), params.query, params.limit ?? 20) })
  }

  #backlinks(id: string): object {
    const answer = backlinksIn(id, this.#cached())
    const links = answer.links.filter((link) => link.kind === 'link' || link.kind === 'embed')
    return ok({ links })
  }

  #cached(): CachedDocument[] {
    const documents: CachedDocument[] = []
    for (const stored of this.#documents.values()) {
      documents.push({
        id: stored.record.id,
        title: stored.record.title,
        body: stored.doc.getText('body').toString(),
        parent: stored.record.parent,
        updated: stored.record.updated,
        trashed: stored.record.trashedAt !== null,
        props: stored.record.props,
      })
    }
    return documents
  }

  #openDocument(id: string, host: FakeDocumentsHost): object {
    if (!this.#documents.has(id)) return fail('not_found', `no document ${id}`)
    const socket = host.socket
    if (socket) {
      const open = this.#open.get(id) ?? new Set<WebSocket>()
      open.add(socket)
      this.#open.set(id, open)
    }
    return ok({})
  }

  #closeDocument(id: string, host: FakeDocumentsHost): object {
    if (!this.#documents.has(id)) return fail('not_found', `no document ${id}`)
    const socket = host.socket
    if (socket) this.#open.get(id)?.delete(socket)
    return ok({})
  }
}

function ok(result: object): object {
  return { ok: true, result }
}

function fail(code: ErrorCode, message: string): object {
  return { ok: false, error: { code, message } }
}

function makesCycle(
  documents: ReadonlyMap<string, Stored>,
  id: string,
  parent: string | null,
): boolean {
  let cursor = parent
  const seen = new Set<string>()
  while (cursor !== null) {
    if (cursor === id) return true
    if (seen.has(cursor)) return false
    seen.add(cursor)
    const next = documents.get(cursor)
    if (!next) return false
    cursor = next.record.parent
  }
  return false
}

function leavesCollection(
  documents: ReadonlyMap<string, Stored>,
  record: DocumentRecord,
  parent: string | null,
): boolean {
  if (record.parent === null || record.parent === parent) return false
  const current = documents.get(record.parent)
  return current !== undefined && current.record.kind === 'collection'
}

function subtreeIds(
  documents: ReadonlyMap<string, Stored>,
  id: string,
  seen = new Set<string>(),
): string[] {
  if (seen.has(id)) return []
  seen.add(id)
  const ids = [id]
  for (const [other, stored] of documents) {
    if (stored.record.parent === id) ids.push(...subtreeIds(documents, other, seen))
  }
  return ids
}

function firstLine(value: string): string {
  const split = /[\r\n]/.exec(value)
  return split === null ? value : value.slice(0, split.index)
}
