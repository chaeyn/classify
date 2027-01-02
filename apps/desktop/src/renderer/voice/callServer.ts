import type {
  VoiceCallApi,
  VoiceCallEvent,
  VoiceCallMode,
  VoiceCallOpenInput,
  VoiceCallOpenResult,
} from '../../shared/voice'
import type {
  CallTransport,
  CallTransportError,
  CallTransportEvent,
  CallTransportResult,
  CallTurnId,
} from './callTransport'

export type ServerCallDeps = {
  readonly call: VoiceCallApi
  readonly sessionKey: string
  readonly microphone?: () => Promise<boolean>
  readonly newSession?: () => string
}

type Queue<T> = {
  push(value: T): void
  end(): void
  iterable: AsyncIterable<T>
}

function createQueue<T>(): Queue<T> {
  const values: T[] = []
  const waiters: ((result: IteratorResult<T>) => void)[] = []
  let ended = false
  const flush = () => {
    while (waiters.length > 0) {
      if (values.length > 0) {
        waiters.shift()?.({ value: values.shift() as T, done: false })
      } else if (ended) {
        waiters.shift()?.({ value: undefined as T, done: true })
      } else {
        break
      }
    }
  }
  return {
    push(value) {
      if (ended) return
      values.push(value)
      flush()
    },
    end() {
      if (ended) return
      ended = true
      flush()
    },
    iterable: {
      [Symbol.asyncIterator]() {
        return {
          next() {
            if (values.length > 0) {
              return Promise.resolve({ value: values.shift() as T, done: false })
            }
            if (ended) return Promise.resolve({ value: undefined as T, done: true })
            return new Promise<IteratorResult<T>>((resolve) => waiters.push(resolve))
          },
          return() {
            return Promise.resolve({ value: undefined as T, done: true })
          },
        }
      },
    },
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function openFailure(result: Extract<VoiceCallOpenResult, { ok: false }>): CallTransportError {
  switch (result.code) {
    case 'outdated':
      return { kind: 'outdated' }
    case 'offline':
      return { kind: 'unavailable', error: result.error }
    case 'conflict':
      return { kind: 'conflict', error: result.error }
    case 'no-stt':
      return { kind: 'no-stt', notice: { kind: 'no-engine' } }
    case 'no-tts':
      return { kind: 'no-tts', notice: { kind: 'no-engine' } }
    case 'failed':
      return { kind: 'unavailable', error: result.error }
  }
}

function errorFromCode(code: string, message: string): CallTransportError {
  switch (code) {
    case 'no_stt':
      return { kind: 'no-stt', notice: { kind: 'no-engine' } }
    case 'no_tts':
      return { kind: 'no-tts', notice: { kind: 'no-engine' } }
    case 'stt_failed':
      return { kind: 'stt-failed', error: message }
    case 'tts_failed':
      return { kind: 'tts-failed', error: message }
    case 'model_failed':
    case 'failed':
    default:
      return { kind: 'failed', error: message }
  }
}

export function createServerCallTransport(deps: ServerCallDeps): CallTransport {
  const session = deps.newSession?.() ?? globalThis.crypto.randomUUID()
  const queue = createQueue<CallTransportEvent>()
  let closed = false
  let subscribed = false
  let stopEvents: (() => void) | null = null
  let newestStarted = -1
  let newestInterrupted = -1

  const floor = (): number => Math.max(newestStarted, newestInterrupted)

  const push = (event: CallTransportEvent) => {
    if (closed) return
    queue.push(event)
  }

  const handleEvent = (event: VoiceCallEvent) => {
    switch (event.kind) {
      case 'prepare':
        push({
          kind: 'prepare',
          phase: event.phase,
          ...(event.reason === undefined ? {} : { reason: event.reason }),
        })
        return
      case 'mode':
        push({ kind: 'mode', mode: event.mode, reason: event.reason })
        return
      case 'fallback':
        push({ kind: 'fallback', reason: event.reason, message: event.message })
        return
      case 'state':
        push({ kind: 'phase', turn: event.turn, phase: event.phase })
        return
      case 'transcript':
        push({ kind: 'transcript', turn: event.turn, text: event.text, final: event.final })
        return
      case 'reply':
        push({ kind: 'reply', turn: event.turn, text: event.text })
        return
      case 'reply-reset':
        push({ kind: 'reply-reset', turn: event.turn })
        return
      case 'speech-start':
        push({ kind: 'speech-start', turn: event.turn, rate: event.rate })
        return
      case 'speech-audio':
        if (event.turn < floor()) return
        push({ kind: 'speech-audio', turn: event.turn, audio: event.audio })
        return
      case 'speech-end':
        push({ kind: 'speech-end', turn: event.turn })
        return
      case 'turn-done':
        push({
          kind: 'turn-done',
          turn: event.turn,
          waitingFor: event.waitingFor,
          ...(event.mergedInto === undefined ? {} : { mergedInto: event.mergedInto }),
        })
        return
      case 'error':
        push({
          kind: 'error',
          turn: event.turn,
          error: errorFromCode(event.code, event.message),
          fatal: event.fatal,
        })
        return
      case 'disconnected':
        push({ kind: 'disconnected' })
        return
    }
  }

  const subscribe = () => {
    if (subscribed) return
    subscribed = true
    stopEvents = deps.call.onEvent((event) => {
      if (event.session !== session) return
      handleEvent(event)
    })
  }

  const unsubscribe = () => {
    const stop = stopEvents
    stopEvents = null
    subscribed = false
    stop?.()
  }

  const open = async (mode?: VoiceCallMode): Promise<CallTransportResult<void>> => {
    if (closed) return { ok: false, error: { kind: 'failed', error: 'The call is closed.' } }
    const allowed = deps.microphone ? await deps.microphone().catch(() => false) : true
    if (closed) return { ok: false, error: { kind: 'failed', error: 'The call is closed.' } }
    if (!allowed) return { ok: false, error: { kind: 'microphone' } }
    subscribe()
    const input: VoiceCallOpenInput =
      mode === 'duplex'
        ? { session, sessionKey: deps.sessionKey, mode }
        : { session, sessionKey: deps.sessionKey }
    let result: VoiceCallOpenResult
    try {
      result = await deps.call.open(input)
    } catch (error) {
      result = { ok: false, code: 'failed', error: errorMessage(error) }
    }
    if (closed) {
      if (result.ok) void deps.call.close(session).catch(() => undefined)
      return { ok: false, error: { kind: 'failed', error: 'The call is closed.' } }
    }
    if (!result.ok) {
      unsubscribe()
      return { ok: false, error: openFailure(result) }
    }
    return { ok: true, value: undefined }
  }

  const canContinue = (_turn: CallTurnId): boolean => false

  const startTurn = (turn: CallTurnId, lookbackMs?: number): void => {
    if (closed) return
    if (turn <= newestStarted) return
    newestStarted = turn
    if (lookbackMs === undefined) deps.call.startTurn(session, turn)
    else deps.call.startTurn(session, turn, lookbackMs)
  }

  const pushAudio = (turn: CallTurnId, audio: Uint8Array): void => {
    if (closed) return
    if (turn < floor()) return
    if (audio.byteLength === 0) return
    deps.call.pushAudio(session, turn, audio)
  }

  const endTurn = (turn: CallTurnId): void => {
    if (closed) return
    deps.call.endTurn(session, turn)
  }

  const cancelTurn = (turn: CallTurnId): void => {
    if (closed) return
    deps.call.cancelTurn(session, turn)
  }

  const interrupt = async (turn: CallTurnId): Promise<void> => {
    if (closed) return
    newestInterrupted = Math.max(newestInterrupted, turn)
    try {
      await deps.call.interrupt(session, turn)
    } catch {
      return
    }
  }

  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    queue.end()
    unsubscribe()
    try {
      await deps.call.close(session)
    } catch {
      return
    }
  }

  return {
    open,
    events: () => queue.iterable,
    canContinue,
    startTurn,
    pushAudio,
    endTurn,
    cancelTurn,
    interrupt,
    speechDrained: () => undefined,
    close,
  }
}
