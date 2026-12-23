import type { BrowserWindow, IpcMain } from 'electron'
import { broadcastToWindows } from '../broadcast'
import {
  CLASSIFY_SERVER_CHANNELS,
  parseClassifyServerReach,
  type ClassifyServerPairResult,
} from '../../shared/connection'
import type { ClassifyServerService } from '../server/service'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

type ConnectionIpcDeps = {
  ipc: IpcMainLike
  classifyServer: ClassifyServerService
  getWindow: () => BrowserWindow | null
}

export function registerConnectionIpc({
  ipc,
  classifyServer,
  getWindow,
}: ConnectionIpcDeps): () => void {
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

  const sender = () => {
    const main = getWindow()
    return main && !main.isDestroyed() ? main.webContents : null
  }
  const offClassifyServer = classifyServer.onView((view) => {
    broadcastToWindows(CLASSIFY_SERVER_CHANNELS.changed, [view], sender())
  })
  const offRtt = classifyServer.onRtt((rtt) => {
    broadcastToWindows(CLASSIFY_SERVER_CHANNELS.rtt, [rtt], sender())
  })
  ipc.handle(CLASSIFY_SERVER_CHANNELS.get, () => classifyServer.view())
  ipc.handle(
    CLASSIFY_SERVER_CHANNELS.pair,
    async (event, raw: unknown): Promise<ClassifyServerPairResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      const { url, code } = (typeof raw === 'object' && raw !== null ? raw : {}) as {
        url?: unknown
        code?: unknown
      }
      if (typeof url !== 'string' || typeof code !== 'string') {
        return { ok: false, error: 'Enter the server address and the pairing code.' }
      }
      return classifyServer.pair({ url, code })
    },
  )
  ipc.handle(
    CLASSIFY_SERVER_CHANNELS.pairLink,
    async (event, raw: unknown): Promise<ClassifyServerPairResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      if (typeof raw !== 'string') return { ok: false, error: 'Paste a pairing link.' }
      return classifyServer.pairLink(raw)
    },
  )
  ipc.handle(
    CLASSIFY_SERVER_CHANNELS.move,
    async (event, raw: unknown): Promise<ClassifyServerPairResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      const reach = parseClassifyServerReach(raw)
      if (!reach) return { ok: false, error: 'Enter a valid address or ssh host.' }
      return classifyServer.move(reach)
    },
  )
  ipc.handle(CLASSIFY_SERVER_CHANNELS.remove, (event) =>
    fromWindow(event.sender) ? classifyServer.remove() : classifyServer.view(),
  )

  return () => {
    offClassifyServer()
    offRtt()
    for (const channel of [
      CLASSIFY_SERVER_CHANNELS.get,
      CLASSIFY_SERVER_CHANNELS.pair,
      CLASSIFY_SERVER_CHANNELS.pairLink,
      CLASSIFY_SERVER_CHANNELS.remove,
      CLASSIFY_SERVER_CHANNELS.move,
    ]) {
      ipc.removeHandler(channel)
    }
  }
}
