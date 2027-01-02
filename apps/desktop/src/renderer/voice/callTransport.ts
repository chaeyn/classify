import type { CallFailure, CallWaitingFor } from './callMachine'
import type { UnreadyNotice } from './voiceMachine'

export type CallTurnId = number

export type CallTransportError =
  | { readonly kind: 'outdated' }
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

export type CallTranscriptHandlers = {
  readonly onPartial?: (text: string) => void
  readonly onError?: (error: CallTransportError) => void
}

export type CallTranscript = {
  push(audio: Uint8Array): void
  finish(): Promise<CallTransportResult<string>>
  cancel(): void
}

export type CallReplyEvent =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'done'; readonly waitingFor: CallWaitingFor | null }
  | { readonly kind: 'failed'; readonly error: CallTransportError }

export type CallSpeechEvent =
  | {
      readonly kind: 'audio'
      readonly audio: Uint8Array
      readonly rate: number
      readonly done: boolean
    }
  | { readonly kind: 'failed'; readonly error: CallTransportError }

export type CallSpeech = AsyncIterable<CallSpeechEvent>

export const CALL_DISCONNECTED_ERROR = 'Classify Server is not connected.'

export interface CallTransport {
  open(): Promise<CallTransportResult<void>>
  transcribe(
    turn: CallTurnId,
    handlers?: CallTranscriptHandlers,
  ): Promise<CallTransportResult<CallTranscript>>
  send(turn: CallTurnId, text: string): Promise<CallTransportResult<AsyncIterable<CallReplyEvent>>>
  speak(turn: CallTurnId, text: string): Promise<CallTransportResult<CallSpeech>>
  interrupt(turn: CallTurnId): Promise<void>
  onDisconnect(listener: () => void): () => void
  close(): Promise<void>
}

export function failureFromTransportError(error: CallTransportError): CallFailure {
  switch (error.kind) {
    case 'no-stt':
      return { kind: 'stt-unready', notice: error.notice }
    case 'no-tts':
      return { kind: 'tts-unready', notice: error.notice }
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
