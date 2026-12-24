import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ClassifyServerClient } from '../server/client'
import { connectClassifyServer } from '../server/client'
import { FakeClassifyServer } from '../server/fake-server'
import { testDevice } from '../server/test-device'
import { afterEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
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

async function pair(): Promise<{ client: ClassifyServerClient; sync: DocumentsSync }> {
  const server = await FakeClassifyServer.start()
  servers.push(server)
  const root = await mkdtemp(join(tmpdir(), 'classify-documents-mutate-'))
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
  })
  syncs.push(sync)
  hold.sync = sync
  if (client.status().kind === 'connected') sync.online(client.hello()?.dataId)
  return { client, sync }
}

function bodyOf(bytes: Uint8Array): string {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, bytes)
  const text = doc.getText('body').toString()
  doc.destroy()
  return text
}

describe('document create and move', () => {
  it('stores the created document and returns the server refusal', async () => {
    const { client, sync } = await pair()
    await viWait(() => expect(client.status().kind).toBe('connected'))
    await viWait(() => expect(sync.index().dataId).toBeTruthy())
    const seen: string[] = []
    sync.onUpdate((id) => seen.push(id))
    const created = await sync.create({
      id: 'document-parent',
      kind: 'page',
      parent: null,
      position: 'a0',
      key: randomUUID(),
      title: 'Parent',
      body: 'River',
    })
    expect(created.ok).toBe(true)
    const state = await sync.state('document-parent')
    if (state === null) throw new Error('missing state')
    expect(bodyOf(state)).toBe('River')

    const doc = new Y.Doc()
    Y.applyUpdate(doc, state)
    const before = Y.encodeStateVector(doc)
    doc.getText('body').insert(doc.getText('body').length, '!')
    const update = Y.encodeStateAsUpdate(doc, before)
    doc.destroy()
    await sync.apply('document-parent', update)
    expect(seen).toContain('document-parent')

    await sync.create({
      id: 'document-child',
      kind: 'page',
      parent: 'document-parent',
      position: 'a0',
      key: randomUUID(),
      title: 'Child',
    })
    const moved = await sync.move({
      id: 'document-parent',
      parent: 'document-child',
      position: 'a0',
      key: randomUUID(),
    })
    expect(moved).toEqual({ ok: false, message: 'a document cannot move into its own subtree' })
  })
})

async function viWait(check: () => void): Promise<void> {
  const deadline = Date.now() + 5000
  let last: unknown
  while (Date.now() < deadline) {
    try {
      check()
      return
    } catch (error) {
      last = error
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  throw last
}
