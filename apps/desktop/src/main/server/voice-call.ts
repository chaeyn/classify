import {
  decodeVoiceCallAudioFrame,
  encodeVoiceCallAudioFrame,
  FeatureMissingError,
  parseJson,
  parseVoiceCallServerFrame,
  VOICE_CALL_AUDIO_KIND_MICROPHONE,
  VOICE_CALL_AUDIO_KIND_SPEECH,
  VOICE_CALL_CONTROL_MAX_BYTES,
  VOICE_CALL_FEATURE,
  VOICE_CALL_SEND_HIGH_WATER_BYTES,
  type MethodName,
  type Params,
  type Result,
  type VoiceCallClientFrame,
  type VoiceCallServerFrame,
} from '@chaeyn/classify-protocol'
import { WebSocket, type RawData } from 'ws'
import type {
  VoiceCallEvent,
  VoiceCallEventBody,
  VoiceCallOpenErrorCode,
  VoiceCallOpenInput,
  VoiceCallOpenResult,
} from '../../shared/voice'
import { VOICE_CALL_TEAM_FEATURE } from '../../shared/voice'
import { parseTeamSessionKey } from '../../shared/teamModel'
import { ClassifyServerCallError } from './client'

export type VoiceCallServiceDeps = {
  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>>
  readonly hasFeature?: (feature: string) => boolean
  readonly isConnected: () => boolean
  readonly serverUrl: () => string | null
  readonly headers?: (url: string) => Record<string, string> | undefined
  readonly conversationOf: (sessionKey: string) => string | null
  readonly language?: () => string | null
  readonly emit: (event: VoiceCallEvent) => void
  readonly onConnectionChange?: (listener: () => void) => () => void
  readonly log?: (message: string) => void
  readonly connectTimeoutMs?: number
  readonly sendHighWaterBytes?: number
}

export type VoiceCallService = {
  open(input: VoiceCallOpenInput): Promise<VoiceCallOpenResult>
  control(session: string, frame: VoiceCallClientFrame): void
  audio(session: string, turn: number, audio: Uint8Array): void
  interrupt(session: string, turn: number): Promise<void>
  close(session: string): Promise<void>
  closeAll(): void
  stop(): void
}

type Session = {
  readonly id: string
  callId: string | null
  socket: WebSocket | null
  ready: boolean
  closed: boolean
  closeRequested: boolean
  settleOpen: ((result: VoiceCallOpenResult) => void) | null
  timer: ReturnType<typeof setTimeout> | null
  readonly nextSeq: Map<number, number>
  releasing: Promise<void> | null
}

const DEFAULT_CONNECT_TIMEOUT_MS = 15_000

function fail(code: VoiceCallOpenErrorCode, error: string): VoiceCallOpenResult {
  return { ok: false, code, error }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function callWsUrl(base: string, path: string): string {
  const wsBase = base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:')
  return new URL(path, wsBase).toString()
}

function bytesOf(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data
  if (Array.isArray(data)) return Buffer.concat(data)
  return Buffer.from(data)
}

const TEAM_CALL_OUTDATED = 'Update Classify Server to start voice calls in team chats.'

function mapOpenError(error: unknown): VoiceCallOpenResult {
  if (error instanceof FeatureMissingError) return fail('outdated', error.message)
  if (error instanceof ClassifyServerCallError) {
    if (error.code === 'conflict') return fail('conflict', error.message)
    if (
      error.code === 'invalid_params' &&
      /voice calls support direct chats only/i.test(error.message)
    ) {
      return fail('outdated', TEAM_CALL_OUTDATED)
    }
    if (error.code === 'unavailable' && /not connected/i.test(error.message)) {
      return fail('offline', error.message)
    }
    return fail('failed', error.message)
  }
  return fail('failed', errorMessage(error))
}

function readyErrorCode(code: string): VoiceCallOpenErrorCode {
  if (code === 'no_stt') return 'no-stt'
  if (code === 'no_tts') return 'no-tts'
  return 'failed'
}

export function createVoiceCallService(deps: VoiceCallServiceDeps): VoiceCallService {
  const sessions = new Map<string, Session>()
  const knownCalls = new Set<string>()
  const connectTimeoutMs = deps.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
  const sendHighWaterBytes = deps.sendHighWaterBytes ?? VOICE_CALL_SEND_HIGH_WATER_BYTES
  let stopped = false
  let stopWatch: (() => void) | null = null

  const emitEvent = (session: Session, body: VoiceCallEventBody) => {
    deps.emit({ ...body, session: session.id })
  }

  const fingerprint = (): string => `${deps.serverUrl() ?? ''}|${deps.isConnected() ? '1' : '0'}`

  let lastFingerprint = fingerprint()

  const settleOpen = (session: Session, result: VoiceCallOpenResult) => {
    const settle = session.settleOpen
    session.settleOpen = null
    if (session.timer !== null) {
      clearTimeout(session.timer)
      session.timer = null
    }
    settle?.(result)
  }

  const closeSocket = (session: Session) => {
    const socket = session.socket
    session.socket = null
    if (!socket) return
    try {
      if (socket.readyState === WebSocket.OPEN) socket.close(1000)
      else socket.terminate()
    } catch {
      deps.log?.('voice call socket close failed')
    }
  }

  const releaseCall = (session: Session): Promise<void> => {
    if (session.releasing) return session.releasing
    const callId = session.callId
    if (callId === null) return Promise.resolve()
    session.releasing = deps
      .call('voice.call.close', { call: callId })
      .catch(() => undefined)
      .then(() => {
        if (session.callId === callId) session.callId = null
        knownCalls.delete(callId)
        session.releasing = null
      })
    return session.releasing
  }

  const teardownSession = (session: Session, notify: boolean): Promise<void> => {
    const wasReady = session.ready
    session.closed = true
    session.ready = false
    if (session.timer !== null) {
      clearTimeout(session.timer)
      session.timer = null
    }
    if (sessions.get(session.id) === session) sessions.delete(session.id)
    settleOpen(session, fail('failed', 'The call was closed.'))
    closeSocket(session)
    if (notify && wasReady) emitEvent(session, { kind: 'disconnected' })
    return releaseCall(session)
  }

  const failBeforeReady = (session: Session, code: VoiceCallOpenErrorCode, error: string) => {
    if (session.closed) return
    settleOpen(session, fail(code, error))
    void teardownSession(session, false)
  }

  const protocolError = (session: Session, message: string) => {
    if (session.closed) return
    if (!session.ready) {
      failBeforeReady(session, 'failed', message)
      return
    }
    emitEvent(session, { kind: 'error', turn: null, code: 'failed', message, fatal: true })
    void teardownSession(session, false)
  }

  const handleSocketClose = (session: Session, code: number, reason: Buffer) => {
    if (session.closed) return
    const text = Buffer.from(reason).toString('utf8')
    if (!session.ready) {
      failBeforeReady(session, 'failed', text || `The voice call closed (${String(code)}).`)
      return
    }
    session.ready = false
    emitEvent(session, { kind: 'disconnected' })
    void teardownSession(session, false)
  }

  const handleBinary = (session: Session, data: RawData) => {
    const bytes = bytesOf(data)
    const decoded = decodeVoiceCallAudioFrame(
      new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    )
    if (!decoded.ok || decoded.value.kind !== VOICE_CALL_AUDIO_KIND_SPEECH) {
      protocolError(session, 'The server sent a malformed audio frame.')
      return
    }
    if (!session.ready) return
    emitEvent(session, {
      kind: 'speech-audio',
      turn: decoded.value.turn,
      audio: decoded.value.audio,
    })
  }

  const serverFrameEvent = (
    frame: Exclude<VoiceCallServerFrame, { type: 'ready' }>,
  ): VoiceCallEventBody | null => {
    switch (frame.type) {
      case 'state':
        return { kind: 'state', turn: frame.turn, phase: frame.phase }
      case 'transcript':
        return { kind: 'transcript', turn: frame.turn, text: frame.text, final: frame.final }
      case 'reply':
        return { kind: 'reply', turn: frame.turn, text: frame.text }
      case 'reply.reset':
        return { kind: 'reply-reset', turn: frame.turn }
      case 'speech.start':
        return { kind: 'speech-start', turn: frame.turn, rate: frame.rate }
      case 'speech.end':
        return { kind: 'speech-end', turn: frame.turn }
      case 'turn.done':
        return {
          kind: 'turn-done',
          turn: frame.turn,
          waitingFor: frame.waitingFor,
          ...(frame.mergedInto === undefined ? {} : { mergedInto: frame.mergedInto }),
        }
      case 'error':
        return {
          kind: 'error',
          turn: frame.turn,
          code: frame.code,
          message: frame.message,
          fatal: frame.fatal,
        }
      case 'prepare':
      case 'mode':
      case 'fallback':
        return null
    }
  }

  const handleText = (session: Session, data: RawData) => {
    const json = parseJson(bytesOf(data).toString('utf8'))
    if (!json.ok) {
      protocolError(session, 'The server sent a malformed control frame.')
      return
    }
    const parsed = parseVoiceCallServerFrame(json.value)
    if (!parsed.ok) {
      protocolError(session, 'The server sent a malformed control frame.')
      return
    }
    const frame = parsed.value
    if (!session.ready) {
      if (frame.type === 'ready') {
        if (frame.call !== session.callId) {
          protocolError(session, 'The server opened a different call.')
          return
        }
        session.ready = true
        settleOpen(session, { ok: true, value: { session: session.id } })
        return
      }
      if (frame.type === 'error' && frame.fatal) {
        settleOpen(session, fail(readyErrorCode(frame.code), frame.message))
        void teardownSession(session, false)
        return
      }
      protocolError(session, 'The server sent an unexpected frame before the call was ready.')
      return
    }
    if (frame.type === 'ready') return
    const body = serverFrameEvent(frame)
    if (body === null) return
    emitEvent(session, body)
    if (frame.type === 'error' && frame.fatal) {
      void teardownSession(session, false)
    }
  }

  const handleMessage = (session: Session, data: RawData, isBinary: boolean) => {
    if (session.closed) return
    if (isBinary) handleBinary(session, data)
    else handleText(session, data)
  }

  const connectSocket = (
    session: Session,
    url: string,
    headers: Record<string, string> | undefined,
  ): Promise<VoiceCallOpenResult> =>
    new Promise<VoiceCallOpenResult>((resolve) => {
      let settled = false
      const settle = (result: VoiceCallOpenResult) => {
        if (settled) return
        settled = true
        session.settleOpen = null
        if (session.timer !== null) {
          clearTimeout(session.timer)
          session.timer = null
        }
        resolve(result)
      }
      session.settleOpen = settle
      let socket: WebSocket
      try {
        socket = new WebSocket(url, { headers })
      } catch (error) {
        void teardownSession(session, false)
        settle(fail('failed', errorMessage(error)))
        return
      }
      session.socket = socket
      session.timer = setTimeout(() => {
        session.timer = null
        if (session.closed || session.ready) return
        settle(fail('failed', 'The voice call did not become ready.'))
        void teardownSession(session, false)
      }, connectTimeoutMs)
      session.timer.unref?.()
      socket.on('message', (data, isBinary) => {
        handleMessage(session, data, isBinary)
      })
      socket.once('unexpected-response', (_request, response) => {
        response.resume()
        socket.terminate()
        failBeforeReady(session, 'failed', 'The voice call connection was refused.')
      })
      socket.on('error', (error) => {
        if (!session.ready && !session.closed) {
          failBeforeReady(session, 'failed', error.message || 'Could not open the voice call.')
        } else {
          deps.log?.('voice call socket error')
        }
      })
      socket.on('close', (code, reason) => {
        handleSocketClose(session, code, reason)
      })
    })

  const closeKnownCalls = async (current: Session): Promise<void> => {
    const known = [...knownCalls]
    for (const other of [...sessions.values()]) {
      if (other === current) continue
      await teardownSession(other, true)
    }
    for (const callId of known) {
      if (!knownCalls.has(callId)) continue
      try {
        await deps.call('voice.call.close', { call: callId })
      } catch {
        deps.log?.('voice call close failed')
      }
      knownCalls.delete(callId)
    }
  }

  const establish = async (
    session: Session,
    sessionKey: string,
    allowRetry: boolean,
  ): Promise<VoiceCallOpenResult> => {
    if (session.closed) return fail('failed', 'The call was closed.')
    if (!deps.isConnected()) return fail('offline', 'Classify Server is not connected.')
    if (deps.hasFeature?.(VOICE_CALL_FEATURE) !== true) {
      return fail('outdated', 'Update Classify Server to start voice calls.')
    }
    if (
      parseTeamSessionKey(sessionKey) !== null &&
      deps.hasFeature?.(VOICE_CALL_TEAM_FEATURE) !== true
    ) {
      return fail('outdated', TEAM_CALL_OUTDATED)
    }
    const conversation = deps.conversationOf(sessionKey)
    if (conversation === null) return fail('failed', 'This chat is not on the Classify Server.')
    let opened: Awaited<Result<'voice.call.open'>>
    try {
      opened = await deps.call('voice.call.open', {
        conversation,
        language: deps.language?.() ?? null,
      })
    } catch (error) {
      const mapped = mapOpenError(error)
      if (mapped.ok === false && mapped.code === 'conflict' && allowRetry) {
        if (session.closed || session.closeRequested) return fail('failed', 'The call was closed.')
        await closeKnownCalls(session)
        if (session.closed || session.closeRequested) return fail('failed', 'The call was closed.')
        return establish(session, sessionKey, false)
      }
      return mapped
    }
    if (session.closed) {
      await deps.call('voice.call.close', { call: opened.call }).catch(() => undefined)
      return fail('failed', 'The call was closed.')
    }
    session.callId = opened.call
    knownCalls.add(opened.call)
    const base = deps.serverUrl()
    if (base === null) {
      await teardownSession(session, false)
      return fail('offline', 'Classify Server is not paired.')
    }
    let url: string
    try {
      url = callWsUrl(base, opened.path)
    } catch {
      await teardownSession(session, false)
      return fail('failed', 'Could not open the voice call.')
    }
    return connectSocket(session, url, deps.headers?.(base))
  }

  const open = async (input: VoiceCallOpenInput): Promise<VoiceCallOpenResult> => {
    if (stopped) return fail('failed', 'The call is not available.')
    if (sessions.has(input.session)) return fail('failed', 'This call is already open.')
    const session: Session = {
      id: input.session,
      callId: null,
      socket: null,
      ready: false,
      closed: false,
      closeRequested: false,
      settleOpen: null,
      timer: null,
      nextSeq: new Map(),
      releasing: null,
    }
    sessions.set(session.id, session)
    let result: VoiceCallOpenResult
    try {
      result = await establish(session, input.sessionKey, true)
    } catch (error) {
      result = mapOpenError(error)
    }
    if (session.closeRequested) {
      if (result.ok) await teardownSession(session, false)
      return fail('failed', 'The call was closed.')
    }
    if (!result.ok) {
      if (sessions.get(session.id) === session) sessions.delete(session.id)
      await teardownSession(session, false)
      return result
    }
    return { ok: true, value: { session: session.id } }
  }

  const control = (sessionId: string, frame: VoiceCallClientFrame): void => {
    const session = sessions.get(sessionId)
    if (!session || session.closed || !session.ready) return
    const socket = session.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) return
    const text = JSON.stringify(frame)
    if (Buffer.byteLength(text, 'utf8') > VOICE_CALL_CONTROL_MAX_BYTES) return
    try {
      socket.send(text)
    } catch {
      deps.log?.('voice call control send failed')
    }
  }

  const audio = (sessionId: string, turn: number, chunk: Uint8Array): void => {
    const session = sessions.get(sessionId)
    if (!session || session.closed || !session.ready) return
    const socket = session.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) return
    const seq = session.nextSeq.get(turn) ?? 0
    let frame: Uint8Array
    try {
      frame = encodeVoiceCallAudioFrame({
        kind: VOICE_CALL_AUDIO_KIND_MICROPHONE,
        turn,
        seq,
        audio: chunk,
      })
    } catch {
      return
    }
    const buffered = socket.bufferedAmount
    if (buffered >= sendHighWaterBytes || buffered + frame.byteLength > sendHighWaterBytes) {
      deps.log?.('voice call audio is not reaching the server')
      void teardownSession(session, true)
      return
    }
    try {
      socket.send(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength), { binary: true })
      session.nextSeq.set(turn, seq + 1)
    } catch {
      deps.log?.('voice call audio send failed')
    }
  }

  const interrupt = async (sessionId: string, turn: number): Promise<void> => {
    const session = sessions.get(sessionId)
    if (!session || session.closed || session.callId === null) return
    try {
      await deps.call('voice.call.interrupt', { call: session.callId, turn })
    } catch {
      deps.log?.('voice call interrupt failed')
    }
  }

  const close = async (sessionId: string): Promise<void> => {
    const session = sessions.get(sessionId)
    if (!session) return
    session.closeRequested = true
    await teardownSession(session, false)
  }

  const closeAllWith = (notify: boolean) => {
    for (const session of [...sessions.values()]) {
      session.closeRequested = true
      void teardownSession(session, notify)
    }
  }

  if (deps.onConnectionChange) {
    stopWatch = deps.onConnectionChange(() => {
      const next = fingerprint()
      if (next === lastFingerprint) return
      lastFingerprint = next
      closeAllWith(true)
    })
  }

  return {
    open,
    control,
    audio,
    interrupt,
    close,
    closeAll: () => closeAllWith(false),
    stop: () => {
      stopped = true
      stopWatch?.()
      stopWatch = null
      closeAllWith(false)
    },
  }
}
