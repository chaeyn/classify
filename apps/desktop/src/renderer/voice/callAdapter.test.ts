import { describe, expect, it, vi } from 'vitest'
import { VOICE_TTS_TEXT_MAX, type VoiceEngineState } from '@chaeyn/classify-protocol'
import type { AssistantPush, Message, Run, SendInput, SendResult } from '../../shared/assistant'
import type { ClassifyServerStatus, ClassifyServerView } from '../../shared/connection'
import type { VoiceDeviceApi, VoiceResult, VoiceSpeech, VoiceStatus } from '../../shared/voice'
import {
  createCallTransport,
  type CallAssistantApi,
  type CallConnectionApi,
  type CallVoiceApi,
} from './callAdapter'
import type { CallReplyEvent, CallSpeechEvent, CallTransportError } from './callTransport'

const flush = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0))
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
}

function setup(options: SetupOptions = {}) {
  let partial: ((event: { session: string; text: string; engine: string }) => void) | null = null
  let pushed: string[] = []
  let ttsReads = options.ttsReads ?? [speech([0, 0x40], 24_000, true)]
  let opened = 0
  const api = {
    status: vi.fn<CallVoiceApi['status']>(
      async () => options.status ?? { ok: true, value: status() },
    ),
    microphone: vi.fn<CallVoiceApi['microphone']>(async () => options.microphone ?? true),
    open: vi.fn<CallVoiceApi['open']>(async () => ({
      ok: true as const,
      value: { session: 'stt-1' },
    })),
    push: vi.fn<CallVoiceApi['push']>(async (session, audio) => {
      pushed.push(`${session}:${String(audio.byteLength)}`)
      return { ok: true as const, value: null }
    }),
    close: vi.fn<CallVoiceApi['close']>(async () => ({
      ok: true as const,
      value: { text: '  heard words  ', engine: 'cohere-nano' },
    })),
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
    ttsRead: vi.fn<CallVoiceApi['ttsRead']>(
      async () => ttsReads.shift() ?? { ok: false, code: 'failed', error: 'no such session' },
    ),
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
  const transport = createCallTransport({
    voice: api,
    assistant,
    sessionKey: SESSION_KEY,
    ...(options.device ? { device: options.device } : {}),
    ...(options.connection ? { connection: options.connection } : {}),
  })
  const emit = (event: AssistantPush) => {
    for (const listener of listeners) listener(event)
  }
  return {
    api,
    assistant,
    transport,
    emit,
    sendInputs,
    pushed: () => pushed,
    resetPushed: () => {
      pushed = []
    },
    emitPartial: (session: string, text: string) =>
      partial?.({ session, text, engine: NANO.engine }),
    setTtsReads: (reads: VoiceResult<VoiceSpeech>[]) => {
      ttsReads = reads
    },
    listeners,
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

async function collectReply(stream: AsyncIterable<CallReplyEvent>): Promise<CallReplyEvent[]> {
  const events: CallReplyEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

async function collectSpeech(stream: AsyncIterable<CallSpeechEvent>): Promise<CallSpeechEvent[]> {
  const events: CallSpeechEvent[] = []
  for await (const event of stream) events.push(event)
  return events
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
    const { api, transport, emitPartial } = setup()
    await transport.open()
    const partials: string[] = []
    const opened = await transport.transcribe(1, { onPartial: (text) => partials.push(text) })
    if (!opened.ok) throw new Error('expected transcript')
    emitPartial('stt-1', 'hel')
    emitPartial('stt-other', 'wrong')
    opened.value.push(Uint8Array.of(1, 2, 3, 4))
    await flush()
    expect(api.push).toHaveBeenCalledExactlyOnceWith('stt-1', Uint8Array.of(1, 2, 3, 4))
    expect(partials).toEqual(['hel'])
    expect(await opened.value.finish()).toEqual({ ok: true, value: 'heard words' })
    expect(api.close).toHaveBeenCalledExactlyOnceWith('stt-1')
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
    const { api, transport, pushed } = setup({ device })
    await transport.open()
    const partials: string[] = []
    const opened = await transport.transcribe(1, { onPartial: (text) => partials.push(text) })
    if (!opened.ok) throw new Error('expected transcript')
    for (const listener of deviceListeners)
      listener({ session: 'speech-1', text: 'device partial' })
    opened.value.push(Uint8Array.of(5, 6))
    await flush()
    expect(devicePushes).toEqual([Uint8Array.of(5, 6)])
    expect(api.open).toHaveBeenCalledOnce()
    expect(pushed()).toEqual(['stt-1:2'])
    expect(partials).toEqual(['device partial'])
    expect(await opened.value.finish()).toEqual({ ok: true, value: 'heard words' })
    expect(device.cancel).toHaveBeenCalledExactlyOnceWith('speech-1')
  })

  it('reports an engine failure mid-utterance and cancels the session', async () => {
    const { api, transport } = setup()
    api.push.mockResolvedValueOnce({ ok: false, code: 'failed', error: 'engine stalled' })
    await transport.open()
    const errors: CallTransportError[] = []
    const opened = await transport.transcribe(1, { onError: (error) => errors.push(error) })
    if (!opened.ok) throw new Error('expected transcript')
    opened.value.push(Uint8Array.of(1, 2))
    await flush()
    expect(errors).toEqual([{ kind: 'stt-failed', error: 'engine stalled' }])
    expect(await opened.value.finish()).toEqual({
      ok: false,
      error: { kind: 'stt-failed', error: 'engine stalled' },
    })
    expect(api.cancel).toHaveBeenCalledExactlyOnceWith('stt-1')
  })

  it('maps an offline status to disconnected and a cancelled session to a failure', async () => {
    const offline = setup()
    offline.api.open.mockResolvedValueOnce({
      ok: false,
      code: 'offline',
      error: 'Classify Server is not connected.',
    })
    await offline.transport.open()
    expect(await offline.transport.transcribe(1)).toEqual({
      ok: false,
      error: { kind: 'disconnected', error: 'Classify Server is not connected.' },
    })

    const { transport } = setup()
    await transport.open()
    const opened = await transport.transcribe(1)
    if (!opened.ok) throw new Error('expected transcript')
    opened.value.cancel()
    expect(await opened.value.finish()).toEqual({
      ok: false,
      error: { kind: 'failed', error: 'The transcription was cancelled.' },
    })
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

  it('reports a connection drop through onDisconnect without server details', async () => {
    const fake = fakeConnection()
    const { transport } = setup({ connection: fake.connection })
    const listener = vi.fn()
    const off = transport.onDisconnect(listener)
    await transport.open()
    await flush()
    expect(listener).not.toHaveBeenCalled()
    fake.setStatus({
      kind: 'reconnecting',
      retryInMs: 1000,
      reason: 'ssh to private-host.example failed',
    })
    expect(listener).toHaveBeenCalledOnce()
    expect(listener.mock.calls[0]).toEqual([])
    fake.setStatus({ kind: 'refused', code: 'revoked', reason: 'private server reason' })
    expect(listener).toHaveBeenCalledOnce()
    fake.setStatus({ kind: 'connected' })
    fake.setStatus({ kind: 'off' })
    expect(listener).toHaveBeenCalledTimes(2)
    off()
    fake.setStatus({ kind: 'connected' })
    fake.setStatus({ kind: 'off' })
    expect(listener).toHaveBeenCalledTimes(2)
    await transport.close()
    expect(fake.listeners.size).toBe(0)
  })

  it('reports a connection that is already down when the call opens', async () => {
    const fake = fakeConnection({
      kind: 'reconnecting',
      retryInMs: 1000,
      reason: 'internal server address',
    })
    const { transport } = setup({ connection: fake.connection })
    const listener = vi.fn()
    transport.onDisconnect(listener)
    await transport.open()
    await flush()
    expect(listener).toHaveBeenCalledOnce()
    expect(listener.mock.calls[0]).toEqual([])
  })
})

describe('call transport replies', () => {
  it('sends a normal chat message and streams reply deltas without duplicates', async () => {
    const { assistant, transport, emit, sendInputs } = setup()
    await transport.open()
    const sent = await transport.send(1, 'Hello bot')
    if (!sent.ok) throw new Error('expected reply stream')
    expect(sendInputs).toEqual([{ sessionKey: SESSION_KEY, text: 'Hello bot', attachments: [] }])
    expect(assistant.send).toHaveBeenCalledOnce()
    emit({ type: 'run', run: run({ draft: 'Hi' }) })
    emit({ type: 'draft', runId: 'run-1', text: ' there' })
    emit({ type: 'run', run: run({ draft: 'Hi there!' }) })
    emit({ type: 'run', run: run({ state: 'done', draft: 'Hi there!' }) })
    expect(await collectReply(sent.value)).toEqual([
      { kind: 'text', text: 'Hi' },
      { kind: 'text', text: ' there' },
      { kind: 'text', text: '!' },
      { kind: 'done', waitingFor: null },
    ])
  })

  it('replays pushes that arrived before the send call answered', async () => {
    const answer = deferred<SendResult>()
    const { transport, emit } = setup({ send: () => answer.promise })
    await transport.open()
    const pending = transport.send(1, 'Hello')
    await flush()
    emit({ type: 'run', run: run({ draft: 'First' }) })
    emit({ type: 'draft', runId: 'run-1', text: '.' })
    emit({ type: 'run', run: run({ state: 'done', draft: 'First.' }) })
    answer.resolve({ ok: true, runId: 'run-1' })
    const sent = await pending
    if (!sent.ok) throw new Error('expected reply stream')
    expect(await collectReply(sent.value)).toEqual([
      { kind: 'text', text: 'First' },
      { kind: 'text', text: '.' },
      { kind: 'done', waitingFor: null },
    ])
  })

  it('reports send failures and failed runs', async () => {
    const offline = setup({
      send: async () => ({ ok: false, error: 'Classify Server is not connected.' }),
    })
    await offline.transport.open()
    expect(await offline.transport.send(1, 'Hello')).toEqual({
      ok: false,
      error: { kind: 'disconnected', error: 'Classify Server is not connected.' },
    })

    const refused = setup({ send: async () => ({ ok: false, error: 'The bot is busy.' }) })
    await refused.transport.open()
    expect(await refused.transport.send(1, 'Hello')).toEqual({
      ok: false,
      error: { kind: 'send-failed', error: 'The bot is busy.' },
    })

    const broken = setup()
    await broken.transport.open()
    const sent = await broken.transport.send(1, 'Hello')
    if (!sent.ok) throw new Error('expected reply stream')
    broken.emit({ type: 'run', run: run({ state: 'error', error: 'model failed' }) })
    expect(await collectReply(sent.value)).toEqual([
      { kind: 'failed', error: { kind: 'failed', error: 'model failed' } },
    ])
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
      const { transport, emit } = setup()
      await transport.open()
      const sent = await transport.send(1, 'Hello')
      if (!sent.ok) throw new Error('expected reply stream')
      emit({ type: 'message', sessionKey: SESSION_KEY, message: entry.card })
      emit({ type: 'run', run: run({ state: 'done' }) })
      expect(await collectReply(sent.value)).toEqual([{ kind: 'done', waitingFor: entry.waiting }])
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
    const { transport, emit } = setup()
    await transport.open()
    const sent = await transport.send(1, 'Hello bot')
    if (!sent.ok) throw new Error('expected reply stream')
    emit({ type: 'run', run: run({ draft: 'Good ' }) })
    emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-1', 'Good morning'),
    })
    emit({ type: 'run', run: run({ draft: '' }) })
    emit({ type: 'run', run: run({ state: 'done', draft: '' }) })
    expect(await collectReply(sent.value)).toEqual([
      { kind: 'text', text: 'Good ' },
      { kind: 'text', text: 'morning' },
      { kind: 'done', waitingFor: null },
    ])
  })

  it('speaks a reply that was not streamed and arrived only as a final message', async () => {
    const { transport, emit } = setup()
    await transport.open()
    const sent = await transport.send(1, 'Hello bot')
    if (!sent.ok) throw new Error('expected reply stream')
    emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-1', 'Instant reply.'),
    })
    emit({ type: 'run', run: run({ state: 'done', draft: '' }) })
    expect(await collectReply(sent.value)).toEqual([
      { kind: 'text', text: 'Instant reply.' },
      { kind: 'done', waitingFor: null },
    ])
  })

  it('reconciles the final message when the draft reset arrives before the message push', async () => {
    const { transport, emit } = setup()
    await transport.open()
    const sent = await transport.send(1, 'Hello bot')
    if (!sent.ok) throw new Error('expected reply stream')
    emit({ type: 'run', run: run({ draft: 'Hel' }) })
    emit({ type: 'run', run: run({ draft: '' }) })
    emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-1', 'Hello'),
    })
    emit({ type: 'run', run: run({ state: 'done', draft: '' }) })
    expect(await collectReply(sent.value)).toEqual([
      { kind: 'text', text: 'Hel' },
      { kind: 'text', text: 'lo' },
      { kind: 'done', waitingFor: null },
    ])
  })

  it('never speaks the same text twice when the final message matches what was streamed', async () => {
    const { transport, emit } = setup()
    await transport.open()
    const sent = await transport.send(1, 'Hello bot')
    if (!sent.ok) throw new Error('expected reply stream')
    emit({ type: 'run', run: run({ draft: 'Hi' }) })
    emit({ type: 'draft', runId: 'run-1', text: ' there' })
    emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-1', 'Hi there'),
    })
    emit({ type: 'run', run: run({ draft: '' }) })
    emit({ type: 'run', run: run({ state: 'done', draft: '' }) })
    expect(await collectReply(sent.value)).toEqual([
      { kind: 'text', text: 'Hi' },
      { kind: 'text', text: ' there' },
      { kind: 'done', waitingFor: null },
    ])
  })

  it('speaks several assistant messages in one run, including one starting with a prefix of the first', async () => {
    const { transport, emit } = setup()
    await transport.open()
    const sent = await transport.send(1, 'Hello bot')
    if (!sent.ok) throw new Error('expected reply stream')
    emit({ type: 'run', run: run({ draft: 'Hello world.' }) })
    emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-1', 'Hello world.'),
    })
    emit({ type: 'run', run: run({ draft: '' }) })
    emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: message('tool-1', { role: 'tool', text: 'Ran a command' }),
    })
    emit({ type: 'run', run: run({ draft: 'Hello' }) })
    emit({ type: 'draft', runId: 'run-1', text: ' friend' })
    emit({ type: 'run', run: run({ draft: 'Hello friend' }) })
    emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-2', 'Hello friend'),
    })
    emit({ type: 'run', run: run({ draft: '' }) })
    emit({ type: 'run', run: run({ state: 'done', draft: '' }) })
    const events = await collectReply(sent.value)
    expect(events.filter((event) => event.kind === 'text')).toEqual([
      { kind: 'text', text: 'Hello world.' },
      { kind: 'text', text: '\nHello' },
      { kind: 'text', text: ' friend' },
    ])
    expect(events.at(-1)).toEqual({ kind: 'done', waitingFor: null })
  })

  it('ignores user messages, other runs, other sessions, and card messages', async () => {
    const { transport, emit } = setup()
    await transport.open()
    const sent = await transport.send(1, 'Hello bot')
    if (!sent.ok) throw new Error('expected reply stream')
    emit({ type: 'run', run: run({ draft: 'Hi' }) })
    emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: message('user-1', {
        role: 'user',
        text: 'My own words',
        serverTurnId: 'run-1',
      }),
    })
    emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-other-run', 'Other run', 'run-2'),
    })
    emit({
      type: 'message',
      sessionKey: 'agent:other:main',
      message: finalMessage('answer-other-session', 'Other session'),
    })
    emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('card-1', 'Card text', 'run-1', {
        choice: { question: 'Pick one', options: [], answer: null },
      }),
    })
    emit({
      type: 'message',
      sessionKey: SESSION_KEY,
      message: finalMessage('answer-1', 'Hi'),
    })
    emit({ type: 'run', run: run({ state: 'done', draft: '' }) })
    expect(await collectReply(sent.value)).toEqual([
      { kind: 'text', text: 'Hi' },
      { kind: 'done', waitingFor: 'choice' },
    ])
  })
})

describe('call transport speech', () => {
  it('speaks text in order at each piece rate and respects the TTS text limit', async () => {
    const { api, transport, setTtsReads } = setup({
      ttsReads: [speech([0, 0x40], 24_000, false), speech([0, 0x40], 44_100, true)],
    })
    await transport.open()
    const long = 'a'.repeat(VOICE_TTS_TEXT_MAX + 100)
    const result = await transport.speak(1, long)
    if (!result.ok) throw new Error('expected speech')
    expect(api.ttsOpen).toHaveBeenCalledExactlyOnceWith(long.slice(0, VOICE_TTS_TEXT_MAX))
    expect(await collectSpeech(result.value)).toEqual([
      { kind: 'audio', audio: Uint8Array.from([0, 0x40]), rate: 24_000, done: false },
      { kind: 'audio', audio: Uint8Array.from([0, 0x40]), rate: 44_100, done: true },
    ])
    expect(api.ttsCancel).not.toHaveBeenCalled()
    setTtsReads([])
  })

  it('skips unspeakable text without failing and reports missing or broken engines', async () => {
    const unspeakable = setup()
    unspeakable.api.ttsOpen.mockResolvedValueOnce({
      ok: false,
      code: 'unspeakable',
      error: 'nothing to speak',
    })
    await unspeakable.transport.open()
    const skipped = await unspeakable.transport.speak(1, '```')
    if (!skipped.ok) throw new Error('expected empty speech')
    expect(await collectSpeech(skipped.value)).toEqual([])

    const noEngine = setup()
    await noEngine.transport.open()
    noEngine.api.ttsOpen.mockResolvedValueOnce({
      ok: false,
      code: 'failed',
      error: 'voice.tts.open unavailable',
    })
    noEngine.api.status.mockResolvedValueOnce({
      ok: true,
      value: status({ tts: [{ ...CANORA, ready: false, reason: 'not_installed' }] }),
    })
    expect(await noEngine.transport.speak(1, 'Hello')).toEqual({
      ok: false,
      error: { kind: 'no-tts', notice: { kind: 'not-installed', engine: 'canora-korean' } },
    })

    const broken = setup({
      ttsReads: [
        speech([0, 0x40], 24_000, false),
        { ok: false, code: 'failed', error: 'engine crashed' },
      ],
    })
    await broken.transport.open()
    const scored = await broken.transport.speak(1, 'Hello')
    if (!scored.ok) throw new Error('expected speech')
    expect(await collectSpeech(scored.value)).toEqual([
      { kind: 'audio', audio: Uint8Array.from([0, 0x40]), rate: 24_000, done: false },
      { kind: 'failed', error: { kind: 'tts-failed', error: 'engine crashed' } },
    ])
    expect(broken.api.ttsCancel).toHaveBeenCalledExactlyOnceWith('tts-1')
  })

  it('turns a failed TTS open with no ready engine into a visible engine error', async () => {
    const { api, transport } = setup()
    await transport.open()
    api.ttsOpen.mockResolvedValueOnce({
      ok: false,
      code: 'failed',
      error: 'voice.tts.open unavailable',
    })
    api.status.mockResolvedValueOnce({
      ok: true,
      value: status({ tts: [{ ...CANORA, ready: false, reason: 'no_model' }] }),
    })
    expect(await transport.speak(1, 'Hello')).toEqual({
      ok: false,
      error: { kind: 'no-tts', notice: { kind: 'no-model', engine: 'canora-korean' } },
    })
  })
})

describe('call transport interrupt and close', () => {
  it('cancels speech and aborts the reply stream together, exactly once per turn', async () => {
    const { api, assistant, transport, emit } = setup({
      ttsReads: [speech([0, 0x40], 24_000, false), speech([0, 0x40], 24_000, false)],
    })
    await transport.open()
    const sent = await transport.send(1, 'Hello')
    if (!sent.ok) throw new Error('expected reply stream')
    emit({ type: 'run', run: run({ draft: 'Hi' }) })
    const replyIterator = sent.value[Symbol.asyncIterator]()
    expect((await replyIterator.next()).value).toEqual({ kind: 'text', text: 'Hi' })
    const spoken = await transport.speak(1, 'Hi')
    if (!spoken.ok) throw new Error('expected speech')
    const speechIterator = spoken.value[Symbol.asyncIterator]()
    expect((await speechIterator.next()).value).toMatchObject({ kind: 'audio' })

    await transport.interrupt(1)
    await transport.interrupt(1)
    expect(api.ttsCancel).toHaveBeenCalledExactlyOnceWith('tts-1')
    expect(assistant.abort).toHaveBeenCalledExactlyOnceWith(SESSION_KEY)
    expect((await speechIterator.next()).done).toBe(true)
    expect((await replyIterator.next()).done).toBe(true)
    expect(api.ttsOpen).toHaveBeenCalledOnce()
    const latched = await transport.speak(1, 'More')
    if (!latched.ok) throw new Error('expected empty speech')
    expect(await collectSpeech(latched.value)).toEqual([])
    expect(api.ttsOpen).toHaveBeenCalledOnce()
  })

  it('stops speech for a finished reply without aborting it again', async () => {
    const { api, assistant, transport, emit, setTtsReads } = setup()
    await transport.open()
    const sent = await transport.send(1, 'Hello')
    if (!sent.ok) throw new Error('expected reply stream')
    emit({ type: 'run', run: run({ state: 'done' }) })
    await collectReply(sent.value)
    setTtsReads([speech([0, 0x40], 24_000, false)])
    const spoken = await transport.speak(1, 'Hi')
    if (!spoken.ok) throw new Error('expected speech')
    const iterator = spoken.value[Symbol.asyncIterator]()
    await iterator.next()
    await transport.interrupt(1)
    expect(api.ttsCancel).toHaveBeenCalledExactlyOnceWith('tts-1')
    expect(assistant.abort).not.toHaveBeenCalled()
    expect((await iterator.next()).done).toBe(true)
  })

  it('ignores an interrupt for an older turn while a newer turn is active', async () => {
    const { assistant, transport, emit, setTtsReads } = setup()
    await transport.open()
    const first = await transport.send(1, 'One')
    if (!first.ok) throw new Error('expected first reply')
    emit({ type: 'run', run: run({ state: 'done' }) })
    await collectReply(first.value)
    const second = await transport.send(2, 'Two')
    if (!second.ok) throw new Error('expected second reply')
    emit({ type: 'run', run: run({ runId: 'run-1', draft: 'Second' }) })
    setTtsReads([speech([0, 0x40], 24_000, false)])
    const spoken = await transport.speak(2, 'Second')
    if (!spoken.ok) throw new Error('expected speech')
    const iterator = spoken.value[Symbol.asyncIterator]()
    await iterator.next()
    await transport.interrupt(1)
    expect(assistant.abort).not.toHaveBeenCalled()
    await iterator.next()
    await transport.interrupt(2)
    expect(assistant.abort).toHaveBeenCalledOnce()
  })

  it('aborts an interrupted send after it resolves and holds the next send until the abort finishes', async () => {
    const firstAnswer = deferred<SendResult>()
    const abortAnswer = deferred<boolean>()
    const { assistant, transport, emit } = setup({
      send: async (input) =>
        input.text === 'One' ? firstAnswer.promise : { ok: true as const, runId: 'run-2' },
    })
    assistant.abort.mockImplementationOnce(() => abortAnswer.promise.then(() => undefined))
    await transport.open()
    const first = transport.send(1, 'One')
    await flush()
    expect(assistant.send).toHaveBeenCalledTimes(1)
    await transport.interrupt(1)
    await transport.interrupt(1)
    expect(assistant.abort).not.toHaveBeenCalled()
    const second = transport.send(2, 'Two')
    await flush()
    expect(assistant.send).toHaveBeenCalledTimes(1)
    firstAnswer.resolve({ ok: true, runId: 'run-1' })
    await flush()
    expect(assistant.abort).toHaveBeenCalledExactlyOnceWith(SESSION_KEY)
    expect(assistant.send).toHaveBeenCalledTimes(1)
    abortAnswer.resolve(true)
    await flush()
    expect(assistant.send).toHaveBeenCalledTimes(2)
    const secondResult = await second
    if (!secondResult.ok) throw new Error('expected second reply stream')
    emit({ type: 'run', run: run({ runId: 'run-2', state: 'done', draft: '' }) })
    expect(await collectReply(secondResult.value)).toEqual([{ kind: 'done', waitingFor: null }])
    const firstResult = await first
    if (!firstResult.ok) throw new Error('expected first reply stream')
    expect(await collectReply(firstResult.value)).toEqual([])
    expect(assistant.abort).toHaveBeenCalledOnce()
  })

  it('aborts a turn that was interrupted while it waited for an earlier abort', async () => {
    const firstAnswer = deferred<SendResult>()
    const order: string[] = []
    const { assistant, transport } = setup({
      send: async (input) => {
        order.push(input.text)
        return input.text === 'One'
          ? firstAnswer.promise
          : { ok: true as const, runId: `run-${input.text}` }
      },
    })
    assistant.abort.mockImplementation(async () => {
      order.push('abort')
    })
    await transport.open()
    const first = transport.send(1, 'One')
    await flush()
    await transport.interrupt(1)
    const second = transport.send(2, 'Two')
    await flush()
    await transport.interrupt(2)
    const third = transport.send(3, 'Three')
    await flush()
    firstAnswer.resolve({ ok: true, runId: 'run-One' })
    await Promise.all([first, second, third])
    await flush()
    expect(order).toEqual(['One', 'abort', 'Two', 'abort', 'Three'])
  })

  it('does not wait on an abort when an interrupted send was not accepted', async () => {
    const firstAnswer = deferred<SendResult>()
    const { assistant, transport } = setup({
      send: async (input) =>
        input.text === 'One' ? firstAnswer.promise : { ok: true as const, runId: 'run-2' },
    })
    await transport.open()
    const first = transport.send(1, 'One')
    await flush()
    await transport.interrupt(1)
    const second = transport.send(2, 'Two')
    await flush()
    expect(assistant.send).toHaveBeenCalledTimes(1)
    firstAnswer.resolve({ ok: false, error: 'The bot is busy.' })
    expect(await first).toEqual({
      ok: false,
      error: { kind: 'send-failed', error: 'The bot is busy.' },
    })
    await flush()
    expect(assistant.send).toHaveBeenCalledTimes(2)
    expect(assistant.abort).not.toHaveBeenCalled()
    expect((await second).ok).toBe(true)
  })

  it('closes without aborting an accepted reply whose send was still in flight', async () => {
    const answer = deferred<SendResult>()
    const { assistant, transport } = setup({
      send: async () => answer.promise,
    })
    await transport.open()
    const pending = transport.send(1, 'One')
    await flush()
    await transport.close()
    answer.resolve({ ok: true, runId: 'run-1' })
    const result = await pending
    if (!result.ok) throw new Error('expected reply stream')
    expect(await collectReply(result.value)).toEqual([])
    await flush()
    expect(assistant.abort).not.toHaveBeenCalled()
  })

  it('closes every session without aborting the reply, unsubscribes, and is idempotent', async () => {
    const { api, assistant, transport, emit, listeners, setTtsReads } = setup()
    await transport.open()
    const opened = await transport.transcribe(1)
    if (!opened.ok) throw new Error('expected transcript')
    const sent = await transport.send(1, 'Hello')
    if (!sent.ok) throw new Error('expected reply stream')
    emit({ type: 'run', run: run({ draft: 'Hi' }) })
    const replyIterator = sent.value[Symbol.asyncIterator]()
    await replyIterator.next()
    setTtsReads([speech([0, 0x40], 24_000, false)])
    const spoken = await transport.speak(1, 'Hi')
    if (!spoken.ok) throw new Error('expected speech')
    const speechIterator = spoken.value[Symbol.asyncIterator]()
    await speechIterator.next()

    await transport.close()
    await transport.close()
    expect(api.cancel).toHaveBeenCalledExactlyOnceWith('stt-1')
    expect(api.ttsCancel).toHaveBeenCalledExactlyOnceWith('tts-1')
    expect(assistant.abort).not.toHaveBeenCalled()
    expect(listeners.size).toBe(0)
    expect((await replyIterator.next()).done).toBe(true)
    expect((await speechIterator.next()).done).toBe(true)
    expect(errorKind(await transport.transcribe(2))).toBe('failed')
    expect(errorKind(await transport.send(2, 'Hi'))).toBe('failed')
    expect(errorKind(await transport.speak(2, 'Hi'))).toBe('failed')
  })
})
