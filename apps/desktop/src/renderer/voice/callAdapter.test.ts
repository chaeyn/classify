import { describe, expect, it, vi } from 'vitest'
import { VOICE_TTS_TEXT_MAX, type VoiceEngineState } from '@chaeyn/classify-protocol'
import type { AssistantPush, Message, Run, SendInput, SendResult } from '../../shared/assistant'
import type { ClassifyServerStatus, ClassifyServerView } from '../../shared/connection'
import type { VoiceDeviceApi, VoiceResult, VoiceSpeech, VoiceStatus } from '../../shared/voice'
import {
  createLegacyCallTransport,
  type CallAssistantApi,
  type CallConnectionApi,
  type CallVoiceApi,
} from './callAdapter'
import type { CallTransportError, CallTransportEvent } from './callTransport'

const flush = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

const NANO: VoiceEngineState = {
  engine: 'cohere-nano',
  backend: 'builtin',
  remote: false,
  ready: true,
  reason: null,
}

const CANORA: VoiceEngineState = { ...NANO, engine: 'canora-korean' }

const SESSION_KEY = 'agent:bot:main'

function status(overrides: Partial<VoiceStatus> = {}): VoiceStatus {
  return { stt: [NANO], tts: [CANORA], gpuServer: null, ...overrides }
}

function speech(
  audio: number[] = [0, 0x40],
  rate = 24_000,
  done = false,
): VoiceResult<VoiceSpeech> {
  return { ok: true, value: { audio: Uint8Array.from(audio), rate, done } }
}

function message(id: string, overrides: Partial<Message> = {}): Message {
  return {
    id,
    role: 'assistant',
    text: 'Reply',
    timestamp: 1,
    attachments: [],
    error: false,
    tool: null,
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

type SetupOptions = {
  status?: VoiceResult<VoiceStatus>
  microphone?: boolean
  device?: VoiceDeviceApi
  connection?: CallConnectionApi
  send?: (input: SendInput) => Promise<SendResult>
  ttsReads?: VoiceResult<VoiceSpeech>[]
  transcript?: string
  holdDrains?: boolean
}

function setup(options: SetupOptions = {}) {
  let partial: ((event: { session: string; text: string; engine: string }) => void) | null = null
  let pushed: string[] = []
  let ttsReads = options.ttsReads ?? null
  let opened = 0
  let sessions = 0
  let transcript = options.transcript ?? '  heard words  '
  let closeOverride:
    ((session: string) => Promise<VoiceResult<{ text: string; engine: string }>>) | null = null
  const api = {
    status: vi.fn<CallVoiceApi['status']>(
      async () => options.status ?? { ok: true, value: status() },
    ),
    microphone: vi.fn<CallVoiceApi['microphone']>(async () => options.microphone ?? true),
    open: vi.fn<CallVoiceApi['open']>(async () => ({
      ok: true as const,
      value: { session: `stt-${String(++sessions)}` },
    })),
    push: vi.fn<CallVoiceApi['push']>(async (session, audio) => {
      pushed.push(`${session}:${String(audio.byteLength)}`)
      return { ok: true as const, value: null }
    }),
    close: vi.fn<CallVoiceApi['close']>(async (session) => {
      if (closeOverride) return closeOverride(session)
      return { ok: true as const, value: { text: transcript, engine: 'cohere-nano' } }
    }),
    cancel: vi.fn<CallVoiceApi['cancel']>(async () => ({ ok: true as const, value: null })),
    onPartial(listener: (event: { session: string; text: string; engine: string }) => void) {
      partial = listener
      return () => {
        partial = null
      }
    },
    ttsOpen: vi.fn<CallVoiceApi['ttsOpen']>(async () => ({
      ok: true as const,
      value: { session: `tts-${String(++opened)}` },
    })),
    ttsRead: vi.fn<CallVoiceApi['ttsRead']>(async () => {
      if (ttsReads === null) return speech([0, 0x40], 24_000, true)
      if (ttsReads.length > 0) return ttsReads.shift() as VoiceResult<VoiceSpeech>
      return speech([0, 0x40], 24_000, true)
    }),
    ttsCancel: vi.fn<CallVoiceApi['ttsCancel']>(async () => ({ ok: true as const, value: null })),
  }
  const listeners = new Set<(event: AssistantPush) => void>()
  const sendInputs: SendInput[] = []
  const assistant = {
    send: vi.fn<CallAssistantApi['send']>(async (input) => {
      sendInputs.push(input)
      return options.send ? options.send(input) : { ok: true as const, runId: 'run-1' }
    }),
    abort: vi.fn<CallAssistantApi['abort']>(async () => undefined),
    subscribe: vi.fn<CallAssistantApi['subscribe']>((listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }),
  }
  const transport = createLegacyCallTransport({
    voice: api,
    assistant,
    sessionKey: SESSION_KEY,
    ...(options.device ? { device: options.device } : {}),
    ...(options.connection ? { connection: options.connection } : {}),
  })
  const events: CallTransportEvent[] = []
  const pendingDrains: number[] = []
  void (async () => {
    for await (const event of transport.events()) {
      events.push(event)
      if (event.kind === 'speech-end') {
        if (options.holdDrains) pendingDrains.push(event.turn)
        else transport.speechDrained(event.turn)
      }
    }
  })()
  const acknowledgeDrain = (turn: number) => {
    const index = pendingDrains.indexOf(turn)
    if (index !== -1) pendingDrains.splice(index, 1)
    transport.speechDrained(turn)
  }
  const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))
  const emit = (event: AssistantPush) => {
    for (const listener of listeners) listener(event)
  }
  const resolveSession = (name: string, text: string) => {
    closeOverride = async (session) =>
      session === name
        ? { ok: true as const, value: { text, engine: 'cohere-nano' } }
        : { ok: true as const, value: { text: '', engine: 'cohere-nano' } }
  }
  return {
    api,
    assistant,
    transport,
    events,
    emit,
    until,
    sendInputs,
    pushed: () => pushed,
    resetPushed: () => {
      pushed = []
    },
    emitPartial: (session: string, text: string) =>
      partial?.({ session, text, engine: NANO.engine }),
    setTtsReads: (reads: VoiceResult<VoiceSpeech>[] | null) => {
      ttsReads = reads
    },
    setTranscript: (text: string) => {
      transcript = text
    },
    setClose: (
      fn: ((session: string) => Promise<VoiceResult<{ text: string; engine: string }>>) | null,
    ) => {
      closeOverride = fn
    },
    resolveSession,
    listeners,
    acknowledgeDrain,
  }
}

function run(overrides: Partial<Run> = {}): Run {
  return {
    runId: 'run-1',
    sessionKey: SESSION_KEY,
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

type ReplySummary =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'done'; readonly waitingFor: string | null }

function replySummary(events: readonly CallTransportEvent[], turn = 1): ReplySummary[] {
  const out: ReplySummary[] = []
  for (const event of events) {
    if (event.kind === 'reply' && event.turn === turn) out.push({ kind: 'text', text: event.text })
    if (event.kind === 'turn-done' && event.turn === turn) {
      out.push({ kind: 'done', waitingFor: event.waitingFor })
    }
  }
  return out
}

function fates(events: readonly CallTransportEvent[]) {
  return events.filter(
    (event): event is Extract<CallTransportEvent, { kind: 'error' }> => event.kind === 'error',
  )
}

function speechEvents(events: readonly CallTransportEvent[]) {
  return events.filter(
    (event) =>
      event.kind === 'speech-start' || event.kind === 'speech-audio' || event.kind === 'speech-end',
  )
}

async function say(h: ReturnType<typeof setup>, turn: number, text: string) {
  const before = h.sendInputs.length
  h.setTranscript(text)
  h.transport.startTurn(turn)
  h.transport.endTurn(turn)
  await h.until(() =>
    h.events.some((event) => event.kind === 'transcript' && event.final && event.turn === turn),
  )
  if (text.trim() !== '') {
    await h.until(() => h.sendInputs.length > before)
  }
}

function errorKind(result: { ok: boolean; error?: CallTransportError }): string {
  return result.ok ? 'ok' : (result.error?.kind ?? 'none')
}

describe('call transport adapter setup', () => {
  it('reports an outdated server, a disconnected server, missing engines, and a denied microphone', async () => {
    const outdated = setup({
      status: {
        ok: false,
        code: 'outdated',
        error: 'Update Classify Server.',
        missing: { side: 'server', feature: 'voice.status' },
      },
    })
    expect(errorKind(await outdated.transport.open())).toBe('outdated')

    const offline = setup({
      status: { ok: false, code: 'offline', error: 'Classify Server is not connected.' },
    })
    expect(await offline.transport.open()).toEqual({
      ok: false,
      error: { kind: 'disconnected', error: 'Classify Server is not connected.' },
    })

    const noStt = setup({
      status: {
        ok: true,
        value: status({ stt: [{ ...NANO, ready: false, reason: 'not_installed' }] }),
      },
    })
    expect(await noStt.transport.open()).toEqual({
      ok: false,
      error: {
        kind: 'no-stt',
        notice: { kind: 'not-installed', engine: 'cohere-nano' },
      },
    })

    const noTts = setup({
      status: {
        ok: true,
        value: status({ tts: [{ ...CANORA, ready: false, reason: 'no_model' }] }),
      },
    })
    expect(await noTts.transport.open()).toEqual({
      ok: false,
      error: {
        kind: 'no-tts',
        notice: { kind: 'no-model', engine: 'canora-korean' },
      },
    })

    const mic = setup({ microphone: false })
    expect(await mic.transport.open()).toEqual({ ok: false, error: { kind: 'microphone' } })
    expect(mic.api.microphone).toHaveBeenCalledOnce()
  })

  it('opens with a ready server, and accepts on-device speech without a server STT engine', async () => {
    const ready = setup()
    expect(await ready.transport.open()).toEqual({ ok: true, value: undefined })
    expect(ready.assistant.subscribe).toHaveBeenCalledOnce()

    const device: VoiceDeviceApi = {
      available: vi.fn(async () => true),
      locales: vi.fn(async () => []),
      open: vi.fn(async () => ({ ok: true as const, value: { session: 'speech-1' } })),
      push: vi.fn(async () => ({ ok: true as const, value: null })),
      close: vi.fn(async () => ({ ok: true as const, value: { text: 'device' } })),
      cancel: vi.fn(async () => ({ ok: true as const, value: null })),
    }
    const onDevice = setup({
      device,
      status: {
        ok: true,
        value: status({ stt: [{ ...NANO, ready: false, reason: 'not_installed' }] }),
      },
    })
    expect(await onDevice.transport.open()).toEqual({ ok: true, value: undefined })
  })
})

describe('call transport transcription', () => {
  it('streams audio to the server engine, forwards partials, and returns the trimmed transcript', async () => {
    const h = setup({ transcript: '  heard words  ' })
    await h.transport.open()
    h.transport.startTurn(1)
    h.transport.pushAudio(1, Uint8Array.of(1, 2, 3, 4))
    await h.until(() => h.api.open.mock.calls.length === 1)
    await flush()
    h.emitPartial('stt-1', 'hel')
    h.emitPartial('stt-other', 'wrong')
    await flush()
    expect(h.api.push).toHaveBeenCalledExactlyOnceWith('stt-1', Uint8Array.of(1, 2, 3, 4))
    expect(
      h.events.filter(
        (event): event is Extract<CallTransportEvent, { kind: 'transcript' }> =>
          event.kind === 'transcript',
      ),
    ).toEqual([{ kind: 'transcript', turn: 1, text: 'hel', final: false }])
    h.transport.endTurn(1)
    await h.until(() => h.events.some((event) => event.kind === 'transcript' && event.final))
    expect(h.events.find((event) => event.kind === 'transcript' && event.final)).toEqual({
      kind: 'transcript',
      turn: 1,
      text: 'heard words',
      final: true,
    })
    expect(h.api.close).toHaveBeenCalledExactlyOnceWith('stt-1')
    await h.transport.close()
  })

  it('uses the device engine first and falls back to the server with retained audio', async () => {
    const devicePushes: Uint8Array[] = []
    const deviceListeners: ((event: { session: string; text: string }) => void)[] = []
    const device: VoiceDeviceApi = {
      available: vi.fn(async () => true),
      locales: vi.fn(async () => []),
      open: vi.fn(async () => ({ ok: true as const, value: { session: 'speech-1' } })),
      push: vi.fn(async (_session, audio) => {
        devicePushes.push(audio.slice())
        return { ok: false as const, code: 'failed' as const, error: 'speech analyzer stopped' }
      }),
      close: vi.fn(async () => ({ ok: true as const, value: { text: 'device words' } })),
      cancel: vi.fn(async () => ({ ok: true as const, value: null })),
      onPartial(listener) {
        deviceListeners.push(listener)
        return () => {
          deviceListeners.length = 0
        }
      },
    }
    const h = setup({ device, transcript: '  heard words  ' })
    await h.transport.open()
    h.transport.startTurn(1)
    await h.until(() => deviceListeners.length === 1)
    await flush()
    for (const listener of deviceListeners)
      listener({ session: 'speech-1', text: 'device partial' })
    h.transport.pushAudio(1, Uint8Array.of(5, 6))
    await flush()
    expect(devicePushes).toEqual([Uint8Array.of(5, 6)])
    expect(h.api.open).toHaveBeenCalledOnce()
    expect(h.pushed()).toEqual(['stt-1:2'])
    expect(
      h.events.filter(
        (event): event is Extract<CallTransportEvent, { kind: 'transcript' }> =>
          event.kind === 'transcript',
      ),
    ).toEqual([{ kind: 'transcript', turn: 1, text: 'device partial', final: false }])
    h.transport.endTurn(1)
    await h.until(() => h.events.some((event) => event.kind === 'transcript' && event.final))
    expect(h.events.find((event) => event.kind === 'transcript' && event.final)).toEqual({
      kind: 'transcript',
      turn: 1,
      text: 'heard words',
      final: true,
    })
    expect(device.cancel).toHaveBeenCalledExactlyOnceWith('speech-1')
    await h.transport.close()
  })

  it('reports an engine failure mid-utterance and cancels the session', async () => {
    const h = setup()
    h.api.push.mockResolvedValueOnce({ ok: false, code: 'failed', error: 'engine stalled' })
    await h.transport.open()
    h.transport.startTurn(1)
    h.transport.pushAudio(1, Uint8Array.of(1, 2))
    await h.until(() => fates(h.events).length > 0)
    expect(fates(h.events)).toEqual([
      {
        kind: 'error',
        turn: 1,
        error: { kind: 'stt-failed', error: 'engine stalled' },
        fatal: true,
      },
    ])
    expect(h.api.cancel).toHaveBeenCalledExactlyOnceWith('stt-1')
    await h.transport.close()
  })

  it('maps an offline status to disconnected and a cancelled session to no reply', async () => {
    const offline = setup()
    offline.api.open.mockResolvedValueOnce({
      ok: false,
      code: 'offline',
      error: 'Classify Server is not connected.',
    })
    await offline.transport.open()
    offline.transport.startTurn(1)
    await offline.until(() => fates(offline.events).length > 0)
    expect(fates(offline.events)).toEqual([
      {
        kind: 'error',
        turn: 1,
        error: { kind: 'disconnected', error: 'Classify Server is not connected.' },
        fatal: true,
      },
    ])

    const h = setup({ transcript: 'Hello' })
    await h.transport.open()
    h.transport.startTurn(1)
    h.transport.endTurn(1)
    h.transport.cancelTurn(1)
    await flush()
    expect(fates(h.events)).toEqual([])
    expect(h.sendInputs).toEqual([])
    await h.transport.close()
  })
})

describe('call transport connection status', () => {
  function fakeConnection(initial: ClassifyServerStatus = { kind: 'connected' }) {
    let view: ClassifyServerView = {
      reach: { kind: 'address', url: 'wss://classify.example.com' },
      status: initial,
    }
    const listeners = new Set<(view: ClassifyServerView) => void>()
    const connection: CallConnectionApi = {
      get: vi.fn(async () => view),
      onChange: vi.fn((listener) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }),
    }
    return {
      connection,
      listeners,
      setStatus(status: ClassifyServerStatus) {
        view = { ...view, status }
        for (const listener of [...listeners]) listener(view)
      },
    }
  }

  it('reports a connection drop through the event stream without server details', async () => {
    const fake = fakeConnection()
    const h = setup({ connection: fake.connection })
    await h.transport.open()
    await flush()
    expect(h.events.filter((event) => event.kind === 'disconnected')).toEqual([])
    fake.setStatus({
      kind: 'reconnecting',
      retryInMs: 1000,
      reason: 'ssh to private-host.example failed',
    })
    await h.until(() => h.events.filter((event) => event.kind === 'disconnected').length === 1)
    fake.setStatus({ kind: 'refused', code: 'revoked', reason: 'private server reason' })
    await flush()
    expect(h.events.filter((event) => event.kind === 'disconnected')).toHaveLength(1)
    fake.setStatus({ kind: 'connected' })
    fake.setStatus({ kind: 'off' })
    await h.until(() => h.events.filter((event) => event.kind === 'disconnected').length === 2)
    await h.transport.close()
    expect(fake.listeners.size).toBe(0)
  })

  it('reports a connection that is already down when the call opens', async () => {
    const fake = fakeConnection({
      kind: 'reconnecting',
      retryInMs: 1000,
      reason: 'internal server address',
    })
    const h = setup({ connection: fake.connection })
    await h.transport.open()
    await h.until(() => h.events.filter((event) => event.kind === 'disconnected').length === 1)
    await h.transport.close()
  })
})

describe('call transport replies', () => {
  it('sends a normal chat message and streams reply deltas without duplicates', async () => {
    const h = setup()
    await h.transport.open()
    await say(h, 1, 'Hello bot')
    expect(h.sendInputs).toEqual([{ sessionKey: SESSION_KEY, text: 'Hello bot', attachments: [] }])
    expect(h.assistant.send).toHaveBeenCalledOnce()
    h.emit({ type: 'run', run: run({ draft: 'Hi' }) })
    h.emit({ type: 'draft', runId: 'run-1', text: ' there' })
    h.emit({ type: 'run', run: run({ draft: 'Hi there!' }) })
    h.emit({ type: 'run', run: run({ state: 'done', draft: 'Hi there!' }) })
    await h.until(() => h.events.some((event) => event.kind === 'turn-done' && event.turn === 1))
    expect(replySummary(h.events)).toEqual([
      { kind: 'text', text: 'Hi' },
      { kind: 'text', text: ' there' },
      { kind: 'text', text: '!' },
      { kind: 'done', waitingFor: null },
    ])
    await h.transport.close()
  })

  it('replays pushes that arrived before the send call answered', async () => {
    const answer = deferred<SendResult>()
    const h = setup({ send: () => answer.promise })
    await h.transport.open()
    h.setTranscript('Hello')
    h.transport.startTurn(1)
    h.transport.endTurn(1)
    await h.until(() => h.assistant.send.mock.calls.length === 1)
    h.emit({ type: 'run', run: run({ draft: 'First' }) })
    h.emit({ type: 'draft', runId: 'run-1', text: '.' })
    h.emit({ type: 'run', run: run({ state: 'done', draft: 'First.' }) })
    answer.resolve({ ok: true, runId: 'run-1' })
    await h.until(() => h.events.some((event) => event.kind === 'turn-done'))
    expect(replySummary(h.events)).toEqual([
      { kind: 'text', text: 'First' },
      { kind: 'text', text: '.' },
      { kind: 'done', waitingFor: null },
    ])
    await h.transport.close()
  })

  it('reports send failures and failed runs', async () => {
    const offline = setup({
      send: async () => ({ ok: false, error: 'Classify Server is not connected.' }),
    })
    await offline.transport.open()
    await say(offline, 1, 'Hello')
    await offline.until(() => fates(offline.events).length > 0)
    expect(fates(offline.events)).toEqual([
      {
        kind: 'error',
        turn: 1,
        error: { kind: 'disconnected', error: 'Classify Server is not connected.' },
        fatal: true,
      },
    ])
    await offline.transport.close()

    const refused = setup({ send: async () => ({ ok: false, error: 'The bot is busy.' }) })
    await refused.transport.open()
    await say(refused, 1, 'Hello')
    await refused.until(() => fates(refused.events).length > 0)
    expect(fates(refused.events)).toEqual([
      {
        kind: 'error',
        turn: 1,
        error: { kind: 'send-failed', error: 'The bot is busy.' },
        fatal: true,
      },
    ])
    await refused.transport.close()

    const broken = setup()
    await broken.transport.open()
    await say(broken, 1, 'Hello')
    broken.emit({ type: 'run', run: run({ state: 'error', error: 'model failed' }) })
    await broken.until(() => fates(broken.events).length > 0)
    expect(fates(broken.events)).toEqual([
      {
        kind: 'error',
        turn: 1,
        error: { kind: 'failed', error: 'model failed' },
        fatal: true,
      },
    ])
    await broken.transport.close()
  })

  it('notes a pending choice, draft, or approval card and ignores answered cards', async () => {
    const cases: {
      card: Message
      waiting: 'choice' | 'draft' | 'approval' | null
    }[] = [
      {
        card: message('card-1', {
          choice: { question: 'Pick one', options: [], answer: null },
        }),
        waiting: 'choice',
      },
      {
        card: message('card-1', {
          choice: { question: 'Pick one', options: [], answer: { by: 'option', key: 'A' } },
        }),
        waiting: null,
      },
      {
        card: message('card-1', {
          draft: {
            approval: 'ap-1',
            state: 'pending',
            address: '',
            tool: null,
            review: null,
            expiresAt: 0,
            preview: { form: 'mapped', to: null, subject: null, body: null, attachments: [] },
          },
        }),
        waiting: 'draft',
      },
      {
        card: message('card-1', {
          run: {
            command: 'echo',
            reason: 'test',
            binding: '',
            approval: 'ap-1',
            outcome: null,
            device: null,
            exec: null,
          },
        }),
        waiting: 'approval',
      },
    ]
    for (const entry of cases) {
      const h = setup()
      await h.transport.open()
      await say(h, 1, 'Hello')
      h.emit({ type: 'message', sessionKey: SESSION_KEY, message: entry.card })
      h.emit({ type: 'run', run: run({ state: 'done' }) })
      await h.until(() => h.events.some((event) => event.kind === 'turn-done'))
      expect(replySummary(h.events)).toEqual([{ kind: 'done', waitingFor: entry.waiting }])
      await h.transport.close()
    }
  })
})

describe('call transport reply reconciliation', () => {
  const finalMessage = (
    id: string,
    text: string,
    runId = 'run-1',
    overrides: Partial<Message> = {},
  ) =>
    message(id, {
      text,
      serverTurnId: runId,
      ...overrides,
    })

  it('speaks the missing end of a streamed reply when the draft reset drops the last batch', async () => {
    const h = setup()
    await h.transport.open()
    await say(h, 1, 'Hello bot')
    h.emit({ type: 'run', run: run({ draft: 'Good ' }) })
    h.emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-1', 'Good morning'),
    })
    h.emit({ type: 'run', run: run({ draft: '' }) })
    h.emit({ type: 'run', run: run({ state: 'done', draft: '' }) })
    await h.until(() => h.events.some((event) => event.kind === 'turn-done'))
    expect(replySummary(h.events)).toEqual([
      { kind: 'text', text: 'Good ' },
      { kind: 'text', text: 'morning' },
      { kind: 'done', waitingFor: null },
    ])
    await h.transport.close()
  })

  it('speaks a reply that was not streamed and arrived only as a final message', async () => {
    const h = setup()
    await h.transport.open()
    await say(h, 1, 'Hello bot')
    h.emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-1', 'Instant reply.'),
    })
    h.emit({ type: 'run', run: run({ state: 'done', draft: '' }) })
    await h.until(() => h.events.some((event) => event.kind === 'turn-done'))
    expect(replySummary(h.events)).toEqual([
      { kind: 'text', text: 'Instant reply.' },
      { kind: 'done', waitingFor: null },
    ])
    await h.transport.close()
  })

  it('reconciles the final message when the draft reset arrives before the message push', async () => {
    const h = setup()
    await h.transport.open()
    await say(h, 1, 'Hello bot')
    h.emit({ type: 'run', run: run({ draft: 'Hel' }) })
    h.emit({ type: 'run', run: run({ draft: '' }) })
    h.emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-1', 'Hello'),
    })
    h.emit({ type: 'run', run: run({ state: 'done', draft: '' }) })
    await h.until(() => h.events.some((event) => event.kind === 'turn-done'))
    expect(replySummary(h.events)).toEqual([
      { kind: 'text', text: 'Hel' },
      { kind: 'text', text: 'lo' },
      { kind: 'done', waitingFor: null },
    ])
    await h.transport.close()
  })

  it('never speaks the same text twice when the final message matches what was streamed', async () => {
    const h = setup()
    await h.transport.open()
    await say(h, 1, 'Hello bot')
    h.emit({ type: 'run', run: run({ draft: 'Hi' }) })
    h.emit({ type: 'draft', runId: 'run-1', text: ' there' })
    h.emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-1', 'Hi there'),
    })
    h.emit({ type: 'run', run: run({ draft: '' }) })
    h.emit({ type: 'run', run: run({ state: 'done', draft: '' }) })
    await h.until(() => h.events.some((event) => event.kind === 'turn-done'))
    expect(replySummary(h.events)).toEqual([
      { kind: 'text', text: 'Hi' },
      { kind: 'text', text: ' there' },
      { kind: 'done', waitingFor: null },
    ])
    await h.transport.close()
  })

  it('speaks several assistant messages in one run, including one starting with a prefix of the first', async () => {
    const h = setup()
    await h.transport.open()
    await say(h, 1, 'Hello bot')
    h.emit({ type: 'run', run: run({ draft: 'Hello world.' }) })
    h.emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-1', 'Hello world.'),
    })
    h.emit({ type: 'run', run: run({ draft: '' }) })
    h.emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: message('tool-1', { role: 'tool', text: 'Ran a command' }),
    })
    h.emit({ type: 'run', run: run({ draft: 'Hello' }) })
    h.emit({ type: 'draft', runId: 'run-1', text: ' friend' })
    h.emit({ type: 'run', run: run({ draft: 'Hello friend' }) })
    h.emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-2', 'Hello friend'),
    })
    h.emit({ type: 'run', run: run({ draft: '' }) })
    h.emit({ type: 'run', run: run({ state: 'done', draft: '' }) })
    await h.until(() => h.events.some((event) => event.kind === 'turn-done'))
    expect(replySummary(h.events).filter((event) => event.kind === 'text')).toEqual([
      { kind: 'text', text: 'Hello world.' },
      { kind: 'text', text: '\nHello' },
      { kind: 'text', text: ' friend' },
    ])
    expect(replySummary(h.events).at(-1)).toEqual({ kind: 'done', waitingFor: null })
    await h.transport.close()
  })

  it('ignores user messages, other runs, other sessions, and card messages', async () => {
    const h = setup()
    await h.transport.open()
    await say(h, 1, 'Hello bot')
    h.emit({ type: 'run', run: run({ draft: 'Hi' }) })
    h.emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: message('user-1', {
        role: 'user',
        text: 'My own words',
        serverTurnId: 'run-1',
      }),
    })
    h.emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-other-run', 'Other run', 'run-2'),
    })
    h.emit({
      type: 'message',
      sessionKey: 'agent:other:main',
      message: finalMessage('answer-other-session', 'Other session'),
    })
    h.emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('card-1', 'Card text', 'run-1', {
        choice: { question: 'Pick one', options: [], answer: null },
      }),
    })
    h.emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-1', 'Hi'),
    })
    h.emit({ type: 'run', run: run({ state: 'done', draft: '' }) })
    await h.until(() => h.events.some((event) => event.kind === 'turn-done'))
    expect(replySummary(h.events)).toEqual([
      { kind: 'text', text: 'Hi' },
      { kind: 'done', waitingFor: 'choice' },
    ])
    await h.transport.close()
  })
})

describe('call transport speech', () => {
  it('speaks text in order at each piece rate and respects the TTS text limit', async () => {
    const h = setup({
      ttsReads: [speech([0, 0x40], 24_000, false), speech([0, 0x40], 44_100, true)],
    })
    await h.transport.open()
    const long = 'a'.repeat(VOICE_TTS_TEXT_MAX + 100)
    await say(h, 1, long)
    h.emit({ type: 'run', run: run({ draft: long }) })
    h.emit({ type: 'run', run: run({ state: 'done', draft: long }) })
    await h.until(() => h.events.some((event) => event.kind === 'turn-done'))
    for (const [text] of h.api.ttsOpen.mock.calls) {
      expect(text.length).toBeLessThanOrEqual(VOICE_TTS_TEXT_MAX)
    }
    expect(h.api.ttsOpen.mock.calls.length).toBeGreaterThan(1)
    expect(
      h.events
        .filter((event) => event.kind === 'speech-start')
        .slice(0, 2)
        .map((event) => (event.kind === 'speech-start' ? event.rate : 0)),
    ).toEqual([24_000, 44_100])
    expect(
      h.events
        .filter((event) => event.kind === 'speech-audio')
        .slice(0, 2)
        .map((event) => (event.kind === 'speech-audio' ? event.audio : Uint8Array.of())),
    ).toEqual([Uint8Array.from([0, 0x40]), Uint8Array.from([0, 0x40])])
    expect(h.api.ttsCancel).not.toHaveBeenCalled()
    await h.transport.close()
  })

  it('skips unspeakable text without failing and reports missing or broken engines', async () => {
    const unspeakable = setup()
    await unspeakable.transport.open()
    unspeakable.api.ttsOpen.mockResolvedValueOnce({
      ok: false,
      code: 'unspeakable',
      error: 'nothing to speak',
    })
    await say(unspeakable, 1, 'Hello there.')
    unspeakable.emit({ type: 'run', run: run({ draft: 'Hello there. ' }) })
    unspeakable.emit({ type: 'run', run: run({ state: 'done', draft: 'Hello there. ' }) })
    await unspeakable.until(() => unspeakable.events.some((event) => event.kind === 'turn-done'))
    expect(fates(unspeakable.events)).toEqual([])
    expect(speechEvents(unspeakable.events)).toEqual([])
    await unspeakable.transport.close()

    const noEngine = setup()
    await noEngine.transport.open()
    await say(noEngine, 1, 'Hello there.')
    noEngine.api.ttsOpen.mockResolvedValueOnce({
      ok: false,
      code: 'failed',
      error: 'voice.tts.open unavailable',
    })
    noEngine.api.status.mockResolvedValueOnce({
      ok: true,
      value: status({ tts: [{ ...CANORA, ready: false, reason: 'not_installed' }] }),
    })
    noEngine.emit({ type: 'run', run: run({ draft: 'Hello there. ' }) })
    await noEngine.until(() => fates(noEngine.events).length > 0)
    expect(fates(noEngine.events)).toEqual([
      {
        kind: 'error',
        turn: 1,
        error: { kind: 'no-tts', notice: { kind: 'not-installed', engine: 'canora-korean' } },
        fatal: true,
      },
    ])
    await noEngine.transport.close()

    const broken = setup({
      ttsReads: [
        speech([0, 0x40], 24_000, false),
        { ok: false, code: 'failed', error: 'engine crashed' },
      ],
    })
    await broken.transport.open()
    await say(broken, 1, 'Hello there.')
    broken.emit({ type: 'run', run: run({ draft: 'Hello there. ' }) })
    await broken.until(() => fates(broken.events).length > 0)
    expect(speechEvents(broken.events)).toEqual([
      { kind: 'speech-start', turn: 1, rate: 24_000 },
      { kind: 'speech-audio', turn: 1, audio: Uint8Array.from([0, 0x40]) },
    ])
    expect(fates(broken.events)).toEqual([
      {
        kind: 'error',
        turn: 1,
        error: { kind: 'tts-failed', error: 'engine crashed' },
        fatal: true,
      },
    ])
    expect(broken.api.ttsCancel).toHaveBeenCalledExactlyOnceWith('tts-1')
    await broken.transport.close()
  })

  it('waits for playback to drain before synthesizing the next sentence', async () => {
    const h = setup({ holdDrains: true })
    await h.transport.open()
    await say(h, 1, 'Hello')
    h.emit({ type: 'run', run: run({ draft: 'First sentence. Second sentence. ' }) })
    h.emit({ type: 'run', run: run({ state: 'done', draft: 'First sentence. Second sentence. ' }) })
    await h.until(() => h.events.some((event) => event.kind === 'speech-end'))
    await flush()
    expect(h.api.ttsOpen).toHaveBeenCalledTimes(1)
    h.acknowledgeDrain(1)
    await h.until(() => h.api.ttsOpen.mock.calls.length === 2)
    await h.until(() => h.events.filter((event) => event.kind === 'speech-end').length === 2)
    h.acknowledgeDrain(1)
    await h.until(() => h.events.some((event) => event.kind === 'turn-done'))
    await h.transport.close()
  })

  it('turns a failed TTS open with no ready engine into a visible engine error', async () => {
    const h = setup()
    await h.transport.open()
    await say(h, 1, 'Hello there.')
    h.api.ttsOpen.mockResolvedValueOnce({
      ok: false,
      code: 'failed',
      error: 'voice.tts.open unavailable',
    })
    h.api.status.mockResolvedValueOnce({
      ok: true,
      value: status({ tts: [{ ...CANORA, ready: false, reason: 'no_model' }] }),
    })
    h.emit({ type: 'run', run: run({ draft: 'Hello there. ' }) })
    await h.until(() => fates(h.events).length > 0)
    expect(fates(h.events)).toEqual([
      {
        kind: 'error',
        turn: 1,
        error: { kind: 'no-tts', notice: { kind: 'no-model', engine: 'canora-korean' } },
        fatal: true,
      },
    ])
    await h.transport.close()
  })
})

describe('call transport interrupt and close', () => {
  it('cancels speech and aborts the reply stream together, exactly once per turn', async () => {
    const pendingRead = deferred<VoiceResult<VoiceSpeech>>()
    const h = setup()
    h.api.ttsRead.mockImplementationOnce(async () => speech([0, 0x40], 24_000, false))
    h.api.ttsRead.mockImplementationOnce(() => pendingRead.promise)
    await h.transport.open()
    await say(h, 1, 'Hello')
    h.emit({ type: 'run', run: run({ draft: 'Hi there. ' }) })
    await h.until(() => h.events.some((event) => event.kind === 'speech-audio'))
    await h.transport.interrupt(1)
    await h.transport.interrupt(1)
    expect(h.api.ttsCancel).toHaveBeenCalledExactlyOnceWith('tts-1')
    expect(h.assistant.abort).toHaveBeenCalledExactlyOnceWith(SESSION_KEY)
    expect(h.api.ttsOpen).toHaveBeenCalledOnce()
    pendingRead.resolve(speech([0, 0x40], 24_000, true))
    await flush()
    expect(h.events.filter((event) => event.kind === 'speech-audio')).toHaveLength(1)
    await h.transport.close()
  })

  it('stops speech for a finished reply without aborting it again', async () => {
    const pendingRead = deferred<VoiceResult<VoiceSpeech>>()
    const h = setup()
    h.api.ttsRead.mockImplementationOnce(async () => speech([0, 0x40], 24_000, false))
    h.api.ttsRead.mockImplementationOnce(() => pendingRead.promise)
    await h.transport.open()
    await say(h, 1, 'Hello')
    h.emit({ type: 'run', run: run({ draft: 'Hi there. ' }) })
    h.emit({ type: 'run', run: run({ state: 'done', draft: 'Hi there. ' }) })
    await h.until(() => h.events.some((event) => event.kind === 'speech-audio'))
    await flush()
    await h.transport.interrupt(1)
    expect(h.api.ttsCancel).toHaveBeenCalledOnce()
    expect(h.assistant.abort).not.toHaveBeenCalled()
    pendingRead.resolve(speech([0, 0x40], 24_000, true))
    await h.transport.close()
  })

  it('ignores an interrupt for an older turn while a newer turn is active', async () => {
    const pendingRead = deferred<VoiceResult<VoiceSpeech>>()
    const h = setup()
    await h.transport.open()
    await say(h, 1, 'One')
    h.emit({ type: 'run', run: run({ state: 'done' }) })
    await h.until(() => h.events.some((event) => event.kind === 'turn-done' && event.turn === 1))
    h.api.ttsRead.mockImplementationOnce(async () => speech([0, 0x40], 24_000, false))
    h.api.ttsRead.mockImplementationOnce(() => pendingRead.promise)
    await say(h, 2, 'Two')
    await h.until(() => h.sendInputs.length === 2)
    h.emit({ type: 'run', run: run({ draft: 'Second. ' }) })
    await h.until(() => h.events.some((event) => event.kind === 'speech-audio' && event.turn === 2))
    await h.transport.interrupt(1)
    expect(h.assistant.abort).not.toHaveBeenCalled()
    await h.transport.interrupt(2)
    expect(h.assistant.abort).toHaveBeenCalledOnce()
    pendingRead.resolve(speech([0, 0x40], 24_000, true))
    await h.transport.close()
  })

  it('aborts an interrupted send after it resolves and holds the next send until the abort finishes', async () => {
    const firstAnswer = deferred<SendResult>()
    const abortAnswer = deferred<boolean>()
    const h = setup({
      send: async (input) =>
        input.text === 'One' ? firstAnswer.promise : { ok: true as const, runId: 'run-2' },
    })
    h.assistant.abort.mockImplementationOnce(() => abortAnswer.promise.then(() => undefined))
    await h.transport.open()
    h.setTranscript('One')
    h.transport.startTurn(1)
    h.transport.endTurn(1)
    await h.until(() => h.assistant.send.mock.calls.length === 1)
    await h.transport.interrupt(1)
    await h.transport.interrupt(1)
    expect(h.assistant.abort).not.toHaveBeenCalled()
    h.setTranscript('Two')
    h.transport.startTurn(2)
    h.transport.endTurn(2)
    await flush()
    expect(h.assistant.send).toHaveBeenCalledTimes(1)
    firstAnswer.resolve({ ok: true, runId: 'run-1' })
    await flush()
    expect(h.assistant.abort).toHaveBeenCalledExactlyOnceWith(SESSION_KEY)
    expect(h.assistant.send).toHaveBeenCalledTimes(1)
    abortAnswer.resolve(true)
    await h.until(() => h.assistant.send.mock.calls.length === 2)
    h.emit({ type: 'run', run: run({ runId: 'run-2', state: 'done', draft: '' }) })
    await h.until(() => h.events.some((event) => event.kind === 'turn-done' && event.turn === 2))
    await h.transport.close()
  })

  it('aborts a turn that was interrupted while it waited for an earlier abort', async () => {
    const firstAnswer = deferred<SendResult>()
    const order: string[] = []
    const h = setup({
      send: async (input) => {
        order.push(input.text)
        return input.text === 'One'
          ? firstAnswer.promise
          : { ok: true as const, runId: `run-${input.text}` }
      },
    })
    h.assistant.abort.mockImplementation(async () => {
      order.push('abort')
    })
    await h.transport.open()
    h.setTranscript('One')
    h.transport.startTurn(1)
    h.transport.endTurn(1)
    await h.until(() => h.assistant.send.mock.calls.length === 1)
    await h.transport.interrupt(1)
    h.setTranscript('Two')
    h.transport.startTurn(2)
    h.transport.endTurn(2)
    await flush()
    await h.transport.interrupt(2)
    h.setTranscript('Three')
    h.transport.startTurn(3)
    h.transport.endTurn(3)
    await flush()
    firstAnswer.resolve({ ok: true, runId: 'run-One' })
    await h.until(() => order.length >= 5)
    expect(order).toEqual(['One', 'abort', 'Two', 'abort', 'Three'])
    await h.transport.close()
  })

  it('does not wait on an abort when an interrupted send was not accepted', async () => {
    const firstAnswer = deferred<SendResult>()
    const h = setup({
      send: async (input) =>
        input.text === 'One' ? firstAnswer.promise : { ok: true as const, runId: 'run-2' },
    })
    await h.transport.open()
    h.setTranscript('One')
    h.transport.startTurn(1)
    h.transport.endTurn(1)
    await h.until(() => h.assistant.send.mock.calls.length === 1)
    await h.transport.interrupt(1)
    h.setTranscript('Two')
    h.transport.startTurn(2)
    h.transport.endTurn(2)
    await flush()
    expect(h.assistant.send).toHaveBeenCalledTimes(1)
    firstAnswer.resolve({ ok: false, error: 'The bot is busy.' })
    await h.until(() => h.assistant.send.mock.calls.length === 2)
    await flush()
    expect(fates(h.events)).toEqual([])
    expect(h.assistant.abort).not.toHaveBeenCalled()
    await h.transport.close()
  })

  it('closes without aborting an accepted reply whose send was still in flight', async () => {
    const answer = deferred<SendResult>()
    const h = setup({ send: () => answer.promise })
    await h.transport.open()
    h.setTranscript('One')
    h.transport.startTurn(1)
    h.transport.endTurn(1)
    await h.until(() => h.assistant.send.mock.calls.length === 1)
    await h.transport.close()
    answer.resolve({ ok: true, runId: 'run-1' })
    await flush()
    expect(h.assistant.abort).not.toHaveBeenCalled()
  })

  it('closes every session without aborting the reply, unsubscribes, and is idempotent', async () => {
    const h = setup({
      transcript: 'Hello',
      ttsReads: [speech([0, 0x40], 24_000, false)],
    })
    await h.transport.open()
    h.transport.startTurn(1)
    h.api.ttsRead.mockImplementationOnce(async () => speech([0, 0x40], 24_000, false))
    h.api.ttsRead.mockImplementationOnce(
      () => new Promise<VoiceResult<VoiceSpeech>>(() => undefined),
    )
    h.transport.endTurn(1)
    await h.until(() => h.sendInputs.length === 1)
    h.emit({ type: 'run', run: run({ draft: 'Hi there. ' }) })
    await h.until(() => h.events.some((event) => event.kind === 'speech-audio'))
    h.transport.startTurn(2)
    h.transport.pushAudio(2, Uint8Array.of(1, 2))
    await h.until(() => h.api.open.mock.calls.length === 2)
    await flush()
    await h.transport.close()
    await h.transport.close()
    expect(h.api.cancel).toHaveBeenCalledExactlyOnceWith('stt-2')
    expect(h.api.ttsCancel).toHaveBeenCalledExactlyOnceWith('tts-1')
    expect(h.assistant.abort).not.toHaveBeenCalled()
    expect(h.listeners.size).toBe(0)
    const before = h.events.length
    h.emit({ type: 'run', run: run({ draft: 'After close.' }) })
    h.transport.startTurn(2)
    h.transport.pushAudio(2, Uint8Array.of(1, 2))
    h.transport.endTurn(2)
    await flush()
    expect(h.events.length).toBe(before)
  })
})

describe('voice call utterance continuations', () => {
  function deferredStt(texts: Record<string, string> = {}) {
    const pending = new Map<
      string,
      ReturnType<typeof deferred<VoiceResult<{ text: string; engine: string }>>>
    >()
    const h = setup()
    h.setClose((session) => {
      const answer = texts[session]
      if (answer !== undefined) {
        return Promise.resolve({
          ok: true as const,
          value: { text: answer, engine: 'cohere-nano' },
        })
      }
      const gate = deferred<VoiceResult<{ text: string; engine: string }>>()
      pending.set(session, gate)
      return gate.promise
    })
    return {
      h,
      resolve(session: string, text: string) {
        const gate = pending.get(session)
        pending.delete(session)
        gate?.resolve({ ok: true, value: { text, engine: 'cohere-nano' } })
      },
    }
  }

  it('joins speech that starts while the previous transcript is finishing and sends one message', async () => {
    const { h, resolve } = deferredStt()
    await h.transport.open()
    h.transport.startTurn(1)
    h.transport.endTurn(1)
    await h.until(() => h.api.close.mock.calls.length === 1)
    expect(h.transport.canContinue(1)).toBe(true)
    h.transport.startTurn(1)
    h.transport.endTurn(1)
    await h.until(() => h.api.close.mock.calls.length === 2)
    expect(h.transport.canContinue(1)).toBe(true)
    resolve('stt-2', 'second half')
    await flush()
    expect(h.sendInputs).toEqual([])
    resolve('stt-1', 'first half')
    await h.until(() => h.sendInputs.length === 1)
    expect(h.sendInputs).toEqual([
      { sessionKey: SESSION_KEY, text: 'first half second half', attachments: [] },
    ])
    expect(h.transport.canContinue(1)).toBe(false)
    await h.transport.close()
  })

  it('joins several continuations in spoken order regardless of transcription finish order', async () => {
    const { h, resolve } = deferredStt()
    await h.transport.open()
    for (let index = 0; index < 3; index += 1) {
      h.transport.startTurn(1)
      h.transport.endTurn(1)
      await h.until(() => h.api.close.mock.calls.length === index + 1)
    }
    resolve('stt-3', 'third')
    resolve('stt-2', 'second')
    await flush()
    expect(h.sendInputs).toEqual([])
    expect(h.transport.canContinue(1)).toBe(true)
    resolve('stt-1', 'first')
    await h.until(() => h.sendInputs.length === 1)
    expect(h.sendInputs[0]?.text).toBe('first second third')
    await h.transport.close()
  })

  it('keeps real words when a continuation transcribes only noise', async () => {
    const silent = deferredStt()
    await silent.h.transport.open()
    silent.h.transport.startTurn(1)
    silent.h.transport.endTurn(1)
    await silent.h.until(() => silent.h.api.close.mock.calls.length === 1)
    silent.h.transport.startTurn(1)
    silent.h.transport.endTurn(1)
    await silent.h.until(() => silent.h.api.close.mock.calls.length === 2)
    silent.resolve('stt-2', '   ')
    await flush()
    expect(silent.h.sendInputs).toEqual([])
    silent.resolve('stt-1', 'real words')
    await silent.h.until(() => silent.h.sendInputs.length === 1)
    expect(silent.h.sendInputs[0]?.text).toBe('real words')
    await silent.h.transport.close()

    const early = deferredStt()
    await early.h.transport.open()
    early.h.transport.startTurn(1)
    early.h.transport.endTurn(1)
    await early.h.until(() => early.h.api.close.mock.calls.length === 1)
    early.h.transport.startTurn(1)
    early.h.transport.endTurn(1)
    await early.h.until(() => early.h.api.close.mock.calls.length === 2)
    early.resolve('stt-1', 'real words')
    await flush()
    expect(early.h.sendInputs).toEqual([])
    early.resolve('stt-2', '')
    await early.h.until(() => early.h.sendInputs.length === 1)
    expect(early.h.sendInputs[0]?.text).toBe('real words')
    await early.h.transport.close()
  })

  it('fails the call when the first or the continuation transcription fails', async () => {
    const firstFails = setup()
    await firstFails.transport.open()
    firstFails.api.close.mockRejectedValueOnce(new Error('engine stalled'))
    firstFails.transport.startTurn(1)
    firstFails.transport.endTurn(1)
    await firstFails.until(() => fates(firstFails.events).length > 0)
    expect(fates(firstFails.events)).toEqual([
      {
        kind: 'error',
        turn: 1,
        error: { kind: 'stt-failed', error: 'engine stalled' },
        fatal: true,
      },
    ])
    expect(firstFails.sendInputs).toEqual([])
    await firstFails.transport.close()

    const secondFails = setup()
    const gates = new Map<
      string,
      ReturnType<typeof deferred<VoiceResult<{ text: string; engine: string }>>>
    >()
    secondFails.setClose((session) => {
      const gate = deferred<VoiceResult<{ text: string; engine: string }>>()
      gates.set(session, gate)
      return gate.promise
    })
    await secondFails.transport.open()
    secondFails.transport.startTurn(1)
    secondFails.transport.endTurn(1)
    await secondFails.until(() => secondFails.api.close.mock.calls.length === 1)
    secondFails.transport.startTurn(1)
    secondFails.transport.endTurn(1)
    await secondFails.until(() => secondFails.api.close.mock.calls.length === 2)
    gates.get('stt-1')?.resolve({
      ok: true,
      value: { text: 'first half', engine: 'cohere-nano' },
    })
    await flush()
    expect(secondFails.sendInputs).toEqual([])
    gates.get('stt-2')?.resolve({ ok: false, code: 'failed', error: 'second failed' })
    await secondFails.until(() => fates(secondFails.events).length > 0)
    expect(fates(secondFails.events)).toEqual([
      {
        kind: 'error',
        turn: 1,
        error: { kind: 'stt-failed', error: 'second failed' },
        fatal: true,
      },
    ])
    expect(secondFails.sendInputs).toEqual([])
    await secondFails.transport.close()
  })

  it('cancels every part when muted in the middle', async () => {
    const { h } = deferredStt()
    await h.transport.open()
    h.transport.startTurn(1)
    h.transport.endTurn(1)
    await h.until(() => h.api.close.mock.calls.length === 1)
    h.transport.startTurn(1)
    await flush()
    expect(h.api.open).toHaveBeenCalledTimes(2)
    h.transport.cancelTurn(1)
    await h.until(() => h.api.cancel.mock.calls.length === 2)
    expect(h.api.cancel.mock.calls.map(([session]) => session).sort()).toEqual(['stt-1', 'stt-2'])
    expect(h.sendInputs).toEqual([])
    expect(h.transport.canContinue(1)).toBe(false)
    await h.transport.close()
  })

  it('cancels every part when the call ends in the middle', async () => {
    const { h } = deferredStt()
    await h.transport.open()
    h.transport.startTurn(1)
    await flush()
    h.transport.startTurn(1)
    await h.until(() => h.api.open.mock.calls.length === 2)
    await flush()
    await h.transport.close()
    await h.until(() => h.api.cancel.mock.calls.length === 2)
    expect(h.api.cancel.mock.calls.map(([session]) => session).sort()).toEqual(['stt-1', 'stt-2'])
    expect(h.sendInputs).toEqual([])
  })
})

describe('voice call empty turns', () => {
  it('ends an empty transcript with turn done and no message', async () => {
    const h = setup({ transcript: '   ' })
    await h.transport.open()
    h.transport.startTurn(1)
    h.transport.endTurn(1)
    await h.until(() => h.events.some((event) => event.kind === 'turn-done'))
    expect(h.events.filter((event) => event.kind === 'turn-done')).toEqual([
      { kind: 'turn-done', turn: 1, waitingFor: null },
    ])
    expect(h.sendInputs).toEqual([])
    expect(h.events.some((event) => event.kind === 'transcript')).toBe(false)
    await h.transport.close()
  })
})
