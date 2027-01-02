import type { VoiceApi, VoiceDeviceApi } from '../../shared/voice'
import { MicrophoneUnavailableError, type VoiceCapture, type VoiceRecording } from './capture'
import { openSttSession, type SttSession, type SttSessionFailure } from './sttSession'
import {
  VOICE_IDLE,
  voiceInputReducer,
  type VoiceInputEvent,
  type VoiceInputState,
  type VoiceNotice,
} from './voiceMachine'

export { unreadyNotice } from './notices'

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

type Run = {
  readonly id: number
  session: SttSession | null
  recording: VoiceRecording | null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function noticeFromFailure(failure: SttSessionFailure): VoiceNotice | null {
  switch (failure.kind) {
    case 'cancelled':
      return null
    case 'microphone':
      return { kind: 'microphone' }
    case 'outdated':
      return { kind: 'outdated' }
    case 'unready':
      return failure.notice
    case 'failed':
      return { kind: 'failed', error: failure.error }
  }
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
    target.session?.cancel()
    target.session = null
    void target.recording?.stop()
    target.recording = null
  }

  const dispatch = (event: VoiceInputEvent): boolean => {
    const before = state
    state = voiceInputReducer(state, event)
    if (state === before) return false
    if (before.phase === 'idle') {
      run = { id: state.run, session: null, recording: null }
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

  const hooks = (target: Run) => ({
    onPartial: (text: string) => {
      if (current(target.id)) dispatch({ type: 'partial', run: target.id, text })
    },
    onDeviceFallback: (reason: 'locale' | 'assets') => {
      if (!current(target.id)) return
      onNotice({
        kind: reason === 'locale' ? 'device-locale' : 'device-assets',
        locale: locale?.() ?? '',
      })
    },
    onLimit: () => {
      dispatch({ type: 'limit', run: target.id })
    },
    onFailure: (failure: SttSessionFailure) => {
      const notice = noticeFromFailure(failure)
      if (notice) fail(target.id, notice)
    },
    isActive: () => current(target.id),
    checkMicrophone: () => api.microphone(),
  })

  const onAudio = (target: Run, chunk: Uint8Array) => {
    if (!current(target.id)) return
    target.session?.push(chunk)
  }

  const deliver = (target: Run, text: string) => {
    if (!text) return fail(target.id, { kind: 'silence' })
    if (!dispatch({ type: 'transcript', run: target.id })) return
    for (const listener of transcripts) listener(text)
  }

  const begin = async (target: Run) => {
    const opened = await openSttSession({ api, device }, hooks(target))
    if (!opened.ok) {
      const notice = noticeFromFailure(opened.failure)
      if (notice && current(target.id)) fail(target.id, notice)
      return
    }
    if (!current(target.id)) {
      opened.session.cancel()
      return
    }
    target.session = opened.session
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

  const finish = async (target: Run) => {
    await target.recording?.stop()
    target.recording = null
    const session = target.session
    if (!session) return
    const result = await session.finish()
    target.session = null
    if (!current(target.id)) return
    if (!result.ok) {
      const notice = noticeFromFailure(result.failure)
      if (notice) fail(target.id, notice)
      return
    }
    deliver(target, result.text)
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
