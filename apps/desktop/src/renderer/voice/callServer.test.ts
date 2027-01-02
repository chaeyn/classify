import { describe, expect, it, vi } from 'vitest'
import type {
  VoiceCallApi,
  VoiceCallEvent,
  VoiceCallEventBody,
  VoiceCallOpenResult,
} from '../../shared/voice'
import { createServerCallTransport } from './callServer'
import type { CallTransportEvent } from './callTransport'

const SESSION = 'session-test-1'
const SESSION_KEY = 'agent:bot:main'

function setup(openResult: VoiceCallOpenResult = { ok: true, value: { session: SESSION } }) {
  const listeners = new Set<(event: VoiceCallEvent) => void>()
  const api = {
    open: vi.fn<VoiceCallApi['open']>(async () => openResult),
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
  const transport = createServerCallTransport({
    call: api,
    sessionKey: SESSION_KEY,
    newSession: () => SESSION,
  })
  const events: CallTransportEvent[] = []
  let ended = false
  void (async () => {
    for await (const event of transport.events()) events.push(event)
    ended = true
  })()
  const emit = (body: VoiceCallEventBody) => {
    for (const listener of listeners) listener({ ...body, session: SESSION })
  }
  return { api, transport, events, emit, listeners, ended: () => ended }
}

const flush = async () => {
  for (let index = 0; index < 10; index += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('server call transport', () => {
  it('maps open failures and subscribes before opening', async () => {
    const cases: {
      result: VoiceCallOpenResult
      kind: string
    }[] = [
      { result: { ok: false, code: 'outdated', error: 'old' }, kind: 'outdated' },
      { result: { ok: false, code: 'offline', error: 'offline' }, kind: 'unavailable' },
      { result: { ok: false, code: 'conflict', error: 'conflict' }, kind: 'conflict' },
      { result: { ok: false, code: 'failed', error: 'failed' }, kind: 'unavailable' },
      { result: { ok: false, code: 'no-stt', error: 'no stt' }, kind: 'no-stt' },
      { result: { ok: false, code: 'no-tts', error: 'no tts' }, kind: 'no-tts' },
    ]
    for (const entry of cases) {
      const h = setup(entry.result)
      const opened = await h.transport.open()
      expect(opened.ok).toBe(false)
      if (!opened.ok) expect(opened.error.kind).toBe(entry.kind)
      expect(h.api.open).toHaveBeenCalledWith({ session: SESSION, sessionKey: SESSION_KEY })
      expect(h.api.onEvent).toHaveBeenCalledOnce()
      expect(h.listeners.size).toBe(0)
    }
  })

  it('asks for the microphone first and opens no call when it is refused', async () => {
    const h = setup()
    const transport = createServerCallTransport({
      call: h.api,
      sessionKey: SESSION_KEY,
      microphone: async () => false,
    })
    expect(await transport.open()).toEqual({ ok: false, error: { kind: 'microphone' } })
    expect(h.api.open).not.toHaveBeenCalled()
  })

  it('forwards events in order and closes the session', async () => {
    const h = setup()
    expect(await h.transport.open()).toEqual({ ok: true, value: undefined })
    expect(h.listeners.size).toBe(1)
    h.emit({ kind: 'state', turn: 1, phase: 'working' })
    h.emit({ kind: 'transcript', turn: 1, text: 'Plan', final: false })
    h.emit({ kind: 'transcript', turn: 1, text: 'Plan my day', final: true })
    h.emit({ kind: 'reply', turn: 1, text: 'Sure.' })
    h.emit({ kind: 'reply-reset', turn: 1 })
    h.emit({ kind: 'speech-start', turn: 1, rate: 24_000 })
    h.emit({ kind: 'speech-audio', turn: 1, audio: Uint8Array.of(0, 0x40) })
    h.emit({ kind: 'speech-end', turn: 1 })
    h.emit({ kind: 'turn-done', turn: 1, waitingFor: 'approval' })
    h.emit({ kind: 'error', turn: 1, code: 'stt_failed', message: 'stalled', fatal: false })
    h.emit({ kind: 'disconnected' })
    await flush()
    expect(h.events).toEqual([
      { kind: 'phase', turn: 1, phase: 'working' },
      { kind: 'transcript', turn: 1, text: 'Plan', final: false },
      { kind: 'transcript', turn: 1, text: 'Plan my day', final: true },
      { kind: 'reply', turn: 1, text: 'Sure.' },
      { kind: 'reply-reset', turn: 1 },
      { kind: 'speech-start', turn: 1, rate: 24_000 },
      { kind: 'speech-audio', turn: 1, audio: Uint8Array.of(0, 0x40) },
      { kind: 'speech-end', turn: 1 },
      { kind: 'turn-done', turn: 1, waitingFor: 'approval' },
      { kind: 'error', turn: 1, error: { kind: 'stt-failed', error: 'stalled' }, fatal: false },
      { kind: 'disconnected' },
    ])
    await h.transport.close()
    expect(h.api.close).toHaveBeenCalledWith(SESSION)
    expect(h.listeners.size).toBe(0)
    expect(h.ended()).toBe(true)
  })

  it('drops only audio frames older than the newest started or interrupted turn', async () => {
    const h = setup()
    await h.transport.open()
    h.transport.startTurn(1)
    h.transport.startTurn(1)
    h.transport.startTurn(2)
    h.transport.startTurn(1)
    expect(h.api.startTurn.mock.calls).toEqual([
      [SESSION, 1],
      [SESSION, 2],
    ])
    h.emit({ kind: 'speech-audio', turn: 1, audio: Uint8Array.of(1, 2) })
    h.emit({ kind: 'speech-start', turn: 1, rate: 24_000 })
    h.emit({ kind: 'speech-end', turn: 1 })
    h.emit({ kind: 'transcript', turn: 1, text: 'late words', final: true })
    h.emit({ kind: 'turn-done', turn: 1, waitingFor: null, mergedInto: 2 })
    h.emit({ kind: 'speech-audio', turn: 2, audio: Uint8Array.of(3, 4) })
    await flush()
    expect(h.events).toEqual([
      { kind: 'speech-start', turn: 1, rate: 24_000 },
      { kind: 'speech-end', turn: 1 },
      { kind: 'transcript', turn: 1, text: 'late words', final: true },
      { kind: 'turn-done', turn: 1, waitingFor: null, mergedInto: 2 },
      { kind: 'speech-audio', turn: 2, audio: Uint8Array.of(3, 4) },
    ])

    await h.transport.interrupt(3)
    expect(h.api.interrupt).toHaveBeenCalledWith(SESSION, 3)
    h.emit({ kind: 'speech-audio', turn: 2, audio: Uint8Array.of(5, 6) })
    h.emit({ kind: 'speech-audio', turn: 3, audio: Uint8Array.of(7, 8) })
    await flush()
    expect(h.events.filter((event) => event.kind === 'speech-audio')).toEqual([
      { kind: 'speech-audio', turn: 2, audio: Uint8Array.of(3, 4) },
      { kind: 'speech-audio', turn: 3, audio: Uint8Array.of(7, 8) },
    ])
  })

  it('requests duplex mode only when asked and keeps default open params unchanged', async () => {
    const duplex = setup()
    expect(await duplex.transport.open('duplex')).toEqual({ ok: true, value: undefined })
    expect(duplex.api.open).toHaveBeenCalledWith({
      session: SESSION,
      sessionKey: SESSION_KEY,
      mode: 'duplex',
    })

    const defaultMode = setup()
    expect(await defaultMode.transport.open('default')).toEqual({ ok: true, value: undefined })
    expect(defaultMode.api.open).toHaveBeenCalledWith({ session: SESSION, sessionKey: SESSION_KEY })
  })

  it('delivers duplex preparation, mode, and fallback events in order', async () => {
    const h = setup()
    let resolveOpen: (result: VoiceCallOpenResult) => void = () => undefined
    h.api.open.mockImplementationOnce(
      () =>
        new Promise<VoiceCallOpenResult>((resolve) => {
          resolveOpen = resolve
        }),
    )
    const pending = h.transport.open('duplex')
    await flush()
    h.emit({ kind: 'prepare', phase: 'checking' })
    h.emit({ kind: 'prepare', phase: 'loading', reason: 'model' })
    h.emit({ kind: 'fallback', reason: 'busy', message: 'The GPU is busy.' })
    h.emit({ kind: 'mode', mode: 'default', reason: 'busy' })
    resolveOpen({ ok: true, value: { session: SESSION } })
    expect(await pending).toEqual({ ok: true, value: undefined })
    await flush()
    expect(h.events).toEqual([
      { kind: 'prepare', phase: 'checking' },
      { kind: 'prepare', phase: 'loading', reason: 'model' },
      { kind: 'fallback', reason: 'busy', message: 'The GPU is busy.' },
      { kind: 'mode', mode: 'default', reason: 'busy' },
    ])
  })

  it('carries the turn lookback only when it is set', async () => {
    const h = setup()
    await h.transport.open('duplex')
    h.transport.startTurn(1)
    h.transport.startTurn(2, 540)
    h.transport.startTurn(2, 660)
    expect(h.api.startTurn.mock.calls).toEqual([
      [SESSION, 1],
      [SESSION, 2, 540],
    ])
    await h.transport.open()
  })

  it('keeps audio playing across reply resets and multiple speech segments with different rates', async () => {
    const h = setup()
    await h.transport.open()
    h.transport.startTurn(1)
    h.emit({ kind: 'reply', turn: 1, text: 'Hello' })
    h.emit({ kind: 'reply-reset', turn: 1 })
    h.emit({ kind: 'reply', turn: 1, text: 'World' })
    h.emit({ kind: 'speech-start', turn: 1, rate: 24_000 })
    h.emit({ kind: 'speech-audio', turn: 1, audio: Uint8Array.of(1, 2) })
    h.emit({ kind: 'reply-reset', turn: 1 })
    h.emit({ kind: 'speech-audio', turn: 1, audio: Uint8Array.of(3, 4) })
    h.emit({ kind: 'speech-end', turn: 1 })
    h.emit({ kind: 'speech-start', turn: 1, rate: 44_100 })
    h.emit({ kind: 'speech-audio', turn: 1, audio: Uint8Array.of(5, 6) })
    h.emit({ kind: 'speech-end', turn: 1 })
    h.emit({ kind: 'turn-done', turn: 1, waitingFor: null })
    await flush()
    expect(h.events).toEqual([
      { kind: 'reply', turn: 1, text: 'Hello' },
      { kind: 'reply-reset', turn: 1 },
      { kind: 'reply', turn: 1, text: 'World' },
      { kind: 'speech-start', turn: 1, rate: 24_000 },
      { kind: 'speech-audio', turn: 1, audio: Uint8Array.of(1, 2) },
      { kind: 'reply-reset', turn: 1 },
      { kind: 'speech-audio', turn: 1, audio: Uint8Array.of(3, 4) },
      { kind: 'speech-end', turn: 1 },
      { kind: 'speech-start', turn: 1, rate: 44_100 },
      { kind: 'speech-audio', turn: 1, audio: Uint8Array.of(5, 6) },
      { kind: 'speech-end', turn: 1 },
      { kind: 'turn-done', turn: 1, waitingFor: null },
    ])
  })

  it('sends turn control and microphone audio and ignores stale audio', async () => {
    const h = setup()
    await h.transport.open()
    h.transport.startTurn(1)
    h.transport.pushAudio(1, Uint8Array.of(1, 2))
    h.transport.pushAudio(1, Uint8Array.of())
    h.transport.endTurn(1)
    h.transport.cancelTurn(1)
    expect(h.api.pushAudio.mock.calls).toEqual([[SESSION, 1, Uint8Array.of(1, 2)]])
    expect(h.api.endTurn).toHaveBeenCalledWith(SESSION, 1)
    expect(h.api.cancelTurn).toHaveBeenCalledWith(SESSION, 1)
    h.transport.startTurn(2)
    h.transport.pushAudio(1, Uint8Array.of(3, 4))
    expect(h.api.pushAudio).toHaveBeenCalledTimes(1)
    expect(h.transport.canContinue(1)).toBe(false)
    h.transport.speechDrained(1)
  })

  it('closes whatever opened later when closed while opening', async () => {
    const h = setup()
    let resolveOpen: (result: VoiceCallOpenResult) => void = () => undefined
    h.api.open.mockImplementationOnce(
      () =>
        new Promise<VoiceCallOpenResult>((resolve) => {
          resolveOpen = resolve
        }),
    )
    const pending = h.transport.open()
    await flush()
    expect(h.api.open).toHaveBeenCalledOnce()
    await h.transport.close()
    expect(h.api.close).toHaveBeenCalledWith(SESSION)
    resolveOpen({ ok: true, value: { session: SESSION } })
    expect(await pending).toEqual({
      ok: false,
      error: { kind: 'failed', error: 'The call is closed.' },
    })
    await flush()
    expect(h.api.close).toHaveBeenCalledTimes(2)
    expect(h.ended()).toBe(true)
  })

  it('maps every server error code and keeps the fatal flag', async () => {
    const h = setup()
    await h.transport.open()
    h.emit({ kind: 'error', turn: 1, code: 'no_stt', message: 'no stt', fatal: true })
    h.emit({ kind: 'error', turn: 1, code: 'no_tts', message: 'no tts', fatal: true })
    h.emit({ kind: 'error', turn: 1, code: 'stt_failed', message: 'stt failed', fatal: false })
    h.emit({ kind: 'error', turn: 1, code: 'tts_failed', message: 'tts failed', fatal: false })
    h.emit({ kind: 'error', turn: 1, code: 'model_failed', message: 'model failed', fatal: false })
    h.emit({ kind: 'error', turn: null, code: 'failed', message: 'failed', fatal: true })
    await flush()
    expect(h.events).toEqual([
      {
        kind: 'error',
        turn: 1,
        error: { kind: 'no-stt', notice: { kind: 'no-engine' } },
        fatal: true,
      },
      {
        kind: 'error',
        turn: 1,
        error: { kind: 'no-tts', notice: { kind: 'no-engine' } },
        fatal: true,
      },
      { kind: 'error', turn: 1, error: { kind: 'stt-failed', error: 'stt failed' }, fatal: false },
      { kind: 'error', turn: 1, error: { kind: 'tts-failed', error: 'tts failed' }, fatal: false },
      { kind: 'error', turn: 1, error: { kind: 'failed', error: 'model failed' }, fatal: false },
      { kind: 'error', turn: null, error: { kind: 'failed', error: 'failed' }, fatal: true },
    ])
  })

  it('never maps a lost socket or close to a reply interrupt', async () => {
    const h = setup()
    await h.transport.open()
    h.emit({ kind: 'disconnected' })
    await flush()
    expect(h.events).toContainEqual({ kind: 'disconnected' })
    await h.transport.close()
    expect(h.api.interrupt).not.toHaveBeenCalled()
  })
})
