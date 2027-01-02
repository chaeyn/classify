import type { UnreadyNotice } from './voiceMachine'

export type CallWaitingFor = 'approval' | 'choice' | 'draft'

export type CallFailure =
  | { readonly kind: 'microphone' }
  | { readonly kind: 'stt-unready'; readonly notice: UnreadyNotice }
  | { readonly kind: 'tts-unready'; readonly notice: UnreadyNotice }
  | { readonly kind: 'outdated' }
  | { readonly kind: 'disconnected'; readonly error: string }
  | { readonly kind: 'stt-failed'; readonly error: string }
  | { readonly kind: 'tts-failed'; readonly error: string }
  | { readonly kind: 'send-failed'; readonly error: string }
  | { readonly kind: 'failed'; readonly error: string }

export type CallPhase = 'idle' | 'starting' | 'listening' | 'thinking' | 'speaking' | 'working'

export type CallState = {
  readonly phase: CallPhase
  readonly run: number
  readonly turn: number
  readonly muted: boolean
  readonly partial: string
  readonly failure: CallFailure | null
  readonly turnError: CallFailure | null
  readonly waitingFor: CallWaitingFor | null
}

export type CallEvent =
  | { readonly type: 'start' }
  | { readonly type: 'started'; readonly run: number }
  | { readonly type: 'failed'; readonly run: number; readonly failure: CallFailure }
  | { readonly type: 'end' }
  | { readonly type: 'mute'; readonly run: number; readonly muted: boolean }
  | { readonly type: 'utterance'; readonly run: number; readonly turn: number }
  | { readonly type: 'continuation'; readonly run: number; readonly turn: number }
  | { readonly type: 'barge-in'; readonly run: number; readonly turn: number }
  | {
      readonly type: 'partial'
      readonly run: number
      readonly turn: number
      readonly text: string
    }
  | { readonly type: 'end-of-speech'; readonly run: number; readonly turn: number }
  | { readonly type: 'utterance-cancelled'; readonly run: number; readonly turn: number }
  | {
      readonly type: 'transcript'
      readonly run: number
      readonly turn: number
      readonly text: string
    }
  | { readonly type: 'speaking'; readonly run: number; readonly turn: number }
  | { readonly type: 'working'; readonly run: number; readonly turn: number }
  | {
      readonly type: 'reply-done'
      readonly run: number
      readonly turn: number
      readonly waitingFor: CallWaitingFor | null
    }
  | {
      readonly type: 'waiting'
      readonly run: number
      readonly turn: number
      readonly waitingFor: CallWaitingFor | null
    }
  | {
      readonly type: 'turn-error'
      readonly run: number
      readonly turn: number
      readonly failure: CallFailure
    }

export const CALL_IDLE: CallState = {
  phase: 'idle',
  run: 0,
  turn: 0,
  muted: false,
  partial: '',
  failure: null,
  turnError: null,
  waitingFor: null,
}

function idle(state: CallState, failure: CallFailure | null): CallState {
  return {
    phase: 'idle',
    run: state.run,
    turn: state.turn,
    muted: false,
    partial: '',
    failure,
    turnError: null,
    waitingFor: null,
  }
}

function active(state: CallState, run: number): boolean {
  return state.phase !== 'idle' && state.run === run
}

function currentTurn(state: CallState, run: number, turn: number): boolean {
  return state.run === run && state.turn === turn
}

export function callReducer(state: CallState, event: CallEvent): CallState {
  switch (event.type) {
    case 'start':
      if (state.phase !== 'idle') return state
      return { ...CALL_IDLE, phase: 'starting', run: state.run + 1 }
    case 'started':
      return state.phase === 'starting' && state.run === event.run
        ? { ...state, phase: 'listening' }
        : state
    case 'failed':
      return active(state, event.run) ? idle(state, event.failure) : state
    case 'end': {
      if (state.phase === 'idle') {
        return state.failure === null ? state : idle(state, null)
      }
      return idle(state, null)
    }
    case 'mute':
      if (!active(state, event.run) || state.muted === event.muted) return state
      return { ...state, muted: event.muted, partial: '' }
    case 'utterance':
      if (
        state.phase !== 'listening' ||
        state.muted ||
        state.run !== event.run ||
        event.turn !== state.turn + 1
      ) {
        return state
      }
      return {
        ...state,
        turn: event.turn,
        partial: '',
        turnError: null,
        waitingFor: null,
      }
    case 'continuation':
      if (
        state.phase !== 'thinking' ||
        state.muted ||
        state.run !== event.run ||
        state.turn !== event.turn
      ) {
        return state
      }
      return { ...state, phase: 'listening', turnError: null }
    case 'barge-in':
      if (
        (state.phase !== 'thinking' && state.phase !== 'speaking' && state.phase !== 'working') ||
        state.muted ||
        state.run !== event.run ||
        event.turn !== state.turn + 1
      ) {
        return state
      }
      return {
        ...state,
        phase: 'listening',
        turn: event.turn,
        partial: '',
        turnError: null,
        waitingFor: null,
      }
    case 'partial':
      if (
        !currentTurn(state, event.run, event.turn) ||
        (state.phase !== 'listening' && state.phase !== 'thinking') ||
        state.muted ||
        state.partial === event.text
      ) {
        return state
      }
      return { ...state, partial: event.text }
    case 'end-of-speech':
      if (
        state.phase !== 'listening' ||
        state.muted ||
        !currentTurn(state, event.run, event.turn)
      ) {
        return state
      }
      return { ...state, phase: 'thinking' }
    case 'utterance-cancelled':
      if (
        (state.phase !== 'listening' && state.phase !== 'thinking') ||
        !currentTurn(state, event.run, event.turn)
      ) {
        return state
      }
      return { ...state, phase: 'listening', partial: '', waitingFor: null }
    case 'transcript':
      if (
        state.muted ||
        !currentTurn(state, event.run, event.turn) ||
        (state.phase !== 'listening' && state.phase !== 'thinking')
      ) {
        return state
      }
      return { ...state, phase: 'thinking', partial: event.text }
    case 'speaking':
      if (
        !currentTurn(state, event.run, event.turn) ||
        (state.phase !== 'listening' && state.phase !== 'thinking' && state.phase !== 'working')
      ) {
        return state
      }
      return { ...state, phase: 'speaking', partial: '' }
    case 'working':
      if (
        !currentTurn(state, event.run, event.turn) ||
        (state.phase !== 'listening' && state.phase !== 'thinking' && state.phase !== 'speaking')
      ) {
        return state
      }
      return { ...state, phase: 'working', partial: '' }
    case 'reply-done':
      if (
        !currentTurn(state, event.run, event.turn) ||
        (state.phase !== 'listening' &&
          state.phase !== 'thinking' &&
          state.phase !== 'speaking' &&
          state.phase !== 'working')
      ) {
        return state
      }
      return {
        ...state,
        phase: 'listening',
        partial: '',
        waitingFor: event.waitingFor,
      }
    case 'waiting':
      if (!active(state, event.run) || event.turn > state.turn) return state
      if (event.waitingFor === null && event.turn !== state.turn) return state
      if (state.waitingFor === event.waitingFor) return state
      return { ...state, waitingFor: event.waitingFor }
    case 'turn-error':
      if (!currentTurn(state, event.run, event.turn) || state.phase === 'idle') return state
      return { ...state, turnError: event.failure }
  }
}
