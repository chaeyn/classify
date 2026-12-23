import { randomUUID } from 'node:crypto'
import type { EventFrame, MethodName, Params, Result } from '@chaeyn/classify-protocol'
import * as Y from 'yjs'
import type {
  DocumentCreateInput,
  DocumentIdInput,
  DocumentMoveInput,
  DocumentMutation,
  DocumentRevertInput,
  DocumentRevertResult,
  DocumentRevision,
  DocumentSave,
  DocumentSearchAnswer,
  DocumentsBackup,
  DocumentsSnapshot,
  QuarantinedDocument,
} from '../../shared/documents'
import type { DocumentBacklinkAnswer } from '../../shared/document-links'
import { backlinksFrom, loadCachedDocuments } from './document-query'
import { decodeBase64Url, encodeBase64Url, isCacheId } from './bytes'
import { createDocumentsCache, type DocumentsCache } from './cache'

const PUSH_LIMIT = 1_048_576
const SYNC_BATCH = 100
const SYNC_PASSES = 5

type DocumentsCaller = <M extends MethodName>(method: M, params: Params<M>) => Promise<Result<M>>

export type DocumentsUpload = (file: {
  name: string
  mimeType: string
  data: Uint8Array
}) => Promise<void>

type DocumentsSyncOptions = {
  root: string
  call: DocumentsCaller
  upload?: DocumentsUpload
  pushDelayMs?: number
  mediaLimitBytes?: number
  now?: () => string
}

type Flight = {
  key: string
  bytes: Uint8Array
  count: number
  folderGen: number
}

export type DocumentsSync = {
  online(hint?: string): void
  offline(): void
  event(frame: EventFrame): void
  apply(id: string, update: Uint8Array): Promise<DocumentSave>
  state(id: string): Promise<Uint8Array | null>
  save(id: string): DocumentSave
  index(): DocumentsSnapshot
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
  onUpdate(listener: (id: string, update: Uint8Array) => void): () => void
  onSave(listener: (save: DocumentSave) => void): () => void
  onIndex(listener: (snapshot: DocumentsSnapshot) => void): () => void
  stop(): Promise<void>
}

export function createDocumentsSync(options: DocumentsSyncOptions): DocumentsSync {
  const cache: DocumentsCache = createDocumentsCache(options.root, {
    ...(options.mediaLimitBytes !== undefined ? { mediaLimitBytes: options.mediaLimitBytes } : {}),
    ...(options.now ? { now: options.now } : {}),
  })
  const pushDelayMs = options.pushDelayMs ?? 250
  const call = options.call
  let mode: 'online' | 'offline' = 'offline'
  let stopped = false
  let generation = 0
  let hintKey = ''
  let forceAll = false
  let tail: Promise<void> = Promise.resolve()
  const inflight = new Map<string, Flight>()
  const serverSv = new Map<string, Uint8Array>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const opened = new Set<string>()
  const updateListeners = new Set<(id: string, update: Uint8Array) => void>()
  const saveListeners = new Set<(save: DocumentSave) => void>()
  const indexListeners = new Set<(snapshot: DocumentsSnapshot) => void>()

  function current(gen: number): boolean {
    return !stopped && mode === 'online' && gen === generation
  }

  function enqueue(job: () => Promise<void>): void {
    tail = tail.then(job).then(
      () => undefined,
      () => undefined,
    )
  }

  function afterQueue<T>(job: () => Promise<T>): Promise<T> {
    const result = tail.then(job, job)
    tail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  function emitUpdate(id: string, update: Uint8Array): void {
    for (const listener of updateListeners) listener(id, update)
  }

  function emitSave(id: string): void {
    const save = cache.saveOf(id)
    for (const listener of saveListeners) listener(save)
  }

  function emitIndex(): void {
    const snapshot = cache.snapshot()
    for (const listener of indexListeners) listener(snapshot)
  }

  function clearTimer(id: string): void {
    const timer = timers.get(id)
    if (timer === undefined) return
    clearTimeout(timer)
    timers.delete(id)
  }

  function clearTimers(): void {
    for (const id of [...timers.keys()]) clearTimer(id)
  }

  function schedule(id: string): void {
    if (stopped || mode !== 'online') return
    clearTimer(id)
    const gen = generation
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id)
        if (!current(gen)) return
        enqueue(() => flush(id, gen))
      }, pushDelayMs),
    )
  }

  function subscribe<T>(set: Set<T>, listener: T): () => void {
    set.add(listener)
    return () => {
      set.delete(listener)
    }
  }

  function isStale(id: string): boolean {
    const document = cache.documents().find((row) => row.id === id)
    if (!document) return true
    return document.updateSeq > (cache.applied(id) ?? -1)
  }

  function collectIds(): string[] {
    const ids = new Set<string>()
    for (const document of cache.documents()) {
      if (document.updateSeq > (cache.applied(document.id) ?? -1)) ids.add(document.id)
    }
    for (const id of cache.pendingIds()) ids.add(id)
    return [...ids]
  }

  async function adoptHint(dataId: string | undefined): Promise<void> {
    if (dataId === undefined || dataId === '' || !isCacheId(dataId)) return
    if ((await cache.adopt(dataId)) === 'switched') {
      inflight.clear()
      serverSv.clear()
    }
  }

  async function catchUp(hint: string | undefined, gen: number): Promise<void> {
    if (!current(gen)) return
    await adoptHint(hint)
    if (!current(gen)) return
    const list = await call('document.list', {}).catch(() => null)
    if (list === null || !current(gen)) return
    if (list.dataId !== cache.dataId()) await adoptHint(list.dataId)
    if (!current(gen)) return
    const full = forceAll
    forceAll = false
    if (full) await cache.clearApplied()
    await cache.applyList({
      documents: list.documents,
      eventSeq: list.eventSeq,
      backup: list.backup,
    })
    await applyBackupStatus(gen)
    if (full) await dropMissing(new Set(list.documents.map((document) => document.id)))
    await syncIds(collectIds(), gen)
    await uploadMedia(gen)
    for (const id of [...inflight.keys()]) {
      if (!current(gen)) return
      await sendInflight(id, gen)
    }
    for (const id of opened) {
      if (!current(gen)) return
      await call('document.open', { id }).then(
        () => undefined,
        () => undefined,
      )
    }
    emitIndex()
  }

  async function dropMissing(listed: ReadonlySet<string>): Promise<void> {
    for (const id of cache.localIds()) {
      if (listed.has(id)) continue
      if (cache.pendingCount(id) > 0) {
        await cache.quarantine(id, 'the server has no such document', true)
      } else {
        await cache.remove(id)
      }
    }
  }

  async function syncIds(ids: readonly string[], gen: number): Promise<void> {
    let todo = [...ids]
    for (let pass = 0; pass < SYNC_PASSES && todo.length > 0; pass += 1) {
      if (!current(gen)) return
      const next: string[] = []
      for (let index = 0; index < todo.length; index += SYNC_BATCH) {
        const batch = todo.slice(index, index + SYNC_BATCH)
        next.push(...(await syncBatch(batch, gen)))
      }
      todo = next
    }
  }

  async function syncBatch(ids: readonly string[], gen: number): Promise<string[]> {
    if (!current(gen) || ids.length === 0) return []
    const captured = ids.map((id) => ({
      id,
      target: cache.documents().find((document) => document.id === id)?.updateSeq ?? 0,
      pending: cache.pendingCount(id),
    }))
    const documents = []
    for (const item of captured) {
      documents.push({
        id: item.id,
        stateVector: encodeBase64Url(await cache.stateVector(item.id)),
      })
    }
    if (!current(gen)) return []
    const result = await call('document.sync', { documents }).catch((error: unknown) => error)
    if (result instanceof Error || !isSyncResult(result)) {
      return refused(ids, refusalCode(result), gen)
    }
    if (!current(gen)) return []
    const got = new Set<string>()
    for (const row of result.documents) {
      got.add(row.id)
      const item = captured.find((entry) => entry.id === row.id)
      if (!item) continue
      await applyServer(row, item.target, item.pending, gen)
    }
    return ids.filter((id) => !got.has(id))
  }

  async function refused(
    ids: readonly string[],
    code: string | null,
    gen: number,
  ): Promise<string[]> {
    if (!current(gen)) return []
    if (code === 'not_found' && ids.length === 1) {
      const id = ids[0]
      if (id) await cache.quarantine(id, 'the server has no such document', true)
      emitIndex()
      return []
    }
    if (ids.length > 1) {
      const retry: string[] = []
      for (const id of ids) retry.push(...(await syncBatch([id], gen)))
      return retry
    }
    return code === null || code === 'unavailable' ? [...ids] : []
  }

  async function applyServer(
    row: { id: string; update: string; stateVector: string },
    target: number,
    pending: number,
    gen: number,
  ): Promise<void> {
    const update = decodeBase64Url(row.update)
    if (update.byteLength > 0) {
      await cache.mergeState(row.id, [update])
      emitUpdate(row.id, update)
    }
    const applied = Math.max(cache.applied(row.id) ?? -1, target)
    await cache.setApplied(row.id, applied)
    if (!current(gen) || inflight.has(row.id) || pending <= 0) {
      serverSv.delete(row.id)
      return
    }
    serverSv.set(row.id, decodeBase64Url(row.stateVector))
    await pushDiff(row.id, pending, gen)
  }

  async function pushDiff(id: string, count: number, gen: number): Promise<void> {
    if (!current(gen) || inflight.has(id)) return
    const prepared = await cache.preparePush(id, serverSv.get(id), count)
    if (prepared === null || !current(gen)) return
    if (prepared.bytes.byteLength === 0) {
      await cache.writeState(id, prepared.folded)
      await cache.rewritePending(id, prepared.count)
      serverSv.delete(id)
      emitSave(id)
      return
    }
    await sendPush(id, prepared.bytes, prepared.count, randomUUID(), gen)
  }

  async function flush(id: string, gen: number): Promise<void> {
    if (!current(gen)) return
    if (inflight.has(id)) {
      await sendInflight(id, gen)
      return
    }
    if (isStale(id) || serverSv.has(id)) {
      await syncIds([id], gen)
      return
    }
    const pending = await cache.readPending(id)
    if (!current(gen) || pending.length === 0) return
    const batch = batchOf(pending)
    await sendPush(id, batch.bytes, batch.count, randomUUID(), gen)
  }

  async function sendPush(
    id: string,
    bytes: Uint8Array,
    count: number,
    key: string,
    gen: number,
  ): Promise<void> {
    if (!current(gen) || bytes.byteLength === 0) return
    inflight.set(id, { key, bytes, count, folderGen: cache.folderGen() })
    await sendInflight(id, gen)
  }

  async function sendInflight(id: string, gen: number): Promise<void> {
    const flight = inflight.get(id)
    if (!flight || !current(gen)) return
    const result = await call('document.push', {
      id,
      update: encodeBase64Url(flight.bytes),
      key: flight.key,
    }).catch((error: unknown) => error)
    if (!isPushResult(result)) {
      await onPushError(id, flight, refusalCode(result), gen)
      return
    }
    if (cache.folderGen() !== flight.folderGen) {
      inflight.delete(id)
      return
    }
    await cache.ack(id, flight.bytes, flight.count)
    await cache.setAckSeq(id, result.seq)
    inflight.delete(id)
    serverSv.delete(id)
    emitSave(id)
    if (current(gen) && cache.pendingCount(id) > 0) schedule(id)
  }

  async function onPushError(
    id: string,
    flight: Flight,
    code: string | null,
    gen: number,
  ): Promise<void> {
    if (cache.folderGen() !== flight.folderGen) {
      inflight.delete(id)
      return
    }
    if (!current(gen) || code === null || code === 'unavailable') {
      if (current(gen)) schedule(id)
      return
    }
    inflight.delete(id)
    await cache.quarantine(id, `the server refused the edit (${code})`, code === 'not_found')
    emitSave(id)
    emitIndex()
  }

  async function uploadMedia(gen: number): Promise<void> {
    const upload = options.upload
    if (!upload) return
    const pending = await cache.pendingMedia()
    for (const file of pending) {
      if (!current(gen)) return
      const ok = await upload({ name: file.name, mimeType: file.type, data: file.bytes }).then(
        () => true,
        () => false,
      )
      if (ok) await cache.removeMedia(file.id)
    }
  }

  return {
    online(hint) {
      if (stopped) return
      const key = hint ?? ''
      if (mode === 'online' && hintKey === key) return
      mode = 'online'
      hintKey = key
      generation += 1
      cache.setOffline(false)
      clearTimers()
      const gen = generation
      enqueue(() => catchUp(hint, gen))
    },
    offline() {
      if (stopped || mode === 'offline') return
      mode = 'offline'
      generation += 1
      cache.setOffline(true)
      clearTimers()
    },
    event(frame) {
      if (stopped) return
      if (frame.event === 'reset') {
        forceAll = true
        if (mode === 'online') enqueue(() => catchUp(cache.dataId() ?? undefined, generation))
        return
      }
      if (frame.event === 'document' && frame.data.change === 'delete') {
        const id = frame.data.id
        enqueue(() => documentDeleted(id))
        return
      }
      if (frame.event === 'document' && frame.data.change === 'upsert') {
        const document = frame.data.document
        enqueue(async () => {
          if (cache.dataId() === null) return
          await cache.remember(document)
          if (mode === 'online' && document.updateSeq > (cache.applied(document.id) ?? -1)) {
            await syncIds([document.id], generation)
          }
          emitIndex()
        })
        return
      }
      if (frame.event === 'backup') {
        const run = frame.data
        enqueue(async () => {
          if (cache.dataId() === null) return
          if (run.error !== null || run.finished === null || run.documentSeq === null) return
          const current = cache.snapshot().backup
          await cache.setBackup({
            at: run.finished,
            documentSeq: run.documentSeq,
            sameDisk: current.sameDisk === true,
          })
          emitIndex()
        })
        return
      }
      if (frame.event === 'document.update') {
        const id = frame.data.id
        const update = decodeBase64Url(frame.data.update)
        enqueue(async () => {
          if (cache.dataId() === null) return
          await cache.mergeState(id, [update])
          emitUpdate(id, update)
        })
      }
    },
    async apply(id, update) {
      if (stopped) throw new Error('No documents cache yet.')
      if (!isCacheId(id)) throw new Error('Unknown document.')
      if (update.byteLength === 0) throw new Error('Update is empty.')
      const save = await cache.append(id, update, cache.folderGen())
      emitSave(id)
      if (mode === 'online' && !stopped) schedule(id)
      emitUpdate(id, update)
      return save
    },
    create(input) {
      return mutate(() => call('document.create', input))
    },
    move(input) {
      return mutate(() => call('document.move', input))
    },
    trash(input) {
      return mutate(() => call('document.trash', input))
    },
    restore(input) {
      return mutate(() => call('document.restore', input))
    },
    state: (id) => cache.encoded(id),
    save: (id) => cache.saveOf(id),
    index: () => cache.snapshot(),
    async open(id) {
      if (!isCacheId(id)) throw new Error('Unknown document.')
      opened.add(id)
      if (mode !== 'online' || stopped) return
      await call('document.open', { id }).then(
        () => undefined,
        () => undefined,
      )
    },
    async close(id) {
      if (!isCacheId(id)) throw new Error('Unknown document.')
      opened.delete(id)
      if (mode !== 'online' || stopped) return
      await call('document.close', { id }).then(
        () => undefined,
        () => undefined,
      )
    },
    stageMedia: (name, type, bytes) => cache.stageMedia(name, type, bytes),
    async search(query) {
      const trimmed = query.trim()
      if (trimmed.length === 0) return { offline: false, documents: [] }
      if (stopped || mode !== 'online') return { offline: true }
      const result = await call('document.search', { query: trimmed, limit: 20 }).catch(() => null)
      if (result === null) return { offline: true }
      return { offline: false, documents: result.documents }
    },
    async backlinks(id) {
      const documents = await loadCachedDocuments(cache)
      const local = backlinksFrom(id, documents, null)
      if (stopped || mode !== 'online' || !isCacheId(id)) return local
      const result = await call('document.backlinks', { id }).catch(() => null)
      if (result === null) return local
      return backlinksFrom(id, documents, result.links)
    },
    readPendingMedia: (id) => cache.readPendingMedia(id),
    quarantine: () => cache.quarantineList(),
    quarantineState: (dataId, id) => cache.quarantineEncoded(dataId, id),
    async revisions(id) {
      if (stopped || mode !== 'online' || !isCacheId(id)) return []
      const result = await call('document.revisions', { id }).catch(() => null)
      return [...(result?.revisions ?? [])]
    },
    revert(input) {
      return revertDocument(input)
    },
    onUpdate: (listener) => subscribe(updateListeners, listener),
    onSave: (listener) => subscribe(saveListeners, listener),
    onIndex: (listener) => subscribe(indexListeners, listener),
    stop() {
      stopped = true
      mode = 'offline'
      generation += 1
      clearTimers()
      return afterQueue(() => cache.idle())
    },
  }

  async function applyBackupStatus(gen: number): Promise<void> {
    if (!current(gen)) return
    const status = await call('backup.status', {}).catch(() => null)
    if (status === null || !current(gen)) return
    const run = status.run
    const covered =
      run !== null && run.error === null && run.finished !== null && run.documentSeq !== null
    const currentBackup = cache.snapshot().backup
    const backup: DocumentsBackup = {
      at: covered && run?.finished ? run.finished : currentBackup.at,
      documentSeq:
        covered && run?.documentSeq !== null && run?.documentSeq !== undefined
          ? run.documentSeq
          : currentBackup.documentSeq,
      sameDisk: status.schedule?.sameDisk === true,
    }
    await cache.setBackup(backup)
  }

  function revertDocument(input: DocumentRevertInput): Promise<DocumentRevertResult> {
    if (stopped || mode !== 'online') {
      return Promise.resolve({ ok: false, message: 'Classify Server is not connected' })
    }
    if (!isCacheId(input.id)) return Promise.resolve({ ok: false, message: 'Unknown document.' })
    return afterQueue(async () => {
      if (stopped || mode !== 'online') {
        return { ok: false, message: 'Classify Server is not connected' }
      }
      try {
        await call('document.revert', input)
        await syncIds([input.id], generation)
        emitIndex()
        return { ok: true }
      } catch (error) {
        return { ok: false, message: messageOf(error) }
      }
    })
  }

  function mutate(run: () => Promise<Result<'document.create'>>): Promise<DocumentMutation> {
    if (stopped) return Promise.resolve({ ok: false, message: 'No documents cache yet.' })
    return afterQueue(async () => {
      if (stopped || mode !== 'online') {
        return { ok: false, message: 'Classify Server is not connected' }
      }
      try {
        const document = await run()
        await cache.remember(document)
        emitIndex()
        await syncIds([document.id], generation)
        return { ok: true, document }
      } catch (error) {
        return { ok: false, message: messageOf(error) }
      }
    })
  }

  async function documentDeleted(id: string): Promise<void> {
    if (cache.dataId() === null) return
    if (cache.pendingCount(id) > 0) {
      await cache.quarantine(id, 'the document was deleted on the server', true)
    } else if (cache.localIds().includes(id)) {
      await cache.remove(id)
    }
    emitIndex()
  }
}

function isSyncResult(value: unknown): value is Result<'document.sync'> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'documents' in value &&
    Array.isArray(value.documents)
  )
}

function isPushResult(value: unknown): value is Result<'document.push'> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'seq' in value &&
    typeof value.seq === 'number' &&
    !('code' in value)
  )
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return 'The document could not be saved.'
}

function refusalCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null
  const code = error.code
  return typeof code === 'string' ? code : null
}

function batchOf(updates: readonly Uint8Array[]): { count: number; bytes: Uint8Array } {
  const first = updates[0]
  if (!first) return { count: 0, bytes: new Uint8Array() }
  if (updates.length === 1 || first.byteLength >= PUSH_LIMIT) return { count: 1, bytes: first }
  const chosen: Uint8Array[] = [first]
  for (let index = 1; index < updates.length; index += 1) {
    const next = updates[index]
    if (!next) break
    const merged = Y.mergeUpdates([...chosen, next])
    if (merged.byteLength > PUSH_LIMIT) break
    chosen.push(next)
  }
  return {
    count: chosen.length,
    bytes: chosen.length === 1 ? first : Y.mergeUpdates(chosen),
  }
}
