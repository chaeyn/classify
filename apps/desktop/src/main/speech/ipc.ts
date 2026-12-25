import type { IpcMain } from 'electron'
import {
  parseVoiceAudio,
  parseVoiceSession,
  SPEECH_CHANNELS,
  type VoiceDeviceApi,
  type VoiceDeviceResult,
} from '../../shared/voice'

type IpcMainLike = Pick<IpcMain, 'handle' | 'removeHandler'>

type WindowLike = {
  isDestroyed(): boolean
  webContents: { send?(channel: string, ...args: unknown[]): void }
}

const HANDLE_CHANNELS = [
  SPEECH_CHANNELS.available,
  SPEECH_CHANNELS.locales,
  SPEECH_CHANNELS.open,
  SPEECH_CHANNELS.push,
  SPEECH_CHANNELS.close,
  SPEECH_CHANNELS.cancel,
] as const

function invalid(what: string): VoiceDeviceResult<never> {
  return { ok: false, code: 'failed', error: `Invalid ${what}.` }
}

function fromWindow(sender: unknown): boolean {
  try {
    return (sender as { getType?: () => string }).getType?.() === 'window'
  } catch {
    return false
  }
}

export function registerSpeechIpc({
  ipc,
  device,
  getWindow,
}: {
  ipc: IpcMainLike
  device: VoiceDeviceApi
  getWindow?: () => WindowLike | null
}): () => void {
  const withSession =
    (call: (session: string) => Promise<VoiceDeviceResult<unknown>>) =>
    (event: { sender: unknown }, raw: unknown) => {
      if (!fromWindow(event.sender)) return invalid('sender')
      const session = parseVoiceSession(raw)
      return session ? call(session) : invalid('voice session')
    }
  ipc.handle(SPEECH_CHANNELS.available, (event) =>
    fromWindow(event.sender) ? device.available() : false,
  )
  ipc.handle(SPEECH_CHANNELS.locales, (event) => (fromWindow(event.sender) ? device.locales() : []))
  ipc.handle(SPEECH_CHANNELS.open, (event) =>
    fromWindow(event.sender) ? device.open() : invalid('sender'),
  )
  ipc.handle(SPEECH_CHANNELS.push, (event, rawSession: unknown, rawAudio: unknown) => {
    if (!fromWindow(event.sender)) return invalid('sender')
    const session = parseVoiceSession(rawSession)
    const audio = parseVoiceAudio(rawAudio)
    if (!session) return invalid('voice session')
    return audio ? device.push(session, audio) : invalid('audio')
  })
  ipc.handle(
    SPEECH_CHANNELS.close,
    withSession((session) => device.close(session)),
  )
  ipc.handle(
    SPEECH_CHANNELS.cancel,
    withSession((session) => device.cancel(session)),
  )
  const stopPartial = device.onPartial?.((partial) => {
    const window = getWindow?.()
    if (window && !window.isDestroyed()) window.webContents.send?.(SPEECH_CHANNELS.partial, partial)
  })
  return () => {
    stopPartial?.()
    for (const channel of HANDLE_CHANNELS) ipc.removeHandler(channel)
  }
}
