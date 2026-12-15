import type { IpcMain } from 'electron'
import { MAIN_READY_CHANNEL } from '../shared/main-ready'

type MainReady = {
  readonly ready: () => void
  readonly promise: Promise<void>
}

export function createMainReady(ipc: Pick<IpcMain, 'handle'>): MainReady {
  let markReady: () => void = () => undefined
  const promise = new Promise<void>((resolve) => {
    markReady = resolve
  })
  ipc.handle(MAIN_READY_CHANNEL, () => promise)
  return { ready: markReady, promise }
}
