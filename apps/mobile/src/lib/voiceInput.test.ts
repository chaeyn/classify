/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeBase64, encodeBase64 } from './base64.ts';
import { resolveVoiceLocale, voiceLanguageCode } from './voiceLanguage.ts';
import {
  checkVoiceReady,
  createVoiceInput,
  insertTranscriptAt,
  type VoiceCaptureApi,
  type VoiceDeviceApi,
  type VoiceNotice,
  type VoiceServerApi,
  type VoiceServerResult,
  type VoiceInputDeps,
} from './voiceInput.ts';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const settle = async () => {
  for (let index = 0; index < 20; index += 1) await flush();
};

const SPEECH_CAP = 9_600_000;

function fakeDevice(options: {
  available?: boolean;
  startError?: unknown;
  stopError?: unknown;
  final?: string;
} = {}) {
  const calls: string[] = [];
  let partial: ((text: string) => void) | null = null;
  const device: VoiceDeviceApi = {
    available: () => options.available ?? true,
    start: async (locale) => {
      calls.push(`start:${locale}`);
      if (options.startError) throw options.startError;
    },
    stop: async () => {
      calls.push('stop');
      if (options.stopError) throw options.stopError;
      return options.final ?? '안녕하세요';
    },
    cancel: async () => {
      calls.push('cancel');
    },
    onPartial(listener) {
      partial = listener;
      return () => {
        if (partial === listener) partial = null;
      };
    },
  };
  return { device, calls, emitPartial: (text: string) => partial?.(text) };
}

function fakeServer(options: {
  ready?: boolean;
  statusFailure?: VoiceServerResult<never>;
  closeText?: string;
  closeFailure?: VoiceServerResult<never>;
} = {}) {
  const calls: unknown[] = [];
  const pushed: Uint8Array[] = [];
  let partial: ((partial: { session: string; text: string; engine: string }) => void) | null = null;
  const server: VoiceServerApi = {
    status: async () => {
      calls.push('status');
      if (options.statusFailure) return options.statusFailure;
      const ready = options.ready ?? true;
      return {
        ok: true,
        value: {
          stt: [
            {
              engine: 'cohere-nano',
              backend: 'builtin',
              remote: false,
              ready,
              reason: ready ? null : 'not_installed',
            },
          ],
        },
      };
    },
    open: async (language) => {
      calls.push(['open', language]);
      return { ok: true, value: { session: 'stt-1' } };
    },
    push: async (session, audio) => {
      calls.push(['push', session]);
      pushed.push(audio.slice());
      return { ok: true, value: null };
    },
    close: async (session) => {
      calls.push(['close', session]);
      if (options.closeFailure) return options.closeFailure;
      return { ok: true, value: { text: options.closeText ?? '서버 음성', engine: 'cohere-nano' } };
    },
    cancel: async (session) => {
      calls.push(['cancel', session]);
      return { ok: true, value: null };
    },
    onPartial(listener) {
      partial = listener;
      return () => {
        if (partial === listener) partial = null;
      };
    },
  };
  return { server, calls, pushed, emitPartial: (partialEvent: { session: string; text: string; engine: string }) => partial?.(partialEvent) };
}

function fakeCapture() {
  const calls: string[] = [];
  let audio: ((chunk: Uint8Array) => void) | null = null;
  const capture: VoiceCaptureApi = {
    async start(onAudio) {
      calls.push('start');
      audio = onAudio;
      return {
        stop: async () => {
          calls.push('stop');
          audio = null;
        },
      };
    },
  };
  return { capture, calls, emit: (chunk: Uint8Array) => audio?.(chunk) };
}

function setup(input: {
  device?: VoiceDeviceApi | null;
  capture?: VoiceCaptureApi | null;
  server?: VoiceServerApi | null;
  locale?: string;
  language?: string | null;
} = {}) {
  const notices: VoiceNotice[] = [];
  const transcripts: string[] = [];
  const deps: VoiceInputDeps = {
    device: input.device ?? null,
    capture: input.capture ?? null,
    server: input.server ?? null,
    locale: () => input.locale ?? 'ko-KR',
    language: () => (input.language === undefined ? 'ko' : input.language),
    now: () => 1_000,
  };
  const voice = createVoiceInput(deps, (notice) => notices.push(notice));
  voice.onTranscript((text) => transcripts.push(text));
  return { voice, notices, transcripts, deps };
}

const coded = (message: string, code: string) => Object.assign(new Error(message), { code });

test('the device engine records on device, streams partials, and never opens a server session', async () => {
  const device = fakeDevice({ final: ' 일정 정리해 줘 ' });
  const server = fakeServer();
  const capture = fakeCapture();
  const { voice, notices, transcripts } = setup({ device: device.device, server: server.server, capture: capture.capture });

  voice.toggle();
  await settle();
  assert.deepEqual(device.calls, ['start:ko-KR']);
  assert.equal(voice.getState().phase, 'recording');
  assert.equal((voice.getState() as { engine?: string }).engine, 'device');

  device.emitPartial('일정');
  assert.deepEqual(voice.getState(), { phase: 'recording', run: 1, engine: 'device', since: 1_000, partial: '일정' });

  voice.toggle();
  await settle();
  assert.deepEqual(device.calls, ['start:ko-KR', 'stop']);
  assert.equal(voice.getState().phase, 'idle');
  assert.deepEqual(transcripts, ['일정 정리해 줘']);
  assert.deepEqual(notices, []);
  assert.deepEqual(server.calls, []);
  assert.deepEqual(capture.calls, []);
});

test('an unavailable device engine falls back to the server session and streams PCM chunks', async () => {
  const device = fakeDevice({ available: false });
  const server = fakeServer({ closeText: ' 서버 음성 ' });
  const capture = fakeCapture();
  const { voice, notices, transcripts } = setup({ device: device.device, server: server.server, capture: capture.capture });

  voice.toggle();
  await settle();
  assert.deepEqual(server.calls.slice(0, 2), ['status', ['open', 'ko']]);
  assert.deepEqual(capture.calls, ['start']);
  assert.deepEqual(device.calls, []);
  assert.equal(voice.getState().phase, 'recording');
  assert.equal((voice.getState() as { engine?: string }).engine, 'server');

  server.emitPartial({ session: 'stt-1', text: '서버', engine: 'cohere-nano' });
  assert.equal((voice.getState() as { partial?: string }).partial, '서버');
  server.emitPartial({ session: 'other', text: '잘못', engine: 'cohere-nano' });
  assert.equal((voice.getState() as { partial?: string }).partial, '서버');

  capture.emit(Uint8Array.of(1, 2, 3, 4));
  await settle();
  assert.equal(server.pushed.length, 1);
  assert.deepEqual(Array.from(server.pushed[0] ?? []), [1, 2, 3, 4]);

  voice.toggle();
  await settle();
  assert.ok(capture.calls.includes('stop'));
  assert.ok(server.calls.some((call) => Array.isArray(call) && call[0] === 'close' && call[1] === 'stt-1'));
  assert.equal(voice.getState().phase, 'idle');
  assert.deepEqual(transcripts, ['서버 음성']);
  assert.deepEqual(notices, []);
});

test('a missing device locale shows a fallback notice and uses the server session', async () => {
  const device = fakeDevice({ startError: coded('locale is not supported', 'ERR_SPEECH_LOCALE') });
  const server = fakeServer();
  const capture = fakeCapture();
  const { voice, notices, transcripts } = setup({ device: device.device, server: server.server, capture: capture.capture });

  voice.toggle();
  await settle();
  assert.deepEqual(device.calls, ['start:ko-KR', 'cancel']);
  assert.deepEqual(server.calls.slice(0, 2), ['status', ['open', 'ko']]);
  assert.deepEqual(capture.calls, ['start']);
  assert.equal(voice.getState().phase, 'recording');
  assert.equal((voice.getState() as { engine?: string }).engine, 'server');
  assert.deepEqual(notices, [{ kind: 'device-fallback' }]);

  voice.toggle();
  await settle();
  assert.deepEqual(transcripts, ['서버 음성']);
});

test('a missing device asset shows a fallback notice and uses the server session', async () => {
  const device = fakeDevice({ startError: coded('assets missing', 'ERR_SPEECH_ASSET') });
  const server = fakeServer();
  const capture = fakeCapture();
  const { voice, notices, transcripts } = setup({ device: device.device, server: server.server, capture: capture.capture });

  voice.toggle();
  await settle();
  assert.deepEqual(notices, [{ kind: 'device-fallback' }]);
  assert.equal(voice.getState().phase, 'recording');
  assert.equal((voice.getState() as { engine?: string }).engine, 'server');

  voice.toggle();
  await settle();
  assert.deepEqual(transcripts, ['서버 음성']);
});

test('a generic device start failure falls back to the server without a notice', async () => {
  const device = fakeDevice({ startError: coded('analyzer failed', 'ERR_SPEECH_FAILED') });
  const server = fakeServer();
  const capture = fakeCapture();
  const { voice, notices, transcripts } = setup({ device: device.device, server: server.server, capture: capture.capture });

  voice.toggle();
  await settle();
  assert.deepEqual(notices, []);
  assert.equal(voice.getState().phase, 'recording');
  assert.equal((voice.getState() as { engine?: string }).engine, 'server');

  voice.toggle();
  await settle();
  assert.deepEqual(transcripts, ['서버 음성']);
});

test('a refused microphone reports the microphone notice without falling back', async () => {
  const device = fakeDevice({ startError: coded('microphone denied', 'ERR_SPEECH_PERMISSION') });
  const server = fakeServer();
  const capture = fakeCapture();
  const { voice, notices, transcripts } = setup({ device: device.device, server: server.server, capture: capture.capture });

  voice.toggle();
  await settle();
  assert.deepEqual(notices, [{ kind: 'microphone' }]);
  assert.deepEqual(server.calls, []);
  assert.deepEqual(capture.calls, []);
  assert.equal(voice.getState().phase, 'idle');
  assert.deepEqual(transcripts, []);
});

test('cancelling while the device engine is still starting stops it when it resolves', async () => {
  let resolveStart: () => void = () => undefined;
  const calls: string[] = [];
  const device: VoiceDeviceApi = {
    available: () => true,
    start: () =>
      new Promise<void>((resolve) => {
        resolveStart = resolve;
      }),
    stop: async () => '',
    cancel: async () => {
      calls.push('cancel');
    },
    onPartial: () => () => undefined,
  };
  const server = fakeServer();
  const { voice, notices, transcripts } = setup({ device, server: server.server });

  voice.toggle();
  await flush();
  assert.equal(voice.getState().phase, 'starting');
  voice.cancel();
  await settle();
  assert.deepEqual(calls, ['cancel']);
  resolveStart();
  await settle();
  assert.equal(voice.getState().phase, 'idle');
  assert.deepEqual(calls, ['cancel', 'cancel']);
  assert.deepEqual(server.calls, []);
  assert.deepEqual(transcripts, []);
  assert.deepEqual(notices, []);
});

test('the device locale and server language follow the app language', async () => {
  const device = fakeDevice();
  const first = setup({ device: device.device, locale: 'en-US', language: 'en' });
  first.voice.toggle();
  await settle();
  assert.deepEqual(device.calls, ['start:en-US']);
  first.voice.cancel();
  await settle();

  const unavailable = fakeDevice({ available: false });
  const server = fakeServer();
  const capture = fakeCapture();
  const second = setup({
    device: unavailable.device,
    server: server.server,
    capture: capture.capture,
    locale: 'en-US',
    language: 'en',
  });
  second.voice.toggle();
  await settle();
  assert.deepEqual(server.calls.slice(0, 2), ['status', ['open', 'en']]);
  second.voice.cancel();
  await settle();
});

test('the device receives the resolved BCP-47 tag and the server receives its language code', async () => {
  const device = fakeDevice();
  const locale = resolveVoiceLocale('ja-JP', 'en');
  const first = setup({ device: device.device, locale, language: voiceLanguageCode(locale) });
  first.voice.toggle();
  await settle();
  assert.deepEqual(device.calls, ['start:ja-JP']);
  first.voice.cancel();
  await settle();

  const unavailable = fakeDevice({ available: false });
  const server = fakeServer();
  const capture = fakeCapture();
  const korean = resolveVoiceLocale('auto', 'ko');
  const second = setup({
    device: unavailable.device,
    server: server.server,
    capture: capture.capture,
    locale: korean,
    language: voiceLanguageCode(korean),
  });
  second.voice.toggle();
  await settle();
  assert.deepEqual(server.calls.slice(0, 2), ['status', ['open', 'ko']]);
  second.voice.cancel();
  await settle();
});

test('cancelling the device engine discards the recording', async () => {
  const device = fakeDevice();
  const server = fakeServer();
  const capture = fakeCapture();
  const { voice, notices, transcripts } = setup({ device: device.device, server: server.server, capture: capture.capture });

  voice.toggle();
  await settle();
  device.emitPartial('버릴 말');
  voice.cancel();
  await settle();
  assert.equal(voice.getState().phase, 'idle');
  assert.deepEqual(device.calls, ['start:ko-KR', 'cancel']);
  assert.deepEqual(server.calls, []);
  assert.deepEqual(capture.calls, []);
  assert.deepEqual(transcripts, []);
  assert.deepEqual(notices, []);
});

test('cancelling a server session stops capture and cancels the session', async () => {
  const device = fakeDevice({ available: false });
  const server = fakeServer();
  const capture = fakeCapture();
  const { voice, notices, transcripts } = setup({ device: device.device, server: server.server, capture: capture.capture });

  voice.toggle();
  await settle();
  capture.emit(Uint8Array.of(9, 8, 7));
  await settle();
  voice.cancel();
  await settle();
  assert.equal(voice.getState().phase, 'idle');
  assert.ok(capture.calls.includes('stop'));
  assert.ok(server.calls.some((call) => Array.isArray(call) && call[0] === 'cancel' && call[1] === 'stt-1'));
  assert.deepEqual(transcripts, []);
  assert.deepEqual(notices, []);
});

test('the fallback reports an unready server instead of opening a session', async () => {
  const device = fakeDevice({ available: false });
  const server = fakeServer({ ready: false });
  const capture = fakeCapture();
  const { voice, notices } = setup({ device: device.device, server: server.server, capture: capture.capture });

  voice.toggle();
  await settle();
  assert.deepEqual(notices, [{ kind: 'not-installed', engine: 'cohere-nano' }]);
  assert.deepEqual(server.calls, ['status']);
  assert.deepEqual(capture.calls, []);
  assert.equal(voice.getState().phase, 'idle');
});

test('the server fallback stops by itself after five minutes of audio and transcribes that much', async () => {
  const device = fakeDevice({ available: false });
  const server = fakeServer();
  const capture = fakeCapture();
  const { voice, transcripts } = setup({ device: device.device, server: server.server, capture: capture.capture });

  voice.toggle();
  await settle();
  const chunk = new Uint8Array(131_072);
  for (let sent = 0; sent < SPEECH_CAP + 131_072; sent += chunk.byteLength) capture.emit(chunk);
  assert.equal(voice.getState().phase, 'transcribing');
  await settle();
  const total = server.pushed.reduce((sum, item) => sum + item.byteLength, 0);
  assert.equal(total, SPEECH_CAP);
  assert.ok(server.pushed.every((item) => item.byteLength <= 131_072));
  assert.ok(server.calls.some((call) => Array.isArray(call) && call[0] === 'close'));
  assert.deepEqual(transcripts, ['서버 음성']);
  assert.equal(voice.getState().phase, 'idle');
});

test('an empty final transcript reports that no speech was heard', async () => {
  const device = fakeDevice({ final: '   ' });
  const { voice, notices, transcripts } = setup({ device: device.device });

  voice.toggle();
  await settle();
  voice.toggle();
  await settle();
  assert.deepEqual(notices, [{ kind: 'silence' }]);
  assert.deepEqual(transcripts, []);
  assert.equal(voice.getState().phase, 'idle');
});

test('a device stop failure reports a failed notice and does not open a server session', async () => {
  const device = fakeDevice({ stopError: coded('analyzer failed', 'ERR_SPEECH_FAILED') });
  const server = fakeServer();
  const { voice, notices, transcripts } = setup({ device: device.device, server: server.server });

  voice.toggle();
  await settle();
  voice.toggle();
  await settle();
  assert.deepEqual(notices, [{ kind: 'failed', error: 'analyzer failed' }]);
  assert.deepEqual(server.calls, []);
  assert.deepEqual(transcripts, []);
  assert.equal(voice.getState().phase, 'idle');
});

test('the server close returns an error to the failed notice', async () => {
  const device = fakeDevice({ available: false });
  const server = fakeServer({ closeFailure: { ok: false, error: 'server failed', code: 'failed' } });
  const capture = fakeCapture();
  const { voice, notices, transcripts } = setup({ device: device.device, server: server.server, capture: capture.capture });

  voice.toggle();
  await settle();
  voice.toggle();
  await settle();
  assert.deepEqual(notices, [{ kind: 'failed', error: 'server failed' }]);
  assert.deepEqual(transcripts, []);
  assert.equal(voice.getState().phase, 'idle');
});

test('an older server without voice methods reports the update notice', async () => {
  const device = fakeDevice({ available: false });
  const server = fakeServer({
    statusFailure: { ok: false, error: 'unknown method voice.status', code: 'unknown_method' },
  });
  const capture = fakeCapture();
  const { voice, notices } = setup({ device: device.device, server: server.server, capture: capture.capture });

  voice.toggle();
  await settle();
  assert.deepEqual(notices, [{ kind: 'outdated' }]);
  assert.equal(voice.getState().phase, 'idle');
});

test('readiness is true for an available device engine or a ready server with capture', async () => {
  const device = fakeDevice({ available: true });
  const server = fakeServer({ ready: true });
  const capture = fakeCapture();
  assert.equal(
    await checkVoiceReady({ device: device.device, server: server.server, capture: capture.capture }),
    true,
  );
  const unavailable = fakeDevice({ available: false });
  assert.equal(
    await checkVoiceReady({ device: unavailable.device, server: server.server, capture: capture.capture }),
    true,
  );
  assert.equal(
    await checkVoiceReady({ device: unavailable.device, server: server.server, capture: null }),
    false,
  );
  const unreadyServer = fakeServer({ ready: false });
  assert.equal(
    await checkVoiceReady({ device: unavailable.device, server: unreadyServer.server, capture: capture.capture }),
    false,
  );
  const failingServer = fakeServer({ statusFailure: { ok: false, error: 'offline', code: 'offline' } });
  assert.equal(
    await checkVoiceReady({ device: unavailable.device, server: failingServer.server, capture: capture.capture }),
    false,
  );
});

test('insertTranscriptAt inserts at the caret, replaces a selection, and appends with spacing', () => {
  assert.deepEqual(insertTranscriptAt('Hello world', { start: 6, end: 6 }, 'dear '), {
    text: 'Hello dear  world',
    selection: { start: 12, end: 12 },
  });
  assert.deepEqual(insertTranscriptAt('Hello world', { start: 6, end: 11 }, 'there'), {
    text: 'Hello there',
    selection: { start: 11, end: 11 },
  });
  assert.deepEqual(insertTranscriptAt('Hello ', null, 'world'), {
    text: 'Hello world',
    selection: { start: 11, end: 11 },
  });
  assert.deepEqual(insertTranscriptAt('Hello', { start: 99, end: 99 }, '!'), {
    text: 'Hello !',
    selection: { start: 7, end: 7 },
  });
  assert.deepEqual(insertTranscriptAt('Hello', { start: 2, end: 1 }, 'X'), {
    text: 'He X llo',
    selection: { start: 5, end: 5 },
  });
  assert.deepEqual(insertTranscriptAt('Hello world', { start: 6, end: 11 }, ''), {
    text: 'Hello world',
    selection: { start: 6, end: 6 },
  });
});

test('base64 encodes and decodes PCM bytes', () => {
  for (const bytes of [
    Uint8Array.of(),
    Uint8Array.of(0),
    Uint8Array.of(1, 2),
    Uint8Array.of(0, 127, 128, 255),
    Uint8Array.from({ length: 101 }, (_, index) => index % 256),
  ]) {
    const encoded = encodeBase64(bytes);
    assert.deepEqual(Array.from(decodeBase64(encoded)), Array.from(bytes));
  }
  assert.equal(encodeBase64(Uint8Array.of(0, 1, 2, 3)), 'AAECAw==');
  assert.equal(encodeBase64(Uint8Array.of(255, 254, 253)), '//79');
});
