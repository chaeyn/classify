import {
  VOICE_PUSH_MAX_BYTES,
  VOICE_SESSION_MAX_BYTES,
  type VoiceEngineState,
} from '@chaeyn/classify-protocol'
import type { VoiceApi, VoiceDeviceApi, VoiceDeviceResult, VoiceResult } from '../../shared/voice'
import { MicrophoneUnavailableError, type VoiceCapture, type VoiceRecording } from './capture'
import {
  VOICE_IDLE,
  voiceInputReducer,
  type VoiceInputEvent,
  type VoiceInputState,
  type UnreadyNotice,
  type VoiceNotice,
} from './voiceMachine'

export type VoiceInputApi = Pick<
  VoiceApi,
  'status' | 'microphone' | 'open' | 'push' | 'close' | 'cancel' | 'onPartial'
>

export type VoiceInputDeps = {
  readonly api: VoiceInputApi
  readonly capture: VoiceCapture
  readonly device?: VoiceDeviceApi
  readonly locale?: () => string
}

type VoiceInput = {
  getState(): VoiceInputState
  subscribe(listener: () => void): () => void
  onTranscript(listener: (text: string) => void): () => void
  press(): void
  release(): void
  toggle(): void
  cancel(): void
}

type RunMode = 'starting' | 'device' | 'server'

type Run = {
  readonly id: number
  mode: RunMode
  session: string | null
  recording: VoiceRecording | null
  bytes: number
  queued: Uint8Array[]
  retained: Uint8Array[]
  sending: Promise<void> | null
  stopPartial: (() => void) | null
}

export function unreadyNotice(engines: readonly VoiceEngineState[]): UnreadyNotice | null {
  if (engines.some((engine) => engine.ready)) return null
  for (const { engine, reason } of engines) {
    if (reason === 'not_installed') return { kind: 'not-installed', engine }
    if (reason === 'no_model') return { kind: 'no-model', engine }
  }
  return { kind: 'no-engine' }
}

function noticeOf(result: Extract<VoiceResult<unknown>, { ok: false }>): VoiceNotice {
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createVoiceInput(
  { api, capture, device, locale }: VoiceInputDeps,
  onNotice: (notice: VoiceNotice) => void,
): VoiceInput {
  let state: VoiceInputState = VOICE_IDLE
  let run: Run | null = null
  const listeners = new Set<() => void>()
  const transcripts = new Set<(text: string) => void>()

  const current = (id: number) => state.phase !== 'idle' && state.run === id

  const discard = (target: Run) => {
    target.queued = []
    target.retained = []
    target.stopPartial?.()
    target.stopPartial = null
    void target.recording?.stop()
    target.recording = null
    const session = target.session
    target.session = null
    if (!session) return
    if (target.mode === 'device') void device?.cancel(session)
    else if (target.mode === 'server') void api.cancel(session)
  }

  const dispatch = (event: VoiceInputEvent): boolean => {
    const before = state
    state = voiceInputReducer(state, event)
    if (state === before) return false
    if (before.phase === 'idle') {
      run = {
        id: state.run,
        mode: 'starting',
        session: null,
        recording: null,
        bytes: 0,
        queued: [],
        retained: [],
        sending: null,
        stopPartial: null,
      }
      void begin(run)
    } else if (state.phase === 'transcribing' && run) {
      void finish(run)
    } else if (state.phase === 'idle' && run) {
      discard(run)
      run = null
    }
    for (const listener of listeners) listener()
    return true
  }

  const fail = (id: number, notice: VoiceNotice) => {
    if (dispatch({ type: 'failure', run: id })) onNotice(notice)
  }

  const listenServer = (target: Run, session: string) => {
    target.stopPartial =
      api.onPartial?.((partial) => {
        if (partial.session === session && current(target.id)) {
          dispatch({ type: 'partial', run: target.id, text: partial.text })
        }
      }) ?? null
  }

  const listenDevice = (target: Run, session: string) => {
    target.stopPartial =
      device?.onPartial?.((partial) => {
        if (partial.session === session && current(target.id)) {
          dispatch({ type: 'partial', run: target.id, text: partial.text })
        }
      }) ?? null
  }

  const fallbackToServer = async (target: Run, abandoned: string | null): Promise<boolean> => {
    if (target.mode !== 'device') return false
    target.mode = 'server'
    target.session = null
    target.stopPartial?.()
    target.stopPartial = null
    if (abandoned) void device?.cancel(abandoned)
    target.queued = target.retained
    target.retained = []
    const opened = await api.open()
    if (!current(target.id)) {
      if (opened.ok) void api.cancel(opened.value.session)
      return false
    }
    if (!opened.ok) {
      fail(target.id, noticeOf(opened))
      return false
    }
    target.session = opened.value.session
    listenServer(target, opened.value.session)
    return true
  }

  const transmit = async (target: Run) => {
    while (current(target.id) && target.session && target.queued.length > 0) {
      if (target.mode === 'device') {
        const chunk = target.queued[0]
        if (!chunk || !device) return
        let pushed: VoiceDeviceResult<null>
        try {
          pushed = await device.push(target.session, chunk)
        } catch (error) {
          pushed = { ok: false, code: 'failed', error: errorMessage(error) }
        }
        if (!pushed.ok) {
          if (!current(target.id)) return
          const ready = await fallbackToServer(target, target.session)
          if (!ready) return
          continue
        }
        target.queued.shift()
        continue
      }
      if (target.mode === 'server') {
        const pushed = await api.push(target.session, take(target.queued, VOICE_PUSH_MAX_BYTES))
        if (!pushed.ok) {
          fail(target.id, noticeOf(pushed))
          return
        }
        continue
      }
      return
    }
  }

  const pump = (target: Run) => {
    if (target.sending) return
    target.sending = transmit(target).finally(() => {
      target.sending = null
      if (current(target.id) && target.session && target.queued.length > 0) pump(target)
    })
  }

  const onAudio = (target: Run, chunk: Uint8Array) => {
    if (!current(target.id)) return
    if (!target.session && target.mode !== 'server') return
    const room = VOICE_SESSION_MAX_BYTES - target.bytes
    if (room <= 0) return
    const kept = chunk.byteLength > room ? chunk.subarray(0, room) : chunk
    target.bytes += kept.byteLength
    if (target.mode === 'device') target.retained.push(kept)
    target.queued.push(kept)
    pump(target)
    if (target.bytes >= VOICE_SESSION_MAX_BYTES) dispatch({ type: 'limit', run: target.id })
  }

  const deliver = (target: Run, raw: string) => {
    const text = raw.trim()
    if (!text) return fail(target.id, { kind: 'silence' })
    if (!dispatch({ type: 'transcript', run: target.id })) return
    for (const listener of transcripts) listener(text)
  }

  const startCapture = async (target: Run) => {
    let recording: VoiceRecording
    try {
      recording = await capture.start((chunk) => onAudio(target, chunk))
    } catch (error) {
      return fail(
        target.id,
        error instanceof MicrophoneUnavailableError
          ? { kind: 'microphone' }
          : { kind: 'failed', error: errorMessage(error) },
      )
    }
    if (!current(target.id)) {
      void recording.stop()
      return
    }
    target.recording = recording
    dispatch({ type: 'started', run: target.id, at: Date.now() })
  }

  const begin = async (target: Run) => {
    if (device) {
      let available = false
      try {
        available = await device.available()
      } catch {
        available = false
      }
      if (!current(target.id)) return
      if (available) {
        let opened: VoiceDeviceResult<{ session: string }>
        try {
          opened = await device.open()
        } catch (error) {
          opened = { ok: false, code: 'failed', error: errorMessage(error) }
        }
        if (!current(target.id)) {
          if (opened.ok) void device.cancel(opened.value.session)
          return
        }
        if (opened.ok) {
          target.mode = 'device'
          target.session = opened.value.session
          listenDevice(target, opened.value.session)
          const allowed = await api.microphone()
          if (!current(target.id)) return
          if (!allowed) return fail(target.id, { kind: 'microphone' })
          await startCapture(target)
          return
        }
        if (opened.reason === 'locale' || opened.reason === 'assets') {
          onNotice({
            kind: opened.reason === 'locale' ? 'device-locale' : 'device-assets',
            locale: locale?.() ?? '',
          })
        }
      }
    }
    const status = await api.status()
    if (!current(target.id)) return
    if (!status.ok) return fail(target.id, noticeOf(status))
    const unready = unreadyNotice(status.value.stt)
    if (unready) return fail(target.id, unready)
    const allowed = await api.microphone()
    if (!current(target.id)) return
    if (!allowed) return fail(target.id, { kind: 'microphone' })
    const opened = await api.open()
    if (!opened.ok) return fail(target.id, noticeOf(opened))
    if (!current(target.id)) {
      void api.cancel(opened.value.session)
      return
    }
    target.mode = 'server'
    target.session = opened.value.session
    listenServer(target, opened.value.session)
    await startCapture(target)
  }

  const finish = async (target: Run) => {
    await target.recording?.stop()
    target.recording = null
    while (target.sending) await target.sending
    if (!current(target.id)) return
    if (target.mode === 'device' && target.session) {
      const session = target.session
      let closed: VoiceDeviceResult<{ text: string }>
      try {
        closed = device
          ? await device.close(session)
          : { ok: false, code: 'failed', error: 'On-device speech recognition is not available.' }
      } catch (error) {
        closed = { ok: false, code: 'failed', error: errorMessage(error) }
      }
      if (!current(target.id)) return
      target.stopPartial?.()
      target.stopPartial = null
      target.session = null
      if (closed.ok) return deliver(target, closed.value.text)
      const ready = await fallbackToServer(target, session)
      if (!ready) return
      pump(target)
      while (target.sending) await target.sending
      if (!current(target.id)) return
    }
    const session = target.session
    if (!current(target.id) || !session) return
    const closed = await api.close(session)
    target.stopPartial?.()
    target.stopPartial = null
    target.session = null
    if (!closed.ok) return fail(target.id, noticeOf(closed))
    deliver(target, closed.value.text)
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onTranscript(listener) {
      transcripts.add(listener)
      return () => transcripts.delete(listener)
    },
    press: () => {
      dispatch(state.phase === 'recording' ? { type: 'stop' } : { type: 'start', held: Date.now() })
    },
    release: () => {
      dispatch({ type: 'release', at: Date.now() })
    },
    toggle: () => {
      dispatch(state.phase === 'recording' ? { type: 'stop' } : { type: 'start', held: null })
    },
    cancel: () => {
      dispatch({ type: 'cancel' })
    },
  }
}
