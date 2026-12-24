import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { createDocumentsCache, documentsCacheRoot } from './cache'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'classify-documents-cache-'))
  dirs.push(dir)
  return dir
}

function textUpdate(text: string): Uint8Array {
  const doc = new Y.Doc()
  doc.getText('body').insert(0, text)
  const update = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return update
}

describe('documents cache root', () => {
  it('renames a notes directory when documents is absent', async () => {
    const dir = await root()
    const previous = join(dir, 'notes')
    await mkdir(previous)
    await writeFile(join(previous, 'marker'), 'kept')
    expect(documentsCacheRoot(dir)).toBe(join(dir, 'documents'))
    expect(existsSync(previous)).toBe(false)
    expect(existsSync(join(dir, 'documents', 'marker'))).toBe(true)
  })

  it('leaves both directories alone when documents already exists', async () => {
    const dir = await root()
    await mkdir(join(dir, 'documents'))
    await mkdir(join(dir, 'notes'))
    await writeFile(join(dir, 'documents', 'marker'), 'new')
    await writeFile(join(dir, 'notes', 'marker'), 'old')
    expect(documentsCacheRoot(dir)).toBe(join(dir, 'documents'))
    expect(existsSync(join(dir, 'notes', 'marker'))).toBe(true)
    expect(existsSync(join(dir, 'documents', 'marker'))).toBe(true)
  })
})

describe('documents cache', () => {
  it('reads a pending log after a new cache opens, and drops a torn tail', async () => {
    const dir = await root()
    const folder = join(dir, 'data-1')
    await mkdir(folder)
    const update = textUpdate('kept')
    const header = Buffer.alloc(4)
    header.writeUInt32BE(update.byteLength)
    await writeFile(
      join(folder, 'document-1.pending'),
      Buffer.concat([header, Buffer.from(update), Buffer.from([1, 2])]),
    )
    await writeFile(join(folder, '.document-1.state.dead.tmp'), Buffer.from('temp'))
    await writeFile(
      join(folder, 'index.json'),
      JSON.stringify({
        version: 1,
        dataId: 'data-1',
        eventSeq: 0,
        backup: { at: null, documentSeq: 0 },
        documents: [],
        applied: {},
      }),
    )

    const cache = createDocumentsCache(dir)
    await cache.open()

    expect(cache.pendingCount('document-1')).toBe(1)
    const bytes = await cache.encoded('document-1')
    expect(bytes).not.toBeNull()
    const doc = new Y.Doc()
    if (bytes === null) throw new Error('missing state')
    Y.applyUpdate(doc, bytes)
    expect(doc.getText('body').toString()).toBe('kept')
    doc.destroy()
  })

  it('refuses a file over the limit and stores a smaller one by its hash', async () => {
    const cache = createDocumentsCache(await root(), { mediaLimitBytes: 8 })
    await cache.adopt('data-1')

    await expect(cache.stageMedia('a.txt', 'text/plain', new Uint8Array(9))).rejects.toThrow(
      'A file is at most 100 MB.',
    )

    const id = await cache.stageMedia('folder/a.txt', '', new Uint8Array([1, 2, 3, 4]))
    expect(id).toMatch(/^[0-9a-f]{64}$/)
    const pending = await cache.pendingMedia()
    expect(pending.map((file) => ({ id: file.id, name: file.name, type: file.type }))).toEqual([
      { id, name: 'a.txt', type: 'application/octet-stream' },
    ])
    await cache.removeMedia(id)
    expect(await cache.pendingMedia()).toEqual([])
  })

  it('moves pending logs aside when the data id changes', async () => {
    const cache = createDocumentsCache(await root())
    await cache.adopt('data-1')
    await cache.append('document-1', textUpdate('secret-word'), cache.folderGen())

    expect(await cache.adopt('data-2')).toBe('switched')

    expect(cache.pendingCount('document-1')).toBe(0)
    const quarantined = await cache.quarantineList()
    expect(quarantined).toEqual([
      { dataId: 'data-1', id: 'document-1', reason: 'connected to another install' },
    ])
    const bytes = await cache.quarantineEncoded('data-1', 'document-1')
    if (bytes === null) throw new Error('missing quarantine')
    const doc = new Y.Doc()
    Y.applyUpdate(doc, bytes)
    expect(doc.getText('body').toString()).toBe('secret-word')
    doc.destroy()
    expect(cache.dataId()).toBe('data-2')
  })
})
