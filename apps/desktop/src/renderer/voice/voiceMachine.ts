export const VOICE_HOLD_MS = 500

export type VoiceNotice =
  | { readonly kind: 'outdated' }
  | { readonly kind: 'not-installed'; readonly engine: string }
  | { readonly kind: 'no-model'; readonly engine: string }
  | { readonly kind: 'no-engine' }
  | { readonly kind: 'microphone' }
  | { readonly kind: 'silence' }
  | { readonly kind: 'device-locale'; readonly locale: string }
  | { readonly kind: 'device-assets'; readonly locale: string }
  | { readonly kind: 'failed'; readonly error: string }

export type UnreadyNotice = Extract<
  VoiceNotice,
  { kind: 'not-installed' | 'no-model' | 'no-engine' }
>

export type VoiceInputState =
  | { readonly phase: 'idle'; readonly run: number }
  | { readonly phase: 'starting'; readonly run: number; readonly held: number | null }
  | {
      readonly phase: 'recording'
      readonly run: number
      readonly since: number
      readonly held: number | null
      readonly partial?: string
    }
  | { readonly phase: 'transcribing'; readonly run: number; readonly partial?: string }

export type VoiceInputEvent =
  | { readonly type: 'start'; readonly held: number | null }
  | { readonly type: 'started'; readonly run: number; readonly at: number }
  | { readonly type: 'release'; readonly at: number }
  | { readonly type: 'stop' }
  | { readonly type: 'limit'; readonly run: number }
  | { readonly type: 'partial'; readonly run: number; readonly text: string }
  | { readonly type: 'cancel' }
  | { readonly type: 'transcript'; readonly run: number }
  | { readonly type: 'failure'; readonly run: number }

export const VOICE_IDLE: VoiceInputState = { phase: 'idle', run: 0 }

function idle(state: VoiceInputState): VoiceInputState {
  return { phase: 'idle', run: state.run }
}

function transcribing(state: Extract<VoiceInputState, { phase: 'recording' }>): VoiceInputState {
  return {
    phase: 'transcribing',
    run: state.run,
    ...(state.partial === undefined ? {} : { partial: state.partial }),
  }
}

export function voiceInputReducer(state: VoiceInputState, event: VoiceInputEvent): VoiceInputState {
  switch (event.type) {
    case 'start':
      return state.phase === 'idle'
        ? { phase: 'starting', run: state.run + 1, held: event.held }
        : state
    case 'started':
      return state.phase === 'starting' && state.run === event.run
        ? { phase: 'recording', run: state.run, since: event.at, held: state.held }
        : state
    case 'release': {
      if (state.phase !== 'starting' && state.phase !== 'recording') return state
      if (state.held === null) return state
      if (event.at - state.held < VOICE_HOLD_MS) return { ...state, held: null }
      return state.phase === 'recording' ? transcribing(state) : idle(state)
    }
    case 'stop':
      return state.phase === 'recording' ? transcribing(state) : state
    case 'limit':
      return state.phase === 'recording' && state.run === event.run ? transcribing(state) : state
    case 'partial':
      if (state.run !== event.run) return state
      if (state.phase === 'recording') return { ...state, partial: event.text }
      return state.phase === 'transcribing' ? { ...state, partial: event.text } : state
    case 'cancel':
      return state.phase === 'idle' ? state : idle(state)
    case 'transcript':
      return state.phase === 'transcribing' && state.run === event.run ? idle(state) : state
    case 'failure':
      return state.phase !== 'idle' && state.run === event.run ? idle(state) : state
  }
}
