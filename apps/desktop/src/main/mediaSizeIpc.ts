import type { IpcMain } from 'electron'
import type { Result } from '@chaeyn/classify-protocol'
import { MEDIA_SIZE_CHANNEL, type MediaSizeResult } from '../shared/media-size'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

type MediaSizeIpcDeps = {
  ipc: IpcMainLike
  getWindow: () => { isDestroyed(): boolean; webContents: unknown } | null
  call: () => Promise<Result<'media.size'>>
}

function fromAppWindow(getWindow: MediaSizeIpcDeps['getWindow'], sender: unknown): boolean {
  const window = getWindow()
  return window !== null && !window.isDestroyed() && sender === window.webContents
}

export function registerMediaSizeIpc(deps: MediaSizeIpcDeps): () => void {
  deps.ipc.handle(MEDIA_SIZE_CHANNEL, async (event): Promise<MediaSizeResult> => {
    if (!fromAppWindow(deps.getWindow, event.sender)) return { ok: false }
    try {
      return { ok: true, size: await deps.call() }
    } catch {
      return { ok: false }
    }
  })
  return () => deps.ipc.removeHandler(MEDIA_SIZE_CHANNEL)
}
