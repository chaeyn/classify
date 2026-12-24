import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClassifyServerClient } from '../server/client'
import { connectClassifyServer } from '../server/client'
import { FakeClassifyServer } from '../server/fake-server'
import { testDevice } from '../server/test-device'
import { createDocumentsSync, type DocumentsSync, type DocumentsUpload } from './sync'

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

async function pair(upload?: DocumentsUpload): Promise<{
  client: ClassifyServerClient
  sync: DocumentsSync
}> {
  const server = await FakeClassifyServer.start()
  servers.push(server)
  const root = await mkdtemp(join(tmpdir(), 'classify-documents-media-'))
  dirs.push(root)
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const hold: { sync: DocumentsSync | null } = { sync: null }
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
    pushDelayMs: 40,
    ...(upload ? { upload } : {}),
  })
  syncs.push(sync)
  hold.sync = sync
  if (client.status().kind === 'connected') sync.online(client.hello()?.dataId)
  return { client, sync }
}

describe('document media sync', () => {
  it('uploads a file staged offline with the same media id', async () => {
    const uploaded: { data: Uint8Array }[] = []
    const { client, sync } = await pair(async (file) => {
      uploaded.push({ data: file.data })
    })
    await vi.waitFor(() => expect(client.status().kind).toBe('connected'))
    await vi.waitFor(() => expect(sync.index().dataId).toBe('data-1'))
    sync.offline()
    const bytes = new Uint8Array([9, 8, 7, 6])
    const id = await sync.stageMedia('map.png', 'image/png', bytes)
    expect(id).toBe(createHash('sha256').update(bytes).digest('hex'))
    const pending = await sync.readPendingMedia(id)
    expect(pending?.type).toBe('image/png')
    sync.online(client.hello()?.dataId)
    await vi.waitFor(() => expect(uploaded).toHaveLength(1), { timeout: 5000 })
    const file = uploaded[0]
    if (!file) throw new Error('missing upload')
    expect(createHash('sha256').update(file.data).digest('hex')).toBe(id)
    await vi.waitFor(async () => expect(await sync.readPendingMedia(id)).toBeNull())
  })

  it('returns backlinks for a cached document', async () => {
    const { client, sync } = await pair()
    await vi.waitFor(() => expect(client.status().kind).toBe('connected'))
    await client.call('document.create', {
      id: 'document-plan',
      kind: 'page',
      parent: null,
      position: 'a0',
      key: randomUUID(),
      title: 'Project plan',
      body: 'Plan',
    })
    await client.call('document.create', {
      id: 'document-source',
      kind: 'page',
      parent: null,
      position: 'a1',
      key: randomUUID(),
      title: 'Source',
      body: 'see [Project plan](maru://document/document-plan)',
    })
    await vi.waitFor(() => expect(sync.index().dataId).toBe('data-1'))
    const answer = await sync.backlinks('document-plan')
    expect(answer.links.some((link) => link.id === 'document-source')).toBe(true)
    expect(answer.links.find((link) => link.id === 'document-source')?.snippet).toContain(
      'Project plan',
    )
  })
})
