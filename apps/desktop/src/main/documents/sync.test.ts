import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ClassifyServerClient } from '../server/client'
import { connectClassifyServer } from '../server/client'
import { FakeClassifyServer } from '../server/fake-server'
import { testDevice } from '../server/test-device'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { decodeBase64Url } from './bytes'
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
  root: string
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
  return { server, client, sync, root, hold }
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
      expect(bodyOf(bytes)).toContain(text)
      found = bytes
    },
    { timeout: 5000 },
  )
  if (found === null) throw new Error('missing state')
  return found
}

function pushKeys(server: FakeClassifyServer): string[] {
  return server.requests.flatMap((request) =>
    request.method === 'document.push' ? [request.params.key] : [],
  )
}

describe('documents sync', () => {
  it('waits for queued document work before stop resolves', async () => {
    const { server, client, sync, root } = await pair()
    await connected(client)
    await create(client, 'document-1', 'Base')
    await waitBody(sync, 'document-1', 'Base')
    const record = sync.index().documents.find((row) => row.id === 'document-1')
    if (!record) throw new Error('missing document')
    const seen = server.requests.length
    server.hold('document.sync')
    sync.event({
      event: 'document',
      seq: 1,
      data: {
        change: 'upsert',
        document: { ...record, title: 'Changed', updateSeq: record.updateSeq + 1 },
      },
    })
    await vi.waitFor(() => {
      expect(
        server.requests.slice(seen).some((request) => request.method === 'document.sync'),
      ).toBe(true)
    })
    let settled = false
    const stopped = sync.stop().then(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(settled).toBe(false)
    server.release('document.sync')
    await stopped
    expect(settled).toBe(true)
    await rm(root, { recursive: true, force: true })
    expect(existsSync(root)).toBe(false)
  })

  it('pushes an offline edit after the app starts again', async () => {
    const { client, sync, root, hold } = await pair()
    await connected(client)
    expect(client.hello()?.dataId).toBe('data-1')
    await create(client, 'document-1', 'Base')
    await waitBody(sync, 'document-1', 'Base')
    sync.offline()
    const current = await sync.state('document-1')
    if (current === null) throw new Error('missing state')
    await sync.apply(
      'document-1',
      edit(current, (body) => body.insert(body.length, ' offline-edit')),
    )
    expect(sync.save('document-1').level).toBe('device')

    sync.stop()
    const next = createDocumentsSync({
      root,
      call: (method, params) => client.call(method, params),
      pushDelayMs: 20,
    })
    syncs.push(next)
    hold.sync = next
    next.online(client.hello()?.dataId)

    await vi.waitFor(async () => {
      expect(await serverBody(client, 'document-1')).toContain('offline-edit')
    })
  })

  it('ends with the same text after two offline editors reconnect', async () => {
    const first = await pair()
    const second = await pair(first.server)
    await connected(first.client)
    await connected(second.client)
    await create(first.client, 'document-1', 'Base')
    const baseA = await waitBody(first.sync, 'document-1', 'Base')
    const baseB = await waitBody(second.sync, 'document-1', 'Base')
    first.sync.offline()
    second.sync.offline()
    await first.sync.apply(
      'document-1',
      edit(baseA, (body) => body.insert(0, 'A')),
    )
    await second.sync.apply(
      'document-1',
      edit(baseB, (body) => body.insert(0, 'B')),
    )
    first.sync.online(first.client.hello()?.dataId)
    second.sync.online(second.client.hello()?.dataId)

    await vi.waitFor(
      async () => {
        const left = await first.sync.state('document-1')
        const right = await second.sync.state('document-1')
        if (left === null || right === null) throw new Error('missing state')
        const text = bodyOf(left)
        expect(text).toBe(bodyOf(right))
        expect(text).toContain('A')
        expect(text).toContain('B')
      },
      { timeout: 5000 },
    )
  })

  it('quarantines pending logs when the data id changes and pushes nothing', async () => {
    const { server, client, sync } = await pair()
    await connected(client)
    await create(client, 'document-1', 'Base')
    const current = await waitBody(sync, 'document-1', 'Base')
    sync.offline()
    await sync.apply(
      'document-1',
      edit(current, (body) => body.insert(body.length, ' secret-word')),
    )
    const before = pushKeys(server).length
    server.documents.dataId = 'data-2'
    sync.online('data-2')

    await vi.waitFor(async () => {
      expect(await sync.quarantine()).toEqual([
        { dataId: 'data-1', id: 'document-1', reason: 'connected to another install' },
      ])
    })
    expect(pushKeys(server)).toHaveLength(before)
    expect(await serverBody(client, 'document-1')).not.toContain('secret-word')
  })

  it('sends one push for a burst of edits and retries that push with the same key', async () => {
    const { server, client, sync } = await pair(undefined, 300)
    await connected(client)
    await create(client, 'document-1', 'Base')
    const current = await waitBody(sync, 'document-1', 'Base')
    const doc = new Y.Doc()
    Y.applyUpdate(doc, current)
    const firstMark = Y.encodeStateVector(doc)
    doc.transact(() => doc.getText('body').insert(doc.getText('body').length, ' one'))
    const first = Y.encodeStateAsUpdate(doc, firstMark)
    const secondMark = Y.encodeStateVector(doc)
    doc.transact(() => doc.getText('body').insert(doc.getText('body').length, ' two'))
    const second = Y.encodeStateAsUpdate(doc, secondMark)
    doc.destroy()
    server.failNext = 'document.push'
    await sync.apply('document-1', first)
    await sync.apply('document-1', second)

    await vi.waitFor(
      () => {
        const keys = pushKeys(server)
        expect(keys.length).toBeGreaterThanOrEqual(2)
        expect(keys[0]).toBe(keys[1])
      },
      { timeout: 5000 },
    )
    await vi.waitFor(async () => {
      const text = await serverBody(client, 'document-1')
      expect(text).toContain('one')
      expect(text).toContain('two')
    })
    expect(new Set(pushKeys(server)).size).toBe(1)
  })
})
