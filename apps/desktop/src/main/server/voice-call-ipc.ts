import type { IpcMain } from 'electron'
import {
  VOICE_CALL_CHANNELS,
  parseVoiceCallAudio,
  parseVoiceCallControl,
  parseVoiceCallOpenInput,
  parseVoiceCallSession,
  parseVoiceCallTurn,
  type VoiceCallOpenResult,
} from '../../shared/voice'
import type { VoiceCallService } from './voice-call'

type IpcMainLike = Pick<IpcMain, 'handle' | 'on' | 'removeHandler' | 'removeListener'>

type SenderLike = {
  getType?: () => string
  on?(event: string, listener: (...args: unknown[]) => void): void
  removeListener?(event: string, listener: (...args: unknown[]) => void): void
}

type IpcEventLike = { sender: unknown }

const HANDLE_CHANNELS = [
  VOICE_CALL_CHANNELS.open,
  VOICE_CALL_CHANNELS.close,
  VOICE_CALL_CHANNELS.interrupt,
] as const

function invalid(what: string): VoiceCallOpenResult {
  return { ok: false, code: 'failed', error: `Invalid ${what}.` }
}

function fromWindow(sender: unknown): boolean {
  try {
    return (sender as { getType?: () => string }).getType?.() === 'window'
  } catch {
    return false
  }
}

export function registerVoiceCallIpc({
  ipc,
  service,
}: {
  ipc: IpcMainLike
  service: VoiceCallService
}): () => void {
  const owned = new WeakMap<object, Set<string>>()
  const tracked = new WeakSet<object>()
  const cleanups: (() => void)[] = []

  const ownedSet = (sender: unknown): Set<string> | undefined =>
    typeof sender === 'object' && sender !== null ? owned.get(sender) : undefined

  const owns = (sender: unknown, session: string): boolean =>
    ownedSet(sender)?.has(session) === true

  const attach = (sender: object) => {
    if (tracked.has(sender)) return
    tracked.add(sender)
    const target = sender as SenderLike
    const closeOwn = () => {
      const sessions = owned.get(sender)
      if (!sessions) return
      for (const session of [...sessions]) void service.close(session)
      sessions.clear()
    }
    const navigation = (
      _event: unknown,
      _url: unknown,
      isInPlace: unknown,
      isMainFrame: unknown,
    ) => {
      if (isMainFrame === true && isInPlace !== true) closeOwn()
    }
    target.on?.('destroyed', closeOwn)
    target.on?.('render-process-gone', closeOwn)
    target.on?.('did-start-navigation', navigation)
    cleanups.push(() => {
      target.removeListener?.('destroyed', closeOwn)
      target.removeListener?.('render-process-gone', closeOwn)
      target.removeListener?.('did-start-navigation', navigation)
    })
  }

  const handlers: Record<string, (event: IpcEventLike, ...args: unknown[]) => unknown> = {
    [VOICE_CALL_CHANNELS.open]: (event: IpcEventLike, raw: unknown) => {
      if (!fromWindow(event.sender)) return invalid('sender')
      if (typeof event.sender !== 'object' || event.sender === null) return invalid('sender')
      const input = parseVoiceCallOpenInput(raw)
      if (!input) return invalid('voice call')
      attach(event.sender)
      let sessions = owned.get(event.sender)
      if (!sessions) {
        sessions = new Set()
        owned.set(event.sender, sessions)
      }
      if (sessions.has(input.session)) return invalid('voice call')
      sessions.add(input.session)
      return service.open(input).then((result) => {
        if (!result.ok) {
          ownedSet(event.sender)?.delete(input.session)
          return result
        }
        return result
      })
    },
    [VOICE_CALL_CHANNELS.close]: async (event: IpcEventLike, raw: unknown) => {
      if (!fromWindow(event.sender)) return
      const session = parseVoiceCallSession(raw)
      if (!session || !owns(event.sender, session)) return
      ownedSet(event.sender)?.delete(session)
      await service.close(session)
    },
    [VOICE_CALL_CHANNELS.interrupt]: (
      event: IpcEventLike,
      rawSession: unknown,
      rawTurn: unknown,
    ) => {
      if (!fromWindow(event.sender)) return
      const session = parseVoiceCallSession(rawSession)
      const turn = parseVoiceCallTurn(rawTurn)
      if (!session || turn === null || !owns(event.sender, session)) return
      return service.interrupt(session, turn)
    },
  }

  for (const channel of HANDLE_CHANNELS) {
    ipc.handle(channel, handlers[channel] as never)
  }

  const controlListener = (event: IpcEventLike, rawSession: unknown, rawFrame: unknown) => {
    if (!fromWindow(event.sender)) return
    const session = parseVoiceCallSession(rawSession)
    const frame = parseVoiceCallControl(rawFrame)
    if (!session || !frame || !owns(event.sender, session)) return
    service.control(session, frame)
  }

  const audioListener = (
    event: IpcEventLike,
    rawSession: unknown,
    rawTurn: unknown,
    rawAudio: unknown,
  ) => {
    if (!fromWindow(event.sender)) return
    const session = parseVoiceCallSession(rawSession)
    const turn = parseVoiceCallTurn(rawTurn)
    const audio = parseVoiceCallAudio(rawAudio)
    if (!session || turn === null || !audio || !owns(event.sender, session)) return
    service.audio(session, turn, audio)
  }

  ipc.on(VOICE_CALL_CHANNELS.control, controlListener as never)
  ipc.on(VOICE_CALL_CHANNELS.audio, audioListener as never)
  cleanups.push(() => {
    ipc.removeListener?.(VOICE_CALL_CHANNELS.control, controlListener as never)
    ipc.removeListener?.(VOICE_CALL_CHANNELS.audio, audioListener as never)
  })

  return () => {
    for (const cleanup of cleanups.splice(0)) cleanup()
    for (const channel of HANDLE_CHANNELS) ipc.removeHandler(channel)
  }
}
