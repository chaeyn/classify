import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBot, listBots } from '../../../../server/src/bots/bots.js'
import { migrate, openDatabase } from '../../../../server/src/db/database.js'
import { applyTaskUpdate } from '../../../../server/src/models/tasks.js'
import { Hub } from '../../../../server/src/protocol/hub.js'
import { createVoiceCalls } from '../../../../server/src/voice/call.js'
import type { VoiceCallApi, VoiceCallEvent } from '../../shared/voice'
import { createServerCallTransport } from '../../renderer/voice/callServer'
import type { CallTransportEvent } from '../../renderer/voice/callTransport'
import { createVoiceCallService } from './voice-call'

const NOW = '2026-01-02T03:04:05.000Z'
const DEVICE = 'desktop-device'
const SESSION_KEY = 'agent:bot-1:main'
const SESSION = 'e2e-session-0001'

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const until = (check: () => boolean) =>
  vi.waitFor(() => expect(check()).toBe(true), { timeout: 5000 })

describe('desktop server call transport against the real call session', () => {
  it('runs a full spoken turn with fake server engines over the call socket', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'voice-call-e2e-'))
    const db = openDatabase(join(dir, 'maru.db'))
    const http = createServer((_request, response) => {
      response.statusCode = 404
      response.end()
    })
    cleanups.push(async () => {
      await new Promise<void>((resolve) => http.close(() => resolve()))
      db.close()
      rmSync(dir, { recursive: true, force: true })
    })
    migrate(db)
    db.prepare(
      `INSERT INTO accounts (
        id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
      ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
    ).run()
    db.prepare(
      "INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, 'test-box', 'client', 'test-key-1', ?)",
    ).run(DEVICE, NOW)
    createBot(
      db,
      { id: 'bot-1', name: 'Bot', chain: [{ account: 'acct-1', model: 'chat-model' }] },
      NOW,
    )
    const conversation = listBots(db).conversations.find(
      (item) => item.kind === 'main' && item.bot === 'bot-1',
    )
    if (!conversation) throw new Error('no main conversation')
    applyTaskUpdate(db, { tier: 'fast', model: { account: 'acct-1', model: 'fast-model' } })

    let heardBytes = 0
    const stt = {
      id: 'fake-stt',
      backend: 'builtin',
      remote: false,
      check: async () => ({ ready: true as const }),
      async *stream(audio: AsyncIterable<Uint8Array>) {
        for await (const chunk of audio) heardBytes += chunk.byteLength
        yield { text: 'Hello bot', final: true as const }
      },
    }
    const spoken: string[] = []
    const tts = {
      id: 'fake-tts',
      backend: 'builtin',
      remote: false,
      check: async () => ({ ready: true as const }),
      async *stream(text: AsyncIterable<string>) {
        for await (const sentence of text) {
          spoken.push(sentence)
          yield { audio: Uint8Array.of(0, 0x40), rate: 24_000 }
        }
      },
    }
    const model = {
      wire: 'messages',
      models: async () => ({ models: [], builtIn: false }),
      stream: () =>
        (async function* () {
          yield { type: 'text', text: 'Alright.' }
          yield {
            type: 'done',
            stop: 'end',
            rawStop: 'end',
            refusal: '',
            output: [],
            error: undefined,
          }
        })(),
      classify: () => ({
        failure: 'invalid_request',
        action: 'stop',
        retryAfterSeconds: null,
        message: 'failed',
      }),
    }
    const hub = new Hub(db)
    const secrets = {
      filePath: 'memory',
      source: () => 'unlock',
      locked: () => false,
      reason: () => '',
      put: async () => undefined,
      get: async () => null,
      delete: async () => undefined,
      ids: async () => [],
      unlock: async () => undefined,
      close: async () => undefined,
    }
    const host = {
      db,
      hub,
      secrets,
      fetch: () => Promise.reject(new Error('fetch was not used')),
      now: () => new Date(NOW),
      wait: () => Promise.resolve(),
      loadProvider: () =>
        Promise.resolve({
          provider: model,
          account: {
            id: 'acct-1',
            provider: 'anthropic',
            wire: 'messages',
            baseUrl: 'https://example.test/v1',
            apiKey: 'test-not-a-key',
          },
        }),
    }
    const calls = createVoiceCalls({
      host: () => host as never,
      stt: [stt as never],
      tts: [tts as never],
      chosen: () => new Set<string>(),
      now: () => new Date(NOW),
    })
    cleanups.push(() => calls.shutdown())
    http.on('upgrade', (request, socket, head) => {
      calls.handleUpgrade(request, socket, head)
    })
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
    const address = http.address()
    if (address === null || typeof address === 'string') throw new Error('no port')

    const serverEvents: VoiceCallEvent[] = []
    const listeners = new Set<(event: VoiceCallEvent) => void>()
    const service = createVoiceCallService({
      call: async (method, params) => {
        if (method === 'voice.call.open') {
          return calls.open(
            DEVICE,
            params as { conversation: string; language: string | null },
          ) as never
        }
        if (method === 'voice.call.interrupt') {
          const input = params as { call: string; turn: number }
          calls.interrupt(DEVICE, input.call, input.turn)
          return {} as never
        }
        if (method === 'voice.call.close') {
          calls.closeCall(DEVICE, (params as { call: string }).call)
          return {} as never
        }
        throw new Error(`unexpected method ${method}`)
      },
      hasFeature: (feature) => feature === 'voice-call',
      isConnected: () => true,
      serverUrl: () => `ws://127.0.0.1:${String(address.port)}`,
      conversationOf: (sessionKey) => (sessionKey === SESSION_KEY ? conversation.id : null),
      language: () => null,
      emit: (event) => {
        serverEvents.push(event)
        for (const listener of listeners) listener(event)
      },
    })
    cleanups.push(() => {
      service.stop()
    })
    const callApi: VoiceCallApi = {
      open: (input) => service.open(input),
      close: (session) => service.close(session),
      interrupt: (session, turn) => service.interrupt(session, turn),
      startTurn: (session, turn) => {
        service.control(session, { type: 'turn.start', turn })
      },
      endTurn: (session, turn) => {
        service.control(session, { type: 'turn.end', turn })
      },
      cancelTurn: (session, turn) => {
        service.control(session, { type: 'turn.cancel', turn })
      },
      pushAudio: (session, turn, audio) => {
        service.audio(session, turn, audio)
      },
      onEvent: (listener) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
    }
    const transport = createServerCallTransport({
      call: callApi,
      sessionKey: SESSION_KEY,
      newSession: () => SESSION,
    })
    const events: CallTransportEvent[] = []
    void (async () => {
      for await (const event of transport.events()) events.push(event)
    })()
    expect(await transport.open()).toEqual({ ok: true, value: undefined })
    transport.startTurn(1)
    transport.pushAudio(1, new Uint8Array(3_200))
    transport.endTurn(1)
    await until(() => events.some((event) => event.kind === 'turn-done' && event.turn === 1))
    expect(heardBytes).toBe(3_200)
    expect(spoken).toEqual(['Alright.'])
    expect(events).toEqual(
      expect.arrayContaining([
        { kind: 'transcript', turn: 1, text: 'Hello bot', final: true },
        { kind: 'reply', turn: 1, text: 'Alright.' },
        { kind: 'speech-start', turn: 1, rate: 24_000 },
        { kind: 'speech-audio', turn: 1, audio: Uint8Array.of(0, 0x40) },
        { kind: 'speech-end', turn: 1 },
        { kind: 'turn-done', turn: 1, waitingFor: null },
      ]),
    )
    expect(events.find((event) => event.kind === 'turn-done')).toEqual({
      kind: 'turn-done',
      turn: 1,
      waitingFor: null,
    })
    await transport.close()
    expect(serverEvents.some((event) => event.session === SESSION)).toBe(true)
  }, 15_000)
})
