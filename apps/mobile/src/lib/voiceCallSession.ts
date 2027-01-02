import { isPermissionError } from '../../modules/classify-speech/src/contract.ts';
import {
  decodeVoiceCallAudioFrame,
  encodeVoiceCallAudioFrame,
  parseJson,
  parseVoiceCallServerFrame,
  VOICE_CALL_AUDIO_KIND_MICROPHONE,
  VOICE_CALL_AUDIO_KIND_SPEECH,
  VOICE_CALL_TEAM_FEATURE,
  type VoiceCallClientFrame,
  type VoiceCallOpenResult,
  type VoiceCallServerFrame,
} from '../protocol';
import type { SpeechOutput, SpeechPlayback } from './readAloud.ts';
import type { VoiceCaptureApi } from './voiceInput.ts';
import {
  applyVoiceCallTranscript,
  buildVoiceCallRecap,
  EMPTY_VOICE_CALL_TRANSCRIPT,
  mapVoiceCallServerFrame,
  voiceCallFailureFromErrorCode,
  VOICE_CALL_DISCONNECTED_ERROR,
  VOICE_CALL_FEATURE,
  VOICE_CALL_IDLE,
  VOICE_CALL_MIC_FRAME_BYTES,
  voiceCallReducer,
  voiceCallSocketUrl,
  voiceCallTranscriptEntries,
  type VoiceCallEvent,
  type VoiceCallFailure,
  type VoiceCallRecap,
  type VoiceCallServerEvent,
  type VoiceCallState,
  type VoiceCallTranscriptDraft,
} from './voiceCall.ts';
import {
  voiceCallSendBytes,
  voiceCallSocketBytes,
  type VoiceCallSocket,
  type VoiceCallSocketFactory,
} from './voiceCallSocket.ts';
import {
  createVoiceCallVad,
  VOICE_CALL_VAD_DEFAULTS,
  type VoiceCallVad,
  type VoiceCallVadConfig,
} from './voiceCallVad.ts';

const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

export type VoiceCallServerApi = {
  open(input: {
    readonly conversation: string;
    readonly language: string | null;
  }): Promise<VoiceCallOpenResult>;
  close(call: string): Promise<void>;
  interrupt(call: string, turn: number): Promise<void>;
};

export type VoiceCallSessionDeps = {
  readonly api: VoiceCallServerApi;
  readonly hasFeature: (feature: string) => boolean;
  readonly isConnected: () => boolean;
  readonly serverUrl: () => string | null;
  readonly headers: () => Record<string, string> | undefined;
  readonly language: () => string | null;
  readonly capture: VoiceCaptureApi | null;
  readonly output: () => SpeechOutput | null;
  readonly openSocket: VoiceCallSocketFactory;
  readonly now?: () => number;
  readonly connectTimeoutMs?: number;
  readonly vad?: Partial<VoiceCallVadConfig>;
  readonly onRecap?: (conversation: string, recap: VoiceCallRecap) => void;
};

export type VoiceCallInfo = {
  readonly conversation: string;
  readonly botId: string;
  readonly callId: string | null;
  readonly startedAt?: number;
  readonly ready: boolean;
};

export type VoiceCallSession = {
  getState(): VoiceCallState;
  getCall(): VoiceCallInfo | null;
  subscribe(listener: () => void): () => void;
  start(input: {
    readonly conversation: string;
    readonly botId: string;
    readonly team?: boolean;
  }): Promise<void>;
  end(): Promise<void>;
  mute(muted: boolean): void;
  toggleMute(): void;
  retry(): Promise<void>;
  connectionLost(): void;
};

type OpenOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly failure: VoiceCallFailure };

type StopSignal = {
  readonly promise: Promise<void>;
  resolve(): void;
};

type CallMeta = {
  readonly conversation: string;
  readonly botId: string;
  readonly team: boolean;
  callId: string | null;
  readonly startedAt: number;
  ready: boolean;
  transcript: VoiceCallTranscriptDraft;
  recapEmitted: boolean;
};

type RunContext = {
  readonly run: number;
  readonly meta: CallMeta;
  socket: VoiceCallSocket | null;
  callId: string | null;
  ready: boolean;
  closed: boolean;
  opening: { readonly settle: (outcome: OpenOutcome) => void } | null;
  connectTimer: ReturnType<typeof setTimeout> | null;
  recording: { stop(): Promise<void> } | null;
  playback: SpeechPlayback | null;
  readonly vad: VoiceCallVad;
  vadCarryBytes: number;
  turnOpen: boolean;
  newestStarted: number;
  newestInterrupted: number;
  readonly speechRates: Map<number, number>;
  readonly uncommitted: Set<number>;
  readonly unfinished: Set<number>;
  workingWait: symbol | null;
  turnStop: StopSignal;
  readonly nextSeq: Map<number, number>;
  micPending: Uint8Array;
  micTurn: number | null;
  teardownPromise: Promise<void> | null;
};

type InternalServerEvent =
  | VoiceCallServerEvent
  | { readonly kind: 'speech-audio'; readonly turn: number; readonly audio: Uint8Array };

function createStopSignal(): StopSignal {
  let finish: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let done = false;
  return {
    promise,
    resolve() {
      if (done) return;
      done = true;
      finish();
    },
  };
}

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  if (left.byteLength === 0) return right.slice();
  if (right.byteLength === 0) return left.slice();
  const out = new Uint8Array(left.byteLength + right.byteLength);
  out.set(left, 0);
  out.set(right, left.byteLength);
  return out;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function requestErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

function looksDisconnected(message: string): boolean {
  return /not connected|disconnected|offline|connection (?:lost|closed)/i.test(message);
}

function openFailure(error: unknown): VoiceCallFailure {
  const code = requestErrorCode(error);
  const message = errorMessage(error);
  if (code === 'unknown_method' || code === 'outdated') return { kind: 'outdated' };
  if (code === 'offline' || (code === 'unavailable' && looksDisconnected(message))) {
    return { kind: 'disconnected', error: message };
  }
  return { kind: 'failed', error: message };
}

export function createVoiceCallSession(deps: VoiceCallSessionDeps): VoiceCallSession {
  const clock = deps.now ?? Date.now;
  const vadConfig: VoiceCallVadConfig = { ...VOICE_CALL_VAD_DEFAULTS, ...deps.vad };
  const vadFrameBytes =
    Math.max(1, Math.round((vadConfig.sampleRate * vadConfig.frameMs) / 1_000)) * 2;
  const connectTimeoutMs = deps.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const listeners = new Set<() => void>();
  const knownCalls = new Set<string>();
  let state: VoiceCallState = VOICE_CALL_IDLE;
  let currentRun: RunContext | null = null;
  let currentMeta: CallMeta | null = null;

  function emit(): void {
    for (const listener of listeners) listener();
  }

  function dispatch(event: VoiceCallEvent): boolean {
    const before = state;
    const next = voiceCallReducer(state, event);
    if (next === before) return false;
    state = next;
    syncVadMode();
    emit();
    return true;
  }

  function syncVadMode(): void {
    const ctx = currentRun;
    if (!ctx || state.phase === 'idle') return;
    ctx.vad.setMode(state.phase === 'speaking' ? 'barge-in' : 'listen');
  }

  function turnCurrent(ctx: RunContext, turn: number): boolean {
    return currentRun === ctx && state.phase !== 'idle' && state.turn === turn;
  }

  function floor(ctx: RunContext): number {
    return Math.max(ctx.newestStarted, ctx.newestInterrupted);
  }

  function markAnswered(ctx: RunContext, turn: number): void {
    ctx.uncommitted.delete(turn);
  }

  function stopPlayback(ctx: RunContext): void {
    const playback = ctx.playback;
    ctx.playback = null;
    try {
      playback?.stop();
    } catch {
      return;
    }
  }

  function ensurePlayback(ctx: RunContext): SpeechPlayback {
    if (ctx.playback) return ctx.playback;
    const output = deps.output();
    if (!output) throw new Error('Audio playback is not available.');
    ctx.playback = output.open();
    return ctx.playback;
  }

  function clearMicPending(ctx: RunContext): void {
    ctx.micPending = new Uint8Array(0);
    ctx.micTurn = null;
  }

  function settleOpen(ctx: RunContext, outcome: OpenOutcome): void {
    if (ctx.connectTimer !== null) {
      clearTimeout(ctx.connectTimer);
      ctx.connectTimer = null;
    }
    const opening = ctx.opening;
    ctx.opening = null;
    opening?.settle(outcome);
  }

  function teardown(ctx: RunContext): Promise<void> {
    if (ctx.teardownPromise) return ctx.teardownPromise;
    ctx.closed = true;
    ctx.turnOpen = false;
    ctx.turnStop.resolve();
    settleOpen(ctx, { ok: false, failure: { kind: 'failed', error: 'The call is closed.' } });
    ctx.teardownPromise = (async () => {
      const recording = ctx.recording;
      ctx.recording = null;
      if (recording) await recording.stop().catch(() => undefined);
      stopPlayback(ctx);
      clearMicPending(ctx);
      const socket = ctx.socket;
      ctx.socket = null;
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        try {
          socket.close(1000);
        } catch {
          void 0;
        }
      }
      const callId = ctx.callId;
      if (callId) {
        try {
          await deps.api.close(callId);
          knownCalls.delete(callId);
        } catch {
          void 0;
        }
      }
    })();
    return ctx.teardownPromise;
  }

  function failRun(ctx: RunContext, failure: VoiceCallFailure): void {
    if (currentRun !== ctx || state.phase === 'idle') return;
    currentRun = null;
    ctx.turnOpen = false;
    ctx.turnStop.resolve();
    stopPlayback(ctx);
    clearMicPending(ctx);
    dispatch({ type: 'failed', run: ctx.run, failure });
    emit();
    void teardown(ctx);
  }

  function finishRecap(meta: CallMeta): void {
    if (!meta.ready || meta.recapEmitted || meta.callId === null) return;
    meta.recapEmitted = true;
    const endedAt = clock();
    const recap = buildVoiceCallRecap({
      callId: meta.callId,
      startedAt: meta.startedAt,
      endedAt,
      transcript: voiceCallTranscriptEntries(meta.transcript, endedAt),
    });
    deps.onRecap?.(meta.conversation, recap);
  }

  function sendControl(ctx: RunContext, frame: VoiceCallClientFrame): void {
    if (ctx.closed || !ctx.ready) return;
    const socket = ctx.socket;
    if (!socket) return;
    try {
      socket.send(JSON.stringify(frame));
    } catch (error) {
      failRun(ctx, { kind: 'send-failed', error: errorMessage(error) });
    }
  }

  function emitMicFrame(ctx: RunContext, turn: number, audio: Uint8Array): void {
    if (ctx.closed || !ctx.ready) return;
    const socket = ctx.socket;
    if (!socket) return;
    const seq = ctx.nextSeq.get(turn) ?? 0;
    let frame: Uint8Array;
    try {
      frame = encodeVoiceCallAudioFrame({
        kind: VOICE_CALL_AUDIO_KIND_MICROPHONE,
        turn,
        seq,
        audio,
      });
    } catch {
      return;
    }
    try {
      socket.send(voiceCallSendBytes(frame));
      ctx.nextSeq.set(turn, seq + 1);
    } catch (error) {
      failRun(ctx, { kind: 'send-failed', error: errorMessage(error) });
    }
  }

  function flushMic(ctx: RunContext): void {
    const pending = ctx.micPending;
    const turn = ctx.micTurn;
    if (pending.byteLength === 0 || turn === null) return;
    ctx.micPending = new Uint8Array(0);
    emitMicFrame(ctx, turn, pending);
  }

  function pushMicAudio(ctx: RunContext, turn: number, audio: Uint8Array): void {
    if (ctx.closed || audio.byteLength === 0) return;
    if (ctx.micTurn !== turn) {
      if (ctx.micTurn !== null) flushMic(ctx);
      ctx.micTurn = turn;
    }
    let data = concatBytes(ctx.micPending, audio);
    while (data.byteLength >= VOICE_CALL_MIC_FRAME_BYTES) {
      const frame = data.slice(0, VOICE_CALL_MIC_FRAME_BYTES);
      data = data.slice(VOICE_CALL_MIC_FRAME_BYTES);
      emitMicFrame(ctx, turn, frame);
    }
    ctx.micPending = data;
  }

  function interruptTurn(ctx: RunContext, turn: number): void {
    ctx.newestInterrupted = Math.max(ctx.newestInterrupted, turn);
    const callId = ctx.callId;
    if (!callId) return;
    void deps.api.interrupt(callId, turn).catch(() => undefined);
  }

  function startNewTurn(ctx: RunContext, turn: number, audio: Uint8Array): void {
    clearMicPending(ctx);
    ctx.unfinished.add(turn);
    ctx.uncommitted.add(turn);
    ctx.turnOpen = true;
    ctx.newestStarted = Math.max(ctx.newestStarted, turn);
    sendControl(ctx, { type: 'turn.start', turn });
    pushMicAudio(ctx, turn, audio);
  }

  function showWorkingAfterPlayback(ctx: RunContext, turn: number): void {
    const wait = Symbol('working');
    ctx.workingWait = wait;
    const drained = ctx.playback
      ? Promise.race([ctx.playback.drain(), ctx.turnStop.promise])
      : Promise.resolve();
    void drained
      .then(() => {
        if (ctx.workingWait !== wait || !turnCurrent(ctx, turn)) return;
        ctx.workingWait = null;
        dispatch({ type: 'working', run: ctx.run, turn });
      })
      .catch(() => undefined);
  }

  function handlePhase(ctx: RunContext, event: Extract<VoiceCallServerEvent, { kind: 'phase' }>): void {
    if (!turnCurrent(ctx, event.turn)) return;
    ctx.workingWait = null;
    if (event.phase === 'speaking') {
      markAnswered(ctx, event.turn);
      dispatch({ type: 'speaking', run: ctx.run, turn: event.turn });
    } else if (event.phase === 'working') {
      markAnswered(ctx, event.turn);
      showWorkingAfterPlayback(ctx, event.turn);
    }
  }

  function handleSpeechAudio(
    ctx: RunContext,
    event: Extract<InternalServerEvent, { kind: 'speech-audio' }>,
  ): void {
    if (!turnCurrent(ctx, event.turn)) return;
    const rate = ctx.speechRates.get(event.turn);
    if (rate === undefined) return;
    markAnswered(ctx, event.turn);
    if (event.audio.byteLength === 0) return;
    let playback: SpeechPlayback;
    try {
      playback = ensurePlayback(ctx);
      const pending = playback.play(event.audio, rate);
      if (pending && typeof pending.then === 'function') {
        void pending.catch((error: unknown) => {
          if (currentRun === ctx && state.phase !== 'idle' && state.failure === null) {
            failRun(ctx, { kind: 'tts-failed', error: errorMessage(error) });
          }
        });
      }
    } catch (error) {
      failRun(ctx, { kind: 'tts-failed', error: errorMessage(error) });
      return;
    }
    if (state.phase === 'thinking' || state.phase === 'listening' || state.phase === 'working') {
      dispatch({ type: 'speaking', run: ctx.run, turn: event.turn });
    }
  }

  function handleSpeechEnd(ctx: RunContext, event: Extract<VoiceCallServerEvent, { kind: 'speech-end' }>): void {
    if (!turnCurrent(ctx, event.turn)) return;
    const playback = ctx.playback;
    if (!playback) return;
    const stop = ctx.turnStop.promise;
    void Promise.race([playback.drain(), stop]).catch(() => undefined);
  }

  function finishTurnDone(
    ctx: RunContext,
    event: Extract<VoiceCallServerEvent, { kind: 'turn-done' }>,
    stop: StopSignal,
  ): void {
    const playback = ctx.playback;
    const drained = playback ? Promise.race([playback.drain(), stop.promise]) : Promise.resolve();
    void drained
      .then(() => {
        if (currentRun !== ctx || state.phase === 'idle' || state.run !== ctx.run) return;
        if (ctx.turnStop !== stop || state.turn !== event.turn) return;
        dispatch({
          type: 'reply-done',
          run: ctx.run,
          turn: event.turn,
          waitingFor: event.waitingFor,
        });
      })
      .catch(() => undefined);
  }

  function handleTurnDone(
    ctx: RunContext,
    event: Extract<VoiceCallServerEvent, { kind: 'turn-done' }>,
  ): void {
    if (currentRun !== ctx || state.phase === 'idle' || state.run !== ctx.run) return;
    ctx.unfinished.delete(event.turn);
    if (event.mergedInto !== undefined) {
      ctx.uncommitted.delete(event.turn);
      return;
    }
    ctx.uncommitted.delete(event.turn);
    if (event.turn !== state.turn) {
      dispatch({
        type: 'waiting',
        run: ctx.run,
        turn: event.turn,
        waitingFor: event.waitingFor,
      });
      return;
    }
    ctx.workingWait = null;
    finishTurnDone(ctx, event, ctx.turnStop);
  }

  function handleError(ctx: RunContext, event: Extract<VoiceCallServerEvent, { kind: 'error' }>): void {
    const failure = voiceCallFailureFromErrorCode(event.code, event.message);
    if (event.fatal) {
      failRun(ctx, failure);
      return;
    }
    if (state.phase === 'idle' || state.phase === 'starting') return;
    if (event.turn !== null && event.turn !== state.turn) return;
    dispatch({
      type: 'turn-error',
      run: ctx.run,
      turn: event.turn ?? state.turn,
      failure,
    });
  }

  function handleServerEvent(ctx: RunContext, event: InternalServerEvent): void {
    if (currentRun !== ctx) return;
    switch (event.kind) {
      case 'phase':
        handlePhase(ctx, event);
        return;
      case 'transcript': {
        ctx.meta.transcript = applyVoiceCallTranscript(
          ctx.meta.transcript,
          { type: 'transcript', turn: event.turn, text: event.text, final: event.final },
          clock(),
        );
        if (!turnCurrent(ctx, event.turn)) return;
        if (event.final) {
          dispatch({ type: 'transcript', run: ctx.run, turn: event.turn, text: event.text });
        } else {
          dispatch({ type: 'partial', run: ctx.run, turn: event.turn, text: event.text });
        }
        return;
      }
      case 'reply':
        markAnswered(ctx, event.turn);
        ctx.meta.transcript = applyVoiceCallTranscript(
          ctx.meta.transcript,
          { type: 'reply', turn: event.turn, text: event.text },
          clock(),
        );
        if (turnCurrent(ctx, event.turn)) {
          dispatch({ type: 'reply', run: ctx.run, turn: event.turn, text: event.text });
        }
        return;
      case 'reply-reset':
        markAnswered(ctx, event.turn);
        ctx.meta.transcript = applyVoiceCallTranscript(
          ctx.meta.transcript,
          { type: 'reply-reset', turn: event.turn },
          clock(),
        );
        if (turnCurrent(ctx, event.turn)) {
          dispatch({ type: 'reply-reset', run: ctx.run, turn: event.turn });
        }
        return;
      case 'speech-start':
        markAnswered(ctx, event.turn);
        ctx.speechRates.set(event.turn, event.rate);
        return;
      case 'speech-audio':
        handleSpeechAudio(ctx, event);
        return;
      case 'speech-end':
        handleSpeechEnd(ctx, event);
        return;
      case 'turn-done':
        ctx.meta.transcript = applyVoiceCallTranscript(
          ctx.meta.transcript,
          {
            type: 'turn-done',
            turn: event.turn,
            ...(event.mergedInto === undefined ? {} : { mergedInto: event.mergedInto }),
          },
          clock(),
        );
        handleTurnDone(ctx, event);
        return;
      case 'error':
        handleError(ctx, event);
        return;
      case 'fallback':
        dispatch({
          type: 'fallback',
          run: ctx.run,
          reason: event.reason,
          message: event.message,
        });
        return;
    }
  }

  function protocolError(ctx: RunContext, message: string): void {
    if (ctx.closed) return;
    if (!ctx.ready) {
      settleOpen(ctx, { ok: false, failure: { kind: 'failed', error: message } });
      return;
    }
    failRun(ctx, { kind: 'failed', error: message });
  }

  function handleText(ctx: RunContext, text: string): void {
    const json = parseJson(text);
    if (!json.ok) {
      protocolError(ctx, 'The server sent a malformed control frame.');
      return;
    }
    const parsed = parseVoiceCallServerFrame(json.value);
    if (!parsed.ok) {
      protocolError(ctx, 'The server sent a malformed control frame.');
      return;
    }
    const frame: VoiceCallServerFrame = parsed.value;
    if (!ctx.ready) {
      if (frame.type === 'ready') {
        if (frame.call !== ctx.callId) {
          protocolError(ctx, 'The server opened a different call.');
          return;
        }
        ctx.ready = true;
        ctx.meta.ready = true;
        emit();
        settleOpen(ctx, { ok: true });
        return;
      }
      if (frame.type === 'error' && frame.fatal) {
        settleOpen(ctx, {
          ok: false,
          failure: voiceCallFailureFromErrorCode(frame.code, frame.message),
        });
        return;
      }
      protocolError(ctx, 'The server sent an unexpected frame before the call was ready.');
      return;
    }
    if (frame.type === 'ready') return;
    const event = mapVoiceCallServerFrame(frame);
    if (event === null) return;
    handleServerEvent(ctx, event);
  }

  function handleBinary(ctx: RunContext, bytes: Uint8Array): void {
    const decoded = decodeVoiceCallAudioFrame(bytes);
    if (!decoded.ok || decoded.value.kind !== VOICE_CALL_AUDIO_KIND_SPEECH) {
      protocolError(ctx, 'The server sent a malformed audio frame.');
      return;
    }
    if (!ctx.ready) return;
    if (decoded.value.turn < floor(ctx)) return;
    handleServerEvent(ctx, {
      kind: 'speech-audio',
      turn: decoded.value.turn,
      audio: decoded.value.audio,
    });
  }

  function handleSocketMessage(ctx: RunContext, socket: VoiceCallSocket, data: unknown): void {
    if (ctx.closed || ctx.socket !== socket) return;
    if (typeof data === 'string') {
      handleText(ctx, data);
      return;
    }
    const bytes = voiceCallSocketBytes(data as ArrayBuffer | ArrayBufferView);
    if (bytes !== null) {
      handleBinary(ctx, bytes);
      return;
    }
    protocolError(ctx, 'The server sent a malformed control frame.');
  }

  function handleSocketClose(ctx: RunContext, socket: VoiceCallSocket, code: number, reason: string): void {
    if (ctx.closed || ctx.socket !== socket) return;
    ctx.socket = null;
    if (!ctx.ready) {
      settleOpen(ctx, {
        ok: false,
        failure: {
          kind: 'failed',
          error: reason || `The voice call closed (${String(code)}).`,
        },
      });
      return;
    }
    failRun(ctx, { kind: 'disconnected', error: VOICE_CALL_DISCONNECTED_ERROR });
  }

  function connectSocket(ctx: RunContext, url: string): Promise<OpenOutcome> {
    return new Promise<OpenOutcome>((resolve) => {
      ctx.opening = { settle: resolve };
      let socket: VoiceCallSocket;
      try {
        socket = deps.openSocket(url, deps.headers());
      } catch (error) {
        settleOpen(ctx, { ok: false, failure: { kind: 'failed', error: errorMessage(error) } });
        return;
      }
      ctx.socket = socket;
      ctx.connectTimer = setTimeout(() => {
        if (ctx.ready || ctx.closed) return;
        settleOpen(ctx, {
          ok: false,
          failure: { kind: 'failed', error: 'The voice call did not become ready.' },
        });
      }, connectTimeoutMs);
      socket.onmessage = (event) => handleSocketMessage(ctx, socket, event.data);
      socket.onerror = () => {
        if (!ctx.ready && !ctx.closed && ctx.socket === socket) {
          settleOpen(ctx, { ok: false, failure: { kind: 'failed', error: 'Could not open the voice call.' } });
        }
      };
      socket.onclose = (event) => handleSocketClose(ctx, socket, event.code, event.reason);
    });
  }

  async function closeKnownCalls(ctx: RunContext): Promise<void> {
    const known = [...knownCalls];
    if (ctx.callId && !known.includes(ctx.callId)) known.push(ctx.callId);
    for (const callId of known) {
      try {
        await deps.api.close(callId);
        knownCalls.delete(callId);
      } catch {
        continue;
      }
    }
  }

  async function establish(ctx: RunContext, allowRetry: boolean): Promise<OpenOutcome> {
    if (ctx.closed) return { ok: false, failure: { kind: 'failed', error: 'The call is closed.' } };
    if (!deps.isConnected()) {
      return { ok: false, failure: { kind: 'disconnected', error: VOICE_CALL_DISCONNECTED_ERROR } };
    }
    if (!deps.hasFeature(VOICE_CALL_FEATURE)) return { ok: false, failure: { kind: 'outdated' } };
    if (ctx.meta.team && !deps.hasFeature(VOICE_CALL_TEAM_FEATURE)) {
      return { ok: false, failure: { kind: 'outdated' } };
    }
    let opened: VoiceCallOpenResult;
    try {
      opened = await deps.api.open({
        conversation: ctx.meta.conversation,
        language: deps.language(),
      });
    } catch (error) {
      if (requestErrorCode(error) === 'conflict' && allowRetry) {
        if (ctx.closed) return { ok: false, failure: { kind: 'failed', error: 'The call is closed.' } };
        await closeKnownCalls(ctx);
        if (ctx.closed) return { ok: false, failure: { kind: 'failed', error: 'The call is closed.' } };
        return establish(ctx, false);
      }
      return { ok: false, failure: openFailure(error) };
    }
    if (ctx.closed) {
      await deps.api.close(opened.call).catch(() => undefined);
      return { ok: false, failure: { kind: 'failed', error: 'The call is closed.' } };
    }
    ctx.callId = opened.call;
    ctx.meta.callId = opened.call;
    knownCalls.add(opened.call);
    emit();
    const base = deps.serverUrl();
    if (base === null) {
      return { ok: false, failure: { kind: 'disconnected', error: VOICE_CALL_DISCONNECTED_ERROR } };
    }
    let url: string;
    try {
      url = voiceCallSocketUrl(base, opened.path);
    } catch {
      return { ok: false, failure: { kind: 'failed', error: 'Could not open the voice call.' } };
    }
    return connectSocket(ctx, url);
  }

  function handleVadStart(ctx: RunContext, audio: Uint8Array): void {
    if (currentRun !== ctx || state.phase === 'idle' || state.muted) return;
    if (state.phase === 'listening') {
      const oldTurn = state.turn;
      const turn = oldTurn + 1;
      if (!dispatch({ type: 'utterance', run: ctx.run, turn })) return;
      ctx.turnStop.resolve();
      ctx.turnStop = createStopSignal();
      if (ctx.unfinished.has(oldTurn)) {
        stopPlayback(ctx);
        interruptTurn(ctx, oldTurn);
      }
      startNewTurn(ctx, turn, audio);
      return;
    }
    if (state.phase !== 'thinking' && state.phase !== 'speaking' && state.phase !== 'working') {
      return;
    }
    const oldTurn = state.turn;
    const turn = oldTurn + 1;
    ctx.turnStop.resolve();
    ctx.turnStop = createStopSignal();
    stopPlayback(ctx);
    interruptTurn(ctx, oldTurn);
    if (!dispatch({ type: 'barge-in', run: ctx.run, turn })) return;
    startNewTurn(ctx, turn, audio);
  }

  function handleSpeechEndVad(ctx: RunContext): void {
    if (currentRun !== ctx || state.muted) return;
    if (state.phase !== 'listening') return;
    if (!ctx.turnOpen) return;
    const turn = state.turn;
    ctx.turnOpen = false;
    const ended = dispatch({ type: 'end-of-speech', run: ctx.run, turn });
    if (!ended) return;
    flushMic(ctx);
    sendControl(ctx, { type: 'turn.end', turn });
  }

  function onAudio(ctx: RunContext, chunk: Uint8Array): void {
    if (currentRun !== ctx || state.phase === 'idle' || state.phase === 'starting') return;
    if (state.muted || chunk.byteLength === 0) return;
    ctx.vadCarryBytes = (ctx.vadCarryBytes + chunk.byteLength) % vadFrameBytes;
    const events = ctx.vad.push(chunk);
    for (const event of events) {
      if (event.type === 'start') {
        handleVadStart(ctx, event.audio);
      } else if (event.type === 'audio') {
        if (ctx.turnOpen && state.phase === 'listening' && event.audio.byteLength > 0) {
          pushMicAudio(ctx, state.turn, event.audio);
        }
      } else {
        handleSpeechEndVad(ctx);
      }
    }
  }

  function makeMeta(conversation: string, botId: string, team: boolean, at: number): CallMeta {
    return {
      conversation,
      botId,
      team,
      callId: null,
      startedAt: at,
      ready: false,
      transcript: EMPTY_VOICE_CALL_TRANSCRIPT,
      recapEmitted: false,
    };
  }

  async function start(input: {
    readonly conversation: string;
    readonly botId: string;
    readonly team?: boolean;
  }): Promise<void> {
    if (state.phase !== 'idle') return;
    const at = clock();
    const meta = makeMeta(input.conversation, input.botId, input.team === true, at);
    currentMeta = meta;
    if (!dispatch({ type: 'start', at })) return;
    const runId = state.run;
    if (
      !deps.hasFeature(VOICE_CALL_FEATURE) ||
      (meta.team && !deps.hasFeature(VOICE_CALL_TEAM_FEATURE))
    ) {
      dispatch({ type: 'failed', run: runId, failure: { kind: 'outdated' } });
      return;
    }
    if (!deps.isConnected()) {
      dispatch({
        type: 'failed',
        run: runId,
        failure: { kind: 'disconnected', error: VOICE_CALL_DISCONNECTED_ERROR },
      });
      return;
    }
    const capture = deps.capture;
    if (!capture) {
      dispatch({ type: 'failed', run: runId, failure: { kind: 'microphone' } });
      return;
    }
    const ctx: RunContext = {
      run: runId,
      meta,
      socket: null,
      callId: null,
      ready: false,
      closed: false,
      opening: null,
      connectTimer: null,
      recording: null,
      playback: null,
      vad: createVoiceCallVad(deps.vad),
      vadCarryBytes: 0,
      turnOpen: false,
      newestStarted: -1,
      newestInterrupted: -1,
      speechRates: new Map(),
      uncommitted: new Set(),
      unfinished: new Set(),
      workingWait: null,
      turnStop: createStopSignal(),
      nextSeq: new Map(),
      micPending: new Uint8Array(0),
      micTurn: null,
      teardownPromise: null,
    };
    currentRun = ctx;
    const opened = await establish(ctx, true);
    if (currentRun !== ctx) return;
    if (!opened.ok) {
      failRun(ctx, opened.failure);
      return;
    }
    let recording: { stop(): Promise<void> };
    try {
      recording = await capture.start((chunk) => onAudio(ctx, chunk));
    } catch (error) {
      if (currentRun !== ctx) return;
      failRun(
        ctx,
        isPermissionError(error)
          ? { kind: 'microphone' }
          : { kind: 'failed', error: errorMessage(error) },
      );
      return;
    }
    if (currentRun !== ctx) {
      void recording.stop().catch(() => undefined);
      return;
    }
    ctx.recording = recording;
    dispatch({ type: 'started', run: runId });
  }

  async function end(): Promise<void> {
    if (state.phase === 'idle') {
      const hadFailure = state.failure !== null;
      if (!hadFailure) return;
      const meta = currentMeta;
      currentMeta = null;
      if (meta) finishRecap(meta);
      dispatch({ type: 'end' });
      emit();
      return;
    }
    const ctx = currentRun;
    currentRun = null;
    if (!ctx) {
      dispatch({ type: 'end' });
      return;
    }
    ctx.turnOpen = false;
    ctx.turnStop.resolve();
    stopPlayback(ctx);
    clearMicPending(ctx);
    const meta = ctx.meta;
    currentMeta = null;
    dispatch({ type: 'end' });
    finishRecap(meta);
    emit();
    await teardown(ctx);
  }

  function mute(muted: boolean): void {
    const ctx = currentRun;
    if (!ctx || state.phase === 'idle' || state.run !== ctx.run) return;
    if (state.muted === muted) return;
    if (!dispatch({ type: 'mute', run: ctx.run, muted })) return;
    ctx.vad.reset();
    ctx.vadCarryBytes = 0;
    clearMicPending(ctx);
    if (!muted) return;
    const turns = [...ctx.uncommitted].sort((left, right) => left - right);
    for (const turn of turns) {
      sendControl(ctx, { type: 'turn.cancel', turn });
      ctx.meta.transcript = applyVoiceCallTranscript(
        ctx.meta.transcript,
        { type: 'turn-cancelled', turn },
        clock(),
      );
    }
    if (ctx.uncommitted.has(state.turn)) ctx.turnOpen = false;
    if (
      ctx.uncommitted.has(state.turn) &&
      (state.phase === 'listening' || state.phase === 'thinking')
    ) {
      ctx.turnOpen = false;
      dispatch({ type: 'utterance-cancelled', run: ctx.run, turn: state.turn });
    }
  }

  async function retry(): Promise<void> {
    if (state.phase !== 'idle' || state.failure === null) return;
    const meta = currentMeta;
    if (!meta) return;
    await start({
      conversation: meta.conversation,
      botId: meta.botId,
      ...(meta.team ? { team: true } : {}),
    });
  }

  function connectionLost(): void {
    const ctx = currentRun;
    if (ctx) {
      failRun(ctx, { kind: 'disconnected', error: VOICE_CALL_DISCONNECTED_ERROR });
      return;
    }
    if (state.phase !== 'idle') {
      dispatch({
        type: 'failed',
        run: state.run,
        failure: { kind: 'disconnected', error: VOICE_CALL_DISCONNECTED_ERROR },
      });
    }
  }

  return {
    getState: () => state,
    getCall: () => {
      if (!currentMeta) return null;
      return {
        conversation: currentMeta.conversation,
        botId: currentMeta.botId,
        callId: currentMeta.callId,
        startedAt: currentMeta.startedAt,
        ready: currentMeta.ready,
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start,
    end,
    mute,
    toggleMute: () => mute(!state.muted),
    retry,
    connectionLost,
  };
}
