import type { AssistantApi, AssistantPush, Message, Run } from '../../shared/assistant'
import type { ClassifyServerApi } from '../../shared/connection'
import type { VoiceApi, VoiceDeviceApi, VoiceResult, VoiceStatus } from '../../shared/voice'
import type { CallWaitingFor } from './callMachine'
import type {
  CallReplyEvent,
  CallSpeech,
  CallSpeechEvent,
  CallTranscript,
  CallTranscriptHandlers,
  CallTransport,
  CallTransportError,
  CallTransportResult,
  CallTurnId,
} from './callTransport'
import { unreadyNotice } from './notices'
import { openSttSession, type SttSession, type SttSessionFailure } from './sttSession'
import { openTtsSession, type TtsFailure, type TtsSession } from './ttsSession'

export type CallVoiceApi = Pick<
  VoiceApi,
  | 'status'
  | 'microphone'
  | 'open'
  | 'push'
  | 'close'
  | 'cancel'
  | 'onPartial'
  | 'ttsOpen'
  | 'ttsRead'
  | 'ttsCancel'
>

export type CallAssistantApi = Pick<AssistantApi, 'send' | 'abort' | 'subscribe'>

export type CallConnectionApi = Pick<ClassifyServerApi, 'get' | 'onChange'>

export type CallAdapterDeps = {
  readonly voice: CallVoiceApi
  readonly device?: VoiceDeviceApi
  readonly assistant: CallAssistantApi
  readonly connection?: CallConnectionApi
  readonly sessionKey: string
}

type Queue<T> = {
  push(value: T): void
  end(): void
  iterable: AsyncIterable<T>
}

type Gate = {
  readonly promise: Promise<void>
  resolve(): void
}

function createGate(): Gate {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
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

function looksDisconnected(error: string): boolean {
  return /not connected|disconnected|offline|connection (?:lost|closed)/i.test(error)
}

function statusError(result: Extract<VoiceResult<unknown>, { ok: false }>): CallTransportError {
  if (result.code === 'outdated') return { kind: 'outdated' }
  if (result.code === 'offline') return { kind: 'disconnected', error: result.error }
  return { kind: 'failed', error: result.error }
}

function errorFromSttFailure(failure: SttSessionFailure): CallTransportError {
  switch (failure.kind) {
    case 'cancelled':
      return { kind: 'failed', error: 'The transcription was cancelled.' }
    case 'microphone':
      return { kind: 'microphone' }
    case 'outdated':
      return { kind: 'outdated' }
    case 'unready':
      return { kind: 'no-stt', notice: failure.notice }
    case 'failed':
      return looksDisconnected(failure.error)
        ? { kind: 'disconnected', error: failure.error }
        : { kind: 'stt-failed', error: failure.error }
  }
}

function errorFromTtsFailure(failure: TtsFailure): CallTransportError {
  switch (failure.kind) {
    case 'outdated':
      return { kind: 'outdated' }
    case 'unspeakable':
      return { kind: 'tts-failed', error: 'The reply has nothing to speak.' }
    case 'not-installed':
    case 'no-model':
    case 'no-engine':
      return { kind: 'no-tts', notice: failure }
    case 'failed':
      return looksDisconnected(failure.error)
        ? { kind: 'disconnected', error: failure.error }
        : { kind: 'tts-failed', error: failure.error }
  }
}

function replyError(error: string): CallTransportError {
  return looksDisconnected(error) ? { kind: 'disconnected', error } : { kind: 'failed', error }
}

function hasCard(message: Message): boolean {
  return message.choice !== undefined || message.draft !== undefined || message.run !== undefined
}

function waitingOf(message: Message): CallWaitingFor | null {
  if (message.choice && message.choice.answer === null) return 'choice'
  if (message.draft && message.draft.state === 'pending') return 'draft'
  if (message.run && message.run.outcome === null) return 'approval'
  return null
}

type ReplyState = {
  readonly turn: CallTurnId
  runId: string | null
  readonly queue: Queue<CallReplyEvent>
  readonly buffered: AssistantPush[]
  emitted: string
  finalMessageId: string | null
  finalText: string | null
  boundary: boolean
  hasSpoken: boolean
  breakBeforeNext: boolean
  finished: boolean
  aborted: boolean
  sendSettled: boolean
  abortDeferred: boolean
  abortGate: Gate | null
  readonly cards: Map<string, CallWaitingFor | null>
}

type SpeechState = {
  readonly turn: CallTurnId
  cancelled: boolean
  session: TtsSession | null
  cancel(): void
}

function emptySpeech(): CallSpeech {
  return (async function* () {})()
}

export function createCallTransport(deps: CallAdapterDeps): CallTransport {
  const { voice, device, assistant, connection, sessionKey } = deps
  let closed = false
  let subscribed = false
  let unsubscribe: (() => void) | null = null
  let stopConnection: (() => void) | null = null
  let watchingConnection = false
  let activeReply: ReplyState | null = null
  let activeSpeech: SpeechState | null = null
  let activeTranscript: SttSession | null = null
  const interruptedTurns = new Set<CallTurnId>()
  const pendingAborts = new Set<Promise<void>>()
  const disconnectListeners = new Set<() => void>()

  const reportDisconnect = () => {
    if (closed) return
    for (const listener of [...disconnectListeners]) listener()
  }

  const watchConnection = () => {
    if (watchingConnection || closed || !connection) return
    watchingConnection = true
    let reported = false
    const check = (status: { readonly kind: string }) => {
      if (closed) return
      if (status.kind === 'connected') {
        reported = false
        return
      }
      if (reported) return
      reported = true
      reportDisconnect()
    }
    try {
      const off = connection.onChange((view) => check(view.status))
      stopConnection = () => {
        off()
      }
    } catch {
      stopConnection = null
    }
    try {
      void connection.get().then(
        (view) => check(view.status),
        () => undefined,
      )
    } catch {
      return
    }
  }

  const issueAbort = (state: ReplyState): Promise<void> => {
    if (!state.aborted) return Promise.resolve()
    try {
      return assistant.abort(sessionKey).catch(() => undefined)
    } catch {
      return Promise.resolve()
    }
  }

  const deferAbort = (state: ReplyState) => {
    state.abortDeferred = true
    const gate = createGate()
    state.abortGate = gate
    pendingAborts.add(gate.promise)
  }

  const settleAbortGate = (state: ReplyState, aborting: Promise<void> | null) => {
    const gate = state.abortGate
    state.abortGate = null
    if (!gate) {
      if (aborting) void aborting
      return
    }
    const settle = () => {
      pendingAborts.delete(gate.promise)
      gate.resolve()
    }
    if (aborting) void aborting.finally(settle)
    else settle()
  }

  const failure = <T>(error: CallTransportError): CallTransportResult<T> => ({
    ok: false,
    error,
  })

  const pendingWaiting = (state: ReplyState): CallWaitingFor | null => {
    let waiting: CallWaitingFor | null = null
    for (const value of state.cards.values()) if (value !== null) waiting = value
    return waiting
  }

  const finishReply = (state: ReplyState) => {
    if (state.finished) return
    state.finished = true
    state.queue.push({ kind: 'done', waitingFor: pendingWaiting(state) })
    state.queue.end()
  }

  const failReply = (state: ReplyState, error: CallTransportError) => {
    if (state.finished) return
    state.finished = true
    state.queue.push({ kind: 'failed', error })
    state.queue.end()
  }

  const beginMessage = (state: ReplyState) => {
    state.emitted = ''
    state.finalMessageId = null
    state.finalText = null
    if (state.hasSpoken) state.breakBeforeNext = true
  }

  const emitText = (state: ReplyState, text: string) => {
    if (!text) return
    const output = state.breakBeforeNext ? `\n${text}` : text
    state.breakBeforeNext = false
    state.hasSpoken = true
    state.queue.push({ kind: 'text', text: output })
  }

  const missingSuffix = (spoken: string, final: string): string => {
    if (final.startsWith(spoken)) return final.slice(spoken.length)
    if (spoken.startsWith(final)) return ''
    let index = 0
    while (index < spoken.length && index < final.length && spoken[index] === final[index]) {
      index += 1
    }
    return final.slice(index)
  }

  const reconcileMessage = (state: ReplyState, message: Message) => {
    if (message.role !== 'assistant' || message.serverTurnId !== state.runId) return
    const text = message.text
    const next = state.finalMessageId !== null && state.finalMessageId !== message.id
    const diverged =
      state.finalMessageId === null &&
      state.boundary &&
      state.emitted !== '' &&
      !text.startsWith(state.emitted) &&
      !state.emitted.startsWith(text)
    if (next || diverged) beginMessage(state)
    const missing = missingSuffix(state.emitted, text)
    state.emitted = text
    if (missing) emitText(state, missing)
    state.finalMessageId = message.id
    state.finalText = text
    state.boundary = false
  }

  const applyRun = (state: ReplyState, run: Run) => {
    if (state.finished) return
    const draft = run.draft
    if (draft === '') {
      state.boundary = true
    } else {
      if (state.finalText !== null || state.boundary) beginMessage(state)
      state.boundary = false
      if (draft !== state.emitted) {
        if (draft.startsWith(state.emitted)) {
          const delta = draft.slice(state.emitted.length)
          state.emitted = draft
          emitText(state, delta)
        } else if (!state.emitted.startsWith(draft)) {
          const delta = missingSuffix(state.emitted, draft)
          state.emitted = draft
          emitText(state, delta)
        }
      }
    }
    if (run.state === 'done' || run.state === 'aborted') {
      finishReply(state)
    } else if (run.state === 'error') {
      failReply(state, replyError(run.error ?? 'The reply failed.'))
    }
  }

  const handleKnownPush = (state: ReplyState, push: AssistantPush) => {
    if (state.finished) return
    if (push.type === 'run') {
      if (push.run.runId !== state.runId) return
      applyRun(state, push.run)
      return
    }
    if (push.type === 'draft') {
      if (push.runId !== state.runId || !push.text) return
      if (state.finalText !== null || state.boundary) beginMessage(state)
      state.boundary = false
      state.emitted += push.text
      emitText(state, push.text)
      return
    }
    if (push.type === 'message') {
      if (push.sessionKey !== sessionKey) return
      if (hasCard(push.message)) {
        state.cards.set(push.message.id, waitingOf(push.message))
        return
      }
      reconcileMessage(state, push.message)
    }
  }

  const handlePush = (push: AssistantPush) => {
    const state = activeReply
    if (!state || state.finished) return
    if (state.runId === null) {
      state.buffered.push(push)
      return
    }
    handleKnownPush(state, push)
  }

  const ensureSubscribed = () => {
    if (subscribed) return
    subscribed = true
    unsubscribe = assistant.subscribe(handlePush)
  }

  const open = async (): Promise<CallTransportResult<void>> => {
    if (closed) return failure({ kind: 'failed', error: 'The call is closed.' })
    let status: VoiceResult<VoiceStatus>
    try {
      status = await voice.status()
    } catch (error) {
      return failure({ kind: 'failed', error: errorMessage(error) })
    }
    if (closed) return failure({ kind: 'failed', error: 'The call is closed.' })
    if (!status.ok) return failure(statusError(status))
    let deviceAvailable = false
    if (device) {
      try {
        deviceAvailable = await device.available()
      } catch {
        deviceAvailable = false
      }
    }
    if (!deviceAvailable) {
      const notice = unreadyNotice(status.value.stt)
      if (notice) return failure({ kind: 'no-stt', notice })
    }
    const ttsNotice = unreadyNotice(status.value.tts ?? [])
    if (ttsNotice) return failure({ kind: 'no-tts', notice: ttsNotice })
    let allowed = false
    try {
      allowed = await voice.microphone()
    } catch {
      allowed = false
    }
    if (!allowed) return failure({ kind: 'microphone' })
    if (closed) return failure({ kind: 'failed', error: 'The call is closed.' })
    ensureSubscribed()
    watchConnection()
    return { ok: true, value: undefined }
  }

  const transcribe = async (
    _turn: CallTurnId,
    handlers: CallTranscriptHandlers = {},
  ): Promise<CallTransportResult<CallTranscript>> => {
    if (closed) return failure({ kind: 'failed', error: 'The call is closed.' })
    const opened = await openSttSession(
      { api: voice, device },
      {
        onPartial: (text) => handlers.onPartial?.(text),
        onFailure: (cause) => handlers.onError?.(errorFromSttFailure(cause)),
      },
    )
    if (!opened.ok) return failure(errorFromSttFailure(opened.failure))
    const session = opened.session
    if (closed) {
      session.cancel()
      return failure({ kind: 'failed', error: 'The call is closed.' })
    }
    activeTranscript = session
    let finished = false
    const transcript: CallTranscript = {
      push(audio) {
        if (closed || finished) return
        session.push(audio)
      },
      async finish() {
        if (finished) return { ok: true, value: '' }
        finished = true
        const result = await session.finish()
        if (activeTranscript === session) activeTranscript = null
        if (result.ok) return { ok: true, value: result.text }
        return { ok: false, error: errorFromSttFailure(result.failure) }
      },
      cancel() {
        session.cancel()
        if (activeTranscript === session) activeTranscript = null
      },
    }
    return { ok: true, value: transcript }
  }

  const send = async (
    turn: CallTurnId,
    text: string,
  ): Promise<CallTransportResult<AsyncIterable<CallReplyEvent>>> => {
    if (closed) return failure({ kind: 'failed', error: 'The call is closed.' })
    ensureSubscribed()
    while (pendingAborts.size > 0) await Promise.all([...pendingAborts])
    if (closed) return failure({ kind: 'failed', error: 'The call is closed.' })
    const state: ReplyState = {
      turn,
      runId: null,
      queue: createQueue<CallReplyEvent>(),
      buffered: [],
      emitted: '',
      finalMessageId: null,
      finalText: null,
      boundary: false,
      hasSpoken: false,
      breakBeforeNext: false,
      finished: false,
      aborted: false,
      sendSettled: false,
      abortDeferred: false,
      abortGate: null,
      cards: new Map(),
    }
    const previous = activeReply
    if (previous && !previous.finished) previous.queue.end()
    activeReply = state
    if (interruptedTurns.has(turn)) {
      state.aborted = true
      deferAbort(state)
      state.queue.end()
    }
    let result: Awaited<ReturnType<CallAssistantApi['send']>>
    try {
      result = await assistant.send({ sessionKey, text, attachments: [] })
    } catch (error) {
      state.sendSettled = true
      settleAbortGate(state, null)
      if (activeReply === state) activeReply = null
      const message = errorMessage(error)
      return failure({
        kind: looksDisconnected(message) ? 'disconnected' : 'send-failed',
        error: message,
      })
    }
    if (!result.ok) {
      state.sendSettled = true
      settleAbortGate(state, null)
      if (activeReply === state) activeReply = null
      return failure({
        kind: looksDisconnected(result.error) ? 'disconnected' : 'send-failed',
        error: result.error,
      })
    }
    state.runId = result.runId
    state.sendSettled = true
    const buffered = state.buffered.splice(0)
    for (const push of buffered) handleKnownPush(state, push)
    if (state.abortDeferred) {
      state.abortDeferred = false
      const aborting = issueAbort(state)
      settleAbortGate(state, aborting)
    }
    return { ok: true, value: state.queue.iterable }
  }

  const speechState = (turn: CallTurnId): SpeechState => {
    const state: SpeechState = {
      turn,
      cancelled: false,
      session: null,
      cancel() {
        if (state.cancelled) return
        state.cancelled = true
        const session = state.session
        state.session = null
        session?.cancel()
      },
    }
    return state
  }

  const speak = async (
    turn: CallTurnId,
    text: string,
  ): Promise<CallTransportResult<CallSpeech>> => {
    if (closed) return failure({ kind: 'failed', error: 'The call is closed.' })
    if (interruptedTurns.has(turn)) return { ok: true, value: emptySpeech() }
    const state = speechState(turn)
    const previous = activeSpeech
    if (previous && previous.turn === turn) previous.cancel()
    activeSpeech = state
    const opened = await openTtsSession(voice, text)
    if (!opened.ok) {
      if (activeSpeech === state) activeSpeech = null
      if (opened.failure.kind === 'unspeakable') return { ok: true, value: emptySpeech() }
      return failure(errorFromTtsFailure(opened.failure))
    }
    if (state.cancelled || closed || interruptedTurns.has(turn)) {
      opened.session.cancel()
      if (activeSpeech === state) activeSpeech = null
      return { ok: true, value: emptySpeech() }
    }
    state.session = opened.session
    const session = opened.session
    const speech: CallSpeech = (async function* (): AsyncGenerator<CallSpeechEvent> {
      try {
        for (;;) {
          if (state.cancelled || closed || interruptedTurns.has(turn)) return
          const piece = await session.read()
          if (state.cancelled || closed || interruptedTurns.has(turn)) return
          if (!piece.ok) {
            yield { kind: 'failed', error: errorFromTtsFailure(piece.failure) }
            return
          }
          yield {
            kind: 'audio',
            audio: piece.value.audio,
            rate: piece.value.rate,
            done: piece.value.done,
          }
          if (piece.value.done) return
        }
      } finally {
        if (activeSpeech === state) activeSpeech = null
        session.cancel()
      }
    })()
    return { ok: true, value: speech }
  }

  const interrupt = async (turn: CallTurnId): Promise<void> => {
    if (interruptedTurns.has(turn)) return
    interruptedTurns.add(turn)
    const speech = activeSpeech
    if (speech && speech.turn === turn) speech.cancel()
    const reply = activeReply
    let aborting: Promise<void> | null = null
    if (reply && reply.turn === turn) {
      if (!reply.finished && !reply.aborted) {
        reply.aborted = true
        if (!reply.sendSettled && reply.runId === null) {
          deferAbort(reply)
        } else if (reply.runId !== null) {
          aborting = issueAbort(reply)
        }
      }
      reply.queue.end()
    }
    if (aborting) await aborting
  }

  const onDisconnect = (listener: () => void): (() => void) => {
    if (closed) return () => undefined
    disconnectListeners.add(listener)
    return () => {
      disconnectListeners.delete(listener)
    }
  }

  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    const stopListening = unsubscribe
    unsubscribe = null
    subscribed = false
    stopListening?.()
    const stopWatching = stopConnection
    stopConnection = null
    watchingConnection = false
    stopWatching?.()
    disconnectListeners.clear()
    const speech = activeSpeech
    activeSpeech = null
    speech?.cancel()
    const reply = activeReply
    activeReply = null
    reply?.queue.end()
    const transcript = activeTranscript
    activeTranscript = null
    transcript?.cancel()
    interruptedTurns.clear()
  }

  return { open, transcribe, send, speak, interrupt, onDisconnect, close }
}
