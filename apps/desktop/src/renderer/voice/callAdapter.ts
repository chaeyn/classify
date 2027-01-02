import type { AssistantApi, AssistantPush, Message, Run } from '../../shared/assistant'
import type { ClassifyServerApi } from '../../shared/connection'
import type { VoiceApi, VoiceDeviceApi, VoiceResult, VoiceStatus } from '../../shared/voice'
import type { CallWaitingFor } from './callMachine'
import type {
  CallTransport,
  CallTransportError,
  CallTransportEvent,
  CallTransportResult,
  CallTurnId,
} from './callTransport'
import { unreadyNotice } from './notices'
import { createReplySpeech, type ReplySpeech } from './replySpeech'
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

type StreamEntry<T> = {
  readonly value: T
  readonly gate: Gate
}

function createEventStream<T>() {
  const pending: StreamEntry<T>[] = []
  let waiting: ((entry: StreamEntry<T> | null) => void) | null = null
  let last: Gate | null = null
  let ended = false

  const end = () => {
    if (ended) return
    ended = true
    last?.resolve()
    last = null
    for (const entry of pending.splice(0)) entry.gate.resolve()
    if (waiting) {
      const resolve = waiting
      waiting = null
      resolve(null)
    }
  }

  const emit = (value: T): Promise<void> => {
    if (ended) return Promise.resolve()
    const entry: StreamEntry<T> = { value, gate: createGate() }
    if (waiting) {
      const resolve = waiting
      waiting = null
      resolve(entry)
    } else {
      pending.push(entry)
    }
    return entry.gate.promise
  }

  const iterable: AsyncIterable<T> = {
    [Symbol.asyncIterator]() {
      let finished = false
      return {
        next() {
          if (finished) return Promise.resolve({ value: undefined as T, done: true })
          last?.resolve()
          last = null
          let entry: Promise<StreamEntry<T> | null>
          if (pending.length > 0) {
            entry = Promise.resolve(pending.shift() ?? null)
          } else if (ended) {
            entry = Promise.resolve(null)
          } else {
            entry = new Promise<StreamEntry<T> | null>((resolve) => {
              waiting = resolve
            })
          }
          return entry.then((value) => {
            if (value === null) {
              finished = true
              return { value: undefined as T, done: true }
            }
            last = value.gate
            return { value: value.value, done: false }
          })
        },
        return() {
          finished = true
          end()
          return Promise.resolve({ value: undefined as T, done: true })
        },
      }
    },
  }

  return { emit, end, iterable }
}

type ReplyEvent =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'done'; readonly waitingFor: CallWaitingFor | null }
  | { readonly kind: 'failed'; readonly error: CallTransportError }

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
  readonly record: LegacyTurn
  runId: string | null
  readonly queue: Queue<ReplyEvent>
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
  readonly segmenter: ReplySpeech
  readonly sentences: string[]
  speechRunning: boolean
  replyDone: boolean
  waitingFor: CallWaitingFor | null
  turnDone: boolean
}

type LegacyPart = {
  readonly buffer: Uint8Array[]
  session: SttSession | null
  text: string | null
  ended: boolean
  cancelled: boolean
  finishing: boolean
}

type LegacyTurn = {
  readonly turn: CallTurnId
  parts: LegacyPart[]
  activePart: LegacyPart | null
  sent: boolean
  cancelled: boolean
  interrupted: boolean
  reply: ReplyState | null
}

export function createLegacyCallTransport(deps: CallAdapterDeps): CallTransport {
  const { voice, device, assistant, connection, sessionKey } = deps
  const stream = createEventStream<CallTransportEvent>()
  let closed = false
  let subscribed = false
  let unsubscribe: (() => void) | null = null
  let stopConnection: (() => void) | null = null
  let watchingConnection = false
  let activeReply: ReplyState | null = null
  const activeTranscripts = new Set<SttSession>()
  const speechSessions = new Map<CallTurnId, Set<TtsSession>>()
  const interruptedTurns = new Set<CallTurnId>()
  const pendingAborts = new Set<Promise<void>>()
  const turns = new Map<CallTurnId, LegacyTurn>()
  const drainWaiters = new Map<CallTurnId, Gate[]>()

  const emit = (event: CallTransportEvent): Promise<void> => stream.emit(event)

  const emitFatal = (turn: CallTurnId | null, error: CallTransportError) => {
    if (closed) return
    void emit({ kind: 'error', turn, error, fatal: true })
  }

  const waitForDrain = (record: LegacyTurn): Promise<void> => {
    if (inactive(record)) return Promise.resolve()
    const gate = createGate()
    const list = drainWaiters.get(record.turn) ?? []
    list.push(gate)
    drainWaiters.set(record.turn, list)
    return gate.promise
  }

  const releaseDrains = (turn: CallTurnId) => {
    const list = drainWaiters.get(turn)
    if (!list) return
    drainWaiters.delete(turn)
    for (const gate of list) gate.resolve()
  }

  const inactive = (record: LegacyTurn): boolean => closed || record.cancelled || record.interrupted

  const reportDisconnect = () => {
    if (closed) return
    void emit({ kind: 'disconnected' })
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

  const cancelPart = (part: LegacyPart) => {
    if (part.cancelled) return
    part.cancelled = true
    const session = part.session
    part.session = null
    if (session) {
      activeTranscripts.delete(session)
      session.cancel()
    }
    part.buffer.splice(0)
  }

  const failPart = (record: LegacyTurn, part: LegacyPart, error: CallTransportError) => {
    if (part.cancelled || closed || record.cancelled || record.interrupted || record.sent) return
    part.cancelled = true
    record.cancelled = true
    const session = part.session
    part.session = null
    if (session) {
      activeTranscripts.delete(session)
      session.cancel()
    }
    emitFatal(record.turn, error)
  }

  const maybeFinishTurn = (record: LegacyTurn, state: ReplyState) => {
    if (state.turnDone || !state.replyDone || state.speechRunning) return
    if (state.sentences.length > 0) return
    if (inactive(record)) return
    state.turnDone = true
    turns.delete(record.turn)
    void emit({ kind: 'turn-done', turn: record.turn, waitingFor: state.waitingFor })
  }

  const enqueueSentence = (record: LegacyTurn, state: ReplyState, sentence: string) => {
    if (inactive(record) || state.turnDone) return
    state.sentences.push(sentence)
    if (!state.speechRunning) void drainSpeech(record, state)
  }

  const speakSentence = async (
    record: LegacyTurn,
    state: ReplyState,
    sentence: string,
  ): Promise<void> => {
    if (inactive(record)) return
    const opened = await openTtsSession(voice, sentence)
    if (inactive(record)) {
      if (opened.ok) opened.session.cancel()
      return
    }
    if (!opened.ok) {
      if (opened.failure.kind === 'unspeakable') return
      emitFatal(record.turn, errorFromTtsFailure(opened.failure))
      return
    }
    const session = opened.session
    let sessions = speechSessions.get(record.turn)
    if (!sessions) {
      sessions = new Set()
      speechSessions.set(record.turn, sessions)
    }
    sessions.add(session)
    let rate: number | null = null
    try {
      for (;;) {
        if (inactive(record)) return
        const piece = await session.read()
        if (inactive(record)) return
        if (!piece.ok) {
          emitFatal(record.turn, errorFromTtsFailure(piece.failure))
          return
        }
        const value = piece.value
        if (value.audio.byteLength > 0) {
          if (rate === null) {
            rate = value.rate
            await emit({ kind: 'speech-start', turn: record.turn, rate })
            if (inactive(record)) return
          } else if (value.rate !== rate) {
            await emit({ kind: 'speech-end', turn: record.turn })
            if (inactive(record)) return
            rate = value.rate
            await emit({ kind: 'speech-start', turn: record.turn, rate })
            if (inactive(record)) return
          }
          await emit({ kind: 'speech-audio', turn: record.turn, audio: value.audio })
          if (inactive(record)) return
        }
        if (value.done) break
      }
    } catch (error) {
      if (!inactive(record))
        emitFatal(record.turn, { kind: 'tts-failed', error: errorMessage(error) })
      return
    } finally {
      sessions.delete(session)
      session.cancel()
    }
    if (inactive(record)) return
    if (rate !== null) {
      const drained = waitForDrain(record)
      await emit({ kind: 'speech-end', turn: record.turn })
      await drained
    }
  }

  const drainSpeech = async (record: LegacyTurn, state: ReplyState): Promise<void> => {
    state.speechRunning = true
    try {
      while (!inactive(record) && state.sentences.length > 0) {
        const sentence = state.sentences.shift()
        if (sentence === undefined) break
        await speakSentence(record, state, sentence)
      }
    } finally {
      state.speechRunning = false
      maybeFinishTurn(record, state)
    }
  }

  const consumeReply = async (
    record: LegacyTurn,
    state: ReplyState,
    streamed: AsyncIterable<ReplyEvent>,
  ): Promise<void> => {
    try {
      for await (const event of streamed) {
        if (inactive(record)) return
        if (event.kind === 'text') {
          void emit({ kind: 'reply', turn: record.turn, text: event.text })
          for (const sentence of state.segmenter.push(event.text)) {
            enqueueSentence(record, state, sentence)
          }
        } else if (event.kind === 'done') {
          state.waitingFor = event.waitingFor
          for (const sentence of state.segmenter.finish()) {
            enqueueSentence(record, state, sentence)
          }
          state.replyDone = true
          maybeFinishTurn(record, state)
          return
        } else {
          emitFatal(record.turn, event.error)
          return
        }
      }
      if (inactive(record)) return
      emitFatal(record.turn, { kind: 'disconnected', error: 'The reply ended before it finished.' })
    } catch (error) {
      if (!inactive(record)) emitFatal(record.turn, { kind: 'failed', error: errorMessage(error) })
    }
  }

  const beginReply = async (
    record: LegacyTurn,
    text: string,
  ): Promise<
    | {
        readonly ok: true
        readonly state: ReplyState
        readonly streamed: AsyncIterable<ReplyEvent>
      }
    | { readonly ok: false; readonly error: CallTransportError }
  > => {
    if (closed) return { ok: false, error: { kind: 'failed', error: 'The call is closed.' } }
    ensureSubscribed()
    while (pendingAborts.size > 0) await Promise.all([...pendingAborts])
    if (closed) return { ok: false, error: { kind: 'failed', error: 'The call is closed.' } }
    const state: ReplyState = {
      turn: record.turn,
      record,
      runId: null,
      queue: createQueue<ReplyEvent>(),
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
      segmenter: createReplySpeech(),
      sentences: [],
      speechRunning: false,
      replyDone: false,
      waitingFor: null,
      turnDone: false,
    }
    const previous = activeReply
    if (previous && !previous.finished) previous.queue.end()
    activeReply = state
    record.reply = state
    if (interruptedTurns.has(record.turn)) {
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
      return {
        ok: false,
        error: {
          kind: looksDisconnected(message) ? 'disconnected' : 'send-failed',
          error: message,
        },
      }
    }
    if (!result.ok) {
      state.sendSettled = true
      settleAbortGate(state, null)
      if (activeReply === state) activeReply = null
      return {
        ok: false,
        error: {
          kind: looksDisconnected(result.error) ? 'disconnected' : 'send-failed',
          error: result.error,
        },
      }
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
    return { ok: true, state, streamed: state.queue.iterable }
  }

  const runReply = async (record: LegacyTurn, text: string): Promise<void> => {
    const sent = await beginReply(record, text)
    if (closed) return
    if (!sent.ok) {
      if (!record.interrupted) emitFatal(record.turn, sent.error)
      return
    }
    await consumeReply(record, sent.state, sent.streamed)
  }

  const completeTurn = (record: LegacyTurn) => {
    if (closed || record.cancelled || record.interrupted || record.sent) return
    if (record.parts.length === 0) return
    if (record.parts.some((part) => part.cancelled || part.text === null)) return
    const text = record.parts
      .map((part) => part.text ?? '')
      .filter((part) => part !== '')
      .join(' ')
    if (!text) {
      record.parts = []
      record.activePart = null
      record.sent = true
      turns.delete(record.turn)
      void emit({ kind: 'turn-done', turn: record.turn, waitingFor: null })
      return
    }
    record.sent = true
    void (async () => {
      await emit({ kind: 'transcript', turn: record.turn, text, final: true })
      if (closed) return
      await runReply(record, text)
    })()
  }

  const finishPart = async (record: LegacyTurn, part: LegacyPart): Promise<void> => {
    if (part.cancelled || part.finishing || closed) return
    const session = part.session
    if (!session) return
    part.finishing = true
    let result:
      | { readonly ok: true; readonly text: string }
      | { readonly ok: false; readonly failure: SttSessionFailure }
    try {
      result = await session.finish()
    } catch (error) {
      result = { ok: false, failure: { kind: 'failed', error: errorMessage(error) } }
    }
    activeTranscripts.delete(session)
    if (part.cancelled || closed || record.cancelled || record.interrupted) return
    if (!result.ok) {
      const error = errorFromSttFailure(result.failure)
      if (error.kind === 'failed' && error.error === 'The transcription was cancelled.') return
      failPart(record, part, error)
      return
    }
    part.text = result.text.trim()
    completeTurn(record)
  }

  const openPart = async (record: LegacyTurn, part: LegacyPart): Promise<void> => {
    if (closed || part.cancelled || record.cancelled || record.interrupted) return
    let opened: Awaited<ReturnType<typeof openSttSession>>
    try {
      opened = await openSttSession(
        { api: voice, device },
        {
          onPartial: (text) => {
            if (closed || part.cancelled || record.cancelled || record.interrupted) return
            if (record.sent || record.activePart !== part) return
            void emit({ kind: 'transcript', turn: record.turn, text, final: false })
          },
          onFailure: (cause) => {
            failPart(record, part, errorFromSttFailure(cause))
          },
        },
      )
    } catch (error) {
      failPart(record, part, { kind: 'stt-failed', error: errorMessage(error) })
      return
    }
    if (part.cancelled || closed || record.cancelled || record.interrupted) {
      if (opened.ok) opened.session.cancel()
      return
    }
    if (!opened.ok) {
      failPart(record, part, errorFromSttFailure(opened.failure))
      return
    }
    part.session = opened.session
    activeTranscripts.add(opened.session)
    const buffered = part.buffer.splice(0)
    for (const chunk of buffered) opened.session.push(chunk)
    if (part.ended) void finishPart(record, part)
  }

  const open = async (): Promise<CallTransportResult<void>> => {
    if (closed) return { ok: false, error: { kind: 'failed', error: 'The call is closed.' } }
    let status: VoiceResult<VoiceStatus>
    try {
      status = await voice.status()
    } catch (error) {
      return { ok: false, error: { kind: 'failed', error: errorMessage(error) } }
    }
    if (closed) return { ok: false, error: { kind: 'failed', error: 'The call is closed.' } }
    if (!status.ok) return { ok: false, error: statusError(status) }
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
      if (notice) return { ok: false, error: { kind: 'no-stt', notice } }
    }
    const ttsNotice = unreadyNotice(status.value.tts ?? [])
    if (ttsNotice) return { ok: false, error: { kind: 'no-tts', notice: ttsNotice } }
    let allowed = false
    try {
      allowed = await voice.microphone()
    } catch {
      allowed = false
    }
    if (!allowed) return { ok: false, error: { kind: 'microphone' } }
    if (closed) return { ok: false, error: { kind: 'failed', error: 'The call is closed.' } }
    ensureSubscribed()
    watchConnection()
    return { ok: true, value: undefined }
  }

  const canContinue = (turn: CallTurnId): boolean => {
    if (closed) return false
    const record = turns.get(turn)
    if (!record || record.cancelled || record.interrupted || record.sent) return false
    return record.parts.some((part) => !part.cancelled)
  }

  const startTurn = (turn: CallTurnId): void => {
    if (closed) return
    let record = turns.get(turn)
    if (!record || record.sent || record.cancelled || record.interrupted) {
      record = {
        turn,
        parts: [],
        activePart: null,
        sent: false,
        cancelled: false,
        interrupted: false,
        reply: null,
      }
      turns.set(turn, record)
    }
    const part: LegacyPart = {
      buffer: [],
      session: null,
      text: null,
      ended: false,
      cancelled: false,
      finishing: false,
    }
    record.parts.push(part)
    record.activePart = part
    void openPart(record, part)
  }

  const pushAudio = (turn: CallTurnId, audio: Uint8Array): void => {
    if (closed) return
    const record = turns.get(turn)
    const part = record?.activePart
    if (!record || !part || part.cancelled || record.cancelled || record.interrupted) return
    if (part.ended) return
    if (part.session) part.session.push(audio)
    else part.buffer.push(audio)
  }

  const endTurn = (turn: CallTurnId): void => {
    if (closed) return
    const record = turns.get(turn)
    const part = record?.activePart
    if (!record || !part || part.cancelled || part.ended) return
    if (record.cancelled || record.interrupted) return
    part.ended = true
    if (part.session) void finishPart(record, part)
  }

  const cancelTurn = (turn: CallTurnId): void => {
    if (closed) return
    const record = turns.get(turn)
    if (!record || record.sent) return
    record.cancelled = true
    for (const part of record.parts) cancelPart(part)
    record.parts = []
    record.activePart = null
    turns.delete(turn)
  }

  const interrupt = async (turn: CallTurnId): Promise<void> => {
    if (interruptedTurns.has(turn)) return
    interruptedTurns.add(turn)
    const record = turns.get(turn)
    if (record) {
      record.interrupted = true
      if (!record.sent) {
        record.cancelled = true
        for (const part of record.parts) cancelPart(part)
        record.parts = []
        record.activePart = null
        turns.delete(turn)
      }
    }
    releaseDrains(turn)
    const sessions = speechSessions.get(turn)
    if (sessions) for (const session of sessions) session.cancel()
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

  const speechDrained = (turn: CallTurnId): void => {
    const list = drainWaiters.get(turn)
    if (!list) return
    const gate = list.shift()
    if (list.length === 0) drainWaiters.delete(turn)
    gate?.resolve()
  }

  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    stream.end()
    const stopListening = unsubscribe
    unsubscribe = null
    subscribed = false
    stopListening?.()
    const stopWatching = stopConnection
    stopConnection = null
    watchingConnection = false
    stopWatching?.()
    for (const record of turns.values()) {
      record.cancelled = true
      for (const part of record.parts) cancelPart(part)
      record.parts = []
      record.activePart = null
    }
    turns.clear()
    for (const session of activeTranscripts) session.cancel()
    activeTranscripts.clear()
    for (const sessions of speechSessions.values()) {
      for (const session of sessions) session.cancel()
    }
    speechSessions.clear()
    for (const list of drainWaiters.values()) {
      for (const gate of list) gate.resolve()
    }
    drainWaiters.clear()
    const reply = activeReply
    activeReply = null
    reply?.queue.end()
    interruptedTurns.clear()
  }

  return {
    open,
    events: () => stream.iterable,
    canContinue,
    startTurn,
    pushAudio,
    endTurn,
    cancelTurn,
    interrupt,
    speechDrained,
    close,
  }
}
