export const VOICE_PUSH_MAX_BYTES = 131_072;
export const VOICE_SESSION_MAX_BYTES = 9_600_000;

export type VoiceEngine = 'device' | 'server';

export type VoiceNotice =
  | { readonly kind: 'outdated' }
  | { readonly kind: 'not-installed'; readonly engine: string }
  | { readonly kind: 'no-model'; readonly engine: string }
  | { readonly kind: 'no-engine' }
  | { readonly kind: 'microphone' }
  | { readonly kind: 'silence' }
  | { readonly kind: 'failed'; readonly error: string };

export type VoiceInputState =
  | { readonly phase: 'idle'; readonly run: number }
  | { readonly phase: 'starting'; readonly run: number }
  | {
      readonly phase: 'recording';
      readonly run: number;
      readonly engine: VoiceEngine;
      readonly since: number;
      readonly partial?: string;
    }
  | {
      readonly phase: 'transcribing';
      readonly run: number;
      readonly engine: VoiceEngine;
      readonly partial?: string;
    };

export type VoiceInputEvent =
  | { readonly type: 'start' }
  | { readonly type: 'started'; readonly run: number; readonly engine: VoiceEngine; readonly at: number }
  | { readonly type: 'stop' }
  | { readonly type: 'limit'; readonly run: number }
  | { readonly type: 'partial'; readonly run: number; readonly text: string }
  | { readonly type: 'cancel' }
  | { readonly type: 'transcript'; readonly run: number }
  | { readonly type: 'failure'; readonly run: number };

export const VOICE_IDLE: VoiceInputState = { phase: 'idle', run: 0 };

function idle(state: VoiceInputState): VoiceInputState {
  return { phase: 'idle', run: state.run };
}

function transcribing(state: Extract<VoiceInputState, { phase: 'recording' }>): VoiceInputState {
  return {
    phase: 'transcribing',
    run: state.run,
    engine: state.engine,
    ...(state.partial === undefined ? {} : { partial: state.partial }),
  };
}

export function voiceInputReducer(state: VoiceInputState, event: VoiceInputEvent): VoiceInputState {
  switch (event.type) {
    case 'start':
      return state.phase === 'idle' ? { phase: 'starting', run: state.run + 1 } : state;
    case 'started':
      return state.phase === 'starting' && state.run === event.run
        ? { phase: 'recording', run: state.run, engine: event.engine, since: event.at }
        : state;
    case 'stop':
      return state.phase === 'recording' ? transcribing(state) : state;
    case 'limit':
      return state.phase === 'recording' && state.run === event.run ? transcribing(state) : state;
    case 'partial':
      if (state.run !== event.run) return state;
      if (state.phase === 'recording' || state.phase === 'transcribing') {
        return { ...state, partial: event.text };
      }
      return state;
    case 'cancel':
      return state.phase === 'idle' ? state : idle(state);
    case 'transcript':
      return state.phase === 'transcribing' && state.run === event.run ? idle(state) : state;
    case 'failure':
      return state.phase !== 'idle' && state.run === event.run ? idle(state) : state;
  }
}

export type VoiceEngineStatus = {
  readonly engine: string;
  readonly backend: string;
  readonly remote: boolean;
  readonly ready: boolean;
  readonly reason: string | null;
};

export type VoiceServerResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string; readonly code?: string };

export type VoiceServerApi = {
  status(): Promise<VoiceServerResult<{ stt: readonly VoiceEngineStatus[]; tts?: readonly VoiceEngineStatus[] }>>;
  open(language: string | null): Promise<VoiceServerResult<{ session: string }>>;
  push(session: string, audio: Uint8Array): Promise<VoiceServerResult<null>>;
  close(session: string): Promise<VoiceServerResult<{ text: string; engine: string }>>;
  cancel(session: string): Promise<VoiceServerResult<null>>;
  onPartial?(
    listener: (partial: { session: string; text: string; engine: string }) => void,
  ): () => void;
};

export type VoiceDeviceApi = {
  available(): boolean;
  start(locale: string): Promise<void>;
  stop(): Promise<string>;
  cancel(): Promise<void>;
  onPartial(listener: (text: string) => void): () => void;
};

export type VoiceCaptureApi = {
  start(onAudio: (chunk: Uint8Array) => void): Promise<{ stop(): Promise<void> }>;
};

export type VoiceInputDeps = {
  readonly device: VoiceDeviceApi | null;
  readonly capture: VoiceCaptureApi | null;
  readonly server: VoiceServerApi | null;
  readonly locale: () => string;
  readonly language: () => string | null;
  readonly now?: () => number;
};

export type UnreadyNotice = Extract<VoiceNotice, { kind: 'not-installed' | 'no-model' | 'no-engine' }>;

export type VoiceInput = {
  getState(): VoiceInputState;
  subscribe(listener: () => void): () => void;
  onTranscript(listener: (text: string) => void): () => void;
  toggle(): void;
  stop(): void;
  cancel(): void;
};

type Run = {
  readonly id: number;
  engine: VoiceEngine | null;
  session: string | null;
  recording: { stop(): Promise<void> } | null;
  bytes: number;
  queued: Uint8Array[];
  sending: Promise<void> | null;
  stopPartial: (() => void) | null;
  devicePartial: (() => void) | null;
};

export type TextSelection = { readonly start: number; readonly end: number };

export function insertTranscriptAt(
  text: string,
  selection: TextSelection | null,
  transcript: string,
): { text: string; selection: TextSelection } {
  const rawStart = selection ? Math.max(0, Math.min(text.length, selection.start)) : text.length;
  const rawEnd = selection ? Math.max(rawStart, Math.min(text.length, selection.end)) : text.length;
  if (transcript.length === 0) {
    return { text, selection: { start: rawStart, end: rawStart } };
  }
  const before = text.slice(0, rawStart);
  const after = text.slice(rawEnd);
  const lead = before === '' || /\s$/.test(before) ? '' : ' ';
  const trail = after === '' || /^\s/.test(after) ? '' : ' ';
  const inserted = `${lead}${transcript}${trail}`;
  const caret = rawStart + inserted.length;
  return { text: before + inserted + after, selection: { start: caret, end: caret } };
}

export function unreadyNotice(engines: readonly VoiceEngineStatus[]): UnreadyNotice | null {
  if (engines.some((engine) => engine.ready)) return null;
  for (const { engine, reason } of engines) {
    if (reason === 'not_installed') return { kind: 'not-installed', engine };
    if (reason === 'no_model') return { kind: 'no-model', engine };
  }
  return { kind: 'no-engine' };
}

function noticeOf(result: Extract<VoiceServerResult<unknown>, { ok: false }>): VoiceNotice {
  if (result.code === 'unknown_method' || result.code === 'outdated') return { kind: 'outdated' };
  return { kind: 'failed', error: result.error };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

function speechFailureKind(error: unknown): 'permission' | 'fallback' {
  if (errorCode(error) === 'ERR_SPEECH_PERMISSION') return 'permission';
  return 'fallback';
}

export async function checkVoiceReady(
  deps: Pick<VoiceInputDeps, 'device' | 'capture' | 'server'>,
): Promise<boolean> {
  if (deps.device?.available()) return true;
  if (!deps.capture || !deps.server) return false;
  try {
    const status = await deps.server.status();
    return status.ok && status.value.stt.some((engine) => engine.ready);
  } catch {
    return false;
  }
}

function take(queue: Uint8Array[], max: number): Uint8Array {
  const size = Math.min(
    max,
    queue.reduce((sum, chunk) => sum + chunk.byteLength, 0),
  );
  const batch = new Uint8Array(size);
  let at = 0;
  while (at < size) {
    const head = queue[0];
    if (!head) break;
    const count = Math.min(head.byteLength, size - at);
    batch.set(head.subarray(0, count), at);
    at += count;
    if (count === head.byteLength) queue.shift();
    else queue[0] = head.subarray(count);
  }
  return batch;
}

export function createVoiceInput(
  deps: VoiceInputDeps,
  onNotice: (notice: VoiceNotice) => void,
): VoiceInput {
  let state: VoiceInputState = VOICE_IDLE;
  let run: Run | null = null;
  const listeners = new Set<() => void>();
  const transcripts = new Set<(text: string) => void>();
  const now = deps.now ?? Date.now;

  const current = (id: number) => state.phase !== 'idle' && state.run === id;

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const discard = (target: Run) => {
    target.queued = [];
    target.stopPartial?.();
    target.stopPartial = null;
    target.devicePartial?.();
    target.devicePartial = null;
    const recording = target.recording;
    target.recording = null;
    if (recording) void recording.stop().catch(() => undefined);
    if (target.session && deps.server) void deps.server.cancel(target.session).catch(() => undefined);
    target.session = null;
    if (target.engine === 'device' && deps.device) void deps.device.cancel().catch(() => undefined);
    target.engine = null;
  };

  const fail = (id: number, notice: VoiceNotice) => {
    if (!current(id)) return;
    if (dispatch({ type: 'failure', run: id })) onNotice(notice);
  };

  const dispatch = (event: VoiceInputEvent): boolean => {
    const before = state;
    state = voiceInputReducer(state, event);
    if (state === before) return false;
    if (before.phase === 'idle' && state.phase === 'starting') {
      const target: Run = {
        id: state.run,
        engine: null,
        session: null,
        recording: null,
        bytes: 0,
        queued: [],
        sending: null,
        stopPartial: null,
        devicePartial: null,
      };
      run = target;
      void begin(target);
    } else if (before.phase === 'recording' && state.phase === 'transcribing' && run) {
      void finish(run);
    } else if (before.phase !== 'idle' && state.phase === 'idle' && run) {
      const target = run;
      run = null;
      discard(target);
    }
    emit();
    return true;
  };

  const send = async (target: Run) => {
    const server = deps.server;
    if (!server) return;
    while (target.queued.length > 0 && target.session) {
      if (!current(target.id)) return;
      const session = target.session;
      try {
        const pushed = await server.push(session, take(target.queued, VOICE_PUSH_MAX_BYTES));
        if (!current(target.id) || target.session !== session) return;
        if (!pushed.ok) {
          fail(target.id, noticeOf(pushed));
          return;
        }
      } catch (error) {
        fail(target.id, { kind: 'failed', error: errorMessage(error) });
        return;
      }
    }
  };

  const onAudio = (target: Run, chunk: Uint8Array) => {
    if (!current(target.id) || !target.session) return;
    const room = VOICE_SESSION_MAX_BYTES - target.bytes;
    if (room <= 0) return;
    const kept = chunk.byteLength > room ? chunk.subarray(0, room) : chunk;
    if (kept.byteLength === 0) return;
    target.bytes += kept.byteLength;
    target.queued.push(kept);
    target.sending ??= send(target).finally(() => {
      target.sending = null;
    });
    if (target.bytes >= VOICE_SESSION_MAX_BYTES && state.phase === 'recording') {
      dispatch({ type: 'limit', run: target.id });
    }
  };

  const beginServer = async (target: Run) => {
    const server = deps.server;
    const capture = deps.capture;
    if (!server || !capture) {
      fail(target.id, { kind: 'no-engine' });
      return;
    }
    let status;
    try {
      status = await server.status();
    } catch (error) {
      fail(target.id, { kind: 'failed', error: errorMessage(error) });
      return;
    }
    if (!current(target.id)) return;
    if (!status.ok) {
      fail(target.id, noticeOf(status));
      return;
    }
    const unready = unreadyNotice(status.value.stt);
    if (unready) {
      fail(target.id, unready);
      return;
    }
    let opened;
    try {
      opened = await server.open(deps.language());
    } catch (error) {
      fail(target.id, { kind: 'failed', error: errorMessage(error) });
      return;
    }
    if (!current(target.id)) {
      if (opened.ok) void server.cancel(opened.value.session).catch(() => undefined);
      return;
    }
    if (!opened.ok) {
      fail(target.id, noticeOf(opened));
      return;
    }
    const session = opened.value.session;
    target.session = session;
    target.engine = 'server';
    target.stopPartial =
      server.onPartial?.((partial) => {
        if (
          partial.session === session &&
          current(target.id) &&
          (state.phase === 'recording' || state.phase === 'transcribing')
        ) {
          dispatch({ type: 'partial', run: target.id, text: partial.text });
        }
      }) ?? null;
    let recording: { stop(): Promise<void> };
    try {
      recording = await capture.start((chunk) => onAudio(target, chunk));
    } catch (error) {
      if (!current(target.id)) {
        void server.cancel(session).catch(() => undefined);
        return;
      }
      if (speechFailureKind(error) === 'permission') {
        fail(target.id, { kind: 'microphone' });
        return;
      }
      fail(target.id, { kind: 'failed', error: errorMessage(error) });
      return;
    }
    if (!current(target.id)) {
      void recording.stop().catch(() => undefined);
      if (target.session) void server.cancel(target.session).catch(() => undefined);
      return;
    }
    target.recording = recording;
    dispatch({ type: 'started', run: target.id, engine: 'server', at: now() });
  };

  const begin = async (target: Run) => {
    const device = deps.device;
    if (device?.available()) {
      target.engine = 'device';
      target.devicePartial = device.onPartial((text) => {
        if (
          target.engine === 'device' &&
          current(target.id) &&
          (state.phase === 'recording' || state.phase === 'transcribing')
        ) {
          dispatch({ type: 'partial', run: target.id, text });
        }
      });
      try {
        await device.start(deps.locale());
      } catch (error) {
        target.devicePartial?.();
        target.devicePartial = null;
        target.engine = null;
        try {
          await device.cancel();
        } catch {
          target.engine = null;
        }
        if (!current(target.id)) return;
        if (speechFailureKind(error) === 'permission') {
          fail(target.id, { kind: 'microphone' });
          return;
        }
        await beginServer(target);
        return;
      }
      if (!current(target.id)) {
        target.devicePartial?.();
        target.devicePartial = null;
        try {
          await device.cancel();
        } catch {
          target.engine = null;
        }
        return;
      }
      dispatch({ type: 'started', run: target.id, engine: 'device', at: now() });
      return;
    }
    await beginServer(target);
  };

  const complete = (target: Run, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) {
      fail(target.id, { kind: 'silence' });
      return;
    }
    if (!dispatch({ type: 'transcript', run: target.id })) return;
    for (const listener of transcripts) listener(trimmed);
  };

  const finish = async (target: Run) => {
    if (target.engine === 'device') {
      const device = deps.device;
      if (!device) {
        fail(target.id, { kind: 'failed', error: 'device engine is not available' });
        return;
      }
      let text: string;
      try {
        text = await device.stop();
      } catch (error) {
        if (!current(target.id)) return;
        fail(target.id, { kind: 'failed', error: errorMessage(error) });
        return;
      }
      target.devicePartial?.();
      target.devicePartial = null;
      target.engine = null;
      if (!current(target.id)) return;
      complete(target, text);
      return;
    }
    const recording = target.recording;
    target.recording = null;
    if (recording) await recording.stop().catch(() => undefined);
    while (target.sending) await target.sending;
    const server = deps.server;
    const session = target.session;
    if (!current(target.id) || !session || !server) return;
    let closed;
    try {
      closed = await server.close(session);
    } catch (error) {
      fail(target.id, { kind: 'failed', error: errorMessage(error) });
      return;
    }
    target.stopPartial?.();
    target.stopPartial = null;
    target.session = null;
    target.engine = null;
    if (!current(target.id)) return;
    if (!closed.ok) {
      fail(target.id, noticeOf(closed));
      return;
    }
    complete(target, closed.value.text);
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onTranscript(listener) {
      transcripts.add(listener);
      return () => transcripts.delete(listener);
    },
    toggle() {
      if (state.phase === 'recording') dispatch({ type: 'stop' });
      else if (state.phase === 'idle') dispatch({ type: 'start' });
    },
    stop() {
      if (state.phase === 'recording') dispatch({ type: 'stop' });
    },
    cancel() {
      dispatch({ type: 'cancel' });
    },
  };
}
