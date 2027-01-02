import { describe, expect, it, vi } from 'vitest'
import { MicrophoneUnavailableError, type VoiceCapture, type VoiceRecording } from './capture'
import { createCallController, CALL_CHUNK_SAMPLES, type CallClock } from './callController'
import type { VadConfig } from './vad'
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

function toneChunk(samples: number, frequency: number): Uint8Array {
  const bytes = new Uint8Array(samples * 2)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < samples; index += 1) {
    const value = Math.sin((2 * Math.PI * frequency * index) / 16_000)
    view.setInt16(index * 2, Math.round(value * 0.5 * 0x7fff), true)
  }
  return bytes
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const size = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  const out = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.byteLength
  }
  return out
}

function zeroBytes(length: number): Uint8Array {
  return new Uint8Array(length)
}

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

function setup(options: { vad?: Partial<VadConfig> } = {}) {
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
    ...(options.vad ? { vad: options.vad } : {}),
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

describe('duplex microphone streaming', () => {
  async function startDuplex(h: Harness): Promise<void> {
    await h.controller.start('duplex')
    h.fake.emit({ kind: 'mode', mode: 'duplex', reason: null })
    await flush()
  }

  it('streams about 133 ms frames with turn tags and flushes the partial frame before turn.start', async () => {
    const h = setup()
    await startDuplex(h)
    expect(h.fake.transport.open).toHaveBeenCalledWith('duplex')
    const chunks = Array.from({ length: 20 }, (_, index) =>
      toneChunk(FRAME_SAMPLES, 300 + index * 17),
    )
    for (const chunk of chunks) h.capture.emit(chunk)
    await flush()

    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1, 240]])
    const pushed = h.fake.transport.pushAudio.mock.calls
    const startOrder = h.fake.transport.startTurn.mock.invocationCallOrder[0] ?? 0
    const order = h.fake.transport.pushAudio.mock.invocationCallOrder
    const before = pushed.filter((_, index) => (order[index] ?? 0) < startOrder)
    const after = pushed.filter((_, index) => (order[index] ?? 0) > startOrder)
    expect(before.length).toBeGreaterThan(0)
    expect(after.length).toBeGreaterThan(0)
    expect(before.every(([turn]) => turn === 0)).toBe(true)
    expect(after.every(([turn]) => turn === 1)).toBe(true)

    const captured = concatBytes(chunks)
    const beforeBytes = concatBytes(before.map(([, bytes]) => bytes))
    expect(beforeBytes).toEqual(concatBytes(chunks.slice(0, 12)))
    const allBytes = concatBytes(pushed.map(([, bytes]) => bytes))
    expect(allBytes.byteLength).toBeLessThanOrEqual(captured.byteLength)
    expect(allBytes).toEqual(captured.slice(0, allBytes.byteLength))

    const frameSizes = pushed.map(([, bytes]) => bytes.byteLength)
    expect(frameSizes).toContain(4_266)
    for (const size of frameSizes.filter((length) => length === 4_266)) {
      const ms = (size / 2 / 16_000) * 1_000
      expect(Math.abs(ms - 133)).toBeLessThan(1)
    }
  })

  it('reports lookbackMs from the VAD start audio in listening and barge-in modes', async () => {
    const h = setup()
    await startDuplex(h)
    for (let index = 0; index < 15; index += 1) h.capture.emit(SILENCE)
    for (let index = 0; index < 12; index += 1) h.capture.emit(SPEECH)
    await flush()
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1, 540]])

    for (let index = 0; index < 36; index += 1) h.capture.emit(SILENCE)
    await flush()
    h.fake.emit({ kind: 'transcript', turn: 1, text: 'Hello bot', final: true })
    await flush()
    emitSpeech(h, 1, { end: false })
    await flush()
    expect(h.controller.getState().phase).toBe('speaking')
    expect(h.controller.getState().mode).toBe('duplex')

    for (let index = 0; index < 15; index += 1) h.capture.emit(SILENCE)
    for (let index = 0; index < 18; index += 1) h.capture.emit(SPEECH)
    await flush()
    expect(h.fake.transport.startTurn.mock.calls).toEqual([
      [1, 540],
      [2, 660],
    ])
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
  })

  it('clamps lookbackMs to 2000 ms', async () => {
    const h = setup({ vad: { preRollMs: 1_800, minSpeechMs: 400 } })
    await startDuplex(h)
    for (let index = 0; index < 90; index += 1) h.capture.emit(SILENCE)
    for (let index = 0; index < 20; index += 1) h.capture.emit(SPEECH)
    await flush()
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1, 2_000]])
  })

  it('keeps streaming while thinking, speaking, and working', async () => {
    const h = setup()
    await startDuplex(h)
    for (let index = 0; index < 12; index += 1) h.capture.emit(SPEECH)
    await flush()
    for (let index = 0; index < 36; index += 1) h.capture.emit(SILENCE)
    await flush()
    expect(h.controller.getState().phase).toBe('thinking')
    const thinkingCount = h.fake.transport.pushAudio.mock.calls.length
    for (let index = 0; index < 8; index += 1) h.capture.emit(SILENCE)
    await flush()
    expect(h.fake.transport.pushAudio.mock.calls.length).toBeGreaterThan(thinkingCount)
    expect(h.fake.transport.pushAudio.mock.calls.at(-1)?.[0]).toBe(1)

    h.fake.emit({ kind: 'transcript', turn: 1, text: 'Hello', final: true })
    emitSpeech(h, 1, { end: false })
    await flush()
    expect(h.controller.getState().phase).toBe('speaking')
    const speakingCount = h.fake.transport.pushAudio.mock.calls.length
    for (let index = 0; index < 8; index += 1) h.capture.emit(SILENCE)
    await flush()
    expect(h.fake.transport.pushAudio.mock.calls.length).toBeGreaterThan(speakingCount)
    expect(h.fake.transport.pushAudio.mock.calls.at(-1)?.[0]).toBe(1)

    h.fake.emit({ kind: 'phase', turn: 1, phase: 'working' })
    h.output.finishAudio()
    await flush()
    expect(h.controller.getState().phase).toBe('working')
    const workingCount = h.fake.transport.pushAudio.mock.calls.length
    for (let index = 0; index < 8; index += 1) h.capture.emit(SILENCE)
    await flush()
    expect(h.fake.transport.pushAudio.mock.calls.length).toBeGreaterThan(workingCount)
    expect(h.fake.transport.pushAudio.mock.calls.at(-1)?.[0]).toBe(1)
  })
})

describe('duplex microphone readiness', () => {
  it('sends no microphone audio during prepare and never feeds pre-ready audio to the VAD or lookback', async () => {
    const h = setup()
    let resolveOpen: (result: CallTransportResult<void>) => void = () => undefined
    h.fake.transport.open.mockImplementationOnce(
      () =>
        new Promise<CallTransportResult<void>>((resolve) => {
          resolveOpen = resolve
        }),
    )
    const starting = h.controller.start('duplex')
    h.fake.emit({ kind: 'prepare', phase: 'loading' })
    await flush()
    expect(h.capture.start).not.toHaveBeenCalled()
    expect(h.fake.transport.pushAudio).not.toHaveBeenCalled()
    expect(h.fake.transport.startTurn).not.toHaveBeenCalled()

    const early = toneChunk(FRAME_SAMPLES, 999)
    let feed: (chunk: Uint8Array) => void = () => undefined
    h.capture.start.mockImplementationOnce(async (onAudio) => {
      feed = onAudio
      onAudio(early)
      return { stop: vi.fn(async () => undefined) }
    })
    resolveOpen({ ok: true, value: undefined })
    await starting
    await flush()
    h.fake.emit({ kind: 'mode', mode: 'duplex', reason: null })
    await flush()
    expect(h.fake.transport.pushAudio).not.toHaveBeenCalled()
    expect(h.fake.transport.startTurn).not.toHaveBeenCalled()

    const post = [
      ...Array.from({ length: 15 }, () => SILENCE),
      ...Array.from({ length: 12 }, () => SPEECH),
    ]
    for (const chunk of post) feed(chunk)
    await flush()
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1, 540]])
    const pushed = concatBytes(h.fake.transport.pushAudio.mock.calls.map(([, bytes]) => bytes))
    expect(pushed).toEqual(concatBytes(post).slice(0, pushed.byteLength))
  })

  it('starts duplex streaming only after mode duplex arrives', async () => {
    const h = setup()
    await h.controller.start('duplex')
    for (let index = 0; index < 12; index += 1) h.capture.emit(SPEECH)
    await flush()
    expect(h.fake.transport.startTurn).not.toHaveBeenCalled()
    expect(h.fake.transport.pushAudio).not.toHaveBeenCalled()

    h.fake.emit({ kind: 'mode', mode: 'duplex', reason: null })
    await flush()
    const post = [
      ...Array.from({ length: 15 }, () => SILENCE),
      ...Array.from({ length: 12 }, () => SPEECH),
    ]
    for (const chunk of post) h.capture.emit(chunk)
    await flush()
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1, 540]])
    const pushed = concatBytes(h.fake.transport.pushAudio.mock.calls.map(([, bytes]) => bytes))
    expect(pushed).toEqual(concatBytes(post).slice(0, pushed.byteLength))
  })
})

describe('duplex microphone mute', () => {
  it('sends digital silence at the capture pace while muted and reaches no microphone sample', async () => {
    const h = setup()
    await h.controller.start('duplex')
    h.fake.emit({ kind: 'mode', mode: 'duplex', reason: null })
    await flush()
    for (let index = 0; index < 8; index += 1) h.capture.emit(toneChunk(FRAME_SAMPLES, 320))
    await flush()
    const beforeMute = h.fake.transport.pushAudio.mock.calls.length
    expect(beforeMute).toBeGreaterThan(0)
    h.controller.mute(true)
    await flush()
    const atMute = h.fake.transport.pushAudio.mock.calls.length
    expect(atMute).toBe(beforeMute)
    for (let index = 0; index < 8; index += 1) h.capture.emit(toneChunk(FRAME_SAMPLES, 440))
    await flush()
    const muted = h.fake.transport.pushAudio.mock.calls.slice(atMute)
    expect(muted).toHaveLength(1)
    expect(muted[0]?.[1].byteLength).toBe(4_266)
    expect(muted[0]?.[1].every((byte) => byte === 0)).toBe(true)
    expect(h.controller.getState().muted).toBe(true)
  })

  it('never includes audio from before a mute in a later lookbackMs', async () => {
    const h = setup()
    await h.controller.start('duplex')
    h.fake.emit({ kind: 'mode', mode: 'duplex', reason: null })
    await flush()
    const pre = Array.from({ length: 8 }, (_, index) => toneChunk(FRAME_SAMPLES, 250 + index * 31))
    for (const chunk of pre) h.capture.emit(chunk)
    await flush()
    const atMute = h.fake.transport.pushAudio.mock.calls.length
    h.controller.mute(true)
    await flush()
    expect(h.fake.transport.pushAudio.mock.calls.length).toBe(atMute)
    for (let index = 0; index < 4; index += 1) h.capture.emit(zeroBytes(FRAME_BYTES))
    await flush()
    const afterMuteStart = h.fake.transport.pushAudio.mock.calls.length
    h.controller.mute(false)
    await flush()
    const silence = Array.from({ length: 15 }, () => zeroBytes(FRAME_BYTES))
    for (const chunk of silence) h.capture.emit(chunk)
    const postSpeech = Array.from({ length: 12 }, (_, index) =>
      toneChunk(FRAME_SAMPLES, 700 + index * 23),
    )
    for (const chunk of postSpeech) h.capture.emit(chunk)
    await flush()

    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1, 540]])
    const pushedAfter = concatBytes(
      h.fake.transport.pushAudio.mock.calls.slice(afterMuteStart).map(([, bytes]) => bytes),
    )
    expect(pushedAfter).toEqual(
      concatBytes([
        ...Array.from({ length: 4 }, () => zeroBytes(FRAME_BYTES)),
        ...silence,
        ...postSpeech,
      ]),
    )
  })
})

describe('duplex replies that overlap the person', () => {
  async function speakingOver(h: Harness): Promise<void> {
    await h.controller.start('duplex')
    h.fake.emit({ kind: 'mode', mode: 'duplex', reason: null })
    await flush()
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    h.fake.emit({ kind: 'reply', turn: 1, text: 'Mm-hm. ' })
    emitSpeech(h, 1, { end: false })
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'speaking', turn: 1 })
  }

  it('still ends the turn when the model starts talking before the person stops', async () => {
    const h = setup()
    await speakingOver(h)
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    expect(h.fake.transport.endTurn).toHaveBeenCalledExactlyOnceWith(1)
    expect(h.fake.transport.interrupt).not.toHaveBeenCalled()
    expect(h.controller.getState()).toMatchObject({ phase: 'speaking', turn: 1 })
  })

  it('cancels words that are not stored yet on mute, even when the model already answers', async () => {
    const h = setup()
    await speakingOver(h)
    h.controller.mute(true)
    expect(h.fake.transport.cancelTurn).toHaveBeenCalledExactlyOnceWith(1)
    h.controller.mute(false)
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    expect(h.fake.transport.endTurn).not.toHaveBeenCalled()
  })

  it('counts samples sent after the detection point in the lookback', async () => {
    const h = setup()
    await h.controller.start('duplex')
    h.fake.emit({ kind: 'mode', mode: 'duplex', reason: null })
    await flush()
    h.capture.emit(repeat(SILENCE, 30))
    h.capture.emit(repeat(SPEECH, 15))
    await flush()
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1, 600]])
  })

  it('keeps the start of an utterance when the fallback arrives before it is detected', async () => {
    const h = setup()
    await h.controller.start('duplex')
    h.fake.emit({ kind: 'mode', mode: 'duplex', reason: null })
    await flush()
    h.capture.emit(repeat(SPEECH, 8))
    h.fake.emit({ kind: 'fallback', reason: 'runtime_failed', message: 'Stopped.' })
    await flush()
    h.capture.emit(repeat(SPEECH, 8))
    await flush()
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1]])
    expect(bytesOf(h.fake.pushedFor(1))).toBe(16 * FRAME_BYTES)
  })
})

describe('fallback during a duplex call', () => {
  it('delivers prepare and fallback while starting, and keeps the fallback after ready', async () => {
    const h = setup()
    let resolveOpen: (result: CallTransportResult<void>) => void = () => undefined
    h.fake.transport.open.mockImplementationOnce(
      () =>
        new Promise<CallTransportResult<void>>((resolve) => {
          resolveOpen = resolve
        }),
    )
    const starting = h.controller.start('duplex')
    expect(h.fake.transport.open).toHaveBeenCalledWith('duplex')
    h.fake.emit({ kind: 'prepare', phase: 'checking' })
    await flush()
    expect(h.controller.getState()).toMatchObject({
      phase: 'starting',
      prepare: { phase: 'checking' },
    })
    h.fake.emit({ kind: 'prepare', phase: 'acquiring', reason: 'gpu' })
    h.fake.emit({
      kind: 'fallback',
      reason: 'busy',
      message: 'The GPU is busy with another model.',
    })
    h.fake.emit({ kind: 'mode', mode: 'default', reason: 'busy' })
    await flush()
    expect(h.controller.getState()).toMatchObject({
      phase: 'starting',
      mode: 'default',
      fallback: { reason: 'busy', message: 'The GPU is busy with another model.' },
    })
    expect(h.controller.getState().prepare).toBeUndefined()
    resolveOpen({ ok: true, value: undefined })
    await starting
    await flush()
    expect(h.controller.getState()).toMatchObject({
      phase: 'listening',
      mode: 'default',
      fallback: { reason: 'busy', message: 'The GPU is busy with another model.' },
    })
  })

  it('ends during preparation and closes the session', async () => {
    const h = setup()
    let resolveOpen: (result: CallTransportResult<void>) => void = () => undefined
    h.fake.transport.open.mockImplementationOnce(
      () =>
        new Promise<CallTransportResult<void>>((resolve) => {
          resolveOpen = resolve
        }),
    )
    const starting = h.controller.start('duplex')
    h.fake.emit({ kind: 'prepare', phase: 'loading' })
    await flush()
    expect(h.controller.getState().prepare).toEqual({ phase: 'loading' })
    await h.controller.end()
    expect(h.controller.getState().phase).toBe('idle')
    expect(h.fake.transport.close).toHaveBeenCalledOnce()
    expect(h.capture.start).not.toHaveBeenCalled()
    resolveOpen({ ok: true, value: undefined })
    await starting
    expect(h.controller.getState().phase).toBe('idle')
    expect(h.capture.start).not.toHaveBeenCalled()
  })

  it('continues an open utterance in default mode with no second turn.start and no lost or repeated samples', async () => {
    const h = setup()
    await h.controller.start('duplex')
    h.fake.emit({ kind: 'mode', mode: 'duplex', reason: null })
    await flush()
    const chunks = Array.from({ length: 12 }, (_, index) => toneChunk(1_024, 220 + index * 37))
    for (let index = 0; index < 6; index += 1) h.capture.emit(chunks[index] as Uint8Array)
    await flush()
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1, 256]])
    expect(h.controller.getState().phase).toBe('listening')

    h.fake.emit({
      kind: 'fallback',
      reason: 'runtime_failed',
      message: 'The local voice model stopped.',
    })
    h.fake.emit({ kind: 'mode', mode: 'default', reason: 'runtime_failed' })
    await flush()
    expect(h.controller.getState()).toMatchObject({
      phase: 'listening',
      turn: 1,
      mode: 'default',
      fallback: { reason: 'runtime_failed', message: 'The local voice model stopped.' },
    })

    for (let index = 6; index < 12; index += 1) h.capture.emit(chunks[index] as Uint8Array)
    await flush()
    const pushed = concatBytes(h.fake.transport.pushAudio.mock.calls.map(([, bytes]) => bytes))
    const captured = concatBytes(chunks)
    expect(pushed).toEqual(captured.slice(0, pushed.byteLength))
    expect(pushed.byteLength).toBeGreaterThan(0)
    expect(pushed.byteLength).toBeLessThanOrEqual(captured.byteLength)
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1, 256]])

    for (let index = 0; index < 36; index += 1) h.capture.emit(SILENCE)
    await flush()
    expect(h.fake.transport.endTurn).toHaveBeenCalledExactlyOnceWith(1)
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1, 256]])
  })

  it('keeps the same call and transport when fallback arrives mid-turn', async () => {
    const h = setup()
    await h.controller.start('duplex')
    h.fake.emit({ kind: 'mode', mode: 'duplex', reason: null })
    await flush()
    for (let index = 0; index < 12; index += 1) h.capture.emit(SPEECH)
    await flush()
    for (let index = 0; index < 36; index += 1) h.capture.emit(SILENCE)
    await flush()
    h.fake.emit({ kind: 'transcript', turn: 1, text: 'Hello', final: true })
    await flush()
    emitSpeech(h, 1, { end: false })
    await flush()
    expect(h.controller.getState().phase).toBe('speaking')

    h.fake.emit({
      kind: 'fallback',
      reason: 'runtime_failed',
      message: 'The local voice model stopped.',
    })
    h.fake.emit({ kind: 'mode', mode: 'default', reason: 'runtime_failed' })
    await flush()
    expect(h.controller.getState()).toMatchObject({
      phase: 'speaking',
      turn: 1,
      mode: 'default',
      fallback: { reason: 'runtime_failed', message: 'The local voice model stopped.' },
    })
    expect(h.fake.transport.open).toHaveBeenCalledOnce()
    expect(h.fake.transport.close).not.toHaveBeenCalled()

    h.fake.emit({ kind: 'speech-start', turn: 1, rate: 22_050 })
    h.fake.emit({ kind: 'speech-audio', turn: 1, audio: AUDIO })
    await flush()
    expect(h.output.plays.at(-1)?.rate).toBe(22_050)
  })

  it('handles a busy fallback before ready as the same call in default mode with no retry', async () => {
    const h = setup()
    let resolveOpen: (result: CallTransportResult<void>) => void = () => undefined
    h.fake.transport.open.mockImplementationOnce(
      () =>
        new Promise<CallTransportResult<void>>((resolve) => {
          resolveOpen = resolve
        }),
    )
    const starting = h.controller.start('duplex')
    h.fake.emit({ kind: 'prepare', phase: 'checking' })
    h.fake.emit({
      kind: 'fallback',
      reason: 'busy',
      message: 'Another device is using the local voice model.',
    })
    h.fake.emit({ kind: 'mode', mode: 'default', reason: 'busy' })
    resolveOpen({ ok: true, value: undefined })
    await starting
    await flush()
    expect(h.fake.transport.open).toHaveBeenCalledExactlyOnceWith('duplex')
    expect(h.fake.transport.close).not.toHaveBeenCalled()
    expect(h.controller.getState()).toMatchObject({
      phase: 'listening',
      mode: 'default',
      fallback: {
        reason: 'busy',
        message: 'Another device is using the local voice model.',
      },
    })
    h.capture.emit(SPEECH)
    await flush()
    expect(h.fake.transport.pushAudio).not.toHaveBeenCalled()
    expect(h.fake.transport.startTurn).not.toHaveBeenCalled()
  })
})

describe('duplex barge-in and playback', () => {
  it('ignores late audio, reply, and state for three seconds after barge-in and never speaks again', async () => {
    const h = setup()
    await h.controller.start('duplex')
    h.fake.emit({ kind: 'mode', mode: 'duplex', reason: null })
    await flush()
    for (let index = 0; index < 12; index += 1) h.capture.emit(SPEECH)
    await flush()
    for (let index = 0; index < 36; index += 1) h.capture.emit(SILENCE)
    await flush()
    h.fake.emit({ kind: 'transcript', turn: 1, text: 'Hello', final: true })
    await flush()
    emitSpeech(h, 1, { end: false })
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'speaking', turn: 1 })
    expect(h.output.plays).toHaveLength(1)

    for (let index = 0; index < 25; index += 1) h.capture.emit(SPEECH)
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
    expect(h.fake.transport.interrupt).toHaveBeenCalledExactlyOnceWith(1)
    const playsAfterBargeIn = h.output.plays.length
    expect(h.output.stops()).toBeGreaterThanOrEqual(1)

    for (let step = 1; step <= 6; step += 1) {
      h.clock.set(1_000 + step * 500)
      h.fake.emit({ kind: 'phase', turn: 1, phase: 'speaking' })
      h.fake.emit({ kind: 'phase', turn: 1, phase: 'working' })
      h.fake.emit({ kind: 'reply', turn: 1, text: 'Late words. ' })
      h.fake.emit({ kind: 'reply-reset', turn: 1 })
      h.fake.emit({ kind: 'speech-start', turn: 1, rate: 24_000 })
      h.fake.emit({ kind: 'speech-audio', turn: 1, audio: AUDIO })
      h.fake.emit({ kind: 'speech-end', turn: 1 })
      emitTurnDone(h, 1)
      await flush()
      expect(h.controller.getState()).toMatchObject({
        phase: 'listening',
        turn: 2,
        partial: '',
      })
      expect(h.controller.getState().replyText).toBeUndefined()
      expect(h.output.plays).toHaveLength(playsAfterBargeIn)
    }

    h.fake.emit({ kind: 'speech-start', turn: 2, rate: 24_000 })
    h.fake.emit({ kind: 'speech-audio', turn: 2, audio: AUDIO })
    await flush()
    expect(h.controller.getState().phase).toBe('speaking')
    expect(h.output.plays.at(-1)?.rate).toBe(24_000)
    expect(h.output.plays).toHaveLength(playsAfterBargeIn + 1)
  })

  it('plays each speech segment at its own rate in order', async () => {
    const h = setup()
    await h.controller.start('duplex')
    h.fake.emit({ kind: 'mode', mode: 'duplex', reason: null })
    await flush()
    for (let index = 0; index < 12; index += 1) h.capture.emit(SPEECH)
    await flush()
    for (let index = 0; index < 36; index += 1) h.capture.emit(SILENCE)
    await flush()
    h.fake.emit({ kind: 'transcript', turn: 1, text: 'Hello', final: true })
    await flush()
    h.fake.emit({ kind: 'speech-start', turn: 1, rate: 24_000 })
    h.fake.emit({ kind: 'speech-audio', turn: 1, audio: AUDIO })
    h.fake.emit({ kind: 'speech-end', turn: 1 })
    await flush()
    h.fake.emit({
      kind: 'fallback',
      reason: 'runtime_failed',
      message: 'The local voice model stopped.',
    })
    h.fake.emit({ kind: 'mode', mode: 'default', reason: 'runtime_failed' })
    await flush()
    h.fake.emit({ kind: 'speech-start', turn: 1, rate: 44_100 })
    h.fake.emit({ kind: 'speech-audio', turn: 1, audio: Uint8Array.of(0, 0x20) })
    h.fake.emit({ kind: 'speech-end', turn: 1 })
    await flush()
    expect(h.output.plays.map((play) => play.rate)).toEqual([24_000, 44_100])
    expect(h.output.plays[1]?.samples).toEqual([0.25])
  })

  it('keeps default mode audio byte-identical and sends no lookback', async () => {
    const h = setup()
    await h.controller.start()
    expect(h.fake.transport.open.mock.calls[0]).toEqual([])
    const chunks = Array.from({ length: 20 }, (_, index) =>
      toneChunk(FRAME_SAMPLES, 310 + index * 19),
    )
    for (const chunk of chunks) h.capture.emit(chunk)
    await flush()
    const pushed = concatBytes(
      h.fake.transport.pushAudio.mock.calls
        .filter(([turn]) => turn === 1)
        .map(([, bytes]) => bytes),
    )
    expect(pushed).toEqual(concatBytes(chunks))
    expect(h.fake.transport.startTurn.mock.calls).toEqual([[1]])
    expect(h.fake.transport.startTurn.mock.calls[0]).toHaveLength(1)
  })
})
