import type { BrowserWindow, IpcMain } from 'electron'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DISCORD_PRESENCE_CHANNELS } from '../../shared/discord-presence'
import { registerDiscordPresenceIpc } from './ipc'
import { createDiscordPresenceSettingsStore } from './settings'

type Handler = (event: { sender: unknown }, ...args: unknown[]) => unknown

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function setup(available: boolean) {
  const dir = await mkdtemp(join(tmpdir(), 'classify-discord-ipc-'))
  dirs.push(dir)
  const handlers = new Map<string, Handler>()
  const ipc = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  } as unknown as Pick<IpcMain, 'handle' | 'removeHandler'>
  const webContents = { isDestroyed: () => false, send: vi.fn() }
  const window = { isDestroyed: () => false, webContents } as unknown as BrowserWindow
  const store = createDiscordPresenceSettingsStore(join(dir, 'discord-presence.json'))
  const setEnabled = vi.fn()
  const stop = registerDiscordPresenceIpc({
    ipc,
    store,
    getWindow: () => window,
    available,
    setEnabled,
  })
  const call = (channel: string, sender: unknown, ...args: unknown[]) =>
    Promise.resolve(handlers.get(channel)?.({ sender }, ...args))
  return { call, webContents, stop, handlers, setEnabled }
}

describe('discord presence IPC', () => {
  it('is on by default and clears the activity when the switch is turned off', async () => {
    const { call, webContents, setEnabled } = await setup(true)
    await expect(call(DISCORD_PRESENCE_CHANNELS.get, webContents)).resolves.toEqual({
      available: true,
      enabled: true,
    })

    await expect(
      call(DISCORD_PRESENCE_CHANNELS.save, webContents, { enabled: false }),
    ).resolves.toEqual({
      available: true,
      enabled: false,
    })
    expect(setEnabled).toHaveBeenCalledWith(false)
    expect(webContents.send).toHaveBeenCalledWith(DISCORD_PRESENCE_CHANNELS.changed, {
      available: true,
      enabled: false,
    })
  })

  it('hides the switch and does not connect when the application id is empty', async () => {
    const { call, webContents, setEnabled } = await setup(false)
    await expect(call(DISCORD_PRESENCE_CHANNELS.get, webContents)).resolves.toEqual({
      available: false,
      enabled: true,
    })
    await expect(
      call(DISCORD_PRESENCE_CHANNELS.save, webContents, { enabled: false }),
    ).resolves.toEqual({
      available: false,
      enabled: false,
    })
    expect(setEnabled).not.toHaveBeenCalled()
  })

  it('refuses a bad value or a sender that is not a window', async () => {
    const { call, webContents, setEnabled } = await setup(true)
    const guest = { getType: () => 'webview' }
    await expect(
      call(DISCORD_PRESENCE_CHANNELS.save, webContents, { enabled: 1 }),
    ).rejects.toThrow()
    await expect(call(DISCORD_PRESENCE_CHANNELS.save, guest, { enabled: true })).rejects.toThrow(
      'Unknown sender',
    )
    expect(setEnabled).not.toHaveBeenCalled()
    await expect(call(DISCORD_PRESENCE_CHANNELS.get, webContents)).resolves.toEqual({
      available: true,
      enabled: true,
    })
  })
})
