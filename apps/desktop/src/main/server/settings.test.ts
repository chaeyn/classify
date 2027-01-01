import { testDevice } from './test-device'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HANDOFF_SECONDS_DEFAULT } from '@chaeyn/classify-protocol'
import type { ServerSettingsSnapshot } from '../../shared/server-settings'
import type { SettingsFile } from '../connection/config'
import { classifyServerAccountSource } from './accounts'
import { overlayBotAppearance } from './appearance'
import { FakeClassifyServer, testBot } from './fake-server'
import { createClassifyServerService, type ClassifyServerService } from './service'
import { createServerSettingsService, type ServerSettingsService } from './settings'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function memoryFile(): SettingsFile {
  let text: string | null = null
  return { read: () => text, write: (next) => (text = next) }
}

type Device = {
  connection: ClassifyServerService
  settings: ServerSettingsService
  snapshots: ServerSettingsSnapshot[]
}

function openDevice(): Device {
  const keys = testDevice()
  const connection = createClassifyServerService({
    file: memoryFile(),
    identity: {
      publicKey: keys.publicKey,
      sign: keys.sign,
    },
    headers: () => undefined,
    fetch: (url, init) => fetch(url, init),
    deviceName: 'Maru (desktop)',
    log: () => undefined,
    client: { delay: () => 5 },
  })
  const settings = createServerSettingsService({ source: classifyServerAccountSource(connection) })
  const snapshots: ServerSettingsSnapshot[] = []
  settings.onChange((snapshot) => snapshots.push(snapshot))
  cleanups.push(() => {
    settings.stop()
    connection.stop()
  })
  return { connection, settings, snapshots }
}

async function startServer() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  return server
}

async function pair(server: FakeClassifyServer, device: Device) {
  const paired = await device.connection.pair({ url: server.url, code: server.issueCode() })
  expect(paired.ok).toBe(true)
  await vi.waitFor(() => expect(device.settings.snapshot().state).toBe('ready'))
}

describe('server settings service', () => {
  it('is off until a server is paired', () => {
    const device = openDevice()
    expect(device.settings.snapshot()).toEqual({ state: 'off' })
  })

  it('reads the account defaults with settings.get once connected', async () => {
    const server = await startServer()
    server.setSettings({ permission: 'read-only', effort: 'high' })
    const device = openDevice()
    await pair(server, device)

    expect(device.settings.snapshot()).toEqual({
      state: 'ready',
      defaults: {
        permission: 'read-only',
        effort: 'high',
        device: null,
        resume: true,
        soulApply: 'auto',
        handoff: 'ask',
        handoffSeconds: HANDOFF_SECONDS_DEFAULT,
        replySuggest: true,
        replyStyle: null,
      },
    })
    expect(HANDOFF_SECONDS_DEFAULT).toBe(100)
    expect(server.requests.some((request) => request.method === 'settings.get')).toBe(true)
  })

  it('keeps an explicit hand-off countdown from the server, including 300', async () => {
    const server = await startServer()
    server.setSettings({ handoff: { default: 'auto', afterSeconds: 300 } })
    const device = openDevice()
    await pair(server, device)

    expect(device.settings.snapshot()).toMatchObject({
      state: 'ready',
      defaults: { handoff: 'auto', handoffSeconds: 300 },
    })
  })

  it('falls back to the shared default when the server reports only the mode', async () => {
    const server = await startServer()
    server.setSettings({ handoff: { default: 'auto' } })
    const device = openDevice()
    await pair(server, device)

    expect(device.settings.snapshot()).toMatchObject({
      state: 'ready',
      defaults: { handoff: 'auto', handoffSeconds: HANDOFF_SECONDS_DEFAULT },
    })
  })

  it('shows a default saved on one device on a second device', async () => {
    const server = await startServer()
    const first = openDevice()
    const second = openDevice()
    await pair(server, first)
    await pair(server, second)

    expect(await first.settings.update({ permission: 'workspace', effort: 'low' })).toEqual({
      ok: true,
    })

    await vi.waitFor(() =>
      expect(second.settings.snapshot()).toEqual({
        state: 'ready',
        defaults: {
          permission: 'workspace',
          effort: 'low',
          device: null,
          resume: true,
          soulApply: 'auto',
          handoff: 'ask',
          handoffSeconds: HANDOFF_SECONDS_DEFAULT,
          replySuggest: true,
          replyStyle: null,
        },
      }),
    )
    expect(server.settings()).toMatchObject({ permission: 'workspace', effort: 'low' })
  })

  it('saves the reply suggestion switch on the server', async () => {
    const server = await startServer()
    const device = openDevice()
    await pair(server, device)

    expect(await device.settings.update({ replySuggest: false })).toEqual({ ok: true })

    expect(server.settings().replySuggest).toBe(false)
    await vi.waitFor(() =>
      expect(device.settings.snapshot()).toMatchObject({
        state: 'ready',
        defaults: { replySuggest: false },
      }),
    )
  })

  it('resets the reply style through conversation.suggestReply.reset', async () => {
    const server = await startServer()
    server.setSettings({
      replyStyle: {
        text: 'Short, casual Korean.',
        builtAt: '2026-01-02T03:04:05.000Z',
        fromCount: 54,
      },
    })
    const device = openDevice()
    await pair(server, device)
    expect(device.settings.snapshot()).toMatchObject({
      state: 'ready',
      defaults: { replyStyle: { text: 'Short, casual Korean.', fromCount: 54 } },
    })

    expect(await device.settings.resetReplyStyle()).toEqual({ ok: true })

    expect(server.settings().replyStyle).toBeNull()
    expect(
      server.requests.some((request) => request.method === 'conversation.suggestReply.reset'),
    ).toBe(true)
    await vi.waitFor(() =>
      expect(device.settings.snapshot()).toMatchObject({
        state: 'ready',
        defaults: { replyStyle: null },
      }),
    )
  })

  it('shows a name saved on one device on a second device', async () => {
    const server = await startServer()
    server.setSettings({ personName: null })
    const first = openDevice()
    const second = openDevice()
    await pair(server, first)
    await pair(server, second)

    expect(await first.settings.update({ personName: 'Test Person' })).toEqual({ ok: true })

    await vi.waitFor(() => {
      const snapshot = second.settings.snapshot()
      expect(snapshot.state === 'ready' && snapshot.defaults.personName).toBe('Test Person')
    })
    const update = server.requests.find((request) => request.method === 'settings.update')
    expect(update?.params).toMatchObject({ personName: 'Test Person' })
  })

  it('leaves the name out for a server that does not report one', async () => {
    const server = await startServer()
    const device = openDevice()
    await pair(server, device)
    const snapshot = device.settings.snapshot()
    expect(snapshot.state === 'ready' && 'personName' in snapshot.defaults).toBe(false)
  })

  it('saves the account hand-off default as handoff.default', async () => {
    const server = await startServer()
    const device = openDevice()
    await pair(server, device)

    expect(await device.settings.update({ handoff: 'auto' })).toEqual({ ok: true })

    const updates = server.requests.filter((request) => request.method === 'settings.update')
    expect(updates.map((request) => request.params)).toEqual([
      { key: expect.any(String), handoff: { default: 'auto' } },
    ])
    expect(device.settings.snapshot()).toMatchObject({
      state: 'ready',
      defaults: { handoff: 'auto' },
    })
  })

  it('saves the account hand-off countdown as handoff.afterSeconds and keeps the default', async () => {
    const server = await startServer()
    const device = openDevice()
    await pair(server, device)

    expect(await device.settings.update({ handoffSeconds: 90 })).toEqual({ ok: true })

    const updates = server.requests.filter((request) => request.method === 'settings.update')
    expect(updates.map((request) => request.params)).toEqual([
      { key: expect.any(String), handoff: { afterSeconds: 90 } },
    ])
    expect(device.settings.snapshot()).toMatchObject({
      state: 'ready',
      defaults: { handoff: 'ask', handoffSeconds: 90 },
    })
  })

  it('sends the Full access confirmation only with full', async () => {
    const server = await startServer()
    const device = openDevice()
    await pair(server, device)

    await device.settings.update({ permission: 'guarded' })
    await device.settings.update({ permission: 'full' })

    const updates = server.requests.filter((request) => request.method === 'settings.update')
    expect(updates.map((request) => request.params)).toEqual([
      { key: expect.any(String), permission: 'guarded' },
      { key: expect.any(String), permission: 'full', confirm: 'full-access' },
    ])
    expect(server.settings().permission).toBe('full')
  })

  it('reports a refused change and keeps the stored defaults', async () => {
    const server = await startServer()
    const device = openDevice()
    await pair(server, device)
    server.failNext = 'settings.update'

    const result = await device.settings.update({ effort: 'max' })

    expect(result).toEqual({ ok: false, error: 'settings.update failed' })
    expect(device.settings.snapshot()).toEqual({
      state: 'ready',
      defaults: {
        permission: 'guarded',
        effort: null,
        device: null,
        resume: true,
        soulApply: 'auto',
        handoff: 'ask',
        handoffSeconds: HANDOFF_SECONDS_DEFAULT,
        replySuggest: true,
        replyStyle: null,
      },
    })
  })

  it('saves a bot name and appearance through bot.update', async () => {
    const server = await startServer()
    server.createBot('helper', 'Helper')
    const device = openDevice()
    await pair(server, device)

    const result = await device.settings.updateBot({
      id: 'helper',
      name: 'Researcher',
      avatarId: 'star',
      colorSlot: 3,
    })

    expect(result).toEqual({ ok: true })
    const update = server.requests.find((request) => request.method === 'bot.update')
    expect(update?.params).toEqual({
      id: 'helper',
      key: expect.any(String),
      name: 'Researcher',
      appearance: { avatar: 'star', color: '#9AF6BE' },
    })
    expect(server.bots()[0]).toMatchObject({
      name: 'Researcher',
      appearance: { emoji: '🤖', role: 'Helper', avatar: 'star', color: '#9AF6BE' },
    })
    await vi.waitFor(() =>
      expect(device.connection.roster().bots[0]?.appearance.avatar).toBe('star'),
    )
  })

  it('reports a missing bot', async () => {
    const server = await startServer()
    const device = openDevice()
    await pair(server, device)

    expect(
      await device.settings.updateBot({ id: 'gone', name: 'Gone', avatarId: 'ball', colorSlot: 1 }),
    ).toEqual({ ok: false, error: 'no such bot' })
  })

  it('reads and writes the shared profile', async () => {
    const server = await startServer()
    const device = openDevice()
    await pair(server, device)

    expect(await device.settings.readProfile()).toEqual({
      ok: true,
      profile: { text: '', modifiedAt: null },
    })
    const written = await device.settings.writeProfile({
      text: 'Test Person likes short answers.',
      baseModifiedAt: null,
    })
    expect(written).toMatchObject({
      ok: true,
      profile: { text: 'Test Person likes short answers.' },
    })
    expect(server.profile().text).toBe('Test Person likes short answers.')

    const stale = await device.settings.writeProfile({
      text: 'Other text',
      baseModifiedAt: '2020-01-01T00:00:00.000Z',
    })
    expect(stale).toEqual({ ok: false, error: 'the file changed' })
  })

  it('refuses changes while the server is not connected', async () => {
    const server = await startServer()
    const device = openDevice()
    await pair(server, device)
    await server.close()

    await vi.waitFor(() => expect(device.settings.snapshot().state).toBe('offline'))
    expect(device.settings.snapshot()).toEqual({
      state: 'offline',
      defaults: {
        permission: 'guarded',
        effort: null,
        device: null,
        resume: true,
        soulApply: 'auto',
        handoff: 'ask',
        handoffSeconds: HANDOFF_SECONDS_DEFAULT,
        replySuggest: true,
        replyStyle: null,
      },
    })
    expect(await device.settings.update({ effort: 'low' })).toEqual({
      ok: false,
      error: 'Classify Server is not connected.',
    })
  })
})

describe('overlayBotAppearance', () => {
  it('lays the bot row appearance over the client prefs override', () => {
    const helper = testBot('helper').bot
    const map = overlayBotAppearance({ helper: { displayName: 'Help', colorSlot: 1 } }, [
      { ...helper, appearance: { avatar: 'gem', color: '#8b5cf6' } },
      testBot('plain').bot,
    ])
    expect(map).toEqual({ helper: { displayName: 'Help', avatarId: 'gem', colorSlot: 2 } })
  })
})
