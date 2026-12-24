import type { BrowserWindow, IpcMain } from 'electron'
import { describe, expect, it } from 'vitest'
import { CLASSIFY_SERVER_CHANNELS } from '../../shared/connection'
import { createClassifyServerService } from '../server/service'
import type { SecretBox } from './config'
import { loadDeviceRegistry } from './device'
import { registerConnectionIpc } from './ipc'

type Handler = (event: { sender: unknown }, ...args: unknown[]) => unknown

async function setup(initialServer: string | null = null) {
  const handlers = new Map<string, Handler>()
  const ipc = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  } as unknown as Pick<IpcMain, 'handle' | 'removeHandler'>
  const webContents = { send: () => undefined }
  const window = { isDestroyed: () => false, webContents } as unknown as BrowserWindow
  const secrets: SecretBox = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (plain) => Buffer.from(Buffer.from(plain).map((byte) => byte ^ 0x5a)),
    decryptStringAsync: async (sealed) => ({
      result: Buffer.from(sealed.map((byte) => byte ^ 0x5a)).toString(),
    }),
  }
  let deviceText: string | null = null
  const devices = await loadDeviceRegistry({
    file: { read: () => deviceText, write: (next) => (deviceText = next) },
    secrets,
  })
  let serverText: string | null = initialServer
  const pairRequests: string[] = []
  const classifyServer = createClassifyServerService({
    file: { read: () => serverText, write: (next) => (serverText = next) },
    identity: devices,
    headers: () => undefined,
    fetch: async (url) => {
      pairRequests.push(url)
      return new Response(null, { status: 401 })
    },
    deviceName: 'Maru (desktop)',
    log: () => undefined,
  })
  const dispose = registerConnectionIpc({ ipc, classifyServer, getWindow: () => window })
  const fromWindow = { sender: webContents }
  const invoke = (channel: string, ...args: unknown[]) =>
    Promise.resolve(handlers.get(channel)?.(fromWindow, ...args))
  return { handlers, invoke, dispose, serverText: () => serverText, pairRequests, classifyServer }
}

describe('connection IPC', () => {
  it('serves only the Classify Server channels', async () => {
    const h = await setup()
    expect([...h.handlers.keys()].sort()).toEqual(
      [
        CLASSIFY_SERVER_CHANNELS.get,
        CLASSIFY_SERVER_CHANNELS.pair,
        CLASSIFY_SERVER_CHANNELS.pairLink,
        CLASSIFY_SERVER_CHANNELS.remove,
        CLASSIFY_SERVER_CHANNELS.move,
      ].sort(),
    )
  })

  it('keeps Classify Server off until the app window pairs one', async () => {
    const h = await setup()
    expect(await h.invoke(CLASSIFY_SERVER_CHANNELS.get)).toEqual({
      reach: null,
      status: { kind: 'off' },
      path: null,
    })
    const stranger = await h.handlers.get(CLASSIFY_SERVER_CHANNELS.pair)?.(
      { sender: {} },
      { url: 'wss://classify.example.com', code: 'ABCDEF' },
    )
    expect(stranger).toEqual({ ok: false, error: 'Unknown sender.' })
    expect(
      await h.invoke(CLASSIFY_SERVER_CHANNELS.pair, { url: 'wss://classify.example.com' }),
    ).toEqual({
      ok: false,
      error: 'Enter the server address and the pairing code.',
    })
    expect(
      await h.invoke(CLASSIFY_SERVER_CHANNELS.pair, {
        url: 'wss://classify.example.com',
        code: 'ABCDEF',
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining('unknown, used, or expired') })
    expect(h.pairRequests).toEqual(['https://classify.example.com/pair'])
    expect(h.serverText()).toBeNull()
  })

  it('checks a new reach before it saves it and keeps the device', async () => {
    const address = (url: string) => ({ kind: 'address', url })
    const before = await setup()
    expect(
      await before.invoke(CLASSIFY_SERVER_CHANNELS.move, address('ws://127.0.0.1:10')),
    ).toEqual({
      ok: false,
      error: 'Pair a Classify Server first.',
    })
    const device = 'dev-test-0001'
    const saved = JSON.stringify({ version: 1, server: { url: 'ws://127.0.0.1:9', device } })
    const h = await setup(saved)
    expect(h.classifyServer.view().reach).toEqual(address('ws://127.0.0.1:9'))
    expect(
      await h.handlers.get(CLASSIFY_SERVER_CHANNELS.move)?.(
        { sender: {} },
        address('ws://127.0.0.1:10'),
      ),
    ).toEqual({ ok: false, error: 'Unknown sender.' })
    for (const bad of [
      'ws://127.0.0.1:10',
      address('ftp://127.0.0.1:10'),
      { kind: 'ssh', host: '-oProxyCommand=x', port: 8787 },
      { kind: 'ssh', host: 'test-box', port: 70000 },
    ]) {
      expect(await h.invoke(CLASSIFY_SERVER_CHANNELS.move, bad)).toEqual({
        ok: false,
        error: 'Enter a valid address or ssh host.',
      })
    }
    expect(await h.invoke(CLASSIFY_SERVER_CHANNELS.move, address(' ws://127.0.0.1:10 '))).toEqual({
      ok: false,
      error: expect.stringMatching(/^Could not reach ws:\/\/127\.0\.0\.1:10: /),
    })
    expect(h.serverText()).toBe(saved)
    expect(h.pairRequests).toEqual([])
    h.classifyServer.stop()
  })

  it('removes its handlers on dispose', async () => {
    const h = await setup()
    h.dispose()
    expect(h.handlers.size).toBe(0)
  })
})
