import { createHash, randomBytes } from 'node:crypto'
import { existsSync, renameSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import type { DocumentRecord } from '@chaeyn/classify-protocol'
import {
  documentSaveLevel,
  type DocumentSave,
  type DocumentsBackup,
  type DocumentsSnapshot,
  type QuarantinedDocument,
} from '../../shared/documents'
import { isCacheId } from './bytes'
import { diffAgainst, encodeDoc, loadDoc } from './doc'
import { syncDirectory, writeAtomic } from './files'
import { appendPendingLog, encodePendingLog, readPendingLog, removePendingLog } from './pending-log'
import * as Y from 'yjs'

export function documentsCacheRoot(userData: string): string {
  const root = join(userData, 'documents')
  const previous = join(userData, 'notes')
  if (!existsSync(root) && existsSync(previous)) renameSync(previous, root)
  return root
}

const MEDIA_LIMIT_BYTES = 100 * 1024 * 1024
const EMPTY_BACKUP: DocumentsBackup = { at: null, documentSeq: 0 }

type DiskIndex = {
  version: 1
  dataId: string
  eventSeq: number
  backup: DocumentsBackup
  documents: DocumentRecord[]
  applied: Record<string, number>
}

type DocumentsCacheOptions = {
  mediaLimitBytes?: number
  now?: () => string
}

type PendingMedia = {
  id: string
  name: string
  type: string
  bytes: Uint8Array
}

export type DocumentsCache = {
  folderGen(): number
  dataId(): string | null
  open(): Promise<void>
  adopt(dataId: string): Promise<'same' | 'opened' | 'switched'>
  setOffline(offline: boolean): void
  saveOf(id: string): DocumentSave
  snapshot(): DocumentsSnapshot
  documents(): readonly DocumentRecord[]
  applied(id: string): number | undefined
  pendingCount(id: string): number
  pendingIds(): readonly string[]
  localIds(): readonly string[]
  append(id: string, update: Uint8Array, folderGen: number): Promise<DocumentSave>
  stateVector(id: string): Promise<Uint8Array>
  encoded(id: string): Promise<Uint8Array | null>
  readPending(id: string): Promise<Uint8Array[]>
  preparePush(
    id: string,
    stateVector: Uint8Array | undefined,
    count: number,
  ): Promise<{ bytes: Uint8Array; count: number; folded: Uint8Array } | null>
  mergeState(id: string, updates: readonly Uint8Array[]): Promise<void>
  writeState(id: string, state: Uint8Array): Promise<void>
  rewritePending(id: string, count: number): Promise<void>
  ack(id: string, bytes: Uint8Array, count: number): Promise<void>
  setAckSeq(id: string, seq: number): Promise<void>
  setBackup(backup: DocumentsBackup): Promise<void>
  idle(): Promise<void>
  setApplied(id: string, seq: number): Promise<void>
  remember(document: DocumentRecord): Promise<void>
  applyList(input: {
    documents: readonly DocumentRecord[]
    eventSeq: number
    backup: DocumentsBackup
  }): Promise<void>
  clearApplied(): Promise<void>
  quarantine(id: string, reason: string, takeState: boolean): Promise<void>
  remove(id: string): Promise<void>
  stageMedia(name: string, type: string, bytes: Uint8Array): Promise<string>
  pendingMedia(): Promise<PendingMedia[]>
  readPendingMedia(id: string): Promise<{ bytes: Uint8Array; type: string } | null>
  removeMedia(id: string): Promise<void>
  quarantineList(): Promise<QuarantinedDocument[]>
  quarantineEncoded(dataId: string, id: string): Promise<Uint8Array | null>
}

type Memory = {
  dataId: string
  eventSeq: number
  backup: DocumentsBackup
  documents: DocumentRecord[]
  applied: Map<string, number>
}

export function createDocumentsCache(
  root: string,
  options: DocumentsCacheOptions = {},
): DocumentsCache {
  const mediaLimit = options.mediaLimitBytes ?? MEDIA_LIMIT_BYTES
  const now = options.now ?? (() => new Date().toISOString())
  let chain: Promise<void> = Promise.resolve()
  let opened = false
  let folderGen = 0
  let active: string | null = null
  let offline = true
  let memory: Memory | null = null
  const counts = new Map<string, number>()
  const known = new Set<string>()
  const acked = new Map<string, number>()
  const trashedOn = new Map<string, string>()

  function lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn, fn)
    chain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async function ensure(): Promise<void> {
    if (opened) return
    await lock(async () => {
      if (opened) return
      opened = true
      await scanRoot()
    })
  }

  function noticeTrash(previous: DocumentRecord | undefined, next: DocumentRecord): void {
    if (next.trashedAt === null) {
      trashedOn.delete(next.id)
      return
    }
    const pending = counts.get(next.id) ?? 0
    if (pending > 0 && (previous === undefined || previous.trashedAt === null)) {
      trashedOn.set(next.id, 'another device')
    }
  }

  function saveOf(id: string): DocumentSave {
    const document = memory?.documents.find((row) => row.id === id)
    const pending = counts.get(id) ?? 0
    return {
      id,
      pending,
      offline,
      trashedOn: trashedOn.get(id) ?? null,
      level: documentSaveLevel({
        pending,
        updateSeq: document?.updateSeq ?? 0,
        ackedSeq: acked.get(id) ?? 0,
        backup: memory?.backup ?? EMPTY_BACKUP,
      }),
    }
  }

  function snapshot(): DocumentsSnapshot {
    const documents = memory?.documents ?? []
    const ids = new Set<string>(documents.map((document) => document.id))
    for (const id of known) ids.add(id)
    return {
      dataId: memory?.dataId ?? null,
      offline,
      eventSeq: memory?.eventSeq ?? 0,
      backup: memory?.backup ?? EMPTY_BACKUP,
      documents,
      saves: [...ids].map((id) => saveOf(id)),
    }
  }

  async function scanRoot(): Promise<void> {
    const names = await readdir(root).catch(() => [] as string[])
    const dirs: { name: string; mtimeMs: number }[] = []
    for (const name of names) {
      if (name === 'aside' || !isCacheId(name)) continue
      const dir = join(root, name)
      const info = await stat(dir).catch(() => null)
      if (info === null || !info.isDirectory()) continue
      const index = await stat(join(dir, 'index.json')).catch(() => null)
      dirs.push({ name, mtimeMs: index?.mtimeMs ?? info.mtimeMs })
    }
    dirs.sort((a, b) => b.mtimeMs - a.mtimeMs)
    const chosen = dirs[0]
    if (!chosen) return
    await loadDir(join(root, chosen.name), chosen.name)
  }

  async function loadDir(dir: string, dataId: string): Promise<void> {
    active = dir
    const parsed = await readIndex(join(dir, 'index.json'))
    memory =
      parsed?.dataId === dataId
        ? {
            dataId,
            eventSeq: parsed.eventSeq,
            backup: parsed.backup,
            documents: parsed.documents,
            applied: new Map(Object.entries(parsed.applied)),
          }
        : emptyMemory(dataId)
    known.clear()
    counts.clear()
    for (const document of memory.documents) known.add(document.id)
    await scanFiles(dir)
  }

  async function scanFiles(dir: string): Promise<void> {
    const names = await readdir(dir).catch(() => [] as string[])
    for (const name of names) {
      if (name.endsWith('.pending')) {
        const id = name.slice(0, -'.pending'.length)
        if (!isCacheId(id)) continue
        known.add(id)
        const updates = await readPendingLog(join(dir, name))
        counts.set(id, updates.length)
      } else if (name.endsWith('.state')) {
        const id = name.slice(0, -'.state'.length)
        if (!isCacheId(id)) continue
        known.add(id)
      }
    }
  }

  function requireActive(): { dir: string; current: Memory } {
    if (active === null || memory === null) throw new Error('No documents cache yet.')
    return { dir: active, current: memory }
  }

  async function persist(): Promise<void> {
    const { dir, current } = requireActive()
    const body: DiskIndex = {
      version: 1,
      dataId: current.dataId,
      eventSeq: current.eventSeq,
      backup: current.backup,
      documents: current.documents,
      applied: Object.fromEntries(current.applied),
    }
    await writeAtomic(join(dir, 'index.json'), utf8(JSON.stringify(body)))
  }

  async function adoptLocked(dataId: string): Promise<'same' | 'opened' | 'switched'> {
    if (!isCacheId(dataId)) throw new Error('Unknown documents install.')
    if (memory?.dataId === dataId && active !== null) return 'same'
    let switched = false
    if (active !== null && memory !== null) {
      await quarantineAll(active, 'connected to another install')
      await moveAside(active, memory.dataId)
      active = null
      memory = null
      counts.clear()
      known.clear()
      acked.clear()
      trashedOn.clear()
      folderGen += 1
      switched = true
    }
    const dir = contained(root, join(root, dataId))
    await mkdir(dir, { recursive: true })
    active = dir
    memory = emptyMemory(dataId)
    await persist()
    await scanFiles(dir)
    return switched ? 'switched' : 'opened'
  }

  async function quarantineAll(dir: string, reason: string): Promise<void> {
    const names = await readdir(dir).catch(() => [] as string[])
    for (const name of names) {
      if (!name.endsWith('.pending')) continue
      const id = name.slice(0, -'.pending'.length)
      if (!isCacheId(id)) continue
      await movePending(dir, id, reason, false)
    }
  }

  async function movePending(
    dir: string,
    id: string,
    reason: string,
    takeState: boolean,
  ): Promise<void> {
    const quarantineDir = join(dir, 'quarantine')
    await mkdir(quarantineDir, { recursive: true })
    await rename(join(dir, `${id}.pending`), join(quarantineDir, `${id}.pending`)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      },
    )
    if (takeState) {
      await rename(join(dir, `${id}.state`), join(quarantineDir, `${id}.state`)).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
        },
      )
    }
    const record = { id, reason, at: now() }
    await writeAtomic(join(quarantineDir, `${id}.json`), utf8(JSON.stringify(record)))
    counts.delete(id)
  }

  async function moveAside(dir: string, dataId: string): Promise<void> {
    const aside = join(root, 'aside')
    await mkdir(aside, { recursive: true })
    const name = `${String(Date.now())}-${dataId}-${randomBytes(3).toString('hex')}`
    await rename(dir, contained(aside, join(aside, name)))
  }

  async function withDocument<T>(
    id: string,
    fn: (dir: string, current: Memory) => Promise<T>,
  ): Promise<T> {
    await ensure()
    return lock(async () => {
      if (!isCacheId(id)) throw new Error('Unknown document.')
      const found = requireActive()
      contained(found.dir, join(found.dir, `${id}.state`))
      return fn(found.dir, found.current)
    })
  }

  async function encodedState(id: string): Promise<Uint8Array | null> {
    if (!isCacheId(id)) return null
    await ensure()
    return lock(async () => {
      if (active === null) return null
      const state = await readState(active, id)
      const updates = await readPendingLog(join(active, `${id}.pending`))
      if (state.byteLength === 0 && updates.length === 0) return null
      const doc = loadDoc(state, updates)
      if (doc === null) return null
      const bytes = encodeDoc(doc)
      doc.destroy()
      return bytes
    })
  }

  async function readState(dir: string, id: string): Promise<Uint8Array> {
    return readBytes(join(dir, `${id}.state`))
  }

  return {
    folderGen: () => folderGen,
    dataId: () => memory?.dataId ?? null,
    open: ensure,
    adopt(dataId) {
      return ensure().then(() => lock(() => adoptLocked(dataId)))
    },
    setOffline(next) {
      offline = next
    },
    saveOf,
    snapshot,
    documents: () => memory?.documents ?? [],
    applied: (id) => memory?.applied.get(id),
    pendingCount: (id) => counts.get(id) ?? 0,
    pendingIds: () => [...counts.keys()].filter((id) => (counts.get(id) ?? 0) > 0),
    localIds: () => [...known],
    async append(id, update, gen) {
      await ensure()
      const save = await lock(async () => {
        if (!isCacheId(id)) throw new Error('Unknown document.')
        if (active === null || memory === null) throw new Error('No documents cache yet.')
        if (gen !== folderGen) throw new Error('Documents install changed.')
        const path = contained(active, join(active, `${id}.pending`))
        await appendPendingLog(path, update)
        await syncDirectory(active)
        counts.set(id, (counts.get(id) ?? 0) + 1)
        known.add(id)
        return saveOf(id)
      })
      return save
    },
    async stateVector(id) {
      const bytes = await encodedState(id)
      const doc = loadDoc(bytes ?? new Uint8Array(), []) ?? new Y.Doc({ gc: true })
      const vector = Y.encodeStateVector(doc)
      doc.destroy()
      return vector
    },
    encoded: encodedState,
    readPending(id) {
      return withDocument(id, (dir) => readPendingLog(join(dir, `${id}.pending`)))
    },
    preparePush(id, stateVector, count) {
      return withDocument(id, async (dir) => {
        const pending = await readPendingLog(join(dir, `${id}.pending`))
        const doc = loadDoc(await readState(dir, id), pending.slice(0, count))
        if (doc === null) return null
        const bytes = diffAgainst(doc, stateVector)
        const folded = encodeDoc(doc)
        doc.destroy()
        return { bytes, count: Math.min(count, pending.length), folded }
      })
    },
    mergeState(id, updates) {
      return withDocument(id, async (dir) => {
        const doc = loadDoc(await readState(dir, id), updates)
        if (doc === null) return
        await writeAtomic(join(dir, `${id}.state`), encodeDoc(doc))
        doc.destroy()
        known.add(id)
      })
    },
    writeState(id, state) {
      return withDocument(id, async (dir) => {
        await writeAtomic(join(dir, `${id}.state`), state)
        known.add(id)
      })
    },
    rewritePending(id, count) {
      return withDocument(id, async (dir) => {
        await replacePending(dir, id, count, counts)
      })
    },
    ack(id, bytes, count) {
      return withDocument(id, async (dir) => {
        const doc = loadDoc(await readState(dir, id), [bytes])
        if (doc !== null) {
          await writeAtomic(join(dir, `${id}.state`), encodeDoc(doc))
          doc.destroy()
          known.add(id)
        }
        await replacePending(dir, id, count, counts)
      })
    },
    setAckSeq(id, seq) {
      return ensure().then(() =>
        lock(async () => {
          const previous = acked.get(id) ?? 0
          if (seq > previous) acked.set(id, seq)
        }),
      )
    },
    idle() {
      return lock(async () => undefined)
    },
    setBackup(backup) {
      return ensure().then(() =>
        lock(async () => {
          const { current } = requireActive()
          current.backup = {
            at: backup.at,
            documentSeq: backup.documentSeq,
            sameDisk: backup.sameDisk ?? current.backup.sameDisk,
          }
          await persist()
        }),
      )
    },
    setApplied(id, seq) {
      return withDocument(id, async (_dir, current) => {
        const applied = current.applied.get(id) ?? -1
        if (seq <= applied) return
        current.applied.set(id, seq)
        await persist()
      })
    },
    remember(document) {
      return withDocument(document.id, async (_dir, current) => {
        const existing = current.documents.find((row) => row.id === document.id)
        if (existing && existing.updateSeq > document.updateSeq) return
        noticeTrash(existing, document)
        current.documents = existing
          ? current.documents.map((row) => (row.id === document.id ? document : row))
          : [...current.documents, document]
        known.add(document.id)
        await persist()
      })
    },
    applyList(input) {
      return ensure().then(() =>
        lock(async () => {
          const { current } = requireActive()
          const merged = new Map(current.documents.map((document) => [document.id, document]))
          for (const document of input.documents) {
            const existing = merged.get(document.id)
            if (existing && existing.updateSeq > document.updateSeq) continue
            noticeTrash(existing, document)
            merged.set(document.id, document)
            known.add(document.id)
          }
          current.documents = [...merged.values()]
          current.eventSeq = input.eventSeq
          current.backup = {
            at: input.backup.at,
            documentSeq: input.backup.documentSeq,
            sameDisk: input.backup.sameDisk ?? current.backup.sameDisk,
          }
          await persist()
        }),
      )
    },
    clearApplied() {
      return ensure().then(() =>
        lock(async () => {
          const { current } = requireActive()
          current.applied = new Map()
          await persist()
        }),
      )
    },
    quarantine(id, reason, takeState) {
      return withDocument(id, async (dir, current) => {
        await movePending(dir, id, reason, takeState)
        if (!takeState) return
        current.documents = current.documents.filter((document) => document.id !== id)
        current.applied.delete(id)
        known.delete(id)
        acked.delete(id)
        trashedOn.delete(id)
        await persist()
      })
    },
    remove(id) {
      return withDocument(id, async (dir, current) => {
        await rm(join(dir, `${id}.state`), { force: true })
        await removePendingLog(join(dir, `${id}.pending`))
        current.documents = current.documents.filter((document) => document.id !== id)
        current.applied.delete(id)
        counts.delete(id)
        known.delete(id)
        acked.delete(id)
        trashedOn.delete(id)
        await persist()
      })
    },
    async stageMedia(name, type, bytes) {
      if (bytes.byteLength > mediaLimit) throw new Error('A file is at most 100 MB.')
      await ensure()
      return lock(async () => {
        const { dir } = requireActive()
        const id = createHash('sha256').update(bytes).digest('hex')
        const folder = join(dir, 'media-pending')
        await mkdir(folder, { recursive: true })
        await writeAtomic(join(folder, id), bytes)
        const meta = { id, name: fileName(name), type: fileType(type) }
        await writeAtomic(join(folder, `${id}.json`), utf8(JSON.stringify(meta)))
        return id
      })
    },
    pendingMedia() {
      return ensure().then(() =>
        lock(async () => {
          if (active === null) return []
          return readMedia(join(active, 'media-pending'))
        }),
      )
    },
    readPendingMedia(id) {
      return ensure().then(() =>
        lock(async () => {
          if (active === null || !isSha256(id)) return null
          const folder = join(active, 'media-pending')
          const meta = parseMedia(
            await readFile(join(folder, `${id}.json`), 'utf8').catch(() => ''),
          )
          const bytes = await readBytes(join(folder, id))
          if (meta === null || bytes.byteLength === 0) return null
          return { bytes, type: meta.type }
        }),
      )
    },
    removeMedia(id) {
      return ensure().then(() =>
        lock(async () => {
          if (active === null || !isSha256(id)) return
          const folder = join(active, 'media-pending')
          await rm(join(folder, id), { force: true })
          await rm(join(folder, `${id}.json`), { force: true })
        }),
      )
    },
    quarantineList() {
      return ensure().then(() => lock(() => listQuarantine(root, active)))
    },
    quarantineEncoded(dataId, id) {
      return ensure().then(() => lock(() => readQuarantine(root, active, dataId, id)))
    },
  }
}

function emptyMemory(dataId: string): Memory {
  return { dataId, eventSeq: 0, backup: EMPTY_BACKUP, documents: [], applied: new Map() }
}

async function replacePending(
  dir: string,
  id: string,
  count: number,
  counts: Map<string, number>,
): Promise<void> {
  const path = join(dir, `${id}.pending`)
  const updates = await readPendingLog(path)
  const rest = updates.slice(count)
  if (rest.length === 0) await removePendingLog(path)
  else await writeAtomic(path, encodePendingLog(rest))
  counts.set(id, rest.length)
}

function contained(root: string, target: string): string {
  const base = resolve(root)
  const path = resolve(target)
  if (path !== base && !path.startsWith(`${base}${sep}`)) throw new Error('Unknown document.')
  return path
}

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value)
}

async function readBytes(path: string): Promise<Uint8Array> {
  const bytes = await readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  return bytes === null ? new Uint8Array() : new Uint8Array(bytes)
}

async function readIndex(path: string): Promise<DiskIndex | null> {
  const bytes = await readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (bytes === null) return null
  return parseIndex(bytes.toString('utf8'))
}

function parseIndex(text: string): DiskIndex | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const row = value as Record<string, unknown>
  if (row.version !== 1 || typeof row.dataId !== 'string' || !isCacheId(row.dataId)) return null
  const documents = Array.isArray(row.documents)
    ? row.documents.map(parseDocument).filter(isDocument)
    : []
  return {
    version: 1,
    dataId: row.dataId,
    eventSeq: integer(row.eventSeq),
    backup: parseBackup(row.backup),
    documents,
    applied: parseApplied(row.applied),
  }
}

function isDocument(document: DocumentRecord | null): document is DocumentRecord {
  return document !== null
}

function parseDocument(value: unknown): DocumentRecord | null {
  if (typeof value !== 'object' || value === null) return null
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || !isCacheId(row.id)) return null
  if (row.kind !== 'page' && row.kind !== 'collection') return null
  if (typeof row.position !== 'string' || row.position.length === 0) return null
  if (typeof row.title !== 'string') return null
  if (!Number.isInteger(row.updateSeq) || Number(row.updateSeq) < 0) return null
  if (typeof row.updated !== 'string') return null
  const parent = typeof row.parent === 'string' ? row.parent : null
  const trashedAt = typeof row.trashedAt === 'string' ? row.trashedAt : null
  const conversation = linkedText(row, 'conversation')
  const name = linkedText(row, 'name')
  return {
    id: row.id,
    kind: row.kind,
    parent,
    position: row.position,
    title: row.title,
    props: jsonOrNull(row.props),
    schema: row.schema === undefined ? null : jsonOrNull(row.schema),
    views: row.views === undefined ? null : jsonOrNull(row.views),
    updateSeq: Number(row.updateSeq),
    updated: row.updated,
    trashedAt,
    ...(conversation === undefined ? {} : { conversation }),
    ...(name === undefined ? {} : { name }),
  }
}

function linkedText(
  row: Record<string, unknown>,
  key: 'conversation' | 'name',
): string | null | undefined {
  if (!Object.hasOwn(row, key)) return undefined
  const value = row[key]
  if (value === null) return null
  return typeof value === 'string' ? value : null
}

function jsonOrNull(value: unknown): DocumentRecord['props'] {
  if (value === null) return null
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'object') return value as DocumentRecord['props']
  return null
}

function parseBackup(value: unknown): DocumentsBackup {
  if (typeof value !== 'object' || value === null) return EMPTY_BACKUP
  const row = value as Record<string, unknown>
  return {
    at: typeof row.at === 'string' ? row.at : null,
    documentSeq: integer(row.documentSeq),
    ...(row.sameDisk === true ? { sameDisk: true } : {}),
  }
}

function parseApplied(value: unknown): Record<string, number> {
  const applied: Record<string, number> = {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return applied
  for (const [id, seq] of Object.entries(value)) {
    if (!isCacheId(id) || !Number.isInteger(seq) || Number(seq) < 0) continue
    applied[id] = Number(seq)
  }
  return applied
}

function integer(value: unknown): number {
  return Number.isInteger(value) && Number(value) >= 0 ? Number(value) : 0
}

function fileName(name: string): string {
  const base = name.trim().split(/[/\\]/).at(-1)?.trim() ?? ''
  return base === '' ? 'file' : base
}

function fileType(type: string): string {
  const trimmed = type.trim()
  return trimmed === '' ? 'application/octet-stream' : trimmed
}

function isSha256(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value)
}

async function readMedia(folder: string): Promise<PendingMedia[]> {
  const names = await readdir(folder).catch(() => [] as string[])
  const found: PendingMedia[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const id = name.slice(0, -'.json'.length)
    if (!isSha256(id)) continue
    const meta = parseMedia(await readFile(join(folder, name), 'utf8').catch(() => ''))
    const bytes = await readBytes(join(folder, id))
    if (meta === null || bytes.byteLength === 0) continue
    found.push({ id, name: meta.name, type: meta.type, bytes })
  }
  return found
}

function parseMedia(text: string): { name: string; type: string } | null {
  try {
    const value = JSON.parse(text) as { name?: unknown; type?: unknown }
    if (typeof value.name !== 'string' || typeof value.type !== 'string') return null
    return { name: value.name, type: value.type }
  } catch {
    return null
  }
}

async function listQuarantine(root: string, active: string | null): Promise<QuarantinedDocument[]> {
  const found: QuarantinedDocument[] = []
  if (active !== null) found.push(...(await quarantineIn(active)))
  const aside = join(root, 'aside')
  const names = await readdir(aside).catch(() => [] as string[])
  for (const name of names) {
    const dir = join(aside, name)
    const info = await stat(dir).catch(() => null)
    if (info === null || !info.isDirectory()) continue
    found.push(...(await quarantineIn(dir)))
  }
  return found
}

async function quarantineIn(dir: string): Promise<QuarantinedDocument[]> {
  const index = await readIndex(join(dir, 'index.json'))
  if (index === null) return []
  const folder = join(dir, 'quarantine')
  const names = await readdir(folder).catch(() => [] as string[])
  const found: QuarantinedDocument[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const text = await readFile(join(folder, name), 'utf8').catch(() => '')
    const row = parseQuarantine(text)
    if (row === null) continue
    found.push({ dataId: index.dataId, id: row.id, reason: row.reason })
  }
  return found
}

function parseQuarantine(text: string): { id: string; reason: string } | null {
  try {
    const value = JSON.parse(text) as { id?: unknown; reason?: unknown }
    if (typeof value.id !== 'string' || typeof value.reason !== 'string') return null
    if (!isCacheId(value.id)) return null
    return { id: value.id, reason: value.reason }
  } catch {
    return null
  }
}

async function readQuarantine(
  root: string,
  active: string | null,
  dataId: string,
  id: string,
): Promise<Uint8Array | null> {
  if (!isCacheId(dataId) || !isCacheId(id)) return null
  const folders: string[] = []
  if (active !== null) folders.push(active)
  const names = await readdir(join(root, 'aside')).catch(() => [] as string[])
  for (const name of names) folders.push(join(root, 'aside', name))
  for (const folder of folders) {
    const index = await readIndex(join(folder, 'index.json'))
    if (index?.dataId !== dataId) continue
    const encoded = await encodeQuarantine(folder, id)
    if (encoded !== null) return encoded
  }
  return null
}

async function encodeQuarantine(folder: string, id: string): Promise<Uint8Array | null> {
  const quarantined = await readBytes(join(folder, 'quarantine', `${id}.state`))
  const state =
    quarantined.byteLength > 0 ? quarantined : await readBytes(join(folder, `${id}.state`))
  const updates = await readPendingLog(join(folder, 'quarantine', `${id}.pending`))
  if (state.byteLength === 0 && updates.length === 0) return null
  const doc = loadDoc(state, updates)
  if (doc === null) return null
  const bytes = encodeDoc(doc)
  doc.destroy()
  return bytes
}
