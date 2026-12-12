import type { BrowserWindow, IpcMain } from 'electron'
import { MAC_SERVER_CHANNELS, type MacServerResult } from '../../shared/mac-server'
import { broadcastToWindows } from '../broadcast'
import type { MacServerManager } from './service'

type MacServerIpcDeps = {
  ipc: Pick<IpcMain, 'handle' | 'removeHandler'>
  manager: MacServerManager
  getWindow: () => BrowserWindow | null
}

const UNKNOWN: MacServerResult = { ok: false, error: 'Unknown sender.' }

export function registerMacServerIpc({ ipc, manager, getWindow }: MacServerIpcDeps): () => void {
  const fromWindow = (sender: unknown) => {
    const window = getWindow()
    return window !== null && !window.isDestroyed() && sender === window.webContents
  }

  const stopPush = manager.onChange((view) => {
    const main = getWindow()
    broadcastToWindows(
      MAC_SERVER_CHANNELS.changed,
      [view],
      main && !main.isDestroyed() ? main.webContents : null,
    )
  })

  ipc.handle(MAC_SERVER_CHANNELS.view, () => manager.view())
  ipc.handle(MAC_SERVER_CHANNELS.retry, (event) => {
    if (fromWindow(event.sender)) void manager.run()
  })
  ipc.handle(MAC_SERVER_CHANNELS.rejoin, (event) =>
    fromWindow(event.sender) ? manager.rejoin() : UNKNOWN,
  )
  ipc.handle(MAC_SERVER_CHANNELS.setRun, (event, run: unknown) =>
    fromWindow(event.sender) && typeof run === 'boolean' ? manager.setRun(run) : UNKNOWN,
  )
  ipc.handle(MAC_SERVER_CHANNELS.linkCli, (event) =>
    fromWindow(event.sender) ? manager.linkCli() : UNKNOWN,
  )
  ipc.handle(MAC_SERVER_CHANNELS.addToPath, (event) =>
    fromWindow(event.sender) ? manager.addToPath() : UNKNOWN,
  )

  return () => {
    stopPush()
    for (const channel of Object.values(MAC_SERVER_CHANNELS)) {
      if (channel !== MAC_SERVER_CHANNELS.changed) ipc.removeHandler(channel)
    }
  }
}
