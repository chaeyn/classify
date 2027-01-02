import { describe, expect, it, vi } from 'vitest'
import type { VoiceEngineState } from '@chaeyn/classify-protocol'
import type { VoiceResult, VoiceStatus } from '../../shared/voice'
import type {
  CallTransport,
  CallTransportError,
  CallTransportEvent,
  CallTransportResult,
} from './callTransport'
import { createSwitchingCallTransport } from './callSwitch'

type StubOptions = {
  openResult?: CallTransportResult<void>
  openGate?: Promise<CallTransportResult<void>>
}

function stubTransport(name: string, options: StubOptions = {}) {
  const results: CallTransportEvent[] = []
  const waiters: ((result: IteratorResult<CallTransportEvent>) => void)[] = []
  let ended = false
  const flush = () => {
    while (waiters.length > 0 && results.length > 0) {
      waiters.shift()?.({ value: results.shift() as CallTransportEvent, done: false })
    }
    if (ended) {
      while (waiters.length > 0)
        waiters.shift()?.({ value: undefined as unknown as CallTransportEvent, done: true })
    }
  }
  const events: AsyncIterable<CallTransportEvent> = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          if (results.length > 0) {
            return Promise.resolve({ value: results.shift() as CallTransportEvent, done: false })
          }
          if (ended)
            return Promise.resolve({
              value: undefined as unknown as CallTransportEvent,
              done: true,
            })
          return new Promise((resolve) => waiters.push(resolve))
        },
      }
    },
  }
  const transport = {
    open: vi.fn<CallTransport['open']>(async () => {
      if (options.openGate) return options.openGate
      return options.openResult ?? { ok: true as const, value: undefined }
    }),
    events: vi.fn<CallTransport['events']>(() => events),
    canContinue: vi.fn<CallTransport['canContinue']>((turn) => turn === 1),
    startTurn: vi.fn<CallTransport['startTurn']>(),
    pushAudio: vi.fn<CallTransport['pushAudio']>(),
    endTurn: vi.fn<CallTransport['endTurn']>(),
    cancelTurn: vi.fn<CallTransport['cancelTurn']>(),
    interrupt: vi.fn<CallTransport['interrupt']>(async () => undefined),
    speechDrained: vi.fn<CallTransport['speechDrained']>(),
    close: vi.fn<CallTransport['close']>(async () => {
      ended = true
      flush()
    }),
  } satisfies CallTransport
  return {
    name,
    transport,
    emit(event: CallTransportEvent) {
      results.push(event)
      flush()
    },
    end() {
      ended = true
      flush()
    },
  }
}

const ENGINE: VoiceEngineState = {
  engine: 'canora-korean',
  backend: 'builtin',
  remote: false,
  ready: true,
  reason: null,
}

function status(tts: VoiceEngineState[] = [ENGINE]): VoiceResult<VoiceStatus> {
  return { ok: true, value: { stt: [ENGINE], tts, gpuServer: null } }
}

function setup(
  options: {
    serverOpen?: CallTransportResult<void>
    serverGate?: Promise<CallTransportResult<void>>
    serverCreateGate?: Promise<CallTransport | null>
    legacyOpen?: CallTransportResult<void>
    hasServer?: boolean
    statusResult?: VoiceResult<VoiceStatus> | (() => Promise<VoiceResult<VoiceStatus>>)
  } = {},
) {
  const server = stubTransport('server', {
    ...(options.serverOpen ? { openResult: options.serverOpen } : {}),
    ...(options.serverGate ? { openGate: options.serverGate } : {}),
  })
  const legacy = stubTransport('legacy', {
    ...(options.legacyOpen ? { openResult: options.legacyOpen } : {}),
  })
  const createServer = vi.fn(async () => {
    if (options.serverCreateGate) return options.serverCreateGate
    if (options.hasServer === false) return null
    return server.transport
  })
  const createLegacy = vi.fn(() => legacy.transport)
  const statusFn = vi.fn(async () => {
    const result = options.statusResult ?? status()
    return typeof result === 'function' ? result() : result
  })
  const transport = createSwitchingCallTransport({
    createLegacy,
    createServer,
    status: statusFn,
  })
  const events: CallTransportEvent[] = []
  void (async () => {
    for await (const event of transport.events()) events.push(event)
  })()
  return { transport, server, legacy, createServer, createLegacy, statusFn, events }
}

const flush = async () => {
  for (let index = 0; index < 10; index += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('switching call transport', () => {
  it('uses the server transport when it is ready and never switches after ready', async () => {
    const h = setup()
    expect(await h.transport.open()).toEqual({ ok: true, value: undefined })
    expect(h.server.transport.open).toHaveBeenCalledOnce()
    expect(h.createLegacy).not.toHaveBeenCalled()
    h.server.emit({ kind: 'phase', turn: 1, phase: 'working' })
    await flush()
    expect(h.events).toEqual([{ kind: 'phase', turn: 1, phase: 'working' }])
    h.transport.startTurn(1)
    h.transport.pushAudio(1, Uint8Array.of(1, 2))
    h.transport.endTurn(1)
    h.transport.cancelTurn(1)
    await h.transport.interrupt(1)
    h.transport.speechDrained(1)
    expect(h.transport.canContinue(1)).toBe(true)
    expect(h.server.transport.startTurn).toHaveBeenCalledWith(1)
    expect(h.server.transport.pushAudio).toHaveBeenCalledWith(1, Uint8Array.of(1, 2))
    expect(h.server.transport.endTurn).toHaveBeenCalledWith(1)
    expect(h.server.transport.cancelTurn).toHaveBeenCalledWith(1)
    expect(h.server.transport.interrupt).toHaveBeenCalledWith(1)
    expect(h.server.transport.speechDrained).toHaveBeenCalledWith(1)
    h.server.emit({ kind: 'disconnected' })
    await flush()
    expect(h.events.some((event) => event.kind === 'disconnected')).toBe(true)
    expect(h.createLegacy).not.toHaveBeenCalled()
    await h.transport.close()
    expect(h.server.transport.close).toHaveBeenCalledOnce()
    expect(h.legacy.transport.close).not.toHaveBeenCalled()
  })

  it('uses the legacy transport when no server call API exists', async () => {
    const h = setup({ hasServer: false })
    expect(await h.transport.open()).toEqual({ ok: true, value: undefined })
    expect(h.createLegacy).toHaveBeenCalledOnce()
    expect(h.legacy.transport.open).toHaveBeenCalledOnce()
    h.legacy.emit({ kind: 'phase', turn: 1, phase: 'thinking' })
    await flush()
    expect(h.events).toEqual([{ kind: 'phase', turn: 1, phase: 'thinking' }])
    h.transport.startTurn(1)
    expect(h.legacy.transport.startTurn).toHaveBeenCalledWith(1)
  })

  it('falls back silently for an old server, a failed open, a socket failure, or a conflict', async () => {
    const failures: CallTransportError[] = [
      { kind: 'outdated' },
      { kind: 'unavailable', error: 'refused' },
      { kind: 'conflict', error: 'busy' },
      { kind: 'no-stt', notice: { kind: 'no-engine' } },
      { kind: 'failed', error: 'boom' },
    ]
    for (const error of failures) {
      const h = setup({ serverOpen: { ok: false, error } })
      expect(await h.transport.open()).toEqual({ ok: true, value: undefined })
      expect(h.server.transport.close).toHaveBeenCalledOnce()
      expect(h.legacy.transport.open).toHaveBeenCalledOnce()
      h.transport.startTurn(1)
      expect(h.legacy.transport.startTurn).toHaveBeenCalledWith(1)
      expect(h.server.transport.startTurn).not.toHaveBeenCalled()
      await h.transport.close()
    }
  })

  it('shows the missing speech-to-text engine when legacy fallback also lacks it', async () => {
    const h = setup({
      serverOpen: {
        ok: false,
        error: { kind: 'no-stt', notice: { kind: 'no-engine' } },
      },
      legacyOpen: {
        ok: false,
        error: { kind: 'no-stt', notice: { kind: 'not-installed', engine: 'cohere-nano' } },
      },
    })
    expect(await h.transport.open()).toEqual({
      ok: false,
      error: { kind: 'no-stt', notice: { kind: 'not-installed', engine: 'cohere-nano' } },
    })
    expect(h.statusFn).not.toHaveBeenCalled()
    await h.transport.close()
  })

  it('shows the missing text-to-speech engine without falling back', async () => {
    const h = setup({
      serverOpen: {
        ok: false,
        error: { kind: 'no-tts', notice: { kind: 'no-engine' } },
      },
      statusResult: status([{ ...ENGINE, ready: false, reason: 'no_model' }]),
    })
    expect(await h.transport.open()).toEqual({
      ok: false,
      error: { kind: 'no-tts', notice: { kind: 'no-model', engine: 'canora-korean' } },
    })
    expect(h.createLegacy).not.toHaveBeenCalled()
    await h.transport.close()

    const silent = setup({
      serverOpen: {
        ok: false,
        error: { kind: 'no-tts', notice: { kind: 'no-engine' } },
      },
      statusResult: { ok: false, code: 'offline', error: 'offline' },
    })
    expect(await silent.transport.open()).toEqual({
      ok: false,
      error: { kind: 'no-tts', notice: { kind: 'no-engine' } },
    })
    expect(silent.createLegacy).not.toHaveBeenCalled()
  })

  it('opens the default mode without a fallback notice when the server call fails', async () => {
    const h = setup({ serverOpen: { ok: false, error: { kind: 'unavailable', error: 'no' } } })
    expect(await h.transport.open()).toEqual({ ok: true, value: undefined })
    h.legacy.emit({ kind: 'phase', turn: 1, phase: 'thinking' })
    await flush()
    expect(h.events).toEqual([{ kind: 'phase', turn: 1, phase: 'thinking' }])
    await h.transport.close()
  })

  it('says the default mode is used when a duplex call falls back to the legacy transport', async () => {
    const h = setup({
      serverOpen: { ok: false, error: { kind: 'unavailable', error: 'no server call' } },
    })
    expect(await h.transport.open('duplex')).toEqual({ ok: true, value: undefined })
    expect(h.legacy.transport.open).toHaveBeenCalledOnce()
    h.legacy.emit({ kind: 'phase', turn: 1, phase: 'listening' })
    await flush()
    expect(h.events[0]).toMatchObject({ kind: 'fallback' })
    const fallback = h.events[0]
    if (fallback?.kind !== 'fallback') throw new Error('missing fallback')
    expect(fallback.message).toMatch(/default/i)
    expect(h.events[1]).toEqual({ kind: 'phase', turn: 1, phase: 'listening' })
    await h.transport.close()
  })

  it('keeps the existing conflict fallback handling for a duplex open', async () => {
    const h = setup({ serverOpen: { ok: false, error: { kind: 'conflict', error: 'busy' } } })
    expect(await h.transport.open('duplex')).toEqual({ ok: true, value: undefined })
    expect(h.legacy.transport.open).toHaveBeenCalledOnce()
    await flush()
    expect(h.events[0]).toMatchObject({ kind: 'fallback', reason: 'conflict' })
    await h.transport.close()
  })

  it('keeps the microphone and missing text-to-speech rules for a duplex open failure', async () => {
    const mic = setup({ serverOpen: { ok: false, error: { kind: 'microphone' } } })
    expect(await mic.transport.open('duplex')).toEqual({
      ok: false,
      error: { kind: 'microphone' },
    })
    expect(mic.createLegacy).not.toHaveBeenCalled()
    await mic.transport.close()

    const tts = setup({
      serverOpen: {
        ok: false,
        error: { kind: 'no-tts', notice: { kind: 'no-engine' } },
      },
      statusResult: status([{ ...ENGINE, ready: false, reason: 'no_model' }]),
    })
    expect((await tts.transport.open('duplex')).ok).toBe(false)
    expect(tts.createLegacy).not.toHaveBeenCalled()
    await tts.transport.close()
  })

  it('closes the server transport when the call ends while it is still opening', async () => {
    let resolveOpen: (result: CallTransportResult<void>) => void = () => undefined
    const gate = new Promise<CallTransportResult<void>>((resolve) => {
      resolveOpen = resolve
    })
    const server = stubTransport('server', { openGate: gate })
    const legacy = stubTransport('legacy')
    const transport = createSwitchingCallTransport({
      createLegacy: () => legacy.transport,
      createServer: async () => server.transport,
      status: async () => status(),
    })
    const events: CallTransportEvent[] = []
    void (async () => {
      for await (const event of transport.events()) events.push(event)
    })()
    const pending = transport.open()
    await flush()
    await transport.close()
    resolveOpen({ ok: true, value: undefined })
    expect(await pending).toEqual({
      ok: false,
      error: { kind: 'failed', error: 'The call is closed.' },
    })
    await flush()
    expect(server.transport.close).toHaveBeenCalled()
    expect(legacy.transport.open).not.toHaveBeenCalled()
  })

  it('closes a server transport that finishes creating after the call ended', async () => {
    let resolveCreate: (transport: CallTransport) => void = () => undefined
    const server = stubTransport('server')
    const legacy = stubTransport('legacy')
    const createGate = new Promise<CallTransport>((resolve) => {
      resolveCreate = resolve
    })
    const transport = createSwitchingCallTransport({
      createLegacy: () => legacy.transport,
      createServer: () => createGate,
      status: async () => status(),
    })
    const events: CallTransportEvent[] = []
    void (async () => {
      for await (const event of transport.events()) events.push(event)
    })()
    const pending = transport.open()
    await transport.close()
    resolveCreate(server.transport)
    expect(await pending).toEqual({
      ok: false,
      error: { kind: 'failed', error: 'The call is closed.' },
    })
    await flush()
    expect(server.transport.open).not.toHaveBeenCalled()
    expect(server.transport.close).toHaveBeenCalledOnce()
  })

  it('ends the event stream when the call cannot open', async () => {
    const h = setup({
      serverOpen: {
        ok: false,
        error: { kind: 'no-tts', notice: { kind: 'no-engine' } },
      },
      statusResult: status([{ ...ENGINE, ready: false, reason: 'no_model' }]),
    })
    const result = await h.transport.open()
    expect(result.ok).toBe(false)
    await flush()
    expect(h.events).toEqual([])
  })
})
