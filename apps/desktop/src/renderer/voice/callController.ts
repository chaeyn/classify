import type { VoiceCallMode } from '../../shared/voice'
import { MicrophoneUnavailableError, type VoiceCapture, type VoiceRecording } from './capture'
import {
  CALL_IDLE,
  callReducer,
  type CallEvent,
  type CallFailure,
  type CallState,
} from './callMachine'
import { createCallMicrophone, type CallMicrophone } from './callMicrophone'
import {
  CALL_DISCONNECTED_ERROR,
  failureFromTransportError,
  type CallTransport,
  type CallTransportEvent,
  type CallTransportResult,
  type CallTurnId,
} from './callTransport'
import { pcmToSamples } from './pcm'
import type { SpeechOutput, SpeechPlayback } from './speaker'
import { createVad, VAD_DEFAULTS, type Vad, type VadConfig } from './vad'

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
  start(mode?: VoiceCallMode): Promise<void>
  end(): Promise<void>
  mute(muted: boolean): void
  toggleMute(): void
  getLatency(): CallLatency | null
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

type RunContext = {
  readonly run: number
  readonly transport: CallTransport
  readonly vad: Vad
  readonly mic: CallMicrophone
  readonly requestedMode: VoiceCallMode
  readonly vadFrameBytes: number
  vadCarryBytes: number
  recording: VoiceRecording | null
  playback: SpeechPlayback | null
  turnOpen: boolean
  readonly endOfSpeechAt: Map<CallTurnId, number>
  readonly firstAudio: Set<CallTurnId>
  readonly speechRates: Map<CallTurnId, number>
  readonly uncommitted: Set<CallTurnId>
  readonly unfinished: Set<CallTurnId>
  workingWait: symbol | null
  turnStop: StopSignal
  released: boolean
  teardownPromise: Promise<void> | null
}

const SYSTEM_CLOCK: CallClock = { now: () => Date.now() }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createCallController(deps: CallControllerDeps): CallController {
  const clock = deps.clock ?? SYSTEM_CLOCK
  const vadConfig: VadConfig = { ...VAD_DEFAULTS, ...deps.vad }
  const vadFrameBytes =
    Math.max(1, Math.round((vadConfig.sampleRate * vadConfig.frameMs) / 1_000)) * 2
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

  function turnCurrent(ctx: RunContext, turn: CallTurnId): boolean {
    return currentRun === ctx && state.phase !== 'idle' && state.turn === turn
  }

  function syncMicMode(ctx: RunContext, mode: VoiceCallMode): void {
    if (ctx.mic.mode === mode) return
    if (mode === 'duplex') {
      ctx.mic.setMode('duplex', { turn: state.turn, turnOpen: ctx.turnOpen })
      return
    }
    const open = ctx.turnOpen
    const carry = open ? Math.floor(ctx.vadCarryBytes / 2) : 0
    ctx.mic.setMode('default', { turn: state.turn, turnOpen: open, carrySamples: carry })
  }

  function handleMode(ctx: RunContext, mode: VoiceCallMode): void {
    dispatch({ type: 'mode', run: ctx.run, mode })
    syncMicMode(ctx, mode)
  }

  function handleFallback(ctx: RunContext, event: CallTransportEvent & { kind: 'fallback' }): void {
    dispatch({
      type: 'fallback',
      run: ctx.run,
      reason: event.reason,
      message: event.message,
    })
    syncMicMode(ctx, 'default')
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

  function teardown(ctx: RunContext): Promise<void> {
    if (ctx.teardownPromise) return ctx.teardownPromise
    ctx.teardownPromise = (async () => {
      const recording = ctx.recording
      ctx.recording = null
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
    ctx.turnOpen = false
    ctx.turnStop.resolve()
    stopPlayback(ctx)
    dispatch({ type: 'failed', run: ctx.run, failure })
    void teardown(ctx)
  }

  function markCommitted(ctx: RunContext, turn: CallTurnId): void {
    ctx.uncommitted.delete(turn)
  }

  function markAnswered(ctx: RunContext, turn: CallTurnId): void {
    if (ctx.mic.mode !== 'duplex') markCommitted(ctx, turn)
  }

  function handleTranscript(ctx: RunContext, event: CallTransportEvent & { kind: 'transcript' }) {
    if (!turnCurrent(ctx, event.turn)) return
    if (event.final) {
      dispatch({ type: 'transcript', run: ctx.run, turn: event.turn, text: event.text })
    } else {
      dispatch({ type: 'partial', run: ctx.run, turn: event.turn, text: event.text })
    }
  }

  function handlePhase(ctx: RunContext, event: CallTransportEvent & { kind: 'phase' }) {
    if (!turnCurrent(ctx, event.turn)) return
    ctx.workingWait = null
    if (event.phase === 'speaking') {
      markAnswered(ctx, event.turn)
      dispatch({ type: 'speaking', run: ctx.run, turn: event.turn })
    } else if (event.phase === 'working') {
      markCommitted(ctx, event.turn)
      showWorkingAfterPlayback(ctx, event.turn)
    }
  }

  function showWorkingAfterPlayback(ctx: RunContext, turn: CallTurnId): void {
    const wait = Symbol('working')
    ctx.workingWait = wait
    const drained = ctx.playback
      ? Promise.race([ctx.playback.drain(), ctx.turnStop.promise])
      : Promise.resolve()
    void drained.then(() => {
      if (ctx.workingWait !== wait || !turnCurrent(ctx, turn)) return
      ctx.workingWait = null
      dispatch({ type: 'working', run: ctx.run, turn })
    })
  }

  function handleSpeechAudio(
    ctx: RunContext,
    event: CallTransportEvent & { kind: 'speech-audio' },
  ): void {
    if (!turnCurrent(ctx, event.turn)) return
    const rate = ctx.speechRates.get(event.turn)
    if (rate === undefined) return
    markAnswered(ctx, event.turn)
    if (event.audio.byteLength === 0) return
    const playback = ensurePlayback(ctx)
    playback.play(pcmToSamples(event.audio), rate)
    if (!ctx.firstAudio.has(event.turn)) {
      ctx.firstAudio.add(event.turn)
      const endAt = ctx.endOfSpeechAt.get(event.turn)
      if (endAt !== undefined) {
        const firstAudioAt = clock.now()
        latestLatency = {
          run: ctx.run,
          turn: event.turn,
          endOfSpeechAt: endAt,
          firstAudioAt,
          endToFirstAudioMs: firstAudioAt - endAt,
        }
      }
    }
    if (state.phase === 'thinking' || state.phase === 'listening' || state.phase === 'working') {
      dispatch({ type: 'speaking', run: ctx.run, turn: event.turn })
    }
  }

  function handleSpeechEnd(
    ctx: RunContext,
    event: CallTransportEvent & { kind: 'speech-end' },
  ): void {
    if (!turnCurrent(ctx, event.turn)) return
    const playback = ctx.playback
    const stop = ctx.turnStop.promise
    const drained = playback ? Promise.race([playback.drain(), stop]) : Promise.resolve()
    void drained.then(() => {
      ctx.transport.speechDrained(event.turn)
    })
  }

  function finishTurnDone(
    ctx: RunContext,
    event: CallTransportEvent & { kind: 'turn-done' },
    stop: StopSignal,
  ): void {
    const playback = ctx.playback
    const drained = playback ? Promise.race([playback.drain(), stop.promise]) : Promise.resolve()
    void drained.then(() => {
      if (currentRun !== ctx || state.phase === 'idle' || state.run !== ctx.run) return
      if (ctx.turnStop !== stop || state.turn !== event.turn) return
      dispatch({
        type: 'reply-done',
        run: ctx.run,
        turn: event.turn,
        waitingFor: event.waitingFor,
      })
    })
  }

  function handleTurnDone(
    ctx: RunContext,
    event: CallTransportEvent & { kind: 'turn-done' },
  ): void {
    if (currentRun !== ctx || state.phase === 'idle' || state.run !== ctx.run) return
    ctx.unfinished.delete(event.turn)
    if (event.mergedInto !== undefined) return
    ctx.uncommitted.delete(event.turn)
    if (event.turn !== state.turn) {
      dispatch({
        type: 'waiting',
        run: ctx.run,
        turn: event.turn,
        waitingFor: event.waitingFor,
      })
      return
    }
    ctx.workingWait = null
    finishTurnDone(ctx, event, ctx.turnStop)
  }

  function handleError(ctx: RunContext, event: CallTransportEvent & { kind: 'error' }) {
    if (event.fatal) {
      failCall(ctx, failureFromTransportError(event.error))
      return
    }
    if (state.phase === 'idle' || state.phase === 'starting') return
    if (event.turn !== null && event.turn !== state.turn) return
    dispatch({
      type: 'turn-error',
      run: ctx.run,
      turn: event.turn ?? state.turn,
      failure: failureFromTransportError(event.error),
    })
  }

  function handleEvent(ctx: RunContext, event: CallTransportEvent): void {
    if (currentRun !== ctx) return
    switch (event.kind) {
      case 'prepare':
        dispatch({
          type: 'prepare',
          run: ctx.run,
          phase: event.phase,
          ...(event.reason === undefined ? {} : { reason: event.reason }),
        })
        return
      case 'mode':
        handleMode(ctx, event.mode)
        return
      case 'fallback':
        handleFallback(ctx, event)
        return
      case 'transcript':
        handleTranscript(ctx, event)
        return
      case 'phase':
        handlePhase(ctx, event)
        return
      case 'reply':
        markAnswered(ctx, event.turn)
        if (turnCurrent(ctx, event.turn)) {
          dispatch({
            type: 'reply',
            run: ctx.run,
            turn: event.turn,
            text: event.text,
          })
        }
        return
      case 'reply-reset':
        markAnswered(ctx, event.turn)
        if (turnCurrent(ctx, event.turn)) {
          dispatch({ type: 'reply-reset', run: ctx.run, turn: event.turn })
        }
        return
      case 'speech-start':
        markAnswered(ctx, event.turn)
        ctx.speechRates.set(event.turn, event.rate)
        return
      case 'speech-audio':
        handleSpeechAudio(ctx, event)
        return
      case 'speech-end':
        handleSpeechEnd(ctx, event)
        return
      case 'turn-done':
        handleTurnDone(ctx, event)
        return
      case 'error':
        handleError(ctx, event)
        return
      case 'disconnected':
        failCall(ctx, { kind: 'disconnected', error: CALL_DISCONNECTED_ERROR })
        return
    }
  }

  function startEvents(ctx: RunContext): void {
    void (async () => {
      try {
        for await (const event of ctx.transport.events()) {
          if (currentRun !== ctx) break
          handleEvent(ctx, event)
        }
      } catch (error) {
        if (currentRun === ctx && state.phase !== 'idle') {
          failCall(ctx, { kind: 'failed', error: errorMessage(error) })
        }
      }
    })()
  }

  function startNewTurn(ctx: RunContext, turn: CallTurnId, audio: Uint8Array): void {
    ctx.turnOpen = true
    ctx.uncommitted.add(turn)
    ctx.unfinished.add(turn)
    ctx.mic.sendStart(turn, audio)
  }

  function handleVadStart(ctx: RunContext, audio: Uint8Array): void {
    if (currentRun !== ctx || state.phase === 'idle' || state.muted) return
    if (state.phase === 'listening') {
      const oldTurn = state.turn
      const turn = oldTurn + 1
      if (!dispatch({ type: 'utterance', run: ctx.run, turn })) return
      ctx.turnStop.resolve()
      ctx.turnStop = createStopSignal()
      if (ctx.unfinished.has(oldTurn)) {
        stopPlayback(ctx)
        void ctx.transport.interrupt(oldTurn).catch(() => undefined)
      }
      startNewTurn(ctx, turn, audio)
      return
    }
    if (state.phase === 'thinking' && ctx.transport.canContinue(state.turn)) {
      const turn = state.turn
      if (!dispatch({ type: 'continuation', run: ctx.run, turn })) return
      startNewTurn(ctx, turn, audio)
      return
    }
    if (state.phase !== 'thinking' && state.phase !== 'speaking' && state.phase !== 'working') {
      return
    }
    const oldTurn = state.turn
    const turn = oldTurn + 1
    ctx.turnStop.resolve()
    ctx.turnStop = createStopSignal()
    stopPlayback(ctx)
    void ctx.transport.interrupt(oldTurn).catch(() => undefined)
    if (!dispatch({ type: 'barge-in', run: ctx.run, turn })) return
    startNewTurn(ctx, turn, audio)
  }

  function turnCanContinue(ctx: RunContext): boolean {
    return state.phase === 'listening' || ctx.requestedMode === 'duplex'
  }

  function handleSpeechEndVad(ctx: RunContext): void {
    if (currentRun !== ctx || !turnCanContinue(ctx) || state.muted) return
    if (!ctx.turnOpen) return
    const turn = state.turn
    ctx.turnOpen = false
    ctx.endOfSpeechAt.set(turn, clock.now())
    const ended = dispatch({ type: 'end-of-speech', run: ctx.run, turn })
    if (!ended && ctx.requestedMode !== 'duplex') return
    ctx.transport.endTurn(turn)
  }

  function onAudio(ctx: RunContext, chunk: Uint8Array): void {
    if (currentRun !== ctx || state.phase === 'idle' || state.phase === 'starting') {
      return
    }
    if (ctx.requestedMode === 'duplex' && state.mode === undefined) return
    ctx.mic.capture(chunk)
    if (state.muted) return
    ctx.vadCarryBytes = (ctx.vadCarryBytes + chunk.byteLength) % ctx.vadFrameBytes
    const events = ctx.vad.push(chunk)
    for (const [index, event] of events.entries()) {
      if (event.type === 'start') {
        const sentAfter = events
          .slice(index + 1)
          .reduce(
            (sum, later) => sum + (later.type === 'audio' ? later.audio.byteLength : 0),
            ctx.vadCarryBytes,
          )
        ctx.mic.setSentAfterStart(sentAfter)
        handleVadStart(ctx, event.audio)
      } else if (event.type === 'audio') {
        if (ctx.turnOpen && turnCanContinue(ctx) && event.audio.byteLength > 0) {
          ctx.mic.sendAudio(state.turn, event.audio)
        }
      } else {
        handleSpeechEndVad(ctx)
      }
    }
  }

  async function start(mode: VoiceCallMode = 'default'): Promise<void> {
    if (state.phase !== 'idle') return
    deps.claimAudio?.()
    audioClaimed = true
    if (!dispatch({ type: 'start', at: clock.now() })) return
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
      mic: createCallMicrophone(transport),
      requestedMode: mode,
      vadFrameBytes,
      vadCarryBytes: 0,
      recording: null,
      playback: null,
      turnOpen: false,
      endOfSpeechAt: new Map(),
      firstAudio: new Set(),
      speechRates: new Map(),
      uncommitted: new Set(),
      unfinished: new Set(),
      workingWait: null,
      turnStop: createStopSignal(),
      released: false,
      teardownPromise: null,
    }
    currentRun = ctx
    startEvents(ctx)
    let opened: CallTransportResult<void>
    try {
      opened = mode === 'duplex' ? await transport.open('duplex') : await transport.open()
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
      ctx.turnOpen = false
      ctx.turnStop.resolve()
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
    ctx.mic.setMuted(muted)
    ctx.vad.reset()
    ctx.vadCarryBytes = 0
    if (!muted) return
    const turns = [...ctx.uncommitted].sort((left, right) => left - right)
    for (const turn of turns) ctx.transport.cancelTurn(turn)
    if (ctx.uncommitted.has(state.turn)) ctx.turnOpen = false
    if (
      ctx.uncommitted.has(state.turn) &&
      (state.phase === 'listening' || state.phase === 'thinking')
    ) {
      ctx.turnOpen = false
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
