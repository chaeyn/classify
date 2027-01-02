/// <reference types="node" />
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!context.parentURL || !specifier.startsWith('.')) return nextResolve(specifier, context);
    const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
    if (specifier.endsWith('.js')) {
      const candidate = `${base.slice(0, -3)}.ts`;
      if (existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
      return nextResolve(specifier, context);
    }
    if (existsSync(`${base}.ts`)) return nextResolve(pathToFileURL(`${base}.ts`).href, context);
    const index = path.join(base, 'index.ts');
    if (existsSync(index)) return nextResolve(pathToFileURL(index).href, context);
    return nextResolve(specifier, context);
  },
});

const protocol = await import('../protocol/index.ts');
const { createVoiceCallSession } = await import('./voiceCallSession.ts');
const { VOICE_CALL_DISCONNECTED_ERROR, formatVoiceCallElapsed } = await import('./voiceCall.ts');

type VoiceCallServerApi = import('./voiceCallSession.ts').VoiceCallServerApi;
type VoiceCallSocket = import('./voiceCallSocket.ts').VoiceCallSocket;
type VoiceCaptureApi = import('./voiceInput.ts').VoiceCaptureApi;
type SpeechPlayback = import('./readAloud.ts').SpeechPlayback;
type SpeechOutput = import('./readAloud.ts').SpeechOutput;
type VoiceCallOpenResult = import('../protocol').VoiceCallOpenResult;

const FRAME_BYTES = 640;

const flush = async (rounds = 6) => {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

function pcm(frames: number, amplitude: number): Uint8Array {
  const out = new Uint8Array(frames * FRAME_BYTES);
  const view = new DataView(out.buffer);
  const sample = Math.round(amplitude * 0x7fff);
  for (let index = 0; index < out.byteLength / 2; index += 1) {
    view.setInt16(index * 2, sample, true);
  }
  return out;
}

const loud = (frames: number) => pcm(frames, 0.5);
const silence = (frames: number) => pcm(frames, 0);

function conflictError(): Error {
  return Object.assign(new Error('conflict'), { code: 'conflict' });
}

type FakeSocket = VoiceCallSocket & {
  url: string;
  headers: Record<string, string> | undefined;
  sentText: string[];
  sentBinary: Uint8Array[];
  closed: boolean;
  receive(data: string | Uint8Array | ArrayBuffer): void;
};

function createFakeSocket(): FakeSocket {
  const socket: FakeSocket = {
    url: '',
    headers: undefined,
    binaryType: undefined,
    sentText: [],
    sentBinary: [],
    closed: false,
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send(data) {
      if (typeof data === 'string') socket.sentText.push(data);
      else socket.sentBinary.push(new Uint8Array(data));
    },
    close() {
      socket.closed = true;
    },
    receive(data) {
      if (typeof data === 'string') {
        socket.onmessage?.({ data });
        return;
      }
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      socket.onmessage?.({ data: bytes.slice().buffer });
    },
  };
  return socket;
}

function createHarness(options: {
  readonly hasFeature?: boolean | readonly string[] | ((feature: string) => boolean);
  readonly connected?: boolean;
  readonly open?: (
    input: { readonly conversation: string; readonly language: string | null },
    attempt: number,
  ) => Promise<VoiceCallOpenResult> | VoiceCallOpenResult;
  readonly close?: (call: string) => Promise<void> | void;
  readonly interrupt?: (call: string, turn: number) => Promise<void> | void;
  readonly noCapture?: boolean;
  readonly language?: string | null;
} = {}) {
  let now = 1_000;
  let callSeq = 0;
  const calls = {
    open: [] as { conversation: string; language: string | null }[],
    close: [] as string[],
    interrupt: [] as { call: string; turn: number }[],
  };
  const openedIds: string[] = [];
  const defaultOpen = (): VoiceCallOpenResult => {
    callSeq += 1;
    return {
      call: `call-${callSeq}`,
      ticket: `ticket-${callSeq}`,
      path: `/voice/call/ticket-${callSeq}`,
      expiresAt: '2027-01-02T00:00:00.000Z',
    };
  };
  const api: VoiceCallServerApi = {
    async open(input) {
      calls.open.push(input);
      const result = options.open ? await options.open(input, calls.open.length) : defaultOpen();
      openedIds.push(result.call);
      return result;
    },
    async close(call) {
      calls.close.push(call);
      if (options.close) await options.close(call);
    },
    async interrupt(call, turn) {
      calls.interrupt.push({ call, turn });
      if (options.interrupt) await options.interrupt(call, turn);
    },
  };

  let listener: ((chunk: Uint8Array) => void) | null = null;
  const captureCalls = {
    starts: 0,
    stops: 0,
    startError: null as unknown,
  };
  const capture: VoiceCaptureApi | null = options.noCapture
    ? null
    : {
        async start(onAudio) {
          captureCalls.starts += 1;
          if (captureCalls.startError) throw captureCalls.startError;
          listener = onAudio;
          return {
            stop: async () => {
              captureCalls.stops += 1;
              if (listener === onAudio) listener = null;
            },
          };
        },
      };
  const feed = (bytes: Uint8Array) => {
    listener?.(bytes);
  };

  const playbackCalls = {
    opens: 0,
    plays: [] as { audio: Uint8Array; rate: number }[],
    drains: 0,
    stops: 0,
  };
  let pending: Promise<void> = Promise.resolve();
  let resolvePending: (() => void) | null = null;
  const playback: SpeechPlayback = {
    play(audio, rate) {
      playbackCalls.plays.push({ audio: audio.slice(), rate });
      return Promise.resolve();
    },
    drain() {
      playbackCalls.drains += 1;
      return pending;
    },
    stop() {
      playbackCalls.stops += 1;
      resolvePending?.();
      resolvePending = null;
      pending = Promise.resolve();
    },
  };
  const output: SpeechOutput = {
    open() {
      playbackCalls.opens += 1;
      return playback;
    },
  };
  const holdPlayback = () => {
    pending = new Promise<void>((resolve) => {
      resolvePending = resolve;
    });
  };
  const releasePlayback = () => {
    resolvePending?.();
    resolvePending = null;
    pending = Promise.resolve();
  };

  const sockets: FakeSocket[] = [];
  const recaps: { conversation: string; recap: import('./voiceCall.ts').VoiceCallRecap }[] = [];
  const featureOption = options.hasFeature;
  const featureCheck = (feature: string): boolean => {
    if (typeof featureOption === 'function') return featureOption(feature);
    if (typeof featureOption === 'boolean' || featureOption === undefined) {
      return featureOption ?? true;
    }
    return featureOption.includes(feature);
  };
  const session = createVoiceCallSession({
    api,
    hasFeature: featureCheck,
    isConnected: () => options.connected ?? true,
    serverUrl: () => 'wss://classify.example.com',
    headers: () => ({ 'cf-access-token': 'token' }),
    language: () => options.language === undefined ? 'en' : options.language,
    capture,
    output: () => output,
    openSocket: (url, headers) => {
      const socket = createFakeSocket();
      socket.url = url;
      socket.headers = headers;
      sockets.push(socket);
      return socket;
    },
    now: () => now,
    connectTimeoutMs: 50,
    vad: {
      frameMs: 20,
      preRollMs: 40,
      minSpeechMs: 60,
      endSilenceMs: 100,
      bargeInMinSpeechMs: 80,
    },
    onRecap: (conversation, recap) => {
      recaps.push({ conversation, recap });
    },
  });
  return {
    session,
    api,
    calls,
    openedIds,
    sockets,
    capture,
    captureCalls,
    feed,
    output,
    playback,
    playbackCalls,
    holdPlayback,
    releasePlayback,
    recaps,
    clock: {
      now: () => now,
      advance(ms: number) {
        now += ms;
      },
    },
  };
}

type Harness = ReturnType<typeof createHarness>;

async function startReadyCall(harness: Harness): Promise<FakeSocket> {
  const started = harness.session.start({ conversation: 'conv-main', botId: 'bot-main' });
  await flush();
  const socket = harness.sockets[harness.sockets.length - 1];
  assert.ok(socket, 'socket was opened');
  socket.receive(JSON.stringify({
    type: 'ready',
    call: harness.openedIds[harness.openedIds.length - 1],
  }));
  await started;
  await flush();
  return socket;
}

function sendControl(socket: FakeSocket, frame: unknown): void {
  socket.receive(JSON.stringify(frame));
}

function sendSpeechAudio(socket: FakeSocket, turn: number, seq: number, audio: Uint8Array): void {
  socket.receive(
    protocol.encodeVoiceCallAudioFrame({
      kind: protocol.VOICE_CALL_AUDIO_KIND_SPEECH,
      turn,
      seq,
      audio,
    }),
  );
}

function startUtterance(harness: Harness): void {
  harness.feed(loud(12));
}

function endUtterance(harness: Harness): void {
  harness.feed(silence(5));
}

function hasFrame(socket: FakeSocket, frame: Record<string, unknown>): boolean {
  return socket.sentText.some((text) => {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    return Object.entries(frame).every(([key, value]) => parsed[key] === value);
  });
}

test('voice call start is gated on the voice-call feature and connected state', async () => {
  const oldServer = createHarness({ hasFeature: false });
  await oldServer.session.start({ conversation: 'conv-main', botId: 'bot-main' });
  assert.equal(oldServer.calls.open.length, 0);
  assert.equal(oldServer.sockets.length, 0);
  assert.equal(oldServer.captureCalls.starts, 0);
  assert.equal(oldServer.session.getState().phase, 'idle');
  assert.deepEqual(oldServer.session.getState().failure, { kind: 'outdated' });
  assert.deepEqual(oldServer.session.getCall(), {
    conversation: 'conv-main',
    botId: 'bot-main',
    callId: null,
    startedAt: 1_000,
    ready: false,
  });
  await oldServer.session.end();
  assert.equal(oldServer.session.getState().failure, null);
  assert.equal(oldServer.session.getCall(), null);

  const disconnected = createHarness({ connected: false });
  await disconnected.session.start({ conversation: 'conv-main', botId: 'bot-main' });
  assert.equal(disconnected.calls.open.length, 0);
  assert.deepEqual(disconnected.session.getState().failure, {
    kind: 'disconnected',
    error: VOICE_CALL_DISCONNECTED_ERROR,
  });
  assert.equal(disconnected.session.getState().phase, 'idle');

  const noCapture = createHarness({ noCapture: true });
  await noCapture.session.start({ conversation: 'conv-main', botId: 'bot-main' });
  assert.equal(noCapture.calls.open.length, 0);
  assert.deepEqual(noCapture.session.getState().failure, { kind: 'microphone' });
});

test('team calls need voice-call-team and open the team conversation', async () => {
  const oldServer = createHarness({ hasFeature: ['voice-call'] });
  await oldServer.session.start({ conversation: 'team-1', botId: 'leader', team: true });
  assert.equal(oldServer.calls.open.length, 0);
  assert.equal(oldServer.sockets.length, 0);
  assert.deepEqual(oldServer.session.getState().failure, { kind: 'outdated' });
  await oldServer.session.end();

  const started = oldServer.session.start({ conversation: 'main-1', botId: 'writer' });
  await flush();
  oldServer.sockets[0]?.receive(JSON.stringify({ type: 'ready', call: 'call-1' }));
  await started;
  await flush();
  assert.equal(oldServer.calls.open.length, 1);
  assert.deepEqual(oldServer.calls.open[0], { conversation: 'main-1', language: 'en' });
  await oldServer.session.end();

  const team = createHarness({ hasFeature: ['voice-call', 'voice-call-team'] });
  const opening = team.session.start({ conversation: 'team-1', botId: 'leader', team: true });
  await flush();
  const socket = team.sockets[0];
  assert.ok(socket, 'team call opened a socket');
  socket.receive(JSON.stringify({ type: 'ready', call: 'call-1' }));
  await opening;
  await flush();
  assert.deepEqual(team.calls.open[0], { conversation: 'team-1', language: 'en' });
  assert.equal(team.session.getState().phase, 'listening');
  assert.equal(team.session.getCall()?.conversation, 'team-1');
  assert.equal(team.session.getCall()?.botId, 'leader');
  await team.session.end();
});

test('voice call opens the socket, captures a turn, streams audio, and plays speech', async () => {
  const harness = createHarness();
  const socket = await startReadyCall(harness);
  assert.equal(harness.calls.open.length, 1);
  assert.deepEqual(harness.calls.open[0], { conversation: 'conv-main', language: 'en' });
  assert.equal(socket.url, 'wss://classify.example.com/voice/call/ticket-1');
  assert.deepEqual(socket.headers, { 'cf-access-token': 'token' });
  assert.equal(harness.captureCalls.starts, 1);
  assert.equal(harness.session.getState().phase, 'listening');
  assert.equal(harness.session.getCall()?.callId, 'call-1');
  assert.equal(harness.session.getCall()?.ready, true);

  startUtterance(harness);
  await flush();
  assert.equal(hasFrame(socket, { type: 'turn.start', turn: 1 }), true);
  assert.equal(socket.sentBinary.length, 1);
  const first = protocol.decodeVoiceCallAudioFrame(socket.sentBinary[0] as Uint8Array);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.value.kind, protocol.VOICE_CALL_AUDIO_KIND_MICROPHONE);
  assert.equal(first.value.turn, 1);
  assert.equal(first.value.seq, 0);
  assert.equal(first.value.audio.byteLength, 6_400);
  assert.equal(harness.session.getState().turn, 1);
  assert.equal(harness.session.getState().phase, 'listening');

  endUtterance(harness);
  await flush();
  assert.equal(hasFrame(socket, { type: 'turn.end', turn: 1 }), true);
  assert.equal(socket.sentBinary.length, 2);
  const second = protocol.decodeVoiceCallAudioFrame(socket.sentBinary[1] as Uint8Array);
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.value.turn, 1);
  assert.equal(second.value.seq, 1);
  assert.equal(second.value.audio.byteLength, 4_480);
  assert.equal(harness.session.getState().phase, 'thinking');

  sendControl(socket, { type: 'transcript', turn: 1, text: 'hel', final: false });
  assert.equal(harness.session.getState().partial, 'hel');
  sendControl(socket, { type: 'transcript', turn: 1, text: 'hello', final: true });
  assert.equal(harness.session.getState().partial, 'hello');
  sendControl(socket, { type: 'state', turn: 1, phase: 'speaking' });
  assert.equal(harness.session.getState().phase, 'speaking');
  sendControl(socket, { type: 'reply', turn: 1, text: 'Hi ' });
  sendControl(socket, { type: 'reply', turn: 1, text: 'there' });
  assert.equal(harness.session.getState().replyText, 'Hi there');
  sendControl(socket, { type: 'speech.start', turn: 1, rate: 24_000 });
  sendSpeechAudio(socket, 1, 0, new Uint8Array([1, 2, 3, 4]));
  assert.equal(harness.playbackCalls.plays.length, 1);
  assert.deepEqual(harness.playbackCalls.plays[0], {
    audio: new Uint8Array([1, 2, 3, 4]),
    rate: 24_000,
  });
  const drainsBefore = harness.playbackCalls.drains;
  sendControl(socket, { type: 'speech.end', turn: 1 });
  assert.ok(harness.playbackCalls.drains > drainsBefore);
  sendControl(socket, { type: 'turn.done', turn: 1, waitingFor: null });
  await flush();
  assert.equal(harness.session.getState().phase, 'listening');
  assert.equal(harness.session.getState().partial, '');
  assert.equal(harness.session.getState().replyText, undefined);
});

test('working waits for playback to drain and speech.end drains the output', async () => {
  const harness = createHarness();
  const socket = await startReadyCall(harness);
  startUtterance(harness);
  endUtterance(harness);
  await flush();
  sendControl(socket, { type: 'transcript', turn: 1, text: 'hello', final: true });
  sendControl(socket, { type: 'state', turn: 1, phase: 'speaking' });
  sendControl(socket, { type: 'speech.start', turn: 1, rate: 24_000 });
  sendSpeechAudio(socket, 1, 0, new Uint8Array([9, 8]));
  const drainsBefore = harness.playbackCalls.drains;
  sendControl(socket, { type: 'speech.end', turn: 1 });
  assert.ok(harness.playbackCalls.drains > drainsBefore);

  harness.holdPlayback();
  sendControl(socket, { type: 'state', turn: 1, phase: 'working' });
  await flush();
  assert.equal(harness.session.getState().phase, 'speaking');
  harness.releasePlayback();
  await flush();
  assert.equal(harness.session.getState().phase, 'working');

  sendControl(socket, { type: 'turn.done', turn: 1, waitingFor: null });
  await flush();
  assert.equal(harness.session.getState().phase, 'listening');
});

test('mute cancels uncommitted turns, stops microphone frames, and keeps the call open', async () => {
  const harness = createHarness();
  const socket = await startReadyCall(harness);
  startUtterance(harness);
  await flush();
  assert.equal(hasFrame(socket, { type: 'turn.start', turn: 1 }), true);
  assert.equal(socket.sentBinary.length, 1);

  harness.session.mute(true);
  await flush();
  const state = harness.session.getState();
  assert.equal(state.muted, true);
  assert.equal(state.phase, 'listening');
  assert.equal(hasFrame(socket, { type: 'turn.cancel', turn: 1 }), true);
  assert.equal(socket.closed, false);
  assert.equal(harness.calls.close.length, 0);

  const binaryBefore = socket.sentBinary.length;
  const controlBefore = socket.sentText.length;
  harness.feed(loud(12));
  await flush();
  assert.equal(socket.sentBinary.length, binaryBefore);
  assert.equal(socket.sentText.length, controlBefore);

  harness.session.mute(false);
  harness.feed(loud(12));
  await flush();
  assert.equal(hasFrame(socket, { type: 'turn.start', turn: 2 }), true);
  assert.equal(socket.sentBinary.length, binaryBefore + 1);
  const frame = protocol.decodeVoiceCallAudioFrame(
    socket.sentBinary[socket.sentBinary.length - 1] as Uint8Array,
  );
  assert.equal(frame.ok, true);
  if (!frame.ok) return;
  assert.equal(frame.value.turn, 2);
  assert.equal(frame.value.seq, 0);
  assert.equal(harness.session.getState().muted, false);
  assert.equal(harness.session.getState().turn, 2);
});

test('barge-in interrupts the old turn, stops playback, and starts the next turn', async () => {
  const harness = createHarness();
  const socket = await startReadyCall(harness);
  startUtterance(harness);
  endUtterance(harness);
  await flush();
  sendControl(socket, { type: 'transcript', turn: 1, text: 'hello', final: true });
  sendControl(socket, { type: 'state', turn: 1, phase: 'speaking' });
  sendControl(socket, { type: 'speech.start', turn: 1, rate: 24_000 });
  sendSpeechAudio(socket, 1, 0, new Uint8Array([7, 7, 7, 7]));
  assert.equal(harness.session.getState().phase, 'speaking');

  harness.feed(loud(10));
  await flush();
  assert.deepEqual(harness.calls.interrupt, [{ call: 'call-1', turn: 1 }]);
  assert.equal(harness.playbackCalls.stops, 1);
  assert.equal(hasFrame(socket, { type: 'turn.start', turn: 2 }), true);
  const state = harness.session.getState();
  assert.equal(state.phase, 'listening');
  assert.equal(state.turn, 2);
  const lastBinary = protocol.decodeVoiceCallAudioFrame(
    socket.sentBinary[socket.sentBinary.length - 1] as Uint8Array,
  );
  assert.equal(lastBinary.ok, true);
  if (!lastBinary.ok) return;
  assert.equal(lastBinary.value.turn, 2);
  assert.equal(lastBinary.value.audio.byteLength, 6_400);
});

test('ending a call closes the call, stops audio, and emits a local recap', async () => {
  const harness = createHarness();
  const socket = await startReadyCall(harness);
  startUtterance(harness);
  endUtterance(harness);
  await flush();
  harness.clock.advance(2_000);
  sendControl(socket, { type: 'transcript', turn: 1, text: 'hello', final: true });
  harness.clock.advance(1_000);
  sendControl(socket, { type: 'state', turn: 1, phase: 'speaking' });
  sendControl(socket, { type: 'reply', turn: 1, text: 'Hello!' });
  sendControl(socket, { type: 'speech.start', turn: 1, rate: 24_000 });
  sendSpeechAudio(socket, 1, 0, new Uint8Array([5, 5]));
  sendControl(socket, { type: 'turn.done', turn: 1, waitingFor: null });
  await flush();
  assert.equal(harness.session.getState().phase, 'listening');

  harness.clock.advance(5_000);
  await harness.session.end();
  assert.equal(harness.session.getState().phase, 'idle');
  assert.equal(harness.session.getCall(), null);
  assert.equal(harness.captureCalls.stops, 1);
  assert.ok(harness.playbackCalls.stops >= 1);
  assert.equal(socket.closed, true);
  assert.deepEqual(harness.calls.close, ['call-1']);
  assert.equal(harness.recaps.length, 1);
  const { conversation, recap } = harness.recaps[0]!;
  assert.equal(conversation, 'conv-main');
  assert.equal(recap.callId, 'call-1');
  assert.equal(recap.durationMs, 8_000);
  assert.equal(formatVoiceCallElapsed(recap.durationMs), '0:08');
  assert.deepEqual(recap.transcript, [
    { role: 'user', text: 'hello', at: 3_000 },
    { role: 'assistant', text: 'Hello!', at: 4_000 },
  ]);
});

test('conflict closes known calls and retries the open once', async () => {
  let closeAttempts = 0;
  const harness = createHarness({
    open: (_input, attempt) => {
      if (attempt === 1) {
        return {
          call: 'call-A',
          ticket: 'ticket-a',
          path: '/voice/call/ticket-a',
          expiresAt: '2027-01-02T00:00:00.000Z',
        };
      }
      if (attempt === 2) throw conflictError();
      return {
        call: 'call-C',
        ticket: 'ticket-c',
        path: '/voice/call/ticket-c',
        expiresAt: '2027-01-02T00:00:00.000Z',
      };
    },
    close: (call) => {
      if (call !== 'call-A') return;
      closeAttempts += 1;
      if (closeAttempts === 1) throw new Error('close failed');
    },
  });
  const first = harness.session.start({ conversation: 'conv-main', botId: 'bot-main' });
  await flush();
  harness.sockets[0]?.receive(JSON.stringify({ type: 'ready', call: 'call-A' }));
  await first;
  await flush();
  assert.equal(harness.session.getCall()?.callId, 'call-A');
  await harness.session.end();
  assert.deepEqual(harness.calls.close, ['call-A']);

  const second = harness.session.start({ conversation: 'conv-main', botId: 'bot-main' });
  await flush();
  assert.equal(harness.calls.open.length, 3);
  assert.deepEqual(harness.calls.close, ['call-A', 'call-A']);
  const socket = harness.sockets[1];
  assert.ok(socket, 'retry opened a socket');
  socket.receive(JSON.stringify({ type: 'ready', call: 'call-C' }));
  await second;
  await flush();
  assert.equal(harness.session.getCall()?.callId, 'call-C');
  assert.equal(harness.session.getState().phase, 'listening');
});

test('a second conflict fails without a third open attempt', async () => {
  const harness = createHarness({
    open: () => {
      throw conflictError();
    },
  });
  await harness.session.start({ conversation: 'conv-main', botId: 'bot-main' });
  assert.equal(harness.calls.open.length, 2);
  assert.equal(harness.sockets.length, 0);
  assert.equal(harness.session.getState().phase, 'idle');
  assert.deepEqual(harness.session.getState().failure, { kind: 'failed', error: 'conflict' });
  assert.equal(harness.session.getCall()?.conversation, 'conv-main');
});

test('socket close fails the call, cleans up, and retries in the same chat', async () => {
  const harness = createHarness();
  const socket = await startReadyCall(harness);
  socket.onclose?.({ code: 1006, reason: 'lost' });
  await flush();
  assert.equal(harness.session.getState().phase, 'idle');
  assert.deepEqual(harness.session.getState().failure, {
    kind: 'disconnected',
    error: VOICE_CALL_DISCONNECTED_ERROR,
  });
  assert.equal(harness.captureCalls.stops, 1);
  assert.deepEqual(harness.calls.close, ['call-1']);
  assert.equal(harness.session.getCall()?.conversation, 'conv-main');

  const retried = harness.session.retry();
  await flush();
  const secondSocket = harness.sockets[1];
  assert.ok(secondSocket, 'retry opened a socket');
  secondSocket.receive(JSON.stringify({ type: 'ready', call: 'call-2' }));
  await retried;
  await flush();
  assert.equal(harness.calls.open.length, 2);
  assert.equal(harness.session.getState().phase, 'listening');
  assert.equal(harness.session.getCall()?.callId, 'call-2');
  assert.equal(harness.captureCalls.starts, 2);

  harness.session.connectionLost();
  await flush();
  assert.equal(harness.session.getState().phase, 'idle');
  assert.deepEqual(harness.session.getState().failure, {
    kind: 'disconnected',
    error: VOICE_CALL_DISCONNECTED_ERROR,
  });
  assert.equal(secondSocket.closed, true);
  assert.deepEqual(harness.calls.close, ['call-1', 'call-2']);
  assert.equal(harness.captureCalls.stops, 2);
});

test('a ready error and a capture permission failure become visible failures', async () => {
  const readyError = createHarness();
  const starting = readyError.session.start({ conversation: 'conv-main', botId: 'bot-main' });
  await flush();
  const socket = readyError.sockets[0];
  assert.ok(socket);
  sendControl(socket, {
    type: 'error',
    turn: null,
    code: 'no_stt',
    message: 'Speech recognition is not ready.',
    fatal: true,
  });
  await starting;
  await flush();
  assert.equal(readyError.session.getState().phase, 'idle');
  assert.deepEqual(readyError.session.getState().failure, { kind: 'no-stt' });
  assert.equal(readyError.captureCalls.starts, 0);
  assert.deepEqual(readyError.calls.close, ['call-1']);
  assert.equal(socket.closed, true);

  const denied = createHarness();
  denied.captureCalls.startError = Object.assign(new Error('denied'), {
    code: 'ERR_SPEECH_PERMISSION',
  });
  const started = denied.session.start({ conversation: 'conv-main', botId: 'bot-main' });
  await flush();
  const deniedSocket = denied.sockets[0];
  assert.ok(deniedSocket);
  deniedSocket.receive(JSON.stringify({ type: 'ready', call: 'call-1' }));
  await started;
  await flush();
  assert.equal(denied.session.getState().phase, 'idle');
  assert.deepEqual(denied.session.getState().failure, { kind: 'microphone' });
  assert.deepEqual(denied.calls.close, ['call-1']);
  assert.equal(deniedSocket.closed, true);
});
