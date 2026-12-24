import type { BrowserWindow, IpcMain } from 'electron'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NOTIFICATION_DEFAULTS, NOTIFICATIONS_CHANNELS } from '../../shared/notifications'
import { registerNotificationsIpc } from './ipc'
import { createNotificationSettingsStore } from './settings'

type Handler = (event: { sender: unknown }, ...args: unknown[]) => unknown

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'classify-notifications-ipc-'))
  dirs.push(dir)
  const handlers = new Map<string, Handler>()
  const ipc = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  } as unknown as Pick<IpcMain, 'handle' | 'removeHandler'>
  const webContents = { isDestroyed: () => false, send: vi.fn() }
  const window = { isDestroyed: () => false, webContents } as unknown as BrowserWindow
  const store = createNotificationSettingsStore(join(dir, 'notifications.json'), () => undefined)
  const stop = registerNotificationsIpc({ ipc, store, getWindow: () => window })
  const call = (channel: string, sender: unknown, ...args: unknown[]) =>
    Promise.resolve(handlers.get(channel)?.({ sender }, ...args))
  return { call, webContents, stop, handlers }
}

describe('notifications IPC', () => {
  it('saves settings from the app window and tells every window', async () => {
    const { call, webContents } = await setup()
    const next = { ...NOTIFICATION_DEFAULTS, preview: false, mutedBots: ['chief'] }

    await expect(call(NOTIFICATIONS_CHANNELS.save, webContents, next)).resolves.toEqual(next)

    expect(webContents.send).toHaveBeenCalledWith(NOTIFICATIONS_CHANNELS.changed, next)
    await expect(call(NOTIFICATIONS_CHANNELS.get, webContents)).resolves.toEqual(next)
  })

  it('refuses malformed settings and senders that are not app windows', async () => {
    const { call, webContents } = await setup()
    const guest = { getType: () => 'webview' }

    await expect(call(NOTIFICATIONS_CHANNELS.save, webContents, { enabled: 1 })).rejects.toThrow()
    await expect(
      call(NOTIFICATIONS_CHANNELS.save, guest, { ...NOTIFICATION_DEFAULTS, enabled: false }),
    ).rejects.toThrow()
    expect(webContents.send).not.toHaveBeenCalled()
    await expect(call(NOTIFICATIONS_CHANNELS.get, webContents)).resolves.toEqual(
      NOTIFICATION_DEFAULTS,
    )
  })

  it('removes its handlers when stopped', async () => {
    const { stop, handlers } = await setup()
    stop()
    expect(handlers.size).toBe(0)
  })
})
