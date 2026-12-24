import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EventFrame } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import type { ClassifyServerClient } from '../server/client'
import { connectClassifyServer } from '../server/client'
import { FakeClassifyServer } from '../server/fake-server'
import { testDevice } from '../server/test-device'
import type { DocumentSaveLevel, DocumentsBackup } from '../../shared/documents'
import { decodeBase64Url, encodeBase64Url } from './bytes'
import { createDocumentsSync, type DocumentsSync } from './sync'

const servers: FakeClassifyServer[] = []
const clients: ClassifyServerClient[] = []
const syncs: DocumentsSync[] = []
const dirs: string[] = []

afterEach(async () => {
  for (const sync of syncs.splice(0)) await sync.stop()
  for (const client of clients.splice(0)) client.stop()
  for (const server of servers.splice(0)) await server.close()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function bodyOf(bytes: Uint8Array): string {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, bytes)
  const text = doc.getText('body').toString()
  doc.destroy()
  return text
}

function edit(base: Uint8Array, write: (body: Y.Text) => void): Uint8Array {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, base)
  const before = Y.encodeStateVector(doc)
  doc.transact(() => write(doc.getText('body')))
  const update = Y.encodeStateAsUpdate(doc, before)
  doc.destroy()
  return update
}

async function serverBody(client: ClassifyServerClient, id: string): Promise<string> {
  const result = await client.call('document.sync', { documents: [{ id, stateVector: '' }] })
  const row = result.documents[0]
  if (!row) throw new Error('missing document')
  return bodyOf(decodeBase64Url(row.update))
}

type Hold = { sync: DocumentsSync | null }

async function pair(
  existing?: FakeClassifyServer,
  pushDelayMs = 40,
): Promise<{
  server: FakeClassifyServer
  client: ClassifyServerClient
  sync: DocumentsSync
  hold: Hold
}> {
  const server = existing ?? (await FakeClassifyServer.start())
  if (!existing) servers.push(server)
  const root = await mkdtemp(join(tmpdir(), 'classify-documents-sync-'))
  dirs.push(root)
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const hold: Hold = { sync: null }
  let client: ClassifyServerClient | null = null
  client = connectClassifyServer({
    url: server.url,
    device,
    sign: keys.sign,
    headers: () => undefined,
    delay: () => 5,
    onStatus: (status) => {
      const sync = hold.sync
      if (!sync || !client) return
      if (status.kind === 'connected') sync.online(client.hello()?.dataId)
      else if (status.kind !== 'connecting') sync.offline()
    },
    onRoster: () => undefined,
    onEvent: (frame) => hold.sync?.event(frame),
  })
  clients.push(client)
  const sync = createDocumentsSync({
    root,
    call: (method, params) => {
      if (!client) throw new Error('No documents cache yet.')
      return client.call(method, params)
    },
    pushDelayMs,
  })
  syncs.push(sync)
  hold.sync = sync
  if (client.status().kind === 'connected') sync.online(client.hello()?.dataId)
  return { server, client, sync, hold }
}

async function connected(client: ClassifyServerClient): Promise<void> {
  await vi.waitFor(() => expect(client.status().kind).toBe('connected'))
}

async function create(client: ClassifyServerClient, id: string, body: string): Promise<void> {
  await client.call('document.create', {
    id,
    kind: 'page',
    parent: null,
    position: 'a0',
    key: randomUUID(),
    title: 'Document',
    body,
  })
}

async function waitBody(sync: DocumentsSync, id: string, text: string): Promise<Uint8Array> {
  let found: Uint8Array | null = null
  await vi.waitFor(
    async () => {
      const bytes = await sync.state(id)
      if (bytes === null) throw new Error('missing state')
      expect(bodyOf(bytes)).toBe(text)
      found = bytes
    },
    { timeout: 5000 },
  )
  if (found === null) throw new Error('missing state')
  return found
}

function backupFrame(documentSeq: number, at: string, seq: number): EventFrame {
  return {
    event: 'backup',
    seq,
    data: {
      id: 'bak-1',
      started: at,
      finished: at,
      file: '/home/test/backups/maru-backup.tar',
      size: 1,
      documentSeq,
      error: null,
    },
  }
}

function stateLabel(level: DocumentSaveLevel, backup: DocumentsBackup): string {
  if (level === 'device') return 'Saved on this Mac'
  if (level === 'backed-up' && backup.at !== null) return `Backed up ${backup.at}`
  return 'Saved on server'
}

function rank(label: string): number {
  if (label.startsWith('Saved on this')) return 0
  if (label === 'Saved on server') return 1
  return 2
}

describe('document save states', () => {
  it('moves from this Mac to the server to a backup and does not skip back', async () => {
    const { server, client, sync } = await pair(undefined, 20)
    await connected(client)
    await create(client, 'document-1', 'Base')
    await waitBody(sync, 'document-1', 'Base')
    await vi.waitFor(() => expect(sync.save('document-1').pending).toBe(0))
    const covered = sync.index().documents.find((row) => row.id === 'document-1')?.updateSeq ?? 0
    const labels: string[] = []
    const record = () => {
      const save = sync.save('document-1')
      const state = stateLabel(save.level, sync.index().backup)
      if (labels.at(-1) !== state) labels.push(state)
    }
    sync.onSave(record)
    sync.onIndex(record)
    const at = new Date().toISOString()
    sync.event(backupFrame(covered, at, covered + 1))
    await vi.waitFor(() => expect(sync.save('document-1').level).toBe('backed-up'))

    server.hold('document.push')
    const current = await sync.state('document-1')
    if (current === null) throw new Error('missing state')
    await sync.apply(
      'document-1',
      edit(current, (body) => body.insert(body.length, ' more')),
    )
    record()
    expect(sync.save('document-1').level).toBe('device')
    const fromEdit = labels.lastIndexOf('Saved on this Mac')
    expect(fromEdit).toBeGreaterThanOrEqual(0)

    server.release('document.push')
    await vi.waitFor(() => expect(sync.save('document-1').level).toBe('server'), { timeout: 5000 })
    const later = new Date().toISOString()
    sync.event(backupFrame(1_000_000, later, 1_000_000))
    await vi.waitFor(() => expect(sync.save('document-1').level).toBe('backed-up'))
    record()

    const slice = labels.slice(fromEdit)
    expect(slice[0]).toBe('Saved on this Mac')
    expect(slice).toContain('Saved on server')
    expect(slice.at(-1)?.startsWith('Backed up ')).toBe(true)
    let previous = 0
    for (const label of slice) {
      const next = rank(label)
      expect(next).toBeGreaterThanOrEqual(previous)
      previous = next
    }
    const serverAt = slice.indexOf('Saved on server')
    const backedAt = slice.findIndex((label) => label.startsWith('Backed up '))
    expect(backedAt).toBeGreaterThan(serverAt)
  })

  it('does not call a same-disk backup backed up', async () => {
    const server = await FakeClassifyServer.start()
    servers.push(server)
    server.documents.sameDisk = true
    server.documents.backup = { at: new Date().toISOString(), documentSeq: 1_000_000 }
    const { client, sync } = await pair(server)
    await connected(client)
    await create(client, 'document-1', 'Base')
    await waitBody(sync, 'document-1', 'Base')
    await vi.waitFor(() => {
      expect(sync.index().backup.sameDisk).toBe(true)
      expect(sync.save('document-1').pending).toBe(0)
      expect(sync.save('document-1').level).toBe('server')
    })
    expect(stateLabel(sync.save('document-1').level, sync.index().backup)).toBe('Saved on server')
  })

  it('undoes an agent write and keeps later typing', async () => {
    const { client, sync } = await pair(undefined, 20)
    await connected(client)
    await create(client, 'document-1', 'hello world')
    const base = await waitBody(sync, 'document-1', 'hello world')
    await client.call('document.push', {
      id: 'document-1',
      update: encodeBase64Url(
        edit(base, (body) => {
          body.delete(0, body.length)
          body.insert(0, 'hi world')
        }),
      ),
      key: randomUUID(),
      author: 'agent',
    })
    await waitBody(sync, 'document-1', 'hi world')
    const current = await sync.state('document-1')
    if (current === null) throw new Error('missing state')
    await sync.apply(
      'document-1',
      edit(current, (body) => body.insert(body.length, '!')),
    )
    await vi.waitFor(async () => {
      expect(await serverBody(client, 'document-1')).toBe('hi world!')
      expect(sync.save('document-1').pending).toBe(0)
    })
    const revisions = await sync.revisions('document-1')
    const revision = revisions[0]
    if (!revision) throw new Error('missing revision')
    expect(revision.author).toBe('agent')
    const result = await sync.revert({
      id: 'document-1',
      revision: revision.id,
      key: randomUUID(),
    })
    expect(result.ok).toBe(true)
    await waitBody(sync, 'document-1', 'hello world!')
  })
})
