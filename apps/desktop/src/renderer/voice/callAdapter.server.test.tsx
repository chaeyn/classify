import type { VoiceEngineState } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantPush } from '../../shared/assistant'
import type { VoiceResult, VoiceSpeech, VoiceStatus } from '../../shared/voice'
import { createServerAssistant, type ServerAssistant } from '../../main/server/assistant'
import { connectClassifyServer, type ClassifyServerClient } from '../../main/server/client'
import { FakeClassifyServer } from '../../main/server/fake-server'
import { testDevice } from '../../main/server/test-device'
import { createCallTransport, type CallVoiceApi } from './callAdapter'
import type { CallReplyEvent } from './callTransport'

const KEY = 'agent:scout:main'
const CONVERSATION = 'scout-main'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const NANO: VoiceEngineState = {
  engine: 'cohere-nano',
  backend: 'builtin',
  remote: false,
  ready: true,
  reason: null,
}

const CANORA: VoiceEngineState = { ...NANO, engine: 'canora-korean' }

function voiceStatus(): VoiceStatus {
  return { stt: [NANO], tts: [CANORA], gpuServer: null }
}

function voiceApi(): CallVoiceApi {
  const speech: VoiceResult<VoiceSpeech> = {
    ok: true,
    value: { audio: Uint8Array.of(0, 0x40), rate: 24_000, done: true },
  }
  return {
    status: vi.fn<CallVoiceApi['status']>(async () => ({ ok: true, value: voiceStatus() })),
    microphone: vi.fn<CallVoiceApi['microphone']>(async () => true),
    open: vi.fn<CallVoiceApi['open']>(async () => ({
      ok: true as const,
      value: { session: 'stt-1' },
    })),
    push: vi.fn<CallVoiceApi['push']>(async () => ({ ok: true as const, value: null })),
    close: vi.fn<CallVoiceApi['close']>(async () => ({
      ok: true as const,
      value: { text: 'heard', engine: 'cohere-nano' },
    })),
    cancel: vi.fn<CallVoiceApi['cancel']>(async () => ({ ok: true as const, value: null })),
    onPartial: () => () => undefined,
    ttsOpen: vi.fn<CallVoiceApi['ttsOpen']>(async () => ({
      ok: true as const,
      value: { session: 'tts-1' },
    })),
    ttsRead: vi.fn<CallVoiceApi['ttsRead']>(async () => speech),
    ttsCancel: vi.fn<CallVoiceApi['ttsCancel']>(async () => ({ ok: true as const, value: null })),
  }
}

async function collectReply(stream: AsyncIterable<CallReplyEvent>): Promise<CallReplyEvent[]> {
  const events: CallReplyEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

async function setup() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.createBot('scout', 'Scout')
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const pushes: AssistantPush[] = []
  const listeners = new Set<(push: AssistantPush) => void>()
  let ids = 0
  let chat: ServerAssistant | null = null
  const client: ClassifyServerClient = connectClassifyServer({
    url: server.url,
    device,
    sign: keys.sign,
    headers: () => undefined,
    onStatus: () => undefined,
    onRoster: () => undefined,
    onEvent: (frame) => chat?.apply(frame),
    delay: () => 5,
  })
  cleanups.push(() => client.stop())
  chat = createServerAssistant({
    call: (method, params, answered) => client.call(method, params, answered),
    roster: () => client.roster(),
    emit: (push) => {
      pushes.push(push)
      for (const listener of listeners) listener(push)
    },
    newId: () => `id-${String(++ids)}`,
    hasFeature: (feature) => {
      const status = client.status()
      return status.kind === 'connected' && status.features?.includes(feature) === true
    },
  })
  await vi.waitFor(() => expect(client.roster().bots.map((bot) => bot.id)).toContain('scout'))
  const serverChat = chat
  await serverChat.openSession(KEY)
  const transport = createCallTransport({
    voice: voiceApi(),
    assistant: {
      send: (input) => serverChat.send(input),
      abort: (sessionKey) => serverChat.abort(sessionKey),
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    sessionKey: KEY,
  })
  await transport.open()
  const sent = async (turn: number, text: string) => {
    const result = await transport.send(turn, text)
    if (!result.ok) throw new Error('expected reply stream')
    const collected = collectReply(result.value)
    return { collected }
  }
  return { server, chat: serverChat, transport, pushes, sent }
}

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

function spoken(events: readonly CallReplyEvent[]): string {
  return events
    .filter((event): event is Extract<CallReplyEvent, { kind: 'text' }> => event.kind === 'text')
    .map((event) => event.text)
    .join('')
}

describe('call transport replies from the server assistant', () => {
  it('speaks a streamed reply to the end when the last delta batch never reached the draft', async () => {
    const h = await setup()
    const { collected } = await h.sent(1, 'Plan my day')
    await until(() => h.pushes.some((push) => push.type === 'run' && push.run.state === 'running'))
    h.server.delta('turn-id-1', 'answer-1', 'Good ')
    await until(() => h.pushes.some((push) => push.type === 'run' && push.run.draft === 'Good '))
    h.server.reply('turn-id-1', 'Good morning')
    const events = await collected
    expect(spoken(events)).toBe('Good morning')
    expect(events.at(-1)).toEqual({ kind: 'done', waitingFor: null })
  })

  it('speaks a reply that was never streamed and arrived only as a final message', async () => {
    const h = await setup()
    const { collected } = await h.sent(1, 'Plan my day')
    await until(() => h.pushes.some((push) => push.type === 'run' && push.run.state === 'running'))
    h.server.reply('turn-id-1', 'Instant reply.')
    const events = await collected
    expect(spoken(events)).toBe('Instant reply.')
    expect(events.at(-1)).toEqual({ kind: 'done', waitingFor: null })
  })

  it('speaks each assistant message in a run with tool steps, ignoring user rows', async () => {
    const h = await setup()
    const { collected } = await h.sent(1, 'Plan my day')
    await until(() => h.pushes.some((push) => push.type === 'run' && push.run.state === 'running'))
    h.server.delta('turn-id-1', 'answer-1', 'Hello world.')
    await until(() =>
      h.pushes.some((push) => push.type === 'run' && push.run.draft === 'Hello world.'),
    )
    h.server.addRow({
      kind: 'assistant',
      id: 'answer-1',
      conversation: CONVERSATION,
      turn: 'turn-id-1',
      text: 'Hello world.',
      post: 'reply',
      attachments: [],
      model: null,
    })
    h.server.step('turn-id-1', 'step-1', 'shell', 'ls')
    h.server.delta('turn-id-1', 'answer-2', 'Hello')
    h.server.delta('turn-id-1', 'answer-2', ' friend')
    await until(() => h.pushes.some((push) => push.type === 'run' && push.run.draft === 'Hello'))
    h.server.addRow({
      kind: 'assistant',
      id: 'answer-2',
      conversation: CONVERSATION,
      turn: 'turn-id-1',
      text: 'Hello friend',
      post: 'reply',
      attachments: [],
      model: null,
    })
    h.server.endTurn('turn-id-1', 'done')
    const events = await collected
    expect(spoken(events)).toBe('Hello world.\nHello friend')
    expect(events.at(-1)).toEqual({ kind: 'done', waitingFor: null })
  })
})
