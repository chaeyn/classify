import type { VoiceCallMode } from '../../shared/voice'
import type { VoiceResult, VoiceStatus } from '../../shared/voice'
import type { CallTransport, CallTransportEvent, CallTransportResult } from './callTransport'

const DEFAULT_MODE_FALLBACK = 'Using the default call mode.'
import { unreadyNotice } from './notices'
import type { UnreadyNotice } from './voiceMachine'

export type SwitchingCallDeps = {
  readonly createLegacy: () => CallTransport
  readonly createServer: () => Promise<CallTransport | null>
  readonly status: () => Promise<VoiceResult<VoiceStatus>>
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function missingTts(status: SwitchingCallDeps['status']): Promise<UnreadyNotice | null> {
  try {
    const result = await status()
    return result.ok ? unreadyNotice(result.value.tts ?? []) : null
  } catch {
    return null
  }
}

export function createSwitchingCallTransport(deps: SwitchingCallDeps): CallTransport {
  let closed = false
  let active: CallTransport | null = null
  let serverCandidate: CallTransport | null = null
  let pendingFallback: CallTransportEvent | null = null
  let settled = false
  let resolveActive: ((transport: CallTransport | null) => void) | null = null
  const activePromise = new Promise<CallTransport | null>((resolve) => {
    resolveActive = resolve
  })

  const setActive = (transport: CallTransport | null) => {
    if (settled) return
    settled = true
    resolveActive?.(transport)
  }

  async function* eventStream(): AsyncGenerator<CallTransportEvent> {
    const transport = await activePromise
    if (!transport || closed) return
    if (pendingFallback) {
      const fallback = pendingFallback
      pendingFallback = null
      yield fallback
    }
    yield* transport.events()
  }

  const openLegacy = async (
    fallbackReason?: string,
  ): Promise<CallTransportResult<void>> => {
    let legacy: CallTransport
    try {
      legacy = deps.createLegacy()
    } catch (error) {
      setActive(null)
      return { ok: false, error: { kind: 'failed', error: errorMessage(error) } }
    }
    let opened: CallTransportResult<void>
    try {
      opened = await legacy.open()
    } catch (error) {
      opened = { ok: false, error: { kind: 'failed', error: errorMessage(error) } }
    }
    if (closed) {
      if (opened.ok) void legacy.close().catch(() => undefined)
      setActive(null)
      return { ok: false, error: { kind: 'failed', error: 'The call is closed.' } }
    }
    if (!opened.ok) {
      void legacy.close().catch(() => undefined)
      setActive(null)
      return opened
    }
    active = legacy
    if (fallbackReason !== undefined) {
      pendingFallback = {
        kind: 'fallback',
        reason: fallbackReason,
        message: DEFAULT_MODE_FALLBACK,
      }
    }
    setActive(legacy)
    return { ok: true, value: undefined }
  }

  const open = async (mode?: VoiceCallMode): Promise<CallTransportResult<void>> => {
    if (closed) {
      setActive(null)
      return { ok: false, error: { kind: 'failed', error: 'The call is closed.' } }
    }
    let server: CallTransport | null
    try {
      server = await deps.createServer()
    } catch {
      server = null
    }
    if (closed) {
      if (server) void server.close().catch(() => undefined)
      setActive(null)
      return { ok: false, error: { kind: 'failed', error: 'The call is closed.' } }
    }
    const fallbackReason = mode === 'duplex' ? 'unavailable' : undefined
    if (!server) {
      return fallbackReason === undefined ? openLegacy() : openLegacy(fallbackReason)
    }
    serverCandidate = server
    let opened: CallTransportResult<void>
    try {
      opened = await server.open(mode)
    } catch (error) {
      opened = { ok: false, error: { kind: 'unavailable', error: errorMessage(error) } }
    }
    if (closed) {
      void server.close().catch(() => undefined)
      serverCandidate = null
      setActive(null)
      return { ok: false, error: { kind: 'failed', error: 'The call is closed.' } }
    }
    if (opened.ok) {
      active = server
      serverCandidate = null
      setActive(server)
      return { ok: true, value: undefined }
    }
    serverCandidate = null
    void server.close().catch(() => undefined)
    const error = opened.error
    if (error.kind === 'microphone') {
      setActive(null)
      return opened
    }
    if (error.kind === 'no-tts') {
      const notice = await missingTts(deps.status)
      setActive(null)
      return { ok: false, error: { kind: 'no-tts', notice: notice ?? error.notice } }
    }
    return mode === 'duplex' ? openLegacy(error.kind) : openLegacy()
  }

  return {
    open,
    events: () => eventStream(),
    canContinue: (turn) => active?.canContinue(turn) ?? false,
    startTurn: (turn) => {
      active?.startTurn(turn)
    },
    pushAudio: (turn, audio) => {
      active?.pushAudio(turn, audio)
    },
    endTurn: (turn) => {
      active?.endTurn(turn)
    },
    cancelTurn: (turn) => {
      active?.cancelTurn(turn)
    },
    interrupt: (turn) => active?.interrupt(turn) ?? Promise.resolve(),
    speechDrained: (turn) => {
      active?.speechDrained(turn)
    },
    close: async () => {
      if (closed) return
      closed = true
      const current = active
      active = null
      const candidate = serverCandidate
      serverCandidate = null
      if (current) await current.close().catch(() => undefined)
      if (candidate && candidate !== current) await candidate.close().catch(() => undefined)
      setActive(null)
    },
  }
}
