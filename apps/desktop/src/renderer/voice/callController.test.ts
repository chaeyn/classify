import { describe, expect, it, vi, type Mock } from 'vitest'
import { MicrophoneUnavailableError, type VoiceCapture, type VoiceRecording } from './capture'
import { createCallController, CALL_CHUNK_SAMPLES, type CallClock } from './callController'
import type {
  CallReplyEvent,
  CallSpeech,
  CallSpeechEvent,
  CallTranscript,
  CallTransport,
  CallTransportError,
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

function speechOf(events: readonly CallSpeechEvent[]): CallSpeech {
  return (async function* () {
    for (const event of events) yield event
  })()
}

const AUDIO_EVENT: CallSpeechEvent = {
  kind: 'audio',
  audio: Uint8Array.of(0, 0x40),
  rate: 24_000,
  done: true,
}

type ReplyControl = {
  readonly turn: CallTurnId
  readonly text: string
  readonly channel: ReturnType<typeof asyncQueue<CallReplyEvent>>
}

type TranscriptControl = {
  readonly turn: CallTurnId
  readonly pushed: Uint8Array[]
  readonly cancel: Mock<() => void>
  partial(text: string): void
  error(error: CallTransportError): void
  resolve(text: string): void
  reject(error: CallTransportError): void
}

function createFakeTransport() {
  const transcripts: TranscriptControl[] = []
  const replies: ReplyControl[] = []
  const spoken: { turn: CallTurnId; text: string }[] = []
  const disconnectListeners = new Set<() => void>()
  const transport = {
    open: vi.fn<CallTransport['open']>(async () => ({ ok: true, value: undefined })),
    transcribe: vi.fn<CallTransport['transcribe']>(async (turn: CallTurnId, handlers) => {
      let resolveFinish: (result: CallTransportResult<string>) => void = () => undefined
      const finish = new Promise<CallTransportResult<string>>((resolve) => {
        resolveFinish = resolve
      })
      const cancel = vi.fn<() => void>()
      const control: TranscriptControl = {
        turn,
        pushed: [],
        cancel,
        partial: (text) => handlers?.onPartial?.(text),
        error: (error) => handlers?.onError?.(error),
        resolve: (text) => resolveFinish({ ok: true, value: text }),
        reject: (error) => resolveFinish({ ok: false, error }),
      }
      transcripts.push(control)
      const handle: CallTranscript = {
        push: (audio) => {
          control.pushed.push(audio.slice())
        },
        finish: () => finish,
        cancel,
      }
      return { ok: true, value: handle }
    }),
    send: vi.fn<CallTransport['send']>(async (turn: CallTurnId, text: string) => {
      const channel = asyncQueue<CallReplyEvent>()
      replies.push({ turn, text, channel })
      return { ok: true, value: channel.iterable }
    }),
    speak: vi.fn<CallTransport['speak']>(async (turn: CallTurnId, text: string) => {
      spoken.push({ turn, text })
      return { ok: true, value: speechOf([AUDIO_EVENT]) }
    }),
    interrupt: vi.fn<CallTransport['interrupt']>(async (turn: CallTurnId) => {
      for (const reply of replies) if (reply.turn === turn) reply.channel.end()
    }),
    onDisconnect: vi.fn<CallTransport['onDisconnect']>((listener) => {
      disconnectListeners.add(listener)
      return () => {
        disconnectListeners.delete(listener)
      }
    }),
    close: vi.fn<CallTransport['close']>(async () => {
      for (const reply of replies) reply.channel.end()
    }),
  } satisfies CallTransport
  const disconnect = () => {
    for (const listener of [...disconnectListeners]) listener()
  }
  return { transport, transcripts, replies, spoken, disconnect, disconnectListeners }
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
  const fake = createFakeTransport()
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
    fake,
    transport: fake.transport,
    capture,
    output,
    clock,
    claimAudio,
    releaseAudio,
  }
}

async function reachThinking(h: ReturnType<typeof setup>, words = 'Hello bot') {
  await h.controller.start()
  h.capture.emit(repeat(SPEECH, 20))
  await flush()
  h.capture.emit(repeat(SILENCE, 36))
  await flush()
  h.fake.transcripts[0]?.resolve(words)
  await flush()
  return h.fake.replies[0]
}

async function reachSpeaking(h: ReturnType<typeof setup>, words = 'Hello bot') {
  const reply = await reachThinking(h, words)
  reply?.channel.push({ kind: 'text', text: 'Hello there. ' })
  await flush()
  return reply
}

describe('voice call controller loop', () => {
  it('claims audio, listens, thinks, speaks sentence by sentence, and returns to listening with latency', async () => {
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
    const transcript = h.fake.transcripts[0]
    if (!transcript) throw new Error('expected transcript')
    expect(bytesOf(transcript.pushed)).toBe(20 * FRAME_BYTES)
    transcript.partial('Hel')
    expect(h.controller.getState().partial).toBe('Hel')

    h.clock.set(2_000)
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'thinking', partial: 'Hel' })
    expect(bytesOf(transcript.pushed)).toBe(55 * FRAME_BYTES)

    transcript.resolve('Hello bot')
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'thinking', partial: 'Hello bot' })
    expect(h.transport.send).toHaveBeenCalledExactlyOnceWith(1, 'Hello bot')
    const reply = h.fake.replies[0]
    if (!reply) throw new Error('expected reply')

    h.clock.set(2_150)
    reply.channel.push({ kind: 'text', text: 'Hi there. ' })
    await flush()
    expect(h.transport.speak).toHaveBeenCalledExactlyOnceWith(1, 'Hi there.')
    expect(h.controller.getState().phase).toBe('speaking')
    expect(h.output.plays).toEqual([{ samples: [0.5], rate: 24_000 }])
    expect(h.controller.getLatency()).toEqual({
      run: 1,
      turn: 1,
      endOfSpeechAt: 2_000,
      firstAudioAt: 2_150,
      endToFirstAudioMs: 150,
    })

    reply.channel.push({ kind: 'text', text: 'How are you?' })
    reply.channel.push({ kind: 'done', waitingFor: null })
    await flush()
    expect(h.transport.speak).toHaveBeenCalledTimes(1)
    h.output.finishAudio()
    await flush()
    expect(h.transport.speak).toHaveBeenNthCalledWith(2, 1, 'How are you?')
    expect(h.controller.getLatency()?.firstAudioAt).toBe(2_150)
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
    const reply = await reachThinking(h)
    reply?.channel.push({ kind: 'done', waitingFor: 'approval' })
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
    h.fake.transcripts[0]?.resolve('   ')
    await flush()
    expect(h.transport.send).not.toHaveBeenCalled()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 1, partial: '' })
  })
})

describe('voice call barge-in', () => {
  it('interrupts thinking, keeps the pre-roll, and ignores late results from the old turn', async () => {
    const h = setup()
    const reply = await reachThinking(h)
    reply?.channel.push({ kind: 'text', text: 'Partial reply ' })
    await flush()
    expect(h.controller.getState().phase).toBe('thinking')

    h.capture.emit(repeat(QUIET, 20))
    h.capture.emit(repeat(SPEECH, 25))
    await flush()
    expect(h.transport.interrupt).toHaveBeenCalledExactlyOnceWith(1)
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2, partial: '' })
    const second = h.fake.transcripts[1]
    if (!second) throw new Error('expected new transcript')
    expect(second.turn).toBe(2)
    expect(bytesOf(second.pushed)).toBe(40 * FRAME_BYTES)
    expect(second.pushed[0]?.byteLength).toBe(27 * FRAME_BYTES)

    h.fake.transcripts[0]?.partial('Old partial')
    reply?.channel.push({ kind: 'text', text: 'Late sentence. ' })
    reply?.channel.push({ kind: 'done', waitingFor: null })
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2, partial: '' })
    expect(h.transport.speak).not.toHaveBeenCalled()
  })

  it('ignores the bot voice bleed while speaking but barges in on loud speech', async () => {
    const h = setup()
    const reply = await reachSpeaking(h)
    expect(h.controller.getState().phase).toBe('speaking')
    expect(h.output.plays).toHaveLength(1)

    h.capture.emit(repeat(BLEED, 30))
    await flush()
    expect(h.transport.interrupt).not.toHaveBeenCalled()
    expect(h.controller.getState()).toMatchObject({ phase: 'speaking', turn: 1 })

    h.capture.emit(repeat(SPEECH, 25))
    await flush()
    expect(h.output.stops()).toBeGreaterThanOrEqual(1)
    expect(h.transport.interrupt).toHaveBeenCalledExactlyOnceWith(1)
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
    expect(h.fake.transcripts[1]?.turn).toBe(2)
    expect(bytesOf(h.fake.transcripts[1]?.pushed ?? [])).toBe(40 * FRAME_BYTES)
    expect(h.fake.transcripts[1]?.pushed[0]?.byteLength).toBe(33 * FRAME_BYTES)

    reply?.channel.push({ kind: 'done', waitingFor: null })
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
  })

  it('ignores a late speech result from before a barge-in', async () => {
    const h = setup()
    const reply = await reachThinking(h)
    reply?.channel.push({ kind: 'text', text: 'Hi there. ' })
    await flush()
    expect(h.controller.getState().phase).toBe('speaking')
    await h.controller.end()

    const fresh = setup()
    await fresh.controller.start()
    fresh.capture.emit(repeat(SPEECH, 20))
    await flush()
    fresh.capture.emit(repeat(SILENCE, 36))
    await flush()
    fresh.fake.transcripts[0]?.resolve('Ask')
    await flush()
    let resolveSpeak: (result: CallTransportResult<CallSpeech>) => void = () => undefined
    fresh.transport.speak.mockImplementationOnce(
      () =>
        new Promise<CallTransportResult<CallSpeech>>((resolve) => {
          resolveSpeak = resolve
        }),
    )
    fresh.fake.replies[0]?.channel.push({ kind: 'text', text: 'Sure. ' })
    await flush()
    fresh.capture.emit(repeat(SPEECH, 25))
    await flush()
    expect(fresh.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
    resolveSpeak({ ok: true, value: speechOf([AUDIO_EVENT]) })
    await flush()
    expect(fresh.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
    expect(fresh.output.plays).toEqual([])
  })
})

describe('voice call utterance continuations', () => {
  async function firstUtteranceThinking(h: ReturnType<typeof setup>) {
    await h.controller.start()
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    const first = h.fake.transcripts[0]
    if (!first) throw new Error('expected first transcript')
    return first
  }

  async function speakAndPause(h: ReturnType<typeof setup>) {
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
  }

  it('joins speech that starts while the previous transcript is finishing and sends one message', async () => {
    const h = setup()
    const first = await firstUtteranceThinking(h)
    expect(h.controller.getState().phase).toBe('thinking')
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    expect(h.transport.interrupt).not.toHaveBeenCalled()
    expect(first.cancel).not.toHaveBeenCalled()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 1 })
    expect(h.fake.transcripts).toHaveLength(2)
    const second = h.fake.transcripts[1]
    if (!second) throw new Error('expected continuation transcript')
    expect(second.turn).toBe(1)
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    expect(h.controller.getState().phase).toBe('thinking')
    second.resolve('second half')
    await flush()
    expect(h.transport.send).not.toHaveBeenCalled()
    first.resolve('first half')
    await flush()
    expect(h.transport.send).toHaveBeenCalledExactlyOnceWith(1, 'first half second half')
    expect(h.controller.getState()).toMatchObject({
      phase: 'thinking',
      partial: 'first half second half',
    })
    expect(h.fake.replies).toHaveLength(1)
  })

  it('joins several continuations in spoken order regardless of transcription finish order', async () => {
    const h = setup()
    const first = await firstUtteranceThinking(h)
    await speakAndPause(h)
    expect(h.controller.getState()).toMatchObject({ phase: 'thinking', turn: 1 })
    await speakAndPause(h)
    expect(h.controller.getState()).toMatchObject({ phase: 'thinking', turn: 1 })
    expect(h.fake.transcripts).toHaveLength(3)
    expect(h.fake.transcripts.map((entry) => entry.turn)).toEqual([1, 1, 1])
    expect(h.transport.interrupt).not.toHaveBeenCalled()
    expect(h.fake.transcripts.every((entry) => entry.cancel.mock.calls.length === 0)).toBe(true)
    const second = h.fake.transcripts[1]
    const third = h.fake.transcripts[2]
    if (!second || !third) throw new Error('expected continuation transcripts')
    third.resolve('third')
    second.resolve('second')
    await flush()
    expect(h.transport.send).not.toHaveBeenCalled()
    first.resolve('first')
    await flush()
    expect(h.transport.send).toHaveBeenCalledExactlyOnceWith(1, 'first second third')
  })

  it('keeps real words when a continuation transcribes only noise', async () => {
    const silent = setup()
    const first = await firstUtteranceThinking(silent)
    await speakAndPause(silent)
    const noise = silent.fake.transcripts[1]
    if (!noise) throw new Error('expected noise transcript')
    noise.resolve('   ')
    await flush()
    expect(silent.transport.send).not.toHaveBeenCalled()
    first.resolve('real words')
    await flush()
    expect(silent.transport.send).toHaveBeenCalledExactlyOnceWith(1, 'real words')

    const early = setup()
    const leading = await firstUtteranceThinking(early)
    await speakAndPause(early)
    const trailing = early.fake.transcripts[1]
    if (!trailing) throw new Error('expected noise transcript')
    leading.resolve('real words')
    await flush()
    expect(early.transport.send).not.toHaveBeenCalled()
    trailing.resolve('')
    await flush()
    expect(early.transport.send).toHaveBeenCalledExactlyOnceWith(1, 'real words')
  })

  it('fails the call when the first or the continuation transcription fails', async () => {
    const firstFails = setup()
    const first = await firstUtteranceThinking(firstFails)
    await speakAndPause(firstFails)
    const second = firstFails.fake.transcripts[1]
    if (!second) throw new Error('expected continuation transcript')
    first.reject({ kind: 'stt-failed', error: 'engine stalled' })
    await flush()
    expect(firstFails.controller.getState()).toMatchObject({
      phase: 'idle',
      failure: { kind: 'stt-failed', error: 'engine stalled' },
    })
    expect(firstFails.transport.send).not.toHaveBeenCalled()
    expect(firstFails.capture.stop).toHaveBeenCalledOnce()
    expect(firstFails.transport.close).toHaveBeenCalledOnce()
    expect(firstFails.releaseAudio).toHaveBeenCalledOnce()
    expect(first.cancel).toHaveBeenCalledOnce()
    expect(second.cancel).toHaveBeenCalledOnce()

    const secondFails = setup()
    const leading = await firstUtteranceThinking(secondFails)
    await speakAndPause(secondFails)
    const trailing = secondFails.fake.transcripts[1]
    if (!trailing) throw new Error('expected continuation transcript')
    leading.resolve('first half')
    await flush()
    expect(secondFails.transport.send).not.toHaveBeenCalled()
    trailing.reject({ kind: 'stt-failed', error: 'second failed' })
    await flush()
    expect(secondFails.controller.getState()).toMatchObject({
      phase: 'idle',
      failure: { kind: 'stt-failed', error: 'second failed' },
    })
    expect(secondFails.transport.send).not.toHaveBeenCalled()
    expect(secondFails.capture.stop).toHaveBeenCalledOnce()
    expect(secondFails.releaseAudio).toHaveBeenCalledOnce()
  })

  it('cancels every part when muted in the middle', async () => {
    const h = setup()
    const first = await firstUtteranceThinking(h)
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    const second = h.fake.transcripts[1]
    if (!second) throw new Error('expected continuation transcript')
    h.controller.mute(true)
    expect(first.cancel).toHaveBeenCalledOnce()
    expect(second.cancel).toHaveBeenCalledOnce()
    expect(h.controller.getState()).toMatchObject({
      phase: 'listening',
      turn: 1,
      muted: true,
      partial: '',
    })
    first.resolve('first half')
    second.resolve('second half')
    await flush()
    expect(h.transport.send).not.toHaveBeenCalled()
    expect(h.transport.interrupt).not.toHaveBeenCalled()
  })

  it('cancels every part when the call ends in the middle', async () => {
    const h = setup()
    const first = await firstUtteranceThinking(h)
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    const second = h.fake.transcripts[1]
    if (!second) throw new Error('expected continuation transcript')
    await h.controller.end()
    expect(h.controller.getState().phase).toBe('idle')
    expect(first.cancel).toHaveBeenCalledOnce()
    expect(second.cancel).toHaveBeenCalledOnce()
    expect(h.capture.stop).toHaveBeenCalledOnce()
    expect(h.transport.close).toHaveBeenCalledOnce()
    expect(h.releaseAudio).toHaveBeenCalledOnce()
    first.resolve('first half')
    second.resolve('second half')
    await flush()
    expect(h.transport.send).not.toHaveBeenCalled()
    expect(h.transport.interrupt).not.toHaveBeenCalled()
  })
})

describe('voice call mute', () => {
  it('stops transcribing and sending while muted and resumes listening after unmute', async () => {
    const h = setup()
    await h.controller.start()
    h.capture.emit(repeat(SPEECH, 15))
    await flush()
    const first = h.fake.transcripts[0]
    if (!first) throw new Error('expected transcript')
    const before = bytesOf(first.pushed)
    h.controller.mute(true)
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', muted: true, partial: '' })
    expect(first.cancel).toHaveBeenCalledOnce()
    h.capture.emit(repeat(SPEECH, 20))
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', muted: true })
    expect(bytesOf(first.pushed)).toBe(before)
    expect(h.transport.send).not.toHaveBeenCalled()

    h.controller.mute(false)
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', muted: false })
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    expect(h.controller.getState().turn).toBe(2)
    expect(h.fake.transcripts.map((entry) => entry.turn)).toEqual([1, 2])
  })

  it('cancels a transcription that is finishing when muted, and ignores its late text', async () => {
    const h = setup()
    await h.controller.start()
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    expect(h.controller.getState().phase).toBe('thinking')
    const transcript = h.fake.transcripts[0]
    if (!transcript) throw new Error('expected transcript')
    h.controller.mute(true)
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', muted: true })
    expect(transcript.cancel).toHaveBeenCalledOnce()
    transcript.resolve('Late words')
    await flush()
    expect(h.transport.send).not.toHaveBeenCalled()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', muted: true })
  })

  it('does not stop an already sent reply or let the mic barge in while muted', async () => {
    const h = setup()
    await reachSpeaking(h)
    h.controller.mute(true)
    expect(h.controller.getState()).toMatchObject({ phase: 'speaking', muted: true })
    expect(h.output.stops()).toBe(0)
    h.capture.emit(repeat(SPEECH, 40))
    await flush()
    expect(h.transport.interrupt).not.toHaveBeenCalled()
    expect(h.controller.getState()).toMatchObject({ phase: 'speaking', muted: true })
    h.output.finishAudio()
    h.fake.replies[0]?.channel.push({ kind: 'done', waitingFor: null })
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', muted: true })
    h.controller.toggleMute()
    expect(h.controller.getState().muted).toBe(false)
  })
})

describe('voice call disconnects', () => {
  const failure = { kind: 'disconnected', error: 'Classify Server is not connected.' }

  it('ends the call visibly and releases the mic when the connection drops in listening', async () => {
    const h = setup()
    await h.controller.start()
    h.capture.emit(repeat(SPEECH, 15))
    await flush()
    const transcript = h.fake.transcripts[0]
    h.fake.disconnect()
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'idle', failure })
    expect(transcript?.cancel).toHaveBeenCalledOnce()
    expect(h.capture.stop).toHaveBeenCalledOnce()
    expect(h.transport.close).toHaveBeenCalledOnce()
    expect(h.releaseAudio).toHaveBeenCalledOnce()
    expect(h.fake.disconnectListeners.size).toBe(0)
  })

  it('ends the call visibly and releases the mic when the connection drops in thinking', async () => {
    const h = setup()
    const reply = await reachThinking(h)
    h.fake.disconnect()
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'idle', failure })
    expect(h.fake.transcripts[0]?.cancel).toHaveBeenCalledOnce()
    expect(h.capture.stop).toHaveBeenCalledOnce()
    expect(h.transport.close).toHaveBeenCalledOnce()
    expect(h.releaseAudio).toHaveBeenCalledOnce()
    reply?.channel.push({ kind: 'text', text: 'After disconnect. ' })
    reply?.channel.push({ kind: 'done', waitingFor: null })
    await flush()
    expect(h.transport.speak).not.toHaveBeenCalled()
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
    expect(h.transport.close).toHaveBeenCalledOnce()
    expect(h.releaseAudio).toHaveBeenCalledOnce()
  })

  it('retries cleanly after the connection is back', async () => {
    const h = setup()
    await h.controller.start()
    h.fake.disconnect()
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'idle', failure })
    expect(h.releaseAudio).toHaveBeenCalledOnce()
    await h.controller.start()
    await flush()
    expect(h.controller.getState()).toMatchObject({ phase: 'listening', failure: null })
    expect(h.claimAudio).toHaveBeenCalledTimes(2)
    expect(h.capture.start).toHaveBeenCalledTimes(2)
    expect(h.fake.disconnectListeners.size).toBe(1)
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    expect(h.fake.transcripts).toHaveLength(1)
  })
})

describe('voice call ending', () => {
  it('ends while starting, releases audio, and ignores the late open', async () => {
    const h = setup()
    let resolveOpen: (result: CallTransportResult<void>) => void = () => undefined
    h.transport.open.mockImplementationOnce(
      () =>
        new Promise<CallTransportResult<void>>((resolve) => {
          resolveOpen = resolve
        }),
    )
    const starting = h.controller.start()
    expect(h.controller.getState().phase).toBe('starting')
    await h.controller.end()
    expect(h.controller.getState().phase).toBe('idle')
    expect(h.transport.close).toHaveBeenCalledOnce()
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
    expect(h.transport.close).toHaveBeenCalledOnce()
    resolveCapture({ stop: stopRecording })
    await starting
    await flush()
    expect(stopRecording).toHaveBeenCalledOnce()
    expect(h.releaseAudio).toHaveBeenCalledOnce()
  })

  it('ends while listening, thinking, and speaking, releasing the mic and sessions without aborting the reply', async () => {
    const listening = setup()
    await listening.controller.start()
    listening.capture.emit(repeat(SPEECH, 15))
    await flush()
    const transcript = listening.fake.transcripts[0]
    await listening.controller.end()
    expect(listening.controller.getState().phase).toBe('idle')
    expect(listening.capture.stop).toHaveBeenCalledOnce()
    expect(transcript?.cancel).toHaveBeenCalledOnce()
    expect(listening.transport.close).toHaveBeenCalledOnce()
    expect(listening.transport.interrupt).not.toHaveBeenCalled()
    expect(listening.releaseAudio).toHaveBeenCalledOnce()
    await listening.controller.end()
    expect(listening.capture.stop).toHaveBeenCalledOnce()
    expect(listening.releaseAudio).toHaveBeenCalledOnce()

    const thinking = setup()
    const reply = await reachThinking(thinking)
    await thinking.controller.end()
    expect(thinking.controller.getState().phase).toBe('idle')
    expect(thinking.capture.stop).toHaveBeenCalledOnce()
    expect(thinking.fake.transcripts[0]?.cancel).toHaveBeenCalledOnce()
    expect(thinking.transport.close).toHaveBeenCalledOnce()
    expect(thinking.transport.interrupt).not.toHaveBeenCalled()
    expect(thinking.releaseAudio).toHaveBeenCalledOnce()
    reply?.channel.push({ kind: 'text', text: 'After end. ' })
    reply?.channel.push({ kind: 'done', waitingFor: null })
    await flush()
    expect(thinking.transport.speak).not.toHaveBeenCalled()

    const speaking = setup()
    await reachSpeaking(speaking)
    await speaking.controller.end()
    expect(speaking.controller.getState().phase).toBe('idle')
    expect(speaking.output.stops()).toBeGreaterThanOrEqual(1)
    expect(speaking.capture.stop).toHaveBeenCalledOnce()
    expect(speaking.transport.close).toHaveBeenCalledOnce()
    expect(speaking.transport.interrupt).not.toHaveBeenCalled()
    expect(speaking.releaseAudio).toHaveBeenCalledOnce()
  })

  it('ignores a late send answer after the call ended', async () => {
    const h = setup()
    await h.controller.start()
    h.capture.emit(repeat(SPEECH, 20))
    await flush()
    h.capture.emit(repeat(SILENCE, 36))
    await flush()
    let resolveSend: (result: CallTransportResult<AsyncIterable<CallReplyEvent>>) => void = () =>
      undefined
    h.transport.send.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSend = resolve
        }),
    )
    h.fake.transcripts[0]?.resolve('Hello')
    await flush()
    await h.controller.end()
    resolveSend({ ok: true, value: asyncQueue<CallReplyEvent>().iterable })
    await flush()
    expect(h.controller.getState().phase).toBe('idle')
    expect(h.transport.speak).not.toHaveBeenCalled()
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
      h.transport.open.mockResolvedValueOnce({ ok: false, error: entry.error })
      await h.controller.start()
      await flush()
      expect(h.controller.getState()).toMatchObject({ phase: 'idle', failure: entry.failure })
      expect(h.capture.start).not.toHaveBeenCalled()
      expect(h.transport.close).toHaveBeenCalledOnce()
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
    expect(refused.transport.close).toHaveBeenCalledOnce()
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

  it('ends visibly on an STT failure mid-utterance and on a failed transcript', async () => {
    const mid = setup()
    await mid.controller.start()
    mid.capture.emit(repeat(SPEECH, 20))
    await flush()
    mid.fake.transcripts[0]?.error({ kind: 'stt-failed', error: 'engine stalled' })
    await flush()
    expect(mid.controller.getState()).toMatchObject({
      phase: 'idle',
      failure: { kind: 'stt-failed', error: 'engine stalled' },
    })
    expect(mid.capture.stop).toHaveBeenCalledOnce()
    expect(mid.fake.transcripts[0]?.cancel).toHaveBeenCalledOnce()
    expect(mid.transport.close).toHaveBeenCalledOnce()
    expect(mid.releaseAudio).toHaveBeenCalledOnce()

    const finish = setup()
    await finish.controller.start()
    finish.capture.emit(repeat(SPEECH, 20))
    await flush()
    finish.capture.emit(repeat(SILENCE, 36))
    await flush()
    finish.fake.transcripts[0]?.reject({
      kind: 'disconnected',
      error: 'Classify Server is not connected.',
    })
    await flush()
    expect(finish.controller.getState()).toMatchObject({
      phase: 'idle',
      failure: { kind: 'disconnected', error: 'Classify Server is not connected.' },
    })
    expect(finish.capture.stop).toHaveBeenCalledOnce()
    expect(finish.transport.close).toHaveBeenCalledOnce()
    expect(finish.releaseAudio).toHaveBeenCalledOnce()
  })

  it('ends visibly on TTS failure before and during speech', async () => {
    const before = setup()
    before.transport.speak.mockResolvedValueOnce({
      ok: false,
      error: { kind: 'tts-failed', error: 'engine crashed' },
    })
    const firstReply = await reachThinking(before)
    firstReply?.channel.push({ kind: 'text', text: 'Hi there. ' })
    await flush()
    expect(before.controller.getState()).toMatchObject({
      phase: 'idle',
      failure: { kind: 'tts-failed', error: 'engine crashed' },
    })
    expect(before.capture.stop).toHaveBeenCalledOnce()
    expect(before.transport.close).toHaveBeenCalledOnce()
    expect(before.releaseAudio).toHaveBeenCalledOnce()

    const during = setup()
    during.transport.speak.mockResolvedValueOnce({
      ok: true,
      value: speechOf([
        { kind: 'audio', audio: Uint8Array.of(0, 0x40), rate: 24_000, done: false },
        { kind: 'failed', error: { kind: 'no-tts', notice: { kind: 'no-engine' } } },
      ]),
    })
    const secondReply = await reachThinking(during)
    secondReply?.channel.push({ kind: 'text', text: 'Hi there. ' })
    await flush()
    expect(during.controller.getState()).toMatchObject({
      phase: 'idle',
      failure: { kind: 'tts-unready', notice: { kind: 'no-engine' } },
    })
    expect(during.output.stops()).toBeGreaterThanOrEqual(1)
    expect(during.capture.stop).toHaveBeenCalledOnce()
    expect(during.transport.close).toHaveBeenCalledOnce()
    expect(during.releaseAudio).toHaveBeenCalledOnce()
  })

  it('ends visibly on send and reply-stream disconnects', async () => {
    const send = setup()
    await send.controller.start()
    send.capture.emit(repeat(SPEECH, 20))
    await flush()
    send.capture.emit(repeat(SILENCE, 36))
    await flush()
    send.transport.send.mockResolvedValueOnce({
      ok: false,
      error: { kind: 'disconnected', error: 'Classify Server is not connected.' },
    })
    send.fake.transcripts[0]?.resolve('Hello')
    await flush()
    expect(send.controller.getState()).toMatchObject({
      phase: 'idle',
      failure: { kind: 'disconnected', error: 'Classify Server is not connected.' },
    })
    expect(send.capture.stop).toHaveBeenCalledOnce()
    expect(send.releaseAudio).toHaveBeenCalledOnce()

    const reply = setup()
    const channel = await reachThinking(reply)
    channel?.channel.push({ kind: 'failed', error: { kind: 'disconnected', error: 'gone' } })
    await flush()
    expect(reply.controller.getState()).toMatchObject({
      phase: 'idle',
      failure: { kind: 'disconnected', error: 'gone' },
    })
    expect(reply.capture.stop).toHaveBeenCalledOnce()
    expect(reply.releaseAudio).toHaveBeenCalledOnce()
  })

  it('dismisses a visible failure with end and can start again', async () => {
    const h = setup()
    h.transport.open.mockResolvedValueOnce({ ok: false, error: { kind: 'outdated' } })
    await h.controller.start()
    await flush()
    expect(h.controller.getState().failure).toEqual({ kind: 'outdated' })
    await h.controller.end()
    expect(h.controller.getState()).toMatchObject({ phase: 'idle', failure: null })
    await h.controller.start()
    expect(h.controller.getState().phase).toBe('listening')
    expect(h.claimAudio).toHaveBeenCalledTimes(2)
  })
})
