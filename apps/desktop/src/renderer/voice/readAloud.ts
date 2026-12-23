import { VOICE_TTS_TEXT_MAX } from '@chaeyn/classify-protocol'
import type { VoiceApi, VoiceResult } from '../../shared/voice'
import { pcmToSamples } from './pcm'
import {
  READ_ALOUD_IDLE,
  readAloudReducer,
  type ReadAloudEvent,
  type ReadAloudState,
} from './readAloudMachine'
import type { SpeechOutput, SpeechPlayback } from './speaker'
import { unreadyNotice } from './voiceInput'
import type { UnreadyNotice } from './voiceMachine'

export type ReadAloudNotice =
  | UnreadyNotice
  | { readonly kind: 'outdated' }
  | { readonly kind: 'unspeakable' }
  | { readonly kind: 'failed'; readonly error: string }

export type ReadAloudApi = Pick<VoiceApi, 'status' | 'ttsOpen' | 'ttsRead' | 'ttsCancel'>

export type ReadAloudDeps = { readonly api: ReadAloudApi; readonly output: SpeechOutput }

export type ReadAloud = {
  getState(): ReadAloudState
  subscribe(listener: () => void): () => void
  toggle(reply: string, text: string): void
  play(reply: string, text: string): void
  stop(): void
  leave(reply: string): void
}

type Run = { readonly id: number; session: string | null; playback: SpeechPlayback | null }

function noticeOf(result: Extract<VoiceResult<unknown>, { ok: false }>): ReadAloudNotice {
  if (result.code === 'outdated') return { kind: 'outdated' }
  if (result.code === 'unspeakable') return { kind: 'unspeakable' }
  return { kind: 'failed', error: result.error }
}

export function createReadAloud(
  { api, output }: ReadAloudDeps,
  onNotice: (notice: ReadAloudNotice) => void,
): ReadAloud {
  let state: ReadAloudState = READ_ALOUD_IDLE
  let run: Run | null = null
  const listeners = new Set<() => void>()

  const current = (id: number) => state.phase !== 'idle' && state.run === id

  const dispatch = (event: ReadAloudEvent): boolean => {
    const before = state
    state = readAloudReducer(state, event)
    if (state === before) return false
    if (run && !current(run.id)) {
      discard(run)
      run = null
    }
    for (const listener of listeners) listener()
    return true
  }

  const discard = (target: Run) => {
    target.playback?.stop()
    target.playback = null
    if (target.session) void api.ttsCancel(target.session)
    target.session = null
  }

  const fail = (id: number, notice: ReadAloudNotice) => {
    if (dispatch({ type: 'end', run: id })) onNotice(notice)
  }

  const explain = async (id: number, error: string) => {
    const status = await api.status()
    if (!current(id)) return
    const unready = status.ok ? unreadyNotice(status.value.tts ?? []) : null
    fail(id, unready ?? { kind: 'failed', error })
  }

  const play = async (target: Run, session: string) => {
    const playback = output.open()
    target.playback = playback
    for (;;) {
      const piece = await api.ttsRead(session)
      if (!current(target.id)) return
      if (!piece.ok) return fail(target.id, noticeOf(piece))
      const { audio, rate, done } = piece.value
      if (done) target.session = null
      const started = audio.byteLength > 0 ? playback.play(pcmToSamples(audio), rate) : null
      if (started) dispatch({ type: 'sounding', run: target.id })
      if (done) break
      await started
      if (!current(target.id)) return
    }
    await playback.drain()
    dispatch({ type: 'end', run: target.id })
  }

  const speak = async (target: Run, text: string) => {
    const opened = await api.ttsOpen(text.slice(0, VOICE_TTS_TEXT_MAX))
    if (!current(target.id)) {
      if (opened.ok) void api.ttsCancel(opened.value.session)
      return
    }
    if (!opened.ok) {
      return opened.code === 'failed'
        ? explain(target.id, opened.error)
        : fail(target.id, noticeOf(opened))
    }
    target.session = opened.value.session
    try {
      await play(target, opened.value.session)
    } catch (error) {
      fail(target.id, {
        kind: 'failed',
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    toggle(reply, text) {
      if (!dispatch({ type: 'press', reply }) || state.phase !== 'loading') return
      run = { id: state.run, session: null, playback: null }
      void speak(run, text)
    },
    play(reply, text) {
      if (!dispatch({ type: 'start', reply }) || state.phase !== 'loading') return
      run = { id: state.run, session: null, playback: null }
      void speak(run, text)
    },
    stop() {
      dispatch({ type: 'stop' })
    },
    leave(reply) {
      dispatch({ type: 'leave', reply })
    },
  }
}
