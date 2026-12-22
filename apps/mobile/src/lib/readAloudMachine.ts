export type ReadAloudState =
  | { readonly phase: 'idle'; readonly run: number }
  | { readonly phase: 'loading' | 'playing'; readonly run: number; readonly reply: string };

export type ReadAloudEvent =
  | { readonly type: 'press'; readonly reply: string }
  | { readonly type: 'start'; readonly reply: string }
  | { readonly type: 'stop' }
  | { readonly type: 'leave'; readonly reply: string }
  | { readonly type: 'sounding'; readonly run: number }
  | { readonly type: 'end'; readonly run: number };

export const READ_ALOUD_IDLE: ReadAloudState = { phase: 'idle', run: 0 };

function idle(state: ReadAloudState): ReadAloudState {
  return { phase: 'idle', run: state.run };
}

export function readAloudReducer(state: ReadAloudState, event: ReadAloudEvent): ReadAloudState {
  switch (event.type) {
    case 'press':
      return state.phase !== 'idle' && state.reply === event.reply
        ? idle(state)
        : { phase: 'loading', run: state.run + 1, reply: event.reply };
    case 'start':
      return state.phase !== 'idle' && state.reply === event.reply
        ? state
        : { phase: 'loading', run: state.run + 1, reply: event.reply };
    case 'stop':
      return state.phase === 'idle' ? state : idle(state);
    case 'leave':
      return state.phase !== 'idle' && state.reply === event.reply ? idle(state) : state;
    case 'sounding':
      return state.phase === 'loading' && state.run === event.run
        ? { ...state, phase: 'playing' }
        : state;
    case 'end':
      return state.phase !== 'idle' && state.run === event.run ? idle(state) : state;
  }
}

export function replyPhase(state: ReadAloudState, reply: string): ReadAloudState['phase'] {
  return state.phase !== 'idle' && state.reply === reply ? state.phase : 'idle';
}
