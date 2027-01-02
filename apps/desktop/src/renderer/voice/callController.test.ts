import { describe, expect, it, vi } from 'vitest'
import { MicrophoneUnavailableError, type VoiceCapture, type VoiceRecording } from './capture'
import { createCallController, CALL_CHUNK_SAMPLES, type CallClock } from './callController'
import type {
  CallTransport,
  CallTransportError,
  CallTransportEvent,
  CallTransportResult,
  CallTurnId,
} from './callTransport'
import type { SpeechOutput } from './speaker'

const flush = async () => {
  for (let index = 0; index < 10; index += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

const FRAME_SAMPLES = 320
const FRAME_BYTES = FRAME_SAMPLES * 2

function toneFrame(amplitude: number, frequency = 440): Uint8Array {
  const bytes = new Uint8Array(FRAME_BYTES)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < FRAME_SAMPLES; index += 1) {
    const value = Math.sin((2 * Math.PI * frequency * index) / 16_000)
    view.setInt16(index * 2, Math.round(value * amplitude * 0x7fff), true)
  }
  return bytes
}

const SPEECH = toneFrame(0.5)
const BLEED = toneFrame(0.04, 300)
const QUIET = toneFrame(0.004)
const SILENCE = new Uint8Array(FRAME_BYTES)
const AUDIO = Uint8Array.of(0, 0x40)

function repeat(frame: Uint8Array, count: number): Uint8Array {
  const out = new Uint8Array(frame.byteLength * count)
  for (let index = 0; index < count; index += 1) out.set(frame, index * frame.byteLength)
  return out
}

function bytesOf(chunks: readonly Uint8Array[]): number {
  return chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
}

function asyncQueue<T>() {
  const values: T[] = []
  const waiters: ((result: IteratorResult<T>) => void)[] = []
  let ended = false
  const flushQueue = () => {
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
    push(value: T) {
      if (ended) return
      values.push(value)
      flushQueue()
    },
    end() {
      if (ended) return
      ended = true
      flushQueue()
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
    } as AsyncIterable<T>,
  }
}

function createFakeTransport() {
  let stream = asyncQueue<CallTransportEvent>()
  let continueTurns = new Set<CallTurnId>()
  const transport = {
    open: vi.fn<CallTransport['open']>(async () => ({ ok: true, value: undefined })),
    events: vi.fn<CallTransport['events']>(() => {
      stream = asyncQueue<CallTransportEvent>()
      return stream.iterable
    }),
    canContinue: vi.fn<CallTransport['canContinue']>((turn) => continueTurns.has(turn)),
    startTurn: vi.fn<CallTransport['startTurn']>(),
    pushAudio: vi.fn<CallTransport['pushAudio']>(),
    endTurn: vi.fn<CallTransport['endTurn']>(),
    cancelTurn: vi.fn<CallTransport['cancelTurn']>(),
    interrupt: vi.fn<CallTransport['interrupt']>(async () => undefined),
    speechDrained: vi.fn<CallTransport['speechDrained']>(),
    close: vi.fn<CallTransport['close']>(async () => {
      stream.end()
    }),
  } satisfies CallTransport
  return {
    transport,
    emit(event: CallTransportEvent) {
      stream.push(event)
    },
    disconnect() {
      stream.push({ kind: 'disconnected' })
    },
    setContinue(...turns: CallTurnId[]) {
      continueTurns = new Set(turns)
    },
    pushedFor(turn: CallTurnId): Uint8Array[] {
      return transport.pushAudio.mock.calls
        .filter(([value]) => value === turn)
        .map(([, audio]) => audio)
    },
    closed() {
      stream.end()
    },
  }
}

function createFakeCapture() {
  let listener: ((chunk: Uint8Array) => void) | null = null
  const stop = vi.fn(async () => {
    listener = null
  })
  const start = vi.fn<VoiceCapture['start']>(async (onAudio) => {
    listener = onAudio
    return { stop }
  })
  const capture: VoiceCapture = { start }
  return {
    capture,
    start,
    stop,
    emit(chunk: Uint8Array) {
      listener?.(chunk)
    },
  }
}

function createFakeOutput() {
  const plays: { samples: number[]; rate: number }[] = []
  const sources: { done: boolean; resolve(): void }[] = []
  let stops = 0
  const output: SpeechOutput = {
    open() {
      let last: Promise<void> = Promise.resolve()
      let stopped = false
      return {
        play(samples, rate) {
          const before = last
          let release: () => void = () => undefined
          const source = {
            done: false,
            resolve() {
              if (source.done) return
              source.done = true
              release()
            },
          }
          last = new Promise<void>((resolve) => {
            release = resolve
          })
          sources.push(source)
          plays.push({ samples: Array.from(samples), rate })
          if (stopped) source.resolve()
          return before
        },
        drain: () => (stopped ? Promise.resolve() : last),
        stop() {
          stopped = true
          stops += 1
          for (const source of sources) source.resolve()
        },
      }
    },
  }
  return {
    output,
    plays,
    finishAudio: () => {
      for (const source of sources) source.resolve()
    },
    stops: () => stops,
  }
}

function setup() {
  let fake = createFakeTransport()
  const capture = createFakeCapture()
  const output = createFakeOutput()
  let now = 1_000
  const clock: CallClock & { set(value: number): void } = {
    now: () => now,
    set(value) {
      now = value
    },
  }
  const claimAudio = vi.fn()
  const releaseAudio = vi.fn()
  const first = fake
  const controller = createCallController({
    createTransport: () => fake.transport,
    capture: capture.capture,
    output: output.output,
    clock,
    claimAudio,
    releaseAudio,
  })
  return {
    controller,
    get fake() {
      return fake
    },
    transport: first.transport,
    capture,
    output,
    clock,
    claimAudio,
    releaseAudio,
    refresh() {
      fake = createFakeTransport()
      return fake
    },
  }
}

type Harness = ReturnType<typeof setup>

function emitTurnDone(
  h: Harness,
  turn: CallTurnId,
  waitingFor: 'approval' | 'choice' | 'draft' | null = null,
  mergedInto?: CallTurnId,
) {
  h.fake.emit({
    kind: 'turn-done',
    turn,
    waitingFor,
    ...(mergedInto === undefined ? {} : { mergedInto }),
  })
}

function emitSpeech(
  h: Harness,
  turn: CallTurnId,
  options: { rate?: number; audio?: Uint8Array; end?: boolean } = {},
) {
  const rate = options.rate ?? 24_000
  const audio = options.audio ?? AUDIO
  h.fake.emit({ kind: 'speech-start', turn, rate })
  h.fake.emit({ kind: 'speech-audio', turn, audio })
  if (options.end !== false) h.fake.emit({ kind: 'speech-end', turn })
}

async function reachThinking(h: Harness, words = 'Hello bot') {
  await h.controller.start()
  h.capture.emit(repeat(SPEECH, 20))
  await flush()
  h.capture.emit(repeat(SILENCE, 36))
  await flush()
  h.fake.emit({ kind: 'transcript', turn: 1, text: words, final: true })
  await flush()
  return h.fake
}

async function reachSpeaking(h: Harness, words = 'Hello bot') {
  await reachThinking(h, words)
  emitSpeech(h, 1)
  await flush()
}

describe('voice call controller loop', () => {
  it('claims audio, listens, thinks, speaks, and returns to listening after drain with latency', async () => {
    const h = setup()
    await h.controller.start()
    expect(h.claimAudio).toHaveBeenCalledOnce()
    expect(h.capture.start).toHaveBeenCalledWith(expect.any(Function), {
      chunkSamples: CALL_CHUNK_SAMPLES,
    })
    expect(h.controller.getState().phase).toBe('listening')

    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 1 })
    expect(h.fake.transport.startTurn).toHaveBeenCalledExactlyOnceWith(1)
    expect(bytesOf(h.fake.pushedFor(1))).toBe(20 * FRAME_BYTES)
    h.fake.emit({ kind: 'transcript', turn: 1, text: 'Hel', final: false })
    await flush()
    expect(h.controller.getState().partial).toBe('Hel')

    h.clock.set(2_000)
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'thinking', partial: 'Hel' })
    expect(h.fake.transport.endTurn).toHaveBeenCalledExactlyOnceWith(1)
    expect(bytesOf(h.fake.pushedFor(1))).toBe(55 * FRAME_BYTES)

    h.fake.emit({ kind: 'transcript', turn: 1, text: 'Hello bot', final: true })
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'thinking', partial: 'Hello bot' })

    h.clock.set(2_150)
    emitSpeech(h, 1, { end: false })
    await flush()
    expect(h.controller.getState().phase).toBe('speaking')
    expect(h.output.plays).toEqual([{ samples: [0.5], rate: 24_000 }])
    expect(h.controller.getLatency()).toEqual({
      run: 1,
      turn: 1,
      endOfSpeechAt: 2_000,
      firstAudioAt: 2_150,
      endToFirstAudioMs: 150,
    })

    h.fake.emit({ kind: 'speech-end', turn: 1 })
    emitTurnDone(h, 1)
    await flush()
    expect(h.controller.getState().phase).toBe('speaking')
    h.output.finishAudio()
    await flush()
    expect(h.controller.getState()).toMatchObject({
      phase: 'listening',
      turn: 1,
      partial: '',
      waitingFor: null,
    })
  })

  it('shows the bot waiting for a card answer after the reply', async () => {
    const h = setup()
    await reachThinking(h)
    emitTurnDone(h, 1, 'approval')
    await flush()
    expect(h.controller.getState()).toMatchObject({
      phase: 'listening',
      waitingFor: 'approval',
    })
  })

  it('ignores an empty transcript and keeps listening without sending', async () => {
    const h = setup()
    await h.controller.start()
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    emitTurnDone(h, 1)
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 1, partial: '' })
  })

  it('does not show listening on turn done before playback drains', async () => {
    const h = setup()
    await reachThinking(h)
    emitSpeech(h, 1)
    await flush()
    expect(h.controller.getState().phase).toBe('speaking')
    h.output.finishAudio()
    await flush()
    expect(h.controller.getState().phase).toBe('speaking')
    h.fake.emit({ kind: 'speech-end', turn: 1 })
    emitTurnDone(h, 1)
    await flush()
    expect(h.controller.getState().phase).toBe('listening')
  })

  it('does not return to listening for a merged turn done', async () => {
    const h = setup()
    await reachThinking(h)
    emitTurnDone(h, 1, null, 2)
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'thinking', turn: 1 })
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
  })
})

describe('voice call barge-in', () => {
  it('interrupts thinking, keeps the pre-roll, and ignores late results from the old turn', async () => {
    const h = setup()
    await reachThinking(h)
    h.fake.emit({ kind: 'reply', turn: 1, text: 'Partial reply ' })
    await flush()
    expect(h.controller.getState().phase).toBe('thinking')

    h.capture.emit(repeat(QUIET, 20))
    h.capture.emit(repeat(SPEECH, 25))
    await flush()
    expect(h.fake.transport.interrupt).toHaveBeenCalledExactlyOnceWith(1)
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1], [2]])
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2, partial: '' })
    expect(bytesOf(h.fake.pushedFor(2))).toBe(40 * FRAME_BYTES)
    expect(h.fake.pushedFor(2)[0]?.byteLength).toBe(27 * FRAME_BYTES)

    h.fake.emit({ kind: 'transcript', turn: 1, text: 'Old partial', final: false })
    h.fake.emit({ kind: 'reply', turn: 1, text: 'Late sentence. ' })
    emitSpeech(h, 1)
    emitTurnDone(h, 1)
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2, partial: '' })
    expect(h.output.plays).toEqual([])
  })

  it('ignores the bot voice bleed while speaking but barges in on loud speech', async () => {
    const h = setup()
    await reachSpeaking(h)
    expect(h.controller.getState().phase).toBe('speaking')
    expect(h.output.plays).toHaveLength(1)

    h.capture.emit(repeat(BLEED, 30))
    await flush()
    expect(h.fake.transport.interrupt).not.toHaveBeenCalled()
    expect(h.controller.getState()).toMatchObject({ phase: 'speaking', turn: 1 })

    h.capture.emit(repeat(SPEECH, 25))
    await flush()
    expect(h.output.stops()).toBeGreaterThanOrEqual(1)
    expect(h.fake.transport.interrupt).toHaveBeenCalledExactlyOnceWith(1)
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1], [2]])
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
    expect(bytesOf(h.fake.pushedFor(2))).toBe(40 * FRAME_BYTES)
    expect(h.fake.pushedFor(2)[0]?.byteLength).toBe(33 * FRAME_BYTES)

    emitTurnDone(h, 1)
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
  })

  it('ignores a late speech result from before a barge-in', async () => {
    const h = setup()
    await reachThinking(h)
    h.fake.emit({ kind: 'reply', turn: 1, text: 'Sure. ' })
    emitSpeech(h, 1, { end: false })
    await flush()
    expect(h.controller.getState().phase).toBe('speaking')
    h.capture.emit(repeat(SPEECH, 25))
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
    expect(h.output.plays).toHaveLength(1)
    h.fake.emit({ kind: 'speech-audio', turn: 1, audio: Uint8Array.from([0x01, 0x40]) })
    h.fake.emit({ kind: 'speech-end', turn: 1 })
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
    expect(h.output.plays).toHaveLength(1)
  })

  it('keeps the stricter barge-in threshold while a handover notice still plays', async () => {
    const h = setup()
    await reachSpeaking(h)
    h.fake.emit({ kind: 'phase', turn: 1, phase: 'working' })
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'speaking', turn: 1 })
    h.capture.emit(repeat(BLEED, 30))
    await flush()
    expect(h.fake.transport.interrupt).not.toHaveBeenCalled()
    h.output.finishAudio()
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'working', turn: 1 })
  })

  it('does not show working after the turn has already finished', async () => {
    const h = setup()
    await reachSpeaking(h)
    h.fake.emit({ kind: 'phase', turn: 1, phase: 'working' })
    emitTurnDone(h, 1)
    await flush()
    h.output.finishAudio()
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 1 })
  })

  it('interrupts a reply that was committed before mute when the person speaks again', async () => {
    const h = setup()
    await reachThinking(h)
    h.controller.mute(true)
    expect(h.fake.transport.cancelTurn).toHaveBeenCalledExactlyOnceWith(1)
    expect(h.controller.getState().phase).toBe('listening')
    h.controller.mute(false)
    h.capture.emit(repeat(SPEECH, 25))
    await flush()
    expect(h.fake.transport.interrupt).toHaveBeenCalledExactlyOnceWith(1)
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1], [2]])
  })

  it('sends interrupt and a new turn together when barge-in arrives while working', async () => {
    const h = setup()
    await reachThinking(h)
    h.fake.emit({ kind: 'phase', turn: 1, phase: 'working' })
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'working', turn: 1 })
    h.capture.emit(repeat(SPEECH, 25))
    await flush()
    expect(h.fake.transport.interrupt).toHaveBeenCalledExactlyOnceWith(1)
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1], [2]])
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
    h.fake.emit({ kind: 'phase', turn: 1, phase: 'working' })
    h.fake.emit({ kind: 'reply', turn: 1, text: 'Late work result. ' })
    emitTurnDone(h, 1)
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
  })
})

describe('voice call utterance continuations', () => {
  it('reuses the turn number when the transport can continue', async () => {
    const h = setup()
    await h.controller.start()
    h.fake.setContinue(1)
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'thinking', turn: 1 })
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    expect(h.fake.transport.interrupt).not.toHaveBeenCalled()
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1], [1]])
    expect(h.fake.transport.endTurn).toHaveBeenCalledTimes(1)
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 1 })
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'thinking', turn: 1 })
  })
})

describe('voice call mute', () => {
  it('stops transcribing and sending while muted and resumes listening after unmute', async () => {
    const h = setup()
    await h.controller.start()
    h.capture.emit(repeat(SPEECH, 15))
    await flush()
    const before = bytesOf(h.fake.pushedFor(1))
    h.controller.mute(true)
    expect(h.fake.transport.cancelTurn).toHaveBeenCalledExactlyOnceWith(1)
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', muted: true, partial: '' })
    h.capture.emit(repeat(SPEECH, 20))
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', muted: true })
    expect(bytesOf(h.fake.pushedFor(1))).toBe(before)
    expect(h.fake.transport.endTurn).not.toHaveBeenCalled()
    expect(h.fake.transport.startTurn).toHaveBeenCalledTimes(1)

    h.controller.mute(false)
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', muted: false })
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    expect(h.controller.getState().turn).toBe(2)
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1], [2]])
  })

  it('cancels a transcription that is finishing when muted, and ignores its late text', async () => {
    const h = setup()
    await h.controller.start()
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    expect(h.controller.getState().phase).toBe('thinking')
    h.controller.mute(true)
    expect(h.fake.transport.cancelTurn).toHaveBeenCalledExactlyOnceWith(1)
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', muted: true })
    h.fake.emit({ kind: 'transcript', turn: 1, text: 'Late words', final: true })
    emitTurnDone(h, 1)
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', muted: true, partial: '' })
  })

  it('does not stop an already committed reply or let the mic barge in while muted', async () => {
    const h = setup()
    await reachSpeaking(h)
    h.controller.mute(true)
    expect(h.fake.transport.cancelTurn).not.toHaveBeenCalled()
    expect(h.controller.getState()).toMatchObject({ phase: 'speaking', muted: true })
    expect(h.output.stops()).toBe(0)
    h.capture.emit(repeat(SPEECH, 40))
    await flush()
    expect(h.fake.transport.interrupt).not.toHaveBeenCalled()
    expect(h.controller.getState()).toMatchObject({ phase: 'speaking', muted: true })
    h.output.finishAudio()
    emitTurnDone(h, 1)
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', muted: true })
    h.controller.toggleMute()
    expect(h.controller.getState().muted).toBe(false)
  })

  it('cancels every uncommitted turn lowest first, including a merged turn', async () => {
    const h = setup()
    await h.controller.start()
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    h.capture.emit(repeat(SPEECH, 25))
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
    emitTurnDone(h, 1, null, 2)
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
    h.controller.mute(true)
    expect(h.fake.transport.cancelTurn.mock.calls).toEqual([[1], [2]])
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2, muted: true })
  })

  it('keeps playing a committed reply that arrives after muting', async () => {
    const h = setup()
    await reachThinking(h)
    h.fake.emit({ kind: 'reply', turn: 1, text: 'Hi there. ' })
    emitSpeech(h, 1, { end: false })
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'speaking', muted: false })
    h.controller.mute(true)
    expect(h.fake.transport.cancelTurn).not.toHaveBeenCalled()
    h.fake.emit({ kind: 'speech-audio', turn: 1, audio: Uint8Array.from([0, 0x40]) })
    h.fake.emit({ kind: 'speech-end', turn: 1 })
    await flush()
    expect(h.output.plays).toHaveLength(2)
    h.output.finishAudio()
    emitTurnDone(h, 1)
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', muted: true })
  })
})

describe('voice call working state', () => {
  it('shows working while keeping the microphone listening', async () => {
    const h = setup()
    await reachThinking(h)
    h.fake.emit({ kind: 'phase', turn: 1, phase: 'working' })
    await flush()
    expect(h.controller.getState()).toMatchObject({
      phase: 'working',
      turn: 1,
      partial: '',
      waitingFor: null,
    })
    h.capture.emit(repeat(SPEECH, 25))
    await flush()
    expect(h.fake.transport.interrupt).toHaveBeenCalledExactlyOnceWith(1)
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1], [2]])
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
  })

  it('moves to speaking from working when result speech starts', async () => {
    const h = setup()
    await reachThinking(h)
    h.fake.emit({ kind: 'phase', turn: 1, phase: 'working' })
    await flush()
    h.fake.emit({ kind: 'phase', turn: 1, phase: 'speaking' })
    await flush()
    expect(h.controller.getState().phase).toBe('speaking')
  })
})

describe('voice call turn errors', () => {
  it('shows a non-fatal turn error without ending the call', async () => {
    const h = setup()
    await reachThinking(h)
    h.fake.emit({
      kind: 'error',
      turn: 1,
      error: { kind: 'stt-failed', error: 'engine stalled' },
      fatal: false,
    })
    await flush()
    expect(h.controller.getState()).toMatchObject({
      phase: 'thinking',
      turnError: { kind: 'stt-failed', error: 'engine stalled' },
    })
    emitTurnDone(h, 1)
    await flush()
    expect(h.controller.getState()).toMatchObject({
      phase: 'listening',
      turnError: { kind: 'stt-failed', error: 'engine stalled' },
    })
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2, turnError: null })
  })
})

describe('voice call disconnects', () => {
  const failure = { kind: 'disconnected', error: 'Classify Server is not connected.' }

  it('ends the call visibly and releases the mic when the connection drops in listening', async () => {
    const h = setup()
    await h.controller.start()
    h.capture.emit(repeat(SPEECH, 15))
    await flush()
    h.fake.disconnect()
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'idle', failure })
    expect(h.capture.stop).toHaveBeenCalledOnce()
    expect(h.fake.transport.close).toHaveBeenCalledOnce()
    expect(h.releaseAudio).toHaveBeenCalledOnce()
  })

  it('ends the call visibly and releases the mic when the connection drops in thinking', async () => {
    const h = setup()
    await reachThinking(h)
    h.fake.disconnect()
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'idle', failure })
    expect(h.capture.stop).toHaveBeenCalledOnce()
    expect(h.fake.transport.close).toHaveBeenCalledOnce()
    expect(h.releaseAudio).toHaveBeenCalledOnce()
    h.fake.emit({ kind: 'speech-audio', turn: 1, audio: AUDIO })
    emitTurnDone(h, 1)
    await flush()
    expect(h.output.plays).toEqual([])
  })

  it('ends the call visibly and releases the mic when the connection drops in speaking', async () => {
    const h = setup()
    await reachSpeaking(h)
    expect(h.controller.getState().phase).toBe('speaking')
    h.fake.disconnect()
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'idle', failure })
    expect(h.output.stops()).toBeGreaterThanOrEqual(1)
    expect(h.capture.stop).toHaveBeenCalledOnce()
    expect(h.fake.transport.close).toHaveBeenCalledOnce()
    expect(h.releaseAudio).toHaveBeenCalledOnce()
  })

  it('retries cleanly after the connection is back', async () => {
    const h = setup()
    await h.controller.start()
    h.fake.disconnect()
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'idle', failure })
    expect(h.releaseAudio).toHaveBeenCalledOnce()
    h.refresh()
    await h.controller.start()
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', failure: null })
    expect(h.claimAudio).toHaveBeenCalledTimes(2)
    expect(h.capture.start).toHaveBeenCalledTimes(2)
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    expect(h.fake.transport.startTurn).toHaveBeenCalledExactlyOnceWith(1)
  })
})

describe('voice call ending', () => {
  it('ends while starting, releases audio, and ignores the late open', async () => {
    const h = setup()
    let resolveOpen: (result: CallTransportResult<void>) => void = () => undefined
    h.fake.transport.open.mockImplementationOnce(
      () =>
        new Promise<CallTransportResult<void>>((resolve) => {
          resolveOpen = resolve
        }),
    )
    const starting = h.controller.start()
    expect(h.controller.getState().phase).toBe('starting')
    await h.controller.end()
    expect(h.controller.getState().phase).toBe('idle')
    expect(h.fake.transport.close).toHaveBeenCalledOnce()
    expect(h.capture.start).not.toHaveBeenCalled()
    expect(h.releaseAudio).toHaveBeenCalledOnce()
    resolveOpen({ ok: true, value: undefined })
    await starting
    expect(h.controller.getState().phase).toBe('idle')
    expect(h.capture.start).not.toHaveBeenCalled()
  })

  it('releases the microphone when ended while capture is still starting', async () => {
    const h = setup()
    let resolveCapture: (recording: VoiceRecording) => void = () => undefined
    const stopRecording = vi.fn(async () => undefined)
    h.capture.start.mockImplementationOnce(
      () =>
        new Promise<VoiceRecording>((resolve) => {
          resolveCapture = resolve
        }),
    )
    const starting = h.controller.start()
    await flush()
    await h.controller.end()
    expect(h.controller.getState().phase).toBe('idle')
    expect(h.fake.transport.close).toHaveBeenCalledOnce()
    resolveCapture({ stop: stopRecording })
    await starting
    await flush()
    expect(stopRecording).toHaveBeenCalledOnce()
    expect(h.releaseAudio).toHaveBeenCalledOnce()
  })

  it('ends while listening, thinking, and speaking without interrupting the reply', async () => {
    const listening = setup()
    await listening.controller.start()
    listening.capture.emit(repeat(SPEECH, 15))
    await flush()
    await listening.controller.end()
    expect(listening.controller.getState().phase).toBe('idle')
    expect(listening.capture.stop).toHaveBeenCalledOnce()
    expect(listening.fake.transport.close).toHaveBeenCalledOnce()
    expect(listening.fake.transport.interrupt).not.toHaveBeenCalled()
    expect(listening.releaseAudio).toHaveBeenCalledOnce()
    await listening.controller.end()
    expect(listening.capture.stop).toHaveBeenCalledOnce()
    expect(listening.releaseAudio).toHaveBeenCalledOnce()

    const thinking = setup()
    await reachThinking(thinking)
    await thinking.controller.end()
    expect(thinking.controller.getState().phase).toBe('idle')
    expect(thinking.capture.stop).toHaveBeenCalledOnce()
    expect(thinking.fake.transport.close).toHaveBeenCalledOnce()
    expect(thinking.fake.transport.interrupt).not.toHaveBeenCalled()
    expect(thinking.releaseAudio).toHaveBeenCalledOnce()
    thinking.fake.emit({ kind: 'reply', turn: 1, text: 'After end. ' })
    emitSpeech(thinking, 1)
    emitTurnDone(thinking, 1)
    await flush()
    expect(thinking.output.plays).toEqual([])

    const speaking = setup()
    await reachSpeaking(speaking)
    await speaking.controller.end()
    expect(speaking.controller.getState().phase).toBe('idle')
    expect(speaking.output.stops()).toBeGreaterThanOrEqual(1)
    expect(speaking.capture.stop).toHaveBeenCalledOnce()
    expect(speaking.fake.transport.close).toHaveBeenCalledOnce()
    expect(speaking.fake.transport.interrupt).not.toHaveBeenCalled()
    expect(speaking.releaseAudio).toHaveBeenCalledOnce()
  })
})

describe('voice call failures', () => {
  it('shows transport open failures and releases the audio owner', async () => {
    const cases: {
      error: CallTransportError
      failure: Record<string, unknown>
    }[] = [
      { error: { kind: 'outdated' }, failure: { kind: 'outdated' } },
      {
        error: { kind: 'no-stt', notice: { kind: 'not-installed', engine: 'cohere-nano' } },
        failure: {
          kind: 'stt-unready',
          notice: { kind: 'not-installed', engine: 'cohere-nano' },
        },
      },
      {
        error: { kind: 'no-tts', notice: { kind: 'no-engine' } },
        failure: { kind: 'tts-unready', notice: { kind: 'no-engine' } },
      },
      { error: { kind: 'microphone' }, failure: { kind: 'microphone' } },
      {
        error: { kind: 'disconnected', error: 'Classify Server is not connected.' },
        failure: { kind: 'disconnected', error: 'Classify Server is not connected.' },
      },
      {
        error: { kind: 'failed', error: 'boom' },
        failure: { kind: 'failed', error: 'boom' },
      },
    ]
    for (const entry of cases) {
      const h = setup()
      h.fake.transport.open.mockResolvedValueOnce({ ok: false, error: entry.error })
      await h.controller.start()
      await flush()
      expect(h.controller.getState()).toMatchObject({ phase: 'idle', failure: entry.failure })
      expect(h.capture.start).not.toHaveBeenCalled()
      expect(h.fake.transport.close).toHaveBeenCalledOnce()
      expect(h.releaseAudio).toHaveBeenCalledOnce()
    }
  })

  it('shows a microphone failure when capture is refused or unavailable', async () => {
    const refused = setup()
    refused.capture.start.mockRejectedValueOnce(new MicrophoneUnavailableError('denied'))
    await refused.controller.start()
    await flush()
    expect(refused.controller.getState()).toMatchObject({
      phase: 'idle',
      failure: { kind: 'microphone' },
    })
    expect(refused.fake.transport.close).toHaveBeenCalledOnce()
    expect(refused.releaseAudio).toHaveBeenCalledOnce()

    const broken = setup()
    broken.capture.start.mockRejectedValueOnce(new Error('audio device failed'))
    await broken.controller.start()
    await flush()
    expect(broken.controller.getState()).toMatchObject({
      phase: 'idle',
      failure: { kind: 'failed', error: 'audio device failed' },
    })
  })

  it('ends visibly on fatal engine errors and maps their failure kinds', async () => {
    const cases: {
      error: CallTransportError
      failure: Record<string, unknown>
    }[] = [
      {
        error: { kind: 'stt-failed', error: 'engine stalled' },
        failure: { kind: 'stt-failed', error: 'engine stalled' },
      },
      {
        error: { kind: 'tts-failed', error: 'engine crashed' },
        failure: { kind: 'tts-failed', error: 'engine crashed' },
      },
      {
        error: { kind: 'no-stt', notice: { kind: 'no-engine' } },
        failure: { kind: 'stt-unready', notice: { kind: 'no-engine' } },
      },
      {
        error: { kind: 'no-tts', notice: { kind: 'no-engine' } },
        failure: { kind: 'tts-unready', notice: { kind: 'no-engine' } },
      },
      {
        error: { kind: 'disconnected', error: 'gone' },
        failure: { kind: 'disconnected', error: 'gone' },
      },
      { error: { kind: 'failed', error: 'boom' }, failure: { kind: 'failed', error: 'boom' } },
    ]
    for (const entry of cases) {
      const h = setup()
      await reachSpeaking(h)
      h.fake.emit({ kind: 'error', turn: 1, error: entry.error, fatal: true })
      await flush()
      expect(h.controller.getState()).toMatchObject({ phase: 'idle', failure: entry.failure })
      expect(h.output.stops()).toBeGreaterThanOrEqual(1)
      expect(h.capture.stop).toHaveBeenCalledOnce()
      expect(h.fake.transport.close).toHaveBeenCalledOnce()
      expect(h.releaseAudio).toHaveBeenCalledOnce()
    }
  })

  it('dismisses a visible failure with end and can start again', async () => {
    const h = setup()
    h.fake.transport.open.mockResolvedValueOnce({ ok: false, error: { kind: 'outdated' } })
    await h.controller.start()
    await flush()
    expect(h.controller.getState().failure).toEqual({ kind: 'outdated' })
    await h.controller.end()
    expect(h.controller.getState()).toMatchObject({ phase: 'idle', failure: null })
    h.refresh()
    await h.controller.start()
    expect(h.controller.getState().phase).toBe('listening')
    expect(h.claimAudio).toHaveBeenCalledTimes(2)
  })
})
