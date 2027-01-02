import type { VoiceEngineState } from '@chaeyn/classify-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantPush } from '../../shared/assistant'
import type { VoiceResult, VoiceSpeech, VoiceStatus } from '../../shared/voice'
import { createServerAssistant, type ServerAssistant } from '../../main/server/assistant'
import { connectClassifyServer, type ClassifyServerClient } from '../../main/server/client'
import { FakeClassifyServer } from '../../main/server/fake-server'
import { testDevice } from '../../main/server/test-device'
import { createLegacyCallTransport, type CallVoiceApi } from './callAdapter'
import type { CallTransportEvent } from './callTransport'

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

function voiceApi(transcript: () => string): CallVoiceApi {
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
      value: { text: transcript(), engine: 'cohere-nano' },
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
  let transcript = 'heard'
  let sessions = 0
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
  const api = voiceApi(() => transcript)
  api.open.mockImplementation(async () => ({
    ok: true as const,
    value: { session: `stt-${String(++sessions)}` },
  }))
  const transport = createLegacyCallTransport({
    voice: api,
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
  const events: CallTransportEvent[] = []
  void (async () => {
    for await (const event of transport.events()) {
      events.push(event)
      if (event.kind === 'speech-end') transport.speechDrained(event.turn)
    }
  })()
  await transport.open()
  const sent = async (turn: number, text: string) => {
    transcript = text
    transport.startTurn(turn)
    transport.endTurn(turn)
    await vi.waitFor(() =>
      expect(events.some((event) => event.kind === 'transcript' && event.final)).toBe(true),
    )
    return {
      collected: (async () => {
        await vi.waitFor(() =>
          expect(events.some((event) => event.kind === 'turn-done' && event.turn === turn)).toBe(
            true,
          ),
        )
        return events
      })(),
    }
  }
  return { server, chat: serverChat, transport, pushes, events, sent }
}

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

function spoken(events: readonly CallTransportEvent[]): string {
  return events
    .filter(
      (event): event is Extract<CallTransportEvent, { kind: 'reply' }> => event.kind === 'reply',
    )
    .map((event) => event.text)
    .join('')
}

function doneOf(events: readonly CallTransportEvent[], turn: number) {
  return events.find((event) => event.kind === 'turn-done' && event.turn === turn)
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
    expect(doneOf(events, 1)).toEqual({ kind: 'turn-done', turn: 1, waitingFor: null })
    await h.transport.close()
  })

  it('speaks a reply that was never streamed and arrived only as a final message', async () => {
    const h = await setup()
    const { collected } = await h.sent(1, 'Plan my day')
    await until(() => h.pushes.some((push) => push.type === 'run' && push.run.state === 'running'))
    h.server.reply('turn-id-1', 'Instant reply.')
    const events = await collected
    expect(spoken(events)).toBe('Instant reply.')
    expect(doneOf(events, 1)).toEqual({ kind: 'turn-done', turn: 1, waitingFor: null })
    await h.transport.close()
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
    expect(doneOf(events, 1)).toEqual({ kind: 'turn-done', turn: 1, waitingFor: null })
    await h.transport.close()
  })
})
