import { describe, expect, it, vi } from 'vitest'
import type { VoiceEngineState } from '@chaeyn/classify-protocol'
import type { AssistantPush, Run } from '../../shared/assistant'
import type { ClassifyServerView } from '../../shared/connection'
import type {
  VoiceCallApi,
  VoiceCallEvent,
  VoiceCallEventBody,
  VoiceCallOpenResult,
  VoiceResult,
  VoiceSpeech,
  VoiceStatus,
} from '../../shared/voice'
import { createCallController } from './callController'
import { createLegacyCallTransport, type CallVoiceApi } from './callAdapter'
import { createServerCallTransport } from './callServer'

const flush = async () => {
  for (let index = 0; index < 12; index += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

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
const SILENCE = new Uint8Array(FRAME_BYTES)

function repeat(frame: Uint8Array, count: number): Uint8Array {
  const out = new Uint8Array(frame.byteLength * count)
  for (let index = 0; index < count; index += 1) out.set(frame, index * frame.byteLength)
  return out
}

function createFakeCapture() {
  let listener: ((chunk: Uint8Array) => void) | null = null
  const stop = vi.fn(async () => {
    listener = null
  })
  const start = vi.fn(async (onAudio: (chunk: Uint8Array) => void) => {
    listener = onAudio
    return { stop }
  })
  return {
    capture: { start },
    emit(chunk: Uint8Array) {
      listener?.(chunk)
    },
    stop,
  }
}

function createFakeOutput() {
  const plays: { samples: number[]; rate: number }[] = []
  const sources: { resolve(): void }[] = []
  let stops = 0
  const output = {
    open() {
      let last: Promise<void> = Promise.resolve()
      let stopped = false
      return {
        play(samples: Float32Array, rate: number) {
          const before = last
          let release: () => void = () => undefined
          const source = { resolve: () => release() }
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
    finishAudio() {
      for (const source of sources) source.resolve()
    },
    stops: () => stops,
  }
}

const ENGINE: VoiceEngineState = {
  engine: 'cohere-nano',
  backend: 'builtin',
  remote: false,
  ready: true,
  reason: null,
}

const CANORA: VoiceEngineState = { ...ENGINE, engine: 'canora-korean' }

function status(): VoiceStatus {
  return { stt: [ENGINE], tts: [CANORA], gpuServer: null }
}

function run(overrides: Partial<Run> = {}): Run {
  return {
    runId: 'run-1',
    sessionKey: 'agent:bot:main',
    agentId: 'bot',
    state: 'running',
    startedAt: 1,
    endedAt: null,
    progress: null,
    draft: '',
    error: null,
    steps: [],
    ...overrides,
  }
}

type Driver = {
  controller: ReturnType<typeof createCallController>
  capture: ReturnType<typeof createFakeCapture>
  output: ReturnType<typeof createFakeOutput>
  claimAudio: ReturnType<typeof vi.fn>
  releaseAudio: ReturnType<typeof vi.fn>
  start(): Promise<void>
  speak(text: string): Promise<void>
  replyStream(text: string): Promise<void>
  finishReply(): Promise<void>
  finishAudio(): void
  disconnect(): Promise<void>
  cancelCount(): number
  interruptCount(): number
  closeCount(): number
  plays(): number
}

function legacyDriver(): Driver {
  let transcript = ''
  let sessions = 0
  let ttsSessions = 0
  let ttsReads = 0
  const listeners = new Set<(push: AssistantPush) => void>()
  let view: ClassifyServerView = {
    reach: { kind: 'address', url: 'wss://classify.example.com' },
    status: { kind: 'connected' },
  }
  const connectionListeners = new Set<(view: ClassifyServerView) => void>()
  const api = {
    status: vi.fn<CallVoiceApi['status']>(async () => ({ ok: true as const, value: status() })),
    microphone: vi.fn<CallVoiceApi['microphone']>(async () => true),
    open: vi.fn<CallVoiceApi['open']>(async () => ({
      ok: true as const,
      value: { session: `stt-${String(++sessions)}` },
    })),
    push: vi.fn<CallVoiceApi['push']>(async () => ({ ok: true as const, value: null })),
    close: vi.fn<CallVoiceApi['close']>(async () => ({
      ok: true as const,
      value: { text: transcript, engine: ENGINE.engine },
    })),
    cancel: vi.fn<CallVoiceApi['cancel']>(async () => ({ ok: true as const, value: null })),
    onPartial: () => () => undefined,
    ttsOpen: vi.fn<CallVoiceApi['ttsOpen']>(async () => ({
      ok: true as const,
      value: { session: `tts-${String(++ttsSessions)}` },
    })),
    ttsRead: vi.fn<CallVoiceApi['ttsRead']>(async () => {
      ttsReads += 1
      const speech: VoiceResult<VoiceSpeech> = {
        ok: true,
        value: { audio: Uint8Array.of(0, 0x40), rate: 24_000, done: true },
      }
      return speech
    }),
    ttsCancel: vi.fn<CallVoiceApi['ttsCancel']>(async () => ({ ok: true as const, value: null })),
  }
  const sendInputs: string[] = []
  const assistant = {
    send: vi.fn(async (input: { text: string }) => {
      sendInputs.push(input.text)
      return { ok: true as const, runId: 'run-1' }
    }),
    abort: vi.fn(async () => undefined),
    subscribe: vi.fn((listener: (push: AssistantPush) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }),
  }
  const connection = {
    get: vi.fn(async () => view),
    onChange: vi.fn((listener: (next: ClassifyServerView) => void) => {
      connectionListeners.add(listener)
      return () => connectionListeners.delete(listener)
    }),
  }
  const transport = createLegacyCallTransport({
    voice: api,
    assistant,
    connection,
    sessionKey: 'agent:bot:main',
  })
  const originalClose = transport.close.bind(transport)
  const closeSpy = vi.fn(async () => {
    await originalClose()
  })
  transport.close = closeSpy
  const capture = createFakeCapture()
  const output = createFakeOutput()
  const claimAudio = vi.fn()
  const releaseAudio = vi.fn()
  const controller = createCallController({
    createTransport: () => transport,
    capture: capture.capture,
    output: output.output,
    claimAudio,
    releaseAudio,
  })
  const emitPush = (push: AssistantPush) => {
    for (const listener of listeners) listener(push)
  }
  let latestReply = ''
  const driver: Driver = {
    controller,
    capture,
    output,
    claimAudio,
    releaseAudio,
    async start() {
      await controller.start()
      await flush()
    },
    async speak(text) {
      transcript = text
      const beforeSends = assistant.send.mock.calls.length
      capture.emit(repeat(SPEECH, 20))
      await flush()
      capture.emit(repeat(SILENCE, 36))
      await flush()
      if (text.trim() !== '') {
        await until(
          () =>
            assistant.send.mock.calls.length > beforeSends &&
            controller.getState().phase === 'thinking',
        )
      } else {
        await until(() => controller.getState().phase === 'listening')
      }
    },
    async replyStream(text) {
      latestReply = text
      if (text.trim() === '') return
      emitPush({ type: 'run', run: run({ draft: text }) })
      await until(() => output.plays.length > 0 || controller.getState().phase === 'speaking')
    },
    async finishReply() {
      emitPush({ type: 'run', run: run({ state: 'done', draft: latestReply }) })
      await flush()
    },
    finishAudio() {
      output.finishAudio()
    },
    async disconnect() {
      view = { ...view, status: { kind: 'reconnecting', retryInMs: 1000, reason: 'down' } }
      for (const listener of [...connectionListeners]) listener(view)
      await flush()
    },
    cancelCount: () => api.cancel.mock.calls.length,
    interruptCount: () => assistant.abort.mock.calls.length,
    closeCount: () => closeSpy.mock.calls.length,
    plays: () => output.plays.length,
  }
  void sendInputs
  void ttsReads
  return driver
}

function serverDriver(): Driver {
  const session = 'session-adapter-1'
  const listeners = new Set<(event: VoiceCallEvent) => void>()
  const api = {
    open: vi.fn<VoiceCallApi['open']>(async (): Promise<VoiceCallOpenResult> => ({
      ok: true,
      value: { session },
    })),
    close: vi.fn<VoiceCallApi['close']>(async () => undefined),
    interrupt: vi.fn<VoiceCallApi['interrupt']>(async () => undefined),
    startTurn: vi.fn<VoiceCallApi['startTurn']>(),
    endTurn: vi.fn<VoiceCallApi['endTurn']>(),
    cancelTurn: vi.fn<VoiceCallApi['cancelTurn']>(),
    pushAudio: vi.fn<VoiceCallApi['pushAudio']>(),
    onEvent: vi.fn<VoiceCallApi['onEvent']>((listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }),
  }
  const emit = (body: VoiceCallEventBody) => {
    for (const listener of listeners) listener({ ...body, session })
  }
  const transport = createServerCallTransport({
    call: api,
    sessionKey: 'agent:bot:main',
    newSession: () => session,
  })
  const closeSpy = vi.spyOn(transport, 'close')
  const capture = createFakeCapture()
  const output = createFakeOutput()
  const claimAudio = vi.fn()
  const releaseAudio = vi.fn()
  const controller = createCallController({
    createTransport: () => transport,
    capture: capture.capture,
    output: output.output,
    claimAudio,
    releaseAudio,
  })
  let turn = 0
  const driver: Driver = {
    controller,
    capture,
    output,
    claimAudio,
    releaseAudio,
    async start() {
      await controller.start()
      await flush()
    },
    async speak(text) {
      const before = api.startTurn.mock.calls.length
      capture.emit(repeat(SPEECH, 20))
      await flush()
      capture.emit(repeat(SILENCE, 36))
      await flush()
      await until(() => api.startTurn.mock.calls.length > before)
      turn = (api.startTurn.mock.calls.at(-1)?.[1] as number | undefined) ?? turn + 1
      await until(() => controller.getState().phase === 'thinking')
      if (text.trim() !== '') {
        emit({ kind: 'transcript', turn, text, final: true })
        await flush()
      } else {
        emit({ kind: 'turn-done', turn, waitingFor: null })
        await until(() => controller.getState().phase === 'listening')
      }
    },
    async replyStream(text) {
      if (text.trim() === '') return
      emit({ kind: 'speech-start', turn, rate: 24_000 })
      emit({ kind: 'speech-audio', turn, audio: Uint8Array.of(0, 0x40) })
      emit({ kind: 'speech-end', turn })
      await until(() => output.plays.length > 0)
    },
    async finishReply() {
      emit({ kind: 'turn-done', turn, waitingFor: null })
      await flush()
    },
    finishAudio() {
      output.finishAudio()
    },
    async disconnect() {
      emit({ kind: 'disconnected' })
      await flush()
    },
    cancelCount: () => api.cancelTurn.mock.calls.length,
    interruptCount: () => api.interrupt.mock.calls.length,
    closeCount: () => closeSpy.mock.calls.length,
    plays: () => output.plays.length,
  }
  return driver
}

const adapters: [string, () => Driver][] = [
  ['legacy', legacyDriver],
  ['server', serverDriver],
]

for (const [name, make] of adapters) {
  describe(`call controller with the ${name} adapter`, () => {
    it('runs a full turn and returns to listening only after turn done and playback drain', async () => {
      const h = make()
      await h.start()
      expect(h.controller.getState().phase).toBe('listening')
      await h.speak('Hello bot')
      expect(h.controller.getState()).toMatchObject({ phase: 'thinking', turn: 1 })
      await h.replyStream('Hi there. ')
      expect(h.controller.getState().phase).toBe('speaking')
      expect(h.plays()).toBe(1)
      await h.finishReply()
      await flush()
      expect(h.controller.getState().phase).toBe('speaking')
      h.finishAudio()
      await until(() => h.controller.getState().phase === 'listening')
      expect(h.controller.getState()).toMatchObject({
        phase: 'listening',
        turn: 1,
        partial: '',
        waitingFor: null,
      })
    })

    it('ends an empty transcript with turn done and no message', async () => {
      const h = make()
      await h.start()
      await h.speak('   ')
      expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 1, partial: '' })
      expect(h.plays()).toBe(0)
    })

    it('barges in with interrupt and a new turn while ignoring the old reply', async () => {
      const h = make()
      await h.start()
      await h.speak('Hello bot')
      h.capture.emit(repeat(SPEECH, 25))
      await until(() => h.controller.getState().turn === 2)
      expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2 })
      await flush()
      expect(h.interruptCount()).toBeGreaterThan(0)
      expect(h.plays()).toBe(0)
    })

    it('cancels an uncommitted turn on mute and resumes with the next turn', async () => {
      const h = make()
      await h.start()
      h.capture.emit(repeat(SPEECH, 20))
      await flush()
      expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 1 })
      h.controller.mute(true)
      expect(h.cancelCount()).toBeGreaterThan(0)
      expect(h.controller.getState()).toMatchObject({
        phase: 'listening',
        muted: true,
        partial: '',
      })
      h.controller.mute(false)
      h.capture.emit(repeat(SPEECH, 20))
      await flush()
      expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 2, muted: false })
    })

    it('keeps a committed reply playing while muted', async () => {
      const h = make()
      await h.start()
      await h.speak('Hello bot')
      await h.replyStream('Hi there. ')
      expect(h.controller.getState().phase).toBe('speaking')
      const cancels = h.cancelCount()
      h.controller.mute(true)
      expect(h.cancelCount()).toBe(cancels)
      expect(h.output.stops()).toBe(0)
      expect(h.controller.getState()).toMatchObject({ phase: 'speaking', muted: true })
      await h.finishReply()
      h.finishAudio()
      await until(() => h.controller.getState().phase === 'listening')
      expect(h.controller.getState()).toMatchObject({ phase: 'listening', muted: true })
    })

    it('ends the call without interrupting the reply and releases the microphone', async () => {
      const h = make()
      await h.start()
      await h.speak('Hello bot')
      await h.replyStream('Hi there. ')
      await h.controller.end()
      expect(h.controller.getState().phase).toBe('idle')
      expect(h.capture.stop).toHaveBeenCalledOnce()
      expect(h.interruptCount()).toBe(0)
      expect(h.releaseAudio).toHaveBeenCalledOnce()
      expect(h.closeCount()).toBeGreaterThan(0)
    })

    it('ends the call visibly and releases the microphone when the connection drops', async () => {
      const h = make()
      await h.start()
      await h.disconnect()
      await flush()
      expect(h.controller.getState()).toMatchObject({
        phase: 'idle',
        failure: { kind: 'disconnected', error: 'Classify Server is not connected.' },
      })
      expect(h.capture.stop).toHaveBeenCalledOnce()
      expect(h.releaseAudio).toHaveBeenCalledOnce()
      expect(h.closeCount()).toBeGreaterThan(0)
    })

    it('ignores voice activity while muted', async () => {
      const h = make()
      await h.start()
      h.controller.mute(true)
      h.capture.emit(repeat(SPEECH, 20))
      h.capture.emit(repeat(SILENCE, 36))
      await flush()
      expect(h.controller.getState()).toMatchObject({ phase: 'listening', turn: 0, muted: true })
      expect(h.cancelCount()).toBe(0)
    })
  })
}
