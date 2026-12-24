import type { BrowserWindow, IpcMain } from 'electron'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { DOCUMENTS_CHANNELS } from '../../shared/documents'
import { connectClassifyServer, type ClassifyServerClient } from '../server/client'
import { FakeClassifyServer } from '../server/fake-server'
import { testDevice } from '../server/test-device'
import { encodeBase64Url } from './bytes'
import { registerDocumentsIpc } from './ipc'
import { createDocumentsSync, type DocumentsSync } from './sync'

type Handler = (event: { sender: unknown }, ...args: unknown[]) => unknown

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function setup(): Promise<{
  call: (channel: string, sender: unknown, ...args: unknown[]) => Promise<unknown>
  webContents: { isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> }
  sync: DocumentsSync
  client: ClassifyServerClient
}> {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  const root = await mkdtemp(join(tmpdir(), 'classify-documents-ipc-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  let client: ClassifyServerClient | null = null
  const sync = createDocumentsSync({
    root,
    call: (method, params) => {
      if (!client) throw new Error('No documents cache yet.')
      return client.call(method, params)
    },
    pushDelayMs: 30,
  })
  cleanups.push(() => sync.stop())
  client = connectClassifyServer({
    url: server.url,
    device,
    sign: keys.sign,
    headers: () => undefined,
    delay: () => 5,
    onStatus: (status) => {
      if (!client) return
      if (status.kind === 'connected') sync.online(client.hello()?.dataId)
      else if (status.kind !== 'connecting') sync.offline()
    },
    onRoster: () => undefined,
    onEvent: (frame) => sync.event(frame),
  })
  cleanups.push(() => client.stop())
  const handlers = new Map<string, Handler>()
  const ipc = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  } as unknown as Pick<IpcMain, 'handle' | 'removeHandler'>
  const webContents = { isDestroyed: () => false, send: vi.fn() }
  const window = { isDestroyed: () => false, webContents } as unknown as BrowserWindow
  const stop = registerDocumentsIpc({ ipc, documents: sync, getWindow: () => window })
  cleanups.push(stop)
  const call = async (channel: string, sender: unknown, ...args: unknown[]) =>
    handlers.get(channel)?.({ sender }, ...args)
  if (client === null) throw new Error('No documents cache yet.')
  return { call, webContents, sync, client }
}

describe('documents IPC', () => {
  it('writes an edit through documents:apply and relays a live update', async () => {
    const { call, webContents, sync, client } = await setup()
    await vi.waitFor(() => expect(client.status().kind).toBe('connected'))
    await client.call('document.create', {
      id: 'document-1',
      kind: 'page',
      parent: null,
      position: 'a0',
      key: randomUUID(),
      title: 'Document',
      body: 'Base',
    })
    await vi.waitFor(async () => {
      const bytes = await sync.state('document-1')
      if (bytes === null) throw new Error('missing state')
      const doc = new Y.Doc()
      Y.applyUpdate(doc, bytes)
      expect(doc.getText('body').toString()).toContain('Base')
      doc.destroy()
    })
    const current = await sync.state('document-1')
    if (current === null) throw new Error('missing state')
    const doc = new Y.Doc()
    Y.applyUpdate(doc, current)
    const before = Y.encodeStateVector(doc)
    doc.transact(() => doc.getText('body').insert(doc.getText('body').length, ' ipc-edit'))
    const update = Y.encodeStateAsUpdate(doc, before)
    doc.destroy()

    const save = await call(DOCUMENTS_CHANNELS.apply, webContents, 'document-1', update)
    expect(save).toMatchObject({ id: 'document-1', level: 'device' })
    const state = await call(DOCUMENTS_CHANNELS.state, webContents, 'document-1')
    expect(state).toBeInstanceOf(Uint8Array)
    if (!(state instanceof Uint8Array)) throw new Error('missing state')
    const next = new Y.Doc()
    Y.applyUpdate(next, state)
    expect(next.getText('body').toString()).toContain('ipc-edit')
    next.destroy()

    const live = new Y.Doc()
    live.getText('body').insert(0, 'from-server')
    sync.event({
      event: 'document.update',
      seq: 1,
      data: {
        id: 'document-1',
        update: encodeBase64Url(Y.encodeStateAsUpdate(live)),
        origin: 'other',
      },
    })
    live.destroy()
    await vi.waitFor(() => {
      expect(webContents.send).toHaveBeenCalledWith(
        DOCUMENTS_CHANNELS.update,
        'document-1',
        expect.any(Uint8Array),
      )
    })
  })

  it('refuses a sender that is not an app window', async () => {
    const { call, webContents } = await setup()
    const guest = { getType: () => 'webview' }
    await expect(call(DOCUMENTS_CHANNELS.index, guest)).rejects.toThrow('Unknown sender.')
    expect(webContents.send).not.toHaveBeenCalled()
  })
})
