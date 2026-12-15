import type { BrowserWindow, IpcMain } from 'electron'
import { broadcastToWindows } from '../broadcast'
import {
  MARU_SERVER_CHANNELS,
  parseMaruServerReach,
  type MaruServerPairResult,
} from '../../shared/connection'
import type { MaruServerService } from '../server/service'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

type ConnectionIpcDeps = {
  ipc: IpcMainLike
  maruServer: MaruServerService
  getWindow: () => BrowserWindow | null
}

export function registerConnectionIpc({
  ipc,
  maruServer,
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
  const offMaruServer = maruServer.onView((view) => {
    broadcastToWindows(MARU_SERVER_CHANNELS.changed, [view], sender())
  })
  const offRtt = maruServer.onRtt((rtt) => {
    broadcastToWindows(MARU_SERVER_CHANNELS.rtt, [rtt], sender())
  })
  ipc.handle(MARU_SERVER_CHANNELS.get, () => maruServer.view())
  ipc.handle(
    MARU_SERVER_CHANNELS.pair,
    async (event, raw: unknown): Promise<MaruServerPairResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      const { url, code } = (typeof raw === 'object' && raw !== null ? raw : {}) as {
        url?: unknown
        code?: unknown
      }
      if (typeof url !== 'string' || typeof code !== 'string') {
        return { ok: false, error: 'Enter the server address and the pairing code.' }
      }
      return maruServer.pair({ url, code })
    },
  )
  ipc.handle(
    MARU_SERVER_CHANNELS.pairLink,
    async (event, raw: unknown): Promise<MaruServerPairResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      if (typeof raw !== 'string') return { ok: false, error: 'Paste a pairing link.' }
      return maruServer.pairLink(raw)
    },
  )
  ipc.handle(
    MARU_SERVER_CHANNELS.move,
    async (event, raw: unknown): Promise<MaruServerPairResult> => {
      if (!fromWindow(event.sender)) return { ok: false, error: 'Unknown sender.' }
      const reach = parseMaruServerReach(raw)
      if (!reach) return { ok: false, error: 'Enter a valid address or ssh host.' }
      return maruServer.move(reach)
    },
  )
  ipc.handle(MARU_SERVER_CHANNELS.remove, (event) =>
    fromWindow(event.sender) ? maruServer.remove() : maruServer.view(),
  )

  return () => {
    offMaruServer()
    offRtt()
    for (const channel of [
      MARU_SERVER_CHANNELS.get,
      MARU_SERVER_CHANNELS.pair,
      MARU_SERVER_CHANNELS.pairLink,
      MARU_SERVER_CHANNELS.remove,
      MARU_SERVER_CHANNELS.move,
    ]) {
      ipc.removeHandler(channel)
    }
  }
}
