import type { BrowserWindow, IpcMain } from 'electron'
import {
  parseCheckInput,
  parseDeviceAdd,
  parseDeviceId,
  parseDeviceRename,
  parseMoveInput,
  parseOldMainAction,
  parsePairingInput,
  parseReconnect,
  SERVER_DEVICES_CHANNELS,
  type ServerDevicePairingResult,
  type ServerDeviceResult,
  type ServerDevicesSnapshot,
} from '../../shared/server-devices'
import { broadcastToWindows } from '../broadcast'
import type { ServerDevicesService } from './devices'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

type ServerDevicesIpcDeps = {
  ipc: IpcMainLike
  service: ServerDevicesService
  getWindow: () => BrowserWindow | null
}

function refused(error: string): ServerDeviceResult {
  return { ok: false, error, problem: null }
}

export function registerServerDevicesIpc({
  ipc,
  service,
  getWindow,
}: ServerDevicesIpcDeps): () => void {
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
      SERVER_DEVICES_CHANNELS.changed,
      [snapshot],
      main && !main.isDestroyed() ? main.webContents : null,
    )
  })

  ipc.handle(SERVER_DEVICES_CHANNELS.snapshot, (): ServerDevicesSnapshot => service.snapshot())
  ipc.handle(
    SERVER_DEVICES_CHANNELS.add,
    async (event, raw: unknown): Promise<ServerDeviceResult> => {
      if (!fromWindow(event.sender)) return refused('Unknown sender.')
      const input = parseDeviceAdd(raw)
      return input ? service.add(input) : refused('Enter an ssh host or a Host alias.')
    },
  )
  ipc.handle(
    SERVER_DEVICES_CHANNELS.rename,
    async (event, raw: unknown): Promise<ServerDeviceResult> => {
      if (!fromWindow(event.sender)) return refused('Unknown sender.')
      const input = parseDeviceRename(raw)
      return input ? service.rename(input) : refused('Enter a name.')
    },
  )
  ipc.handle(
    SERVER_DEVICES_CHANNELS.createPairing,
    async (event, raw: unknown): Promise<ServerDevicePairingResult> => {
      if (!fromWindow(event.sender)) {
        return { ok: false, reason: 'failed', error: 'Unknown sender.' }
      }
      const parsed = parsePairingInput(raw)
      return parsed.ok ? service.createPairing(parsed.input) : parsed
    },
  )
  ipc.handle(
    SERVER_DEVICES_CHANNELS.revoke,
    async (event, raw: unknown): Promise<ServerDeviceResult> => {
      if (!fromWindow(event.sender)) return refused('Unknown sender.')
      const id = parseDeviceId(raw)
      return id ? service.revoke(id) : refused('Unknown device.')
    },
  )
  ipc.handle(
    SERVER_DEVICES_CHANNELS.revokeMachine,
    async (event, raw: unknown): Promise<ServerDeviceResult> => {
      if (!fromWindow(event.sender)) return refused('Unknown sender.')
      const id = parseDeviceId(raw)
      return id ? service.revokeMachine(id) : refused('Unknown device.')
    },
  )
  ipc.handle(
    SERVER_DEVICES_CHANNELS.stopDaemon,
    async (event, raw: unknown): Promise<ServerDeviceResult> => {
      if (!fromWindow(event.sender)) return refused('Unknown sender.')
      const id = parseDeviceId(raw)
      return id ? service.stopDaemon(id) : refused('Unknown device.')
    },
  )

  const unknown = { ok: false as const, error: 'Unknown sender.' }
  const invalid = { ok: false as const, error: 'The request is not valid.' }
  ipc.handle(SERVER_DEVICES_CHANNELS.check, async (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return unknown
    const input = parseCheckInput(raw)
    return input ? service.check(input) : invalid
  })
  ipc.handle(SERVER_DEVICES_CHANNELS.move, async (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return unknown
    const input = parseMoveInput(raw)
    return input ? service.move(input) : invalid
  })
  ipc.handle(SERVER_DEVICES_CHANNELS.reconnect, async (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return unknown
    const input = parseReconnect(raw)
    return input ? service.reconnect(input) : invalid
  })
  ipc.handle(SERVER_DEVICES_CHANNELS.tally, async (event) =>
    fromWindow(event.sender) ? service.tally() : unknown,
  )
  ipc.handle(SERVER_DEVICES_CHANNELS.refresh, async (event) =>
    fromWindow(event.sender) ? service.refresh() : unknown,
  )
  ipc.handle(SERVER_DEVICES_CHANNELS.test, async (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return unknown
    const bot = parseDeviceId(raw)
    return bot ? service.test(bot) : invalid
  })
  ipc.handle(SERVER_DEVICES_CHANNELS.computer, async (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return { ...unknown, missing: false }
    const id = parseDeviceId(raw)
    return id ? service.computer(id) : { ...invalid, missing: false }
  })
  ipc.handle(SERVER_DEVICES_CHANNELS.grant, async (event, raw: unknown) => {
    if (!fromWindow(event.sender)) return { ok: false, text: unknown.error }
    const id = parseDeviceId(raw)
    return id ? service.grant(id) : { ok: false, text: invalid.error }
  })
  ipc.handle(SERVER_DEVICES_CHANNELS.oldMain, async (event, raw: unknown) => {
    const action = parseOldMainAction(raw)
    if (!fromWindow(event.sender) || !action) {
      return { state: 'failed', error: 'The request is not valid.', command: null }
    }
    return service.oldMain(action)
  })

  return () => {
    offChange()
    for (const channel of [
      SERVER_DEVICES_CHANNELS.snapshot,
      SERVER_DEVICES_CHANNELS.add,
      SERVER_DEVICES_CHANNELS.rename,
      SERVER_DEVICES_CHANNELS.createPairing,
      SERVER_DEVICES_CHANNELS.revoke,
      SERVER_DEVICES_CHANNELS.revokeMachine,
      SERVER_DEVICES_CHANNELS.stopDaemon,
      SERVER_DEVICES_CHANNELS.check,
      SERVER_DEVICES_CHANNELS.move,
      SERVER_DEVICES_CHANNELS.reconnect,
      SERVER_DEVICES_CHANNELS.tally,
      SERVER_DEVICES_CHANNELS.refresh,
      SERVER_DEVICES_CHANNELS.test,
      SERVER_DEVICES_CHANNELS.oldMain,
      SERVER_DEVICES_CHANNELS.computer,
      SERVER_DEVICES_CHANNELS.grant,
    ]) {
      ipc.removeHandler(channel)
    }
  }
}
