import {
  VOICE_PUSH_MAX_BYTES,
  VOICE_SESSION_MAX_BYTES,
  type VoiceEngineState,
} from '@chaeyn/maru-protocol'
import type { VoiceApi, VoiceResult } from '../../shared/voice'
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

export type VoiceInputDeps = { readonly api: VoiceInputApi; readonly capture: VoiceCapture }

type VoiceInput = {
  getState(): VoiceInputState
  subscribe(listener: () => void): () => void
  onTranscript(listener: (text: string) => void): () => void
  press(): void
  release(): void
  toggle(): void
  cancel(): void
}

type Run = {
  readonly id: number
  session: string | null
  recording: VoiceRecording | null
  bytes: number
  queued: Uint8Array[]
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

export function createVoiceInput(
  { api, capture }: VoiceInputDeps,
  onNotice: (notice: VoiceNotice) => void,
): VoiceInput {
  let state: VoiceInputState = VOICE_IDLE
  let run: Run | null = null
  const listeners = new Set<() => void>()
  const transcripts = new Set<(text: string) => void>()

  const current = (id: number) => state.phase !== 'idle' && state.run === id

  const dispatch = (event: VoiceInputEvent): boolean => {
    const before = state
    state = voiceInputReducer(state, event)
    if (state === before) return false
    if (before.phase === 'idle') {
      run = {
        id: state.run,
        session: null,
        recording: null,
        bytes: 0,
        queued: [],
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

  const discard = (target: Run) => {
    target.queued = []
    target.stopPartial?.()
    target.stopPartial = null
    void target.recording?.stop()
    target.recording = null
    if (target.session) void api.cancel(target.session)
    target.session = null
  }

  const send = async (target: Run) => {
    while (target.queued.length > 0 && target.session) {
      const pushed = await api.push(target.session, take(target.queued, VOICE_PUSH_MAX_BYTES))
      if (!pushed.ok) {
        fail(target.id, noticeOf(pushed))
        return
      }
    }
  }

  const onAudio = (target: Run, chunk: Uint8Array) => {
    if (!current(target.id) || !target.session) return
    const room = VOICE_SESSION_MAX_BYTES - target.bytes
    if (room <= 0) return
    const kept = chunk.byteLength > room ? chunk.subarray(0, room) : chunk
    target.bytes += kept.byteLength
    target.queued.push(kept)
    target.sending ??= send(target).finally(() => {
      target.sending = null
    })
    if (target.bytes >= VOICE_SESSION_MAX_BYTES) dispatch({ type: 'limit', run: target.id })
  }

  const begin = async (target: Run) => {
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
    target.session = opened.value.session
    const session = opened.value.session
    target.stopPartial =
      api.onPartial?.((partial) => {
        if (partial.session === session && current(target.id)) {
          dispatch({ type: 'partial', run: target.id, text: partial.text })
        }
      }) ?? null
    let recording: VoiceRecording
    try {
      recording = await capture.start((chunk) => onAudio(target, chunk))
    } catch (error) {
      return fail(
        target.id,
        error instanceof MicrophoneUnavailableError
          ? { kind: 'microphone' }
          : { kind: 'failed', error: error instanceof Error ? error.message : String(error) },
      )
    }
    if (!current(target.id)) {
      void recording.stop()
      return
    }
    target.recording = recording
    dispatch({ type: 'started', run: target.id, at: Date.now() })
  }

  const finish = async (target: Run) => {
    await target.recording?.stop()
    target.recording = null
    while (target.sending) await target.sending
    const session = target.session
    if (!current(target.id) || !session) return
    const closed = await api.close(session)
    target.stopPartial?.()
    target.stopPartial = null
    target.session = null
    if (!closed.ok) return fail(target.id, noticeOf(closed))
    const text = closed.value.text.trim()
    if (!text) return fail(target.id, { kind: 'silence' })
    if (!dispatch({ type: 'transcript', run: target.id })) return
    for (const listener of transcripts) listener(text)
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
