import { VOICE_TTS_TEXT_MAX } from '@chaeyn/classify-protocol'
import type { VoiceApi, VoiceSpeech } from '../../shared/voice'
import { unreadyNotice } from './notices'
import type { UnreadyNotice } from './voiceMachine'

export type TtsApi = Pick<VoiceApi, 'status' | 'ttsOpen' | 'ttsRead' | 'ttsCancel'>

export type TtsFailure =
  | UnreadyNotice
  | { readonly kind: 'outdated' }
  | { readonly kind: 'unspeakable' }
  | { readonly kind: 'failed'; readonly error: string }

export type TtsReadResult =
  | { readonly ok: true; readonly value: VoiceSpeech }
  | { readonly ok: false; readonly failure: TtsFailure }

export type TtsSession = {
  read(): Promise<TtsReadResult>
  cancel(): void
}

export type TtsOpenResult =
  | { readonly ok: true; readonly session: TtsSession }
  | { readonly ok: false; readonly failure: TtsFailure }

export async function openTtsSession(api: TtsApi, text: string): Promise<TtsOpenResult> {
  const opened = await api.ttsOpen(text.slice(0, VOICE_TTS_TEXT_MAX))
  if (!opened.ok) {
    if (opened.code === 'unspeakable') return { ok: false, failure: { kind: 'unspeakable' } }
    if (opened.code === 'outdated') return { ok: false, failure: { kind: 'outdated' } }
    const status = await api.status()
    const unready = status.ok ? unreadyNotice(status.value.tts ?? []) : null
    return { ok: false, failure: unready ?? { kind: 'failed', error: opened.error } }
  }
  const sessionId = opened.value.session
  let done = false
  let cancelled = false
  return {
    ok: true,
    session: {
      async read() {
        if (cancelled) {
          return {
            ok: false,
            failure: { kind: 'failed', error: 'The speech session was cancelled.' },
          }
        }
        const piece = await api.ttsRead(sessionId)
        if (!piece.ok) {
          if (piece.code === 'outdated') {
            return { ok: false, failure: { kind: 'outdated' } }
          }
          if (piece.code === 'unspeakable') {
            return { ok: false, failure: { kind: 'unspeakable' } }
          }
          return { ok: false, failure: { kind: 'failed', error: piece.error } }
        }
        if (piece.value.done) done = true
        return { ok: true, value: piece.value }
      },
      cancel() {
        if (cancelled || done) return
        cancelled = true
        void api.ttsCancel(sessionId)
      },
    },
  }
}
