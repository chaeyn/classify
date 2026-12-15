import type { BrowserWindow, IpcMain } from 'electron'
import {
  parseBotEdit,
  parseDefaultsPatch,
  parseProfileWrite,
  SERVER_SETTINGS_CHANNELS,
  type ServerProfileResult,
  type ServerSettingsResult,
  type ServerSettingsSnapshot,
} from '../../shared/server-settings'
import { broadcastToWindows } from '../broadcast'
import type { ServerSettingsService } from './settings'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

type ServerSettingsIpcDeps = {
  ipc: IpcMainLike
  service: ServerSettingsService
  getWindow: () => BrowserWindow | null
}

const UNKNOWN_SENDER = { ok: false, error: 'Unknown sender.' } as const

export function registerServerSettingsIpc({
  ipc,
  service,
  getWindow,
}: ServerSettingsIpcDeps): () => void {
  const fromWindow = (sender: unknown) => {
    const window = getWindow()
    if (window !== null && !window.isDestroyed() && sender === window.webContents) return true
    const contents = sender as { getType?: () => string }
    try {
      return contents.getType?.() === 'window'
    } catch {
      return false
    }
  }

  const offChange = service.onChange((snapshot) => {
    const main = getWindow()
    broadcastToWindows(
      SERVER_SETTINGS_CHANNELS.changed,
      [snapshot],
      main && !main.isDestroyed() ? main.webContents : null,
    )
  })

  ipc.handle(SERVER_SETTINGS_CHANNELS.snapshot, (): ServerSettingsSnapshot => service.snapshot())
  ipc.handle(
    SERVER_SETTINGS_CHANNELS.update,
    async (event, raw: unknown): Promise<ServerSettingsResult> => {
      if (!fromWindow(event.sender)) return UNKNOWN_SENDER
      const patch = parseDefaultsPatch(raw)
      return patch ? service.update(patch) : { ok: false, error: 'Invalid settings change.' }
    },
  )
  ipc.handle(
    SERVER_SETTINGS_CHANNELS.updateBot,
    async (event, raw: unknown): Promise<ServerSettingsResult> => {
      if (!fromWindow(event.sender)) return UNKNOWN_SENDER
      const edit = parseBotEdit(raw)
      return edit ? service.updateBot(edit) : { ok: false, error: 'Invalid agent change.' }
    },
  )
  ipc.handle(SERVER_SETTINGS_CHANNELS.readProfile, async (event): Promise<ServerProfileResult> => {
    if (!fromWindow(event.sender)) return UNKNOWN_SENDER
    return service.readProfile()
  })
  ipc.handle(
    SERVER_SETTINGS_CHANNELS.resetReplyStyle,
    async (event): Promise<ServerSettingsResult> => {
      if (!fromWindow(event.sender)) return UNKNOWN_SENDER
      return service.resetReplyStyle()
    },
  )
  ipc.handle(
    SERVER_SETTINGS_CHANNELS.writeProfile,
    async (event, raw: unknown): Promise<ServerProfileResult> => {
      if (!fromWindow(event.sender)) return UNKNOWN_SENDER
      const input = parseProfileWrite(raw)
      return input ? service.writeProfile(input) : { ok: false, error: 'Invalid profile.' }
    },
  )

  return () => {
    offChange()
    for (const channel of [
      SERVER_SETTINGS_CHANNELS.snapshot,
      SERVER_SETTINGS_CHANNELS.update,
      SERVER_SETTINGS_CHANNELS.updateBot,
      SERVER_SETTINGS_CHANNELS.readProfile,
      SERVER_SETTINGS_CHANNELS.writeProfile,
      SERVER_SETTINGS_CHANNELS.resetReplyStyle,
    ]) {
      ipc.removeHandler(channel)
    }
  }
}
