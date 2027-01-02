import {
  VOICE_PUSH_MAX_BYTES,
  VOICE_SESSION_MAX_BYTES,
  type VoiceEngineState,
} from '@chaeyn/classify-protocol'
import type { VoiceApi, VoiceDeviceApi, VoiceDeviceResult, VoiceResult } from '../../shared/voice'
import { unreadyNotice } from './notices'
import type { UnreadyNotice } from './voiceMachine'

export type SttSessionApi = Pick<
  VoiceApi,
  'status' | 'open' | 'push' | 'close' | 'cancel' | 'onPartial'
>

export type SttSessionFailure =
  | { readonly kind: 'microphone' }
  | { readonly kind: 'outdated' }
  | { readonly kind: 'unready'; readonly notice: UnreadyNotice }
  | { readonly kind: 'failed'; readonly error: string }
  | { readonly kind: 'cancelled' }

export type SttSessionResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly failure: SttSessionFailure }

export type SttSession = {
  push(audio: Uint8Array): void
  finish(): Promise<SttSessionResult>
  cancel(): void
}

export type SttSessionHooks = {
  readonly onPartial?: (text: string) => void
  readonly onDeviceFallback?: (reason: 'locale' | 'assets') => void
  readonly onLimit?: () => void
  readonly onFailure?: (failure: SttSessionFailure) => void
  readonly isActive?: () => boolean
  readonly checkMicrophone?: () => Promise<boolean>
}

export type SttSessionDeps = {
  readonly api: SttSessionApi
  readonly device?: VoiceDeviceApi
}

export type SttOpenResult =
  | { readonly ok: true; readonly session: SttSession }
  | { readonly ok: false; readonly failure: SttSessionFailure }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function failureOf(result: Extract<VoiceResult<unknown>, { ok: false }>): SttSessionFailure {
  return result.code === 'outdated' ? { kind: 'outdated' } : { kind: 'failed', error: result.error }
}

function take(queue: Uint8Array[], max: number): Uint8Array {
  const size = Math.min(
    max,
    queue.reduce((sum, chunk) => sum + chunk.byteLength, 0),
  )
  const batch = new Uint8Array(size)
  let at = 0
  while (at < size) {
    const head = queue[0]
    if (!head) break
    const count = Math.min(head.byteLength, size - at)
    batch.set(head.subarray(0, count), at)
    at += count
    if (count === head.byteLength) queue.shift()
    else queue[0] = head.subarray(count)
  }
  return batch
}

type Mode = 'device' | 'server'

export async function openSttSession(
  deps: SttSessionDeps,
  hooks: SttSessionHooks = {},
): Promise<SttOpenResult> {
  const { api, device } = deps
  const active = () => hooks.isActive?.() ?? true
  let mode: Mode = 'server'
  let sessionId: string | null = null
  let queued: Uint8Array[] = []
  let retained: Uint8Array[] = []
  let bytes = 0
  let sending: Promise<void> | null = null
  let stopPartial: (() => void) | null = null
  let cancelled = false
  let finished = false
  let failure: SttSessionFailure | null = null

  const live = () => !cancelled && !finished && failure === null && active()

  const clearPartial = () => {
    stopPartial?.()
    stopPartial = null
  }

  const discard = () => {
    queued = []
    retained = []
    clearPartial()
    const id = sessionId
    sessionId = null
    if (!id) return
    if (mode === 'device') void device?.cancel(id)
    else void api.cancel(id)
  }

  const setFailure = (next: SttSessionFailure) => {
    if (failure !== null || cancelled || finished) return
    failure = next
    discard()
    hooks.onFailure?.(next)
  }

  const listenDevice = (id: string) => {
    const off = device?.onPartial?.((partial) => {
      if (partial.session === id && live()) hooks.onPartial?.(partial.text)
    })
    stopPartial = off ?? null
  }

  const listenServer = (id: string) => {
    const off = api.onPartial?.((partial) => {
      if (partial.session === id && live()) hooks.onPartial?.(partial.text)
    })
    stopPartial = off ?? null
  }

  const fallbackToServer = async (abandoned: string | null): Promise<boolean> => {
    if (mode !== 'device') return false
    mode = 'server'
    sessionId = null
    clearPartial()
    if (abandoned) void device?.cancel(abandoned)
    queued = retained
    retained = []
    const opened = await api.open()
    if (!live()) {
      if (opened.ok) void api.cancel(opened.value.session)
      return false
    }
    if (!opened.ok) {
      setFailure(failureOf(opened))
      return false
    }
    sessionId = opened.value.session
    listenServer(opened.value.session)
    return true
  }

  const transmit = async () => {
    for (;;) {
      const id = sessionId
      if (!live() || !id || queued.length === 0) return
      if (mode === 'device') {
        const chunk = queued[0]
        if (!chunk || !device) return
        let pushed: VoiceDeviceResult<null>
        try {
          pushed = await device.push(id, chunk)
        } catch (error) {
          pushed = { ok: false, code: 'failed', error: errorMessage(error) }
        }
        if (!pushed.ok) {
          if (!live()) return
          const ready = await fallbackToServer(id)
          if (!ready) return
          continue
        }
        queued.shift()
        continue
      }
      if (mode === 'server') {
        const pushed = await api.push(id, take(queued, VOICE_PUSH_MAX_BYTES))
        if (!live()) return
        if (!pushed.ok) {
          setFailure(failureOf(pushed))
          return
        }
        continue
      }
      return
    }
  }

  const pump = () => {
    if (sending) return
    sending = transmit().finally(() => {
      sending = null
      if (live() && sessionId && queued.length > 0) pump()
    })
  }

  const settle = async () => {
    for (;;) {
      const pending = sending
      if (!pending) return
      await pending
    }
  }

  const session: SttSession = {
    push(audio) {
      if (cancelled || finished || failure !== null) return
      if (!sessionId && mode !== 'server') return
      const room = VOICE_SESSION_MAX_BYTES - bytes
      if (room <= 0) return
      const kept = audio.byteLength > room ? audio.subarray(0, room) : audio
      bytes += kept.byteLength
      if (mode === 'device') retained.push(kept)
      queued.push(kept)
      pump()
      if (bytes >= VOICE_SESSION_MAX_BYTES) hooks.onLimit?.()
    },
    async finish() {
      if (cancelled || finished) return { ok: false, failure: { kind: 'cancelled' } }
      await settle()
      if (cancelled) return { ok: false, failure: { kind: 'cancelled' } }
      if (failure) {
        finished = true
        return { ok: false, failure }
      }
      if (mode === 'device' && sessionId) {
        const id = sessionId
        let closed: VoiceDeviceResult<{ text: string }>
        try {
          closed = device
            ? await device.close(id)
            : { ok: false, code: 'failed', error: 'On-device speech recognition is not available.' }
        } catch (error) {
          closed = { ok: false, code: 'failed', error: errorMessage(error) }
        }
        if (cancelled) return { ok: false, failure: { kind: 'cancelled' } }
        clearPartial()
        sessionId = null
        if (closed.ok) {
          finished = true
          return { ok: true, text: closed.value.text.trim() }
        }
        const ready = await fallbackToServer(id)
        if (!ready) {
          finished = true
          return { ok: false, failure: failure ?? { kind: 'cancelled' } }
        }
        pump()
        await settle()
        if (cancelled) return { ok: false, failure: { kind: 'cancelled' } }
        if (failure) {
          finished = true
          return { ok: false, failure }
        }
      }
      const id = sessionId
      if (!id) {
        finished = true
        return { ok: false, failure: failure ?? { kind: 'cancelled' } }
      }
      const closed = await api.close(id)
      clearPartial()
      sessionId = null
      finished = true
      if (!closed.ok) return { ok: false, failure: failureOf(closed) }
      return { ok: true, text: closed.value.text.trim() }
    },
    cancel() {
      if (cancelled) return
      cancelled = true
      discard()
    },
  }

  const checkMicrophone = async (): Promise<SttSessionFailure | null> => {
    if (!hooks.checkMicrophone) return null
    let allowed = false
    try {
      allowed = await hooks.checkMicrophone()
    } catch {
      allowed = false
    }
    if (!active()) return { kind: 'cancelled' }
    return allowed ? null : { kind: 'microphone' }
  }

  if (device) {
    let available = false
    try {
      available = await device.available()
    } catch {
      available = false
    }
    if (!active()) return { ok: false, failure: { kind: 'cancelled' } }
    if (available) {
      let opened: VoiceDeviceResult<{ session: string }>
      try {
        opened = await device.open()
      } catch (error) {
        opened = { ok: false, code: 'failed', error: errorMessage(error) }
      }
      if (!active()) {
        if (opened.ok) void device.cancel(opened.value.session)
        return { ok: false, failure: { kind: 'cancelled' } }
      }
      if (opened.ok) {
        const denied = await checkMicrophone()
        if (denied) {
          void device.cancel(opened.value.session)
          return { ok: false, failure: denied }
        }
        mode = 'device'
        sessionId = opened.value.session
        listenDevice(opened.value.session)
        return { ok: true, session }
      }
      if (opened.reason === 'locale' || opened.reason === 'assets') {
        hooks.onDeviceFallback?.(opened.reason)
      }
    }
  }

  const status = await api.status()
  if (!active()) return { ok: false, failure: { kind: 'cancelled' } }
  if (!status.ok) return { ok: false, failure: failureOf(status) }
  const unready = unreadyNotice(status.value.stt as readonly VoiceEngineState[])
  if (unready) return { ok: false, failure: { kind: 'unready', notice: unready } }
  const denied = await checkMicrophone()
  if (denied) return { ok: false, failure: denied }
  const opened = await api.open()
  if (!active()) {
    if (opened.ok) void api.cancel(opened.value.session)
    return { ok: false, failure: { kind: 'cancelled' } }
  }
  if (!opened.ok) return { ok: false, failure: failureOf(opened) }
  mode = 'server'
  sessionId = opened.value.session
  listenServer(opened.value.session)
  return { ok: true, session }
}
