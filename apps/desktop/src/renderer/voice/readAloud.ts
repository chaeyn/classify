import type { VoiceApi } from '../../shared/voice'
import { pcmToSamples } from './pcm'
import {
  READ_ALOUD_IDLE,
  readAloudReducer,
  type ReadAloudEvent,
  type ReadAloudState,
} from './readAloudMachine'
import type { SpeechOutput, SpeechPlayback } from './speaker'
import { openTtsSession, type TtsFailure, type TtsSession } from './ttsSession'

export type ReadAloudNotice = TtsFailure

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

type Run = { readonly id: number; tts: TtsSession | null; playback: SpeechPlayback | null }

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
    target.tts?.cancel()
    target.tts = null
  }

  const fail = (id: number, notice: ReadAloudNotice) => {
    if (dispatch({ type: 'end', run: id })) onNotice(notice)
  }

  const play = async (target: Run, tts: TtsSession) => {
    const playback = output.open()
    target.playback = playback
    for (;;) {
      const piece = await tts.read()
      if (!current(target.id)) return
      if (!piece.ok) return fail(target.id, piece.failure)
      const { audio, rate, done } = piece.value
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
    const opened = await openTtsSession(api, text)
    if (!current(target.id)) {
      if (opened.ok) opened.session.cancel()
      return
    }
    if (!opened.ok) return fail(target.id, opened.failure)
    target.tts = opened.session
    try {
      await play(target, opened.session)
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
      run = { id: state.run, tts: null, playback: null }
      void speak(run, text)
    },
    play(reply, text) {
      if (!dispatch({ type: 'start', reply }) || state.phase !== 'loading') return
      run = { id: state.run, tts: null, playback: null }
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
