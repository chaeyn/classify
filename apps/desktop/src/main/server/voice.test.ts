import { afterEach, describe, expect, it, vi } from 'vitest'
import { VOICE_PUSH_MAX_BYTES, VOICE_TTS_TEXT_MAX } from '@chaeyn/classify-protocol'
import { VOICE_CHANNELS, type VoiceApi } from '../../shared/voice'
import { connectClassifyServer, type ClassifyServerClient } from './client'
import { FakeClassifyServer } from './fake-server'
import { testDevice } from './test-device'
import { createVoiceService } from './voice'
import { registerVoiceIpc } from './voice-ipc'

const servers: FakeClassifyServer[] = []
const clients: ClassifyServerClient[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) client.stop()
  for (const server of servers.splice(0)) await server.close()
})

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true))

async function connected(
  prepare: (server: FakeClassifyServer) => void = () => undefined,
  options: { language?: () => string | null } = {},
) {
  const server = await FakeClassifyServer.start()
  servers.push(server)
  prepare(server)
  const keys = testDevice()
  const eventListeners = new Set<(frame: import('@chaeyn/classify-protocol').EventFrame) => void>()
  const client = connectClassifyServer({
    url: server.url,
    device: server.addDevice(keys.publicKey),
    sign: (text) => keys.sign(text),
    headers: () => undefined,
    onStatus: () => undefined,
    onRoster: () => undefined,
    onEvent: (frame) => {
      for (const listener of eventListeners) listener(frame)
    },
    delay: () => 5,
  })
  clients.push(client)
  await until(() => client.status().kind === 'connected')
  const service = createVoiceService(
    {
      isConnected: () => client.status().kind === 'connected',
      call: (method, params) => client.call(method, params),
      onEvent: (listener) => {
        eventListeners.add(listener)
        return () => eventListeners.delete(listener)
      },
    },
    async () => true,
    options.language,
  )
  return { server, service }
}

function sessionOf(result: Awaited<ReturnType<VoiceApi['open']>>): string {
  if (!result.ok) throw new Error(result.error)
  return result.value.session
}

describe('voice service', () => {
  it('streams each chunk to the server as it arrives and returns the transcript', async () => {
    const { server, service } = await connected((server) => {
      server.voiceTranscript = 'Book a table for two'
    })
    const session = sessionOf(await service.open())
    expect(await service.push(session, Uint8Array.of(1, 0, 255, 127))).toEqual({
      ok: true,
      value: null,
    })
    expect(await service.push(session, new Uint8Array([9, 8, 7, 6]).subarray(2))).toEqual({
      ok: true,
      value: null,
    })
    expect(await service.close(session)).toEqual({
      ok: true,
      value: { text: 'Book a table for two', engine: 'cohere-nano' },
    })
    expect(server.voiceHeard).toEqual([{ session, audio: Buffer.from([1, 0, 255, 127, 7, 6]) }])
  })

  it('passes the selected voice language to the server and leaves auto unset', async () => {
    let language: string | null = 'ko'
    const { server, service } = await connected(undefined, { language: () => language })
    sessionOf(await service.open())
    language = null
    sessionOf(await service.open())
    expect(
      server.requests
        .filter((request) => request.method === 'voice.stt.open')
        .map((request) => request.params),
    ).toEqual([{ language: 'ko' }, { language: null }])
  })

  it('reports why no engine is ready', async () => {
    const { service } = await connected((server) => {
      server.voiceEngines = [
        {
          engine: 'cohere-nano',
          backend: 'builtin',
          remote: false,
          ready: false,
          reason: 'no_model',
        },
      ]
    })
    expect(await service.status()).toEqual({
      ok: true,
      value: {
        stt: [
          {
            engine: 'cohere-nano',
            backend: 'builtin',
            remote: false,
            ready: false,
            reason: 'no_model',
          },
        ],
        tts: [
          { engine: 'canora-korean', backend: 'builtin', remote: false, ready: true, reason: null },
        ],
        gpuServer: null,
        builtin: { phase: 'installed' },
        external: null,
        ttsVoice: 'seoyeon',
      },
    })
    expect(await service.open()).toMatchObject({ ok: false, code: 'failed' })
  })

  it('drops a cancelled session so a later push is refused', async () => {
    const { server, service } = await connected()
    const session = sessionOf(await service.open())
    expect(await service.cancel(session)).toEqual({ ok: true, value: null })
    expect(await service.push(session, Uint8Array.of(1, 2))).toMatchObject({
      ok: false,
      code: 'failed',
    })
    expect(server.voiceHeard).toEqual([])
  })

  it('refuses every voice method on a server that does not list it, without sending it', async () => {
    const { server, service } = await connected((server) => {
      server.features = ['hello', 'app.version', 'bot.list']
    })
    const calls = [
      ['voice.status', () => service.status()],
      ['voice.stt.open', () => service.open()],
      ['voice.stt.push', () => service.push('stt-1', Uint8Array.of(1, 2))],
      ['voice.stt.close', () => service.close('stt-1')],
      ['voice.stt.cancel', () => service.cancel('stt-1')],
      ['voice.tts.open', () => service.ttsOpen('Hello')],
      ['voice.tts.read', () => service.ttsRead('tts-1')],
      ['voice.tts.cancel', () => service.ttsCancel('tts-1')],
      ['voice.external.set', () => service.setExternal({ url: 'http://gpu-box:8000' })],
      ['voice.install', () => service.install()],
      ['voice.tts.voice.set', () => service.setVoice('minjun')],
    ] as const
    for (const [method, call] of calls) {
      expect(await call()).toEqual({
        ok: false,
        code: 'outdated',
        error: 'This needs a newer Classify Server. Update Classify Server.',
        missing: { side: 'server', feature: method },
      })
    }
    expect(server.requests.some((request) => request.method.startsWith('voice.'))).toBe(false)
  })

  it('reads speech piece by piece as bytes with each rate until the last one', async () => {
    const { server, service } = await connected((server) => {
      server.ttsPieces = [
        { audio: Buffer.from([1, 0, 255, 127]), rate: 44_100 },
        { audio: Buffer.from([0, 128]), rate: 24_000 },
      ]
    })
    const opened = await service.ttsOpen('**Hello** there.')
    if (!opened.ok) throw new Error(opened.error)
    const { session } = opened.value
    expect(await service.ttsRead(session)).toEqual({
      ok: true,
      value: { audio: Uint8Array.of(1, 0, 255, 127), rate: 44_100, done: false },
    })
    expect(await service.ttsRead(session)).toEqual({
      ok: true,
      value: { audio: Uint8Array.of(0, 128), rate: 24_000, done: true },
    })
    expect(server.ttsTexts).toEqual(['**Hello** there.'])
    expect(await service.ttsRead(session)).toMatchObject({ ok: false, code: 'failed' })
  })

  it('says a text has nothing to speak apart from other failures', async () => {
    const { server, service } = await connected()
    expect(await service.ttsOpen('```')).toMatchObject({ ok: false, code: 'unspeakable' })
    server.ttsEngines = [
      {
        engine: 'canora-korean',
        backend: 'builtin',
        remote: false,
        ready: false,
        reason: 'no_model',
      },
    ]
    expect(await service.ttsOpen('Hello')).toMatchObject({ ok: false, code: 'failed' })
  })

  it('drops a cancelled speech session so a later read is refused', async () => {
    const { service } = await connected()
    const opened = await service.ttsOpen('Hello')
    if (!opened.ok) throw new Error(opened.error)
    expect(await service.ttsCancel(opened.value.session)).toEqual({ ok: true, value: null })
    expect(await service.ttsRead(opened.value.session)).toMatchObject({
      ok: false,
      code: 'failed',
    })
  })

  it('saves and clears the external server with a key and answers with the new status', async () => {
    const { server, service } = await connected()
    expect(
      await service.setExternal({ url: 'http://gpu-box:8000', apiKey: 'test-key-0001' }),
    ).toMatchObject({
      ok: true,
      value: {
        external: { url: 'http://gpu-box:8000', keySaved: true },
        gpuServer: 'http://gpu-box:8000',
      },
    })
    expect(server.voiceExternal).toEqual({ url: 'http://gpu-box:8000', apiKey: 'test-key-0001' })
    expect(await service.setExternal({ url: null })).toMatchObject({
      ok: true,
      value: { external: null, gpuServer: null },
    })
  })

  it('starts the built-in install and answers with the install state', async () => {
    const { server, service } = await connected()
    expect(await service.install()).toMatchObject({
      ok: true,
      value: { builtin: { phase: 'installing' } },
    })
    expect(server.voiceInstalls).toBe(1)
  })

  it('sets the built-in voice and answers with it', async () => {
    const { server, service } = await connected()
    expect(await service.setVoice('minjun')).toMatchObject({
      ok: true,
      value: { ttsVoice: 'minjun' },
    })
    expect(server.ttsVoice).toBe('minjun')
  })

  it('shows the update notice for the voice choice on a server from before it, without calling it', async () => {
    const { server, service } = await connected((server) => {
      server.features = ['hello', 'app.version', 'voice.status', 'voice.tts.open', 'voice.install']
    })
    expect(await service.setVoice('minjun')).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'voice.tts.voice.set' },
    })
    expect(server.requests.some((request) => request.method === 'voice.tts.voice.set')).toBe(false)
  })

  it('shows the update notice for the new voice settings on a server that has only the GPU address', async () => {
    const { server, service } = await connected((server) => {
      server.features = ['hello', 'app.version', 'voice.status', 'voice.gpu.set', 'voice.api.set']
    })
    expect(await service.install()).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'voice.install' },
    })
    expect(await service.setExternal({ url: 'http://gpu-box:8000' })).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'voice.external.set' },
    })
    expect(server.requests.some((request) => request.method === 'voice.install')).toBe(false)
  })

  it('maps unknown_method from a server that lists nothing to the update notice', async () => {
    const { service } = await connected((server) => {
      server.withoutMethods.add('voice.status')
    })
    expect(await service.status()).toMatchObject({
      ok: false,
      code: 'outdated',
      missing: { side: 'server', feature: 'voice.status' },
    })
  })

  it('says it is offline without calling the server', async () => {
    const call = vi.fn()
    const service = createVoiceService({ isConnected: () => false, call }, async () => true)
    expect(await service.open()).toMatchObject({ ok: false, code: 'offline' })
    expect(call).not.toHaveBeenCalled()
  })
})

describe('voice IPC', () => {
  function registered() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const service = {
      status: vi.fn(),
      open: vi.fn(),
      push: vi.fn(async () => ({ ok: true as const, value: null })),
      close: vi.fn(),
      cancel: vi.fn(),
      microphone: vi.fn(async () => true),
      ttsOpen: vi.fn(async () => ({ ok: true as const, value: { session: 'tts-1' } })),
      ttsRead: vi.fn(),
      ttsCancel: vi.fn(),
      setExternal: vi.fn(async () => ({
        ok: true as const,
        value: { stt: [], tts: [], gpuServer: null, external: null },
      })),
      install: vi.fn(async () => ({
        ok: true as const,
        value: { stt: [], builtin: { phase: 'installing' } },
      })),
      setVoice: vi.fn(async () => ({ ok: true as const, value: { stt: [], ttsVoice: 'minjun' } })),
      onPartial: vi.fn(() => () => undefined),
    } satisfies VoiceApi
    registerVoiceIpc({
      ipc: {
        handle: (channel, handler) => {
          handlers.set(channel, handler as (event: unknown, ...args: unknown[]) => unknown)
        },
        removeHandler: (channel) => {
          handlers.delete(channel)
        },
      },
      service,
    })
    const window = { sender: { getType: () => 'window' } }
    const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)?.(window, ...args)
    return { service, invoke, handlers }
  }

  it('passes audio up to 131,072 bytes and refuses a larger or empty chunk without sending it', async () => {
    const { service, invoke } = registered()
    const largest = new Uint8Array(VOICE_PUSH_MAX_BYTES)
    expect(await invoke(VOICE_CHANNELS.push, 'stt-1', largest)).toEqual({ ok: true, value: null })
    expect(service.push).toHaveBeenCalledExactlyOnceWith('stt-1', largest)
    for (const audio of [new Uint8Array(VOICE_PUSH_MAX_BYTES + 1), new Uint8Array(0), 'AAAA']) {
      expect(await invoke(VOICE_CHANNELS.push, 'stt-1', audio)).toEqual({
        ok: false,
        code: 'failed',
        error: 'Invalid audio.',
      })
    }
    expect(service.push).toHaveBeenCalledTimes(1)
  })

  it('passes a built-in voice it knows and refuses any other without sending it', async () => {
    const { service, invoke } = registered()
    expect(await invoke(VOICE_CHANNELS.setVoice, 'minjun')).toEqual({
      ok: true,
      value: { stt: [], ttsVoice: 'minjun' },
    })
    for (const voice of ['alloy', '', null, '../seoyeon']) {
      expect(await invoke(VOICE_CHANNELS.setVoice, voice)).toEqual({
        ok: false,
        code: 'failed',
        error: 'Invalid voice.',
      })
    }
    expect(service.setVoice).toHaveBeenCalledExactlyOnceWith('minjun')
  })

  it('passes text up to 20,000 characters and refuses empty or longer text without sending it', async () => {
    const { service, invoke } = registered()
    const longest = 'a'.repeat(VOICE_TTS_TEXT_MAX)
    expect(await invoke(VOICE_CHANNELS.ttsOpen, longest)).toEqual({
      ok: true,
      value: { session: 'tts-1' },
    })
    expect(service.ttsOpen).toHaveBeenCalledExactlyOnceWith(longest)
    for (const text of ['', `${longest}a`, 42]) {
      expect(await invoke(VOICE_CHANNELS.ttsOpen, text)).toEqual({
        ok: false,
        code: 'failed',
        error: 'Invalid text.',
      })
    }
    expect(service.ttsOpen).toHaveBeenCalledTimes(1)
  })

  it('passes an http or https external address with an optional key and refuses anything else', async () => {
    const { service, invoke } = registered()
    const good = [
      { url: 'http://gpu-box:8000' },
      { url: 'https://speech.example.com', apiKey: 'test-key-0001' },
      { url: 'https://speech.example.com', apiKey: null },
      { url: null },
    ]
    for (const input of good) {
      expect(await invoke(VOICE_CHANNELS.setExternal, input)).toMatchObject({ ok: true })
    }
    expect(service.setExternal.mock.calls).toEqual(good.map((input) => [input]))
    for (const bad of [
      { url: 'gpu-box:8000' },
      { url: 'ftp://gpu-box' },
      { apiKey: 'k' },
      { url: null, enabled: true },
      'raw',
      null,
    ]) {
      expect(await invoke(VOICE_CHANNELS.setExternal, bad)).toEqual({
        ok: false,
        code: 'failed',
        error: 'Invalid external server settings.',
      })
    }
    expect(service.setExternal).toHaveBeenCalledTimes(good.length)
  })

  it('refuses calls that do not come from an app window', async () => {
    const { service, handlers } = registered()
    const frame = { sender: { getType: () => 'webview' } }
    expect(await handlers.get(VOICE_CHANNELS.microphone)?.(frame)).toBe(false)
    expect(await handlers.get(VOICE_CHANNELS.open)?.(frame)).toMatchObject({ ok: false })
    expect(await handlers.get(VOICE_CHANNELS.ttsOpen)?.(frame, 'Hello')).toMatchObject({
      ok: false,
    })
    expect(await handlers.get(VOICE_CHANNELS.ttsRead)?.(frame, 'tts-1')).toMatchObject({
      ok: false,
    })
    expect(await handlers.get(VOICE_CHANNELS.setExternal)?.(frame, { url: null })).toMatchObject({
      ok: false,
    })
    expect(await handlers.get(VOICE_CHANNELS.install)?.(frame)).toMatchObject({ ok: false })
    expect(service.microphone).not.toHaveBeenCalled()
    expect(service.open).not.toHaveBeenCalled()
    expect(service.ttsOpen).not.toHaveBeenCalled()
    expect(service.ttsRead).not.toHaveBeenCalled()
    expect(service.setExternal).not.toHaveBeenCalled()
    expect(service.install).not.toHaveBeenCalled()
  })
})
