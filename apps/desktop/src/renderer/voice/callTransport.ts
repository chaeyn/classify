import type { VoiceCallMode } from '../../shared/voice'
import type { CallFailure, CallWaitingFor } from './callMachine'
import type { UnreadyNotice } from './voiceMachine'

export type CallTurnId = number

export type CallTransportError =
  | { readonly kind: 'outdated' }
  | { readonly kind: 'conflict'; readonly error: string }
  | { readonly kind: 'unavailable'; readonly error: string }
  | { readonly kind: 'microphone' }
  | { readonly kind: 'no-stt'; readonly notice: UnreadyNotice }
  | { readonly kind: 'no-tts'; readonly notice: UnreadyNotice }
  | { readonly kind: 'disconnected'; readonly error: string }
  | { readonly kind: 'stt-failed'; readonly error: string }
  | { readonly kind: 'tts-failed'; readonly error: string }
  | { readonly kind: 'send-failed'; readonly error: string }
  | { readonly kind: 'failed'; readonly error: string }

export type CallTransportResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: CallTransportError }

type CallTransportPhase = 'listening' | 'thinking' | 'speaking' | 'working'

export type CallTransportEvent =
  | { readonly kind: 'prepare'; readonly phase: string; readonly reason?: string }
  | { readonly kind: 'mode'; readonly mode: VoiceCallMode; readonly reason: string | null }
  | { readonly kind: 'fallback'; readonly reason: string; readonly message: string }
  | {
      readonly kind: 'transcript'
      readonly turn: CallTurnId
      readonly text: string
      readonly final: boolean
    }
  | { readonly kind: 'phase'; readonly turn: CallTurnId; readonly phase: CallTransportPhase }
  | { readonly kind: 'reply'; readonly turn: CallTurnId; readonly text: string }
  | { readonly kind: 'reply-reset'; readonly turn: CallTurnId }
  | { readonly kind: 'speech-start'; readonly turn: CallTurnId; readonly rate: number }
  | { readonly kind: 'speech-audio'; readonly turn: CallTurnId; readonly audio: Uint8Array }
  | { readonly kind: 'speech-end'; readonly turn: CallTurnId }
  | {
      readonly kind: 'turn-done'
      readonly turn: CallTurnId
      readonly waitingFor: CallWaitingFor | null
      readonly mergedInto?: CallTurnId
    }
  | {
      readonly kind: 'error'
      readonly turn: CallTurnId | null
      readonly error: CallTransportError
      readonly fatal: boolean
    }
  | { readonly kind: 'disconnected' }

export const CALL_DISCONNECTED_ERROR = 'Classify Server is not connected.'

export interface CallTransport {
  open(mode?: VoiceCallMode): Promise<CallTransportResult<void>>
  events(): AsyncIterable<CallTransportEvent>
  canContinue(turn: CallTurnId): boolean
  startTurn(turn: CallTurnId, lookbackMs?: number): void
  pushAudio(turn: CallTurnId, audio: Uint8Array): void
  endTurn(turn: CallTurnId): void
  cancelTurn(turn: CallTurnId): void
  interrupt(turn: CallTurnId): Promise<void>
  speechDrained(turn: CallTurnId): void
  close(): Promise<void>
}

export function failureFromTransportError(error: CallTransportError): CallFailure {
  switch (error.kind) {
    case 'no-stt':
      return { kind: 'stt-unready', notice: error.notice }
    case 'no-tts':
      return { kind: 'tts-unready', notice: error.notice }
    case 'conflict':
    case 'unavailable':
      return { kind: 'failed', error: error.error }
    case 'outdated':
    case 'microphone':
    case 'disconnected':
    case 'stt-failed':
    case 'tts-failed':
    case 'send-failed':
    case 'failed':
      return error
  }
}
