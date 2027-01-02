import { MicrophoneUnavailableError, type VoiceCapture, type VoiceRecording } from './capture'
import {
  CALL_IDLE,
  callReducer,
  type CallEvent,
  type CallFailure,
  type CallState,
  type CallWaitingFor,
} from './callMachine'
import {
  CALL_DISCONNECTED_ERROR,
  failureFromTransportError,
  type CallReplyEvent,
  type CallSpeech,
  type CallTranscript,
  type CallTransport,
  type CallTransportResult,
} from './callTransport'
import { pcmToSamples } from './pcm'
import { createReplySpeech, type ReplySpeech } from './replySpeech'
import type { SpeechOutput, SpeechPlayback } from './speaker'
import { createVad, type Vad, type VadConfig } from './vad'

export const CALL_CHUNK_SAMPLES = 1_024

export type CallClock = { now(): number }

type CallLatency = {
  readonly run: number
  readonly turn: number
  readonly endOfSpeechAt: number
  readonly firstAudioAt: number
  readonly endToFirstAudioMs: number
}

export type CallControllerDeps = {
  readonly createTransport: () => CallTransport
  readonly capture: VoiceCapture
  readonly output: SpeechOutput
  readonly clock?: CallClock
  readonly vad?: Partial<VadConfig>
  readonly claimAudio?: () => void
  readonly releaseAudio?: () => void
}

export type CallController = {
  getState(): CallState
  subscribe(listener: () => void): () => void
  start(): Promise<void>
  end(): Promise<void>
  mute(muted: boolean): void
  toggleMute(): void
  getLatency(): CallLatency | null
}

type Utterance = {
  readonly run: number
  readonly turn: number
  readonly buffer: Uint8Array[]
  transcript: CallTranscript | null
  transcriptText: string | null
  ended: boolean
  cancelled: boolean
  finishing: boolean
  endOfSpeechAt: number | null
}

type StopSignal = {
  readonly promise: Promise<void>
  resolve(): void
}

function createStopSignal(): StopSignal {
  let finish: () => void = () => undefined
  const promise = new Promise<void>((resolve) => {
    finish = resolve
  })
  let done = false
  return {
    promise,
    resolve() {
      if (done) return
      done = true
      finish()
    },
  }
}

type TurnRun = {
  readonly ctx: RunContext
  readonly run: number
  readonly turn: number
  readonly endOfSpeechAt: number | null
  readonly segmenter: ReplySpeech
  readonly sentences: string[]
  speechRunning: boolean
  replyDone: boolean
  waitingFor: CallWaitingFor | null
  finished: boolean
  firstAudio: boolean
  readonly stopped: StopSignal
}

type RunContext = {
  readonly run: number
  readonly transport: CallTransport
  readonly vad: Vad
  recording: VoiceRecording | null
  playback: SpeechPlayback | null
  activeUtterance: Utterance | null
  turnParts: Utterance[]
  activeTurnRun: TurnRun | null
  sentTurn: number | null
  stopDisconnect: (() => void) | null
  released: boolean
  teardownPromise: Promise<void> | null
}

const SYSTEM_CLOCK: CallClock = { now: () => Date.now() }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createCallController(deps: CallControllerDeps): CallController {
  const clock = deps.clock ?? SYSTEM_CLOCK
  let state: CallState = CALL_IDLE
  let currentRun: RunContext | null = null
  let latestLatency: CallLatency | null = null
  let audioClaimed = false
  const listeners = new Set<() => void>()

  function releaseAudioIfIdle(): void {
    if (currentRun !== null || !audioClaimed) return
    audioClaimed = false
    deps.releaseAudio?.()
  }

  function emit(): void {
    for (const listener of listeners) listener()
  }

  function syncVadMode(): void {
    const ctx = currentRun
    if (!ctx || state.phase === 'idle') return
    ctx.vad.setMode(state.phase === 'speaking' ? 'barge-in' : 'listen')
  }

  function dispatch(event: CallEvent): boolean {
    const before = state
    const next = callReducer(state, event)
    if (next === before) return false
    state = next
    syncVadMode()
    emit()
    return true
  }

  function turnCurrent(run: number, turn: number): boolean {
    return state.run === run && state.phase !== 'idle' && state.turn === turn
  }

  function turnActive(turnRun: TurnRun): boolean {
    return currentRun === turnRun.ctx && turnCurrent(turnRun.run, turnRun.turn)
  }

  function stopPlayback(ctx: RunContext): void {
    const playback = ctx.playback
    ctx.playback = null
    playback?.stop()
  }

  function ensurePlayback(ctx: RunContext): SpeechPlayback {
    ctx.playback ??= deps.output.open()
    return ctx.playback
  }

  function invalidateTurnRun(ctx: RunContext): void {
    const turnRun = ctx.activeTurnRun
    ctx.activeTurnRun = null
    turnRun?.stopped.resolve()
  }

  function cancelPart(utterance: Utterance): void {
    utterance.cancelled = true
    const transcript = utterance.transcript
    utterance.transcript = null
    transcript?.cancel()
  }

  function cancelCurrentTurn(ctx: RunContext): void {
    const parts = ctx.turnParts
    ctx.turnParts = []
    ctx.activeUtterance = null
    for (const part of parts) cancelPart(part)
  }

  function teardown(ctx: RunContext): Promise<void> {
    if (ctx.teardownPromise) return ctx.teardownPromise
    ctx.teardownPromise = (async () => {
      const recording = ctx.recording
      ctx.recording = null
      const stopDisconnect = ctx.stopDisconnect
      ctx.stopDisconnect = null
      stopDisconnect?.()
      cancelCurrentTurn(ctx)
      const stopping = recording?.stop()
      if (stopping) await stopping.catch(() => undefined)
      await ctx.transport.close().catch(() => undefined)
      ctx.released = true
      releaseAudioIfIdle()
    })()
    return ctx.teardownPromise
  }

  function failCall(ctx: RunContext, failure: CallFailure): void {
    if (currentRun !== ctx || state.phase === 'idle') return
    currentRun = null
    cancelCurrentTurn(ctx)
    invalidateTurnRun(ctx)
    stopPlayback(ctx)
    dispatch({ type: 'failed', run: ctx.run, failure })
    void teardown(ctx)
  }

  function startUtterance(
    ctx: RunContext,
    turn: number,
    audio: Uint8Array,
    continuation = false,
  ): void {
    const utterance: Utterance = {
      run: ctx.run,
      turn,
      buffer: [audio],
      transcript: null,
      transcriptText: null,
      ended: false,
      cancelled: false,
      finishing: false,
      endOfSpeechAt: null,
    }
    if (continuation) ctx.turnParts.push(utterance)
    else ctx.turnParts = [utterance]
    ctx.activeUtterance = utterance
    void openTranscript(ctx, utterance)
  }

  async function openTranscript(ctx: RunContext, utterance: Utterance): Promise<void> {
    let result: CallTransportResult<CallTranscript>
    try {
      result = await ctx.transport.transcribe(utterance.turn, {
        onPartial: (text) => {
          if (utterance.cancelled || ctx.activeUtterance !== utterance) return
          if (!turnCurrent(ctx.run, utterance.turn)) return
          if (state.phase !== 'listening' && state.phase !== 'thinking') return
          dispatch({ type: 'partial', run: ctx.run, turn: utterance.turn, text })
        },
        onError: (error) => {
          if (utterance.cancelled || ctx !== currentRun) return
          if (!turnCurrent(ctx.run, utterance.turn)) return
          if (ctx.sentTurn === utterance.turn) return
          failCall(ctx, failureFromTransportError(error))
        },
      })
    } catch (error) {
      result = { ok: false, error: { kind: 'stt-failed', error: errorMessage(error) } }
    }
    if (utterance.cancelled || ctx !== currentRun || !turnCurrent(ctx.run, utterance.turn)) {
      if (result.ok) result.value.cancel()
      return
    }
    if (!result.ok) {
      utterance.cancelled = true
      failCall(ctx, failureFromTransportError(result.error))
      return
    }
    utterance.transcript = result.value
    const buffered = utterance.buffer.splice(0)
    for (const chunk of buffered) result.value.push(chunk)
    if (utterance.ended) void finishUtterance(ctx, utterance)
  }

  function handleVadStart(ctx: RunContext, audio: Uint8Array): void {
    if (currentRun !== ctx || state.phase === 'idle' || state.muted) return
    if (state.phase === 'listening') {
      const turn = state.turn + 1
      if (!dispatch({ type: 'utterance', run: ctx.run, turn })) return
      startUtterance(ctx, turn, audio)
      return
    }
    if (state.phase === 'thinking' && ctx.sentTurn !== state.turn) {
      const pending = ctx.turnParts.some((part) => !part.cancelled)
      if (pending) {
        const turn = state.turn
        if (!dispatch({ type: 'continuation', run: ctx.run, turn })) return
        startUtterance(ctx, turn, audio, true)
        return
      }
    }
    if (state.phase !== 'thinking' && state.phase !== 'speaking') return
    const oldTurn = state.turn
    const turn = oldTurn + 1
    const previous = ctx.activeUtterance
    if (previous && !previous.cancelled) cancelPart(previous)
    stopPlayback(ctx)
    ctx.sentTurn = null
    invalidateTurnRun(ctx)
    void ctx.transport.interrupt(oldTurn).catch(() => undefined)
    if (!dispatch({ type: 'barge-in', run: ctx.run, turn })) return
    startUtterance(ctx, turn, audio)
  }

  function onAudio(ctx: RunContext, chunk: Uint8Array): void {
    if (currentRun !== ctx || state.phase === 'idle' || state.phase === 'starting' || state.muted) {
      return
    }
    const events = ctx.vad.push(chunk)
    for (const event of events) {
      if (event.type === 'start') {
        handleVadStart(ctx, event.audio)
      } else if (event.type === 'audio') {
        const utterance = ctx.activeUtterance
        if (
          utterance &&
          !utterance.cancelled &&
          !utterance.ended &&
          utterance.turn === state.turn
        ) {
          if (utterance.transcript) utterance.transcript.push(event.audio)
          else utterance.buffer.push(event.audio)
        }
      } else {
        handleSpeechEnd(ctx)
      }
    }
  }

  function handleSpeechEnd(ctx: RunContext): void {
    if (currentRun !== ctx || state.phase !== 'listening' || state.muted) return
    const utterance = ctx.activeUtterance
    if (!utterance || utterance.cancelled || utterance.ended) return
    if (!turnCurrent(ctx.run, utterance.turn)) return
    utterance.ended = true
    utterance.endOfSpeechAt = clock.now()
    dispatch({ type: 'end-of-speech', run: ctx.run, turn: utterance.turn })
    if (utterance.transcript) void finishUtterance(ctx, utterance)
  }

  function completeTurn(ctx: RunContext, turn: number): void {
    const parts = ctx.turnParts.filter((part) => part.turn === turn)
    if (parts.length === 0) return
    if (parts.some((part) => part.cancelled || part.transcriptText === null)) return
    const text = parts
      .map((part) => part.transcriptText ?? '')
      .filter((part) => part !== '')
      .join(' ')
    if (!text) {
      ctx.turnParts = []
      ctx.activeUtterance = null
      dispatch({ type: 'utterance-cancelled', run: ctx.run, turn })
      return
    }
    ctx.sentTurn = turn
    if (!dispatch({ type: 'transcript', run: ctx.run, turn, text })) return
    const last = parts[parts.length - 1]
    if (!last) return
    void sendUtterance(ctx, last, text)
  }

  async function finishUtterance(ctx: RunContext, utterance: Utterance): Promise<void> {
    if (utterance.cancelled || utterance.finishing) return
    const transcript = utterance.transcript
    if (!transcript) return
    utterance.finishing = true
    let result: CallTransportResult<string>
    try {
      result = await transcript.finish()
    } catch (error) {
      result = { ok: false, error: { kind: 'stt-failed', error: errorMessage(error) } }
    }
    if (utterance.cancelled || ctx !== currentRun) return
    if (!turnCurrent(ctx.run, utterance.turn)) return
    if (state.phase !== 'thinking' && state.phase !== 'listening') return
    if (!result.ok) {
      if (
        result.error.kind === 'failed' &&
        result.error.error === 'The transcription was cancelled.'
      ) {
        return
      }
      failCall(ctx, failureFromTransportError(result.error))
      return
    }
    utterance.transcriptText = result.value.trim()
    completeTurn(ctx, utterance.turn)
  }

  function maybeFinishTurn(turnRun: TurnRun): void {
    if (turnRun.finished || !turnRun.replyDone || turnRun.speechRunning) return
    if (turnRun.sentences.length > 0) return
    if (!turnActive(turnRun)) return
    turnRun.finished = true
    if (turnRun.ctx.activeTurnRun === turnRun) turnRun.ctx.activeTurnRun = null
    dispatch({
      type: 'reply-done',
      run: turnRun.run,
      turn: turnRun.turn,
      waitingFor: turnRun.waitingFor,
    })
  }

  function enqueueSentence(turnRun: TurnRun, sentence: string): void {
    if (!turnActive(turnRun)) return
    turnRun.sentences.push(sentence)
    if (!turnRun.speechRunning) void drainSpeech(turnRun)
  }

  async function drainSpeech(turnRun: TurnRun): Promise<void> {
    turnRun.speechRunning = true
    try {
      while (turnActive(turnRun) && turnRun.sentences.length > 0) {
        const sentence = turnRun.sentences.shift()
        if (sentence === undefined) break
        await speakSentence(turnRun, sentence)
      }
    } finally {
      turnRun.speechRunning = false
      maybeFinishTurn(turnRun)
    }
  }

  async function speakSentence(turnRun: TurnRun, sentence: string): Promise<void> {
    const { ctx, run, turn } = turnRun
    if (!turnActive(turnRun)) return
    let result: CallTransportResult<CallSpeech>
    try {
      result = await ctx.transport.speak(turn, sentence)
    } catch (error) {
      result = { ok: false, error: { kind: 'tts-failed', error: errorMessage(error) } }
    }
    if (!turnActive(turnRun)) return
    if (!result.ok) {
      failCall(ctx, failureFromTransportError(result.error))
      return
    }
    try {
      for await (const event of result.value) {
        if (!turnActive(turnRun)) return
        if (event.kind === 'failed') {
          failCall(ctx, failureFromTransportError(event.error))
          return
        }
        if (event.audio.byteLength === 0) continue
        const playback = ensurePlayback(ctx)
        const started = playback.play(pcmToSamples(event.audio), event.rate)
        if (!turnRun.firstAudio) {
          turnRun.firstAudio = true
          if (turnRun.endOfSpeechAt !== null) {
            const firstAudioAt = clock.now()
            latestLatency = {
              run,
              turn,
              endOfSpeechAt: turnRun.endOfSpeechAt,
              firstAudioAt,
              endToFirstAudioMs: firstAudioAt - turnRun.endOfSpeechAt,
            }
          }
        }
        if (state.phase === 'thinking') {
          dispatch({ type: 'speaking', run, turn })
        }
        if (!event.done) {
          await Promise.race([started, turnRun.stopped.promise])
          if (!turnActive(turnRun)) return
        }
      }
    } catch (error) {
      if (turnActive(turnRun)) {
        failCall(ctx, { kind: 'tts-failed', error: errorMessage(error) })
      }
      return
    }
    if (!turnActive(turnRun)) return
    const playback = ctx.playback
    if (playback) {
      await Promise.race([playback.drain(), turnRun.stopped.promise]).catch(() => undefined)
    }
  }

  async function consumeReply(
    turnRun: TurnRun,
    stream: AsyncIterable<CallReplyEvent>,
  ): Promise<void> {
    const { ctx } = turnRun
    try {
      for await (const event of stream) {
        if (!turnActive(turnRun)) return
        if (event.kind === 'text') {
          for (const sentence of turnRun.segmenter.push(event.text)) {
            enqueueSentence(turnRun, sentence)
          }
        } else if (event.kind === 'done') {
          turnRun.waitingFor = event.waitingFor
          for (const sentence of turnRun.segmenter.finish()) {
            enqueueSentence(turnRun, sentence)
          }
          turnRun.replyDone = true
          maybeFinishTurn(turnRun)
          return
        } else {
          failCall(ctx, failureFromTransportError(event.error))
          return
        }
      }
      if (!turnActive(turnRun)) return
      failCall(ctx, { kind: 'disconnected', error: 'The reply ended before it finished.' })
    } catch (error) {
      if (turnActive(turnRun)) failCall(ctx, { kind: 'failed', error: errorMessage(error) })
    }
  }

  async function sendUtterance(ctx: RunContext, utterance: Utterance, text: string): Promise<void> {
    const turnRun: TurnRun = {
      ctx,
      run: ctx.run,
      turn: utterance.turn,
      endOfSpeechAt: utterance.endOfSpeechAt,
      segmenter: createReplySpeech(),
      sentences: [],
      speechRunning: false,
      replyDone: false,
      waitingFor: null,
      finished: false,
      firstAudio: false,
      stopped: createStopSignal(),
    }
    ctx.activeTurnRun = turnRun
    let result: CallTransportResult<AsyncIterable<CallReplyEvent>>
    try {
      result = await ctx.transport.send(turnRun.turn, text)
    } catch (error) {
      result = { ok: false, error: { kind: 'send-failed', error: errorMessage(error) } }
    }
    if (!turnActive(turnRun)) return
    if (!result.ok) {
      failCall(ctx, failureFromTransportError(result.error))
      return
    }
    await consumeReply(turnRun, result.value)
  }

  async function start(): Promise<void> {
    if (state.phase !== 'idle') return
    deps.claimAudio?.()
    audioClaimed = true
    if (!dispatch({ type: 'start' })) return
    latestLatency = null
    const runId = state.run
    let transport: CallTransport
    try {
      transport = deps.createTransport()
    } catch (error) {
      dispatch({
        type: 'failed',
        run: runId,
        failure: { kind: 'failed', error: errorMessage(error) },
      })
      releaseAudioIfIdle()
      return
    }
    const ctx: RunContext = {
      run: runId,
      transport,
      vad: createVad(deps.vad),
      recording: null,
      playback: null,
      activeUtterance: null,
      turnParts: [],
      activeTurnRun: null,
      sentTurn: null,
      stopDisconnect: null,
      released: false,
      teardownPromise: null,
    }
    currentRun = ctx
    ctx.stopDisconnect = transport.onDisconnect(() => {
      if (currentRun !== ctx || state.phase === 'idle') return
      failCall(ctx, { kind: 'disconnected', error: CALL_DISCONNECTED_ERROR })
    })
    let opened: CallTransportResult<void>
    try {
      opened = await transport.open()
    } catch (error) {
      opened = { ok: false, error: { kind: 'failed', error: errorMessage(error) } }
    }
    if (currentRun !== ctx) return
    if (!opened.ok) {
      failCall(ctx, failureFromTransportError(opened.error))
      return
    }
    let recording: VoiceRecording
    try {
      recording = await deps.capture.start((chunk) => onAudio(ctx, chunk), {
        chunkSamples: CALL_CHUNK_SAMPLES,
      })
    } catch (error) {
      if (currentRun !== ctx) return
      failCall(
        ctx,
        error instanceof MicrophoneUnavailableError
          ? { kind: 'microphone' }
          : { kind: 'failed', error: errorMessage(error) },
      )
      return
    }
    if (currentRun !== ctx) {
      const stopping = recording.stop()
      void stopping.catch(() => undefined)
      return
    }
    ctx.recording = recording
    dispatch({ type: 'started', run: runId })
  }

  async function end(): Promise<void> {
    if (state.phase === 'idle') {
      if (state.failure !== null) dispatch({ type: 'end' })
      return
    }
    const ctx = currentRun
    currentRun = null
    if (ctx) {
      cancelCurrentTurn(ctx)
      invalidateTurnRun(ctx)
      stopPlayback(ctx)
      dispatch({ type: 'end' })
      await teardown(ctx)
      return
    }
    dispatch({ type: 'end' })
  }

  function mute(muted: boolean): void {
    const ctx = currentRun
    if (!ctx || state.phase === 'idle' || state.run !== ctx.run) return
    if (state.muted === muted) return
    if (!dispatch({ type: 'mute', run: ctx.run, muted })) return
    ctx.vad.reset()
    if (!muted) return
    if (
      ctx.turnParts.length > 0 &&
      ctx.sentTurn !== state.turn &&
      (state.phase === 'listening' || state.phase === 'thinking')
    ) {
      cancelCurrentTurn(ctx)
      dispatch({ type: 'utterance-cancelled', run: ctx.run, turn: state.turn })
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    start,
    end,
    mute,
    toggleMute: () => mute(!state.muted),
    getLatency: () => latestLatency,
  }
}
