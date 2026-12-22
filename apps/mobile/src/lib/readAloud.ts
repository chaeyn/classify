import { VOICE_TTS_TEXT_MAX } from '../protocol';
import type { T } from '../i18n';
import { unreadyNotice, type VoiceEngineStatus, type VoiceServerApi, type VoiceServerResult } from './voiceInput';
import {
  READ_ALOUD_IDLE,
  readAloudReducer,
  type ReadAloudEvent,
  type ReadAloudState,
} from './readAloudMachine';

export type ReadAloudNotice =
  | { readonly kind: 'outdated' }
  | { readonly kind: 'not-installed'; readonly engine: string }
  | { readonly kind: 'no-model'; readonly engine: string }
  | { readonly kind: 'no-engine' }
  | { readonly kind: 'unspeakable' }
  | { readonly kind: 'failed'; readonly error: string };

export type ReadAloudPiece = {
  readonly audio: Uint8Array;
  readonly rate: number;
  readonly done: boolean;
};

export type ReadAloudApi = Pick<VoiceServerApi, 'status'> & {
  ttsOpen(text: string): Promise<VoiceServerResult<{ session: string }>>;
  ttsRead(session: string): Promise<VoiceServerResult<ReadAloudPiece>>;
  ttsCancel(session: string): Promise<VoiceServerResult<null>>;
};

export type SpeechPlayback = {
  play(audio: Uint8Array, rate: number): Promise<void>;
  drain(): Promise<void>;
  stop(): void;
};

export type SpeechOutput = { open(): SpeechPlayback };

export type ReadAloudDeps = { readonly api: ReadAloudApi; readonly output: SpeechOutput };

export type ReadAloud = {
  getState(): ReadAloudState;
  subscribe(listener: () => void): () => void;
  toggle(reply: string, text: string): void;
  play(reply: string, text: string): void;
  stop(): void;
  leave(reply: string): void;
};

type Run = { readonly id: number; session: string | null; playback: SpeechPlayback | null };

const BUILTIN_TTS = new Set(['canora-korean', 'gpu-tts', 'supertonic']);
const ENGINE_NAMES: Readonly<Record<string, string>> = {
  'canora-korean': 'Canora Korean',
  'gpu-tts': 'GPU voice pack',
  supertonic: 'Supertonic 3',
};

function noticeOf(result: Extract<VoiceServerResult<unknown>, { ok: false }>): ReadAloudNotice {
  if (result.code === 'outdated' || result.code === 'unknown_method') return { kind: 'outdated' };
  if (result.code === 'unspeakable' || result.code === 'invalid_params') return { kind: 'unspeakable' };
  return { kind: 'failed', error: result.error };
}

export function createReadAloud(
  { api, output }: ReadAloudDeps,
  onNotice: (notice: ReadAloudNotice) => void,
): ReadAloud {
  let state: ReadAloudState = READ_ALOUD_IDLE;
  let run: Run | null = null;
  const listeners = new Set<() => void>();

  const current = (id: number) => state.phase !== 'idle' && state.run === id;

  const discard = (target: Run) => {
    target.playback?.stop();
    target.playback = null;
    if (target.session) void api.ttsCancel(target.session);
    target.session = null;
  };

  const dispatch = (event: ReadAloudEvent): boolean => {
    const before = state;
    state = readAloudReducer(state, event);
    if (state === before) return false;
    if (run && !current(run.id)) {
      discard(run);
      run = null;
    }
    for (const listener of listeners) listener();
    return true;
  };

  const fail = (id: number, notice: ReadAloudNotice) => {
    if (dispatch({ type: 'end', run: id })) onNotice(notice);
  };

  const explain = async (id: number, error: string) => {
    const status = await api.status();
    if (!current(id)) return;
    const unready = status.ok ? unreadyNotice(status.value.tts ?? []) : null;
    fail(id, unready ?? { kind: 'failed', error });
  };

  const play = async (target: Run, session: string) => {
    const playback = output.open();
    target.playback = playback;
    for (;;) {
      const piece = await api.ttsRead(session);
      if (!current(target.id)) return;
      if (!piece.ok) return fail(target.id, noticeOf(piece));
      const { audio, rate, done } = piece.value;
      if (done) target.session = null;
      const started = audio.byteLength > 0 ? playback.play(audio, rate) : null;
      if (started) dispatch({ type: 'sounding', run: target.id });
      if (done) break;
      await started;
      if (!current(target.id)) return;
    }
    await playback.drain();
    dispatch({ type: 'end', run: target.id });
  };

  const speak = async (target: Run, text: string) => {
    const opened = await api.ttsOpen(text.slice(0, VOICE_TTS_TEXT_MAX));
    if (!current(target.id)) {
      if (opened.ok) void api.ttsCancel(opened.value.session);
      return;
    }
    if (!opened.ok) {
      if (
        opened.code === 'unspeakable' ||
        opened.code === 'invalid_params' ||
        opened.code === 'outdated' ||
        opened.code === 'unknown_method'
      ) {
        return fail(target.id, noticeOf(opened));
      }
      return explain(target.id, opened.error);
    }
    target.session = opened.value.session;
    try {
      await play(target, opened.value.session);
    } catch (error) {
      fail(target.id, {
        kind: 'failed',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    toggle(reply, text) {
      if (!dispatch({ type: 'press', reply }) || state.phase !== 'loading') return;
      run = { id: state.run, session: null, playback: null };
      void speak(run, text);
    },
    play(reply, text) {
      if (!dispatch({ type: 'start', reply }) || state.phase !== 'loading') return;
      run = { id: state.run, session: null, playback: null };
      void speak(run, text);
    },
    stop() {
      dispatch({ type: 'stop' });
    },
    leave(reply) {
      dispatch({ type: 'leave', reply });
    },
  };
}

export function readAloudEngineName(engine: string): string {
  return ENGINE_NAMES[engine] ?? engine;
}

export function readAloudNoticeText(tr: T, notice: ReadAloudNotice): string {
  switch (notice.kind) {
    case 'outdated':
      return tr('chat.voice.outdated');
    case 'not-installed':
      if (notice.engine === 'gpu-tts') return tr('chat.read.installGpu');
      return BUILTIN_TTS.has(notice.engine)
        ? tr('chat.read.installBuiltin')
        : tr('chat.read.notInstalled', { program: readAloudEngineName(notice.engine) });
    case 'no-model':
      return tr('chat.read.noModel', { engine: readAloudEngineName(notice.engine) });
    case 'no-engine':
      return tr('chat.read.noEngine');
    case 'unspeakable':
      return tr('chat.read.unspeakable');
    case 'failed':
      return tr('chat.read.failed', { error: notice.error });
  }
}
