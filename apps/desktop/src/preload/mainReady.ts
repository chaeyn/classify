import type { IpcRenderer } from 'electron'
import { MAIN_READY_CHANNEL } from '../shared/main-ready'

type GatedIpcRenderer = Pick<IpcRenderer, 'invoke' | 'send' | 'on' | 'removeListener'>

export function gateIpcRenderer(ipc: IpcRenderer): GatedIpcRenderer {
  let ready: Promise<unknown> | null = null
  const wait = () => (ready ??= ipc.invoke(MAIN_READY_CHANNEL))
  return {
    invoke: ((channel: string, ...args: unknown[]) =>
      wait().then(() => ipc.invoke(channel, ...args))) as IpcRenderer['invoke'],
    send: ((channel: string, ...args: unknown[]) => {
      void wait().then(
        () => ipc.send(channel, ...args),
        () => undefined,
      )
    }) as IpcRenderer['send'],
    on: ((channel: string, listener: (event: never, ...args: unknown[]) => void) =>
      ipc.on(channel, listener as never)) as IpcRenderer['on'],
    removeListener: ((channel: string, listener: (event: never, ...args: unknown[]) => void) =>
      ipc.removeListener(channel, listener as never)) as IpcRenderer['removeListener'],
  }
}
