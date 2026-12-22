/// <reference types="node" />
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { en, ko } from '../i18n/messages.ts';
import type { T } from '../i18n';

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

const { VOICE_TTS_TEXT_MAX } = await import('../protocol/index.ts');
const { createReadAloud, readAloudNoticeText } = await import('./readAloud.ts');
const { serverFeature } = await import('./serverFeature.ts');
type ReadAloudApi = import('./readAloud.ts').ReadAloudApi;
type ReadAloudNotice = import('./readAloud.ts').ReadAloudNotice;
type SpeechOutput = import('./readAloud.ts').SpeechOutput;
type ReadAloudPiece = import('./readAloud.ts').ReadAloudPiece;

const flush = async () => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const SUPERTONIC = {
  engine: 'supertonic',
  backend: 'builtin',
  remote: false,
  ready: true,
  reason: null,
};

function piece(bytes: number[], rate: number, done = false): { ok: true; value: ReadAloudPiece } {
  return { ok: true, value: { audio: Uint8Array.from(bytes), rate, done } };
}

function setup(reads: ({ ok: true; value: ReadAloudPiece } | { ok: false; code?: string; error: string })[] = [
  piece([0, 0x40], 24_000, true),
]) {
  let opened = 0;
  const pending = [...reads];
  const openedTexts: string[] = [];
  const cancelled: string[] = [];
  type StatusResult = Awaited<ReturnType<ReadAloudApi['status']>>;
  let status: StatusResult = { ok: true, value: { stt: [], tts: [SUPERTONIC] } };
  const api: ReadAloudApi = {
    status: async () => status,
    ttsOpen: async (text) => {
      openedTexts.push(text);
      return { ok: true, value: { session: `tts-${String(++opened)}` } };
    },
    ttsRead: async () =>
      pending.shift() ?? { ok: false, code: 'failed', error: 'no such session' },
    ttsCancel: async (session) => {
      cancelled.push(session);
      return { ok: true, value: null };
    },
  };
  const played: { bytes: number[]; rate: number }[] = [];
  const ends: (() => void)[] = [];
  let stopped = 0;
  const output: SpeechOutput = {
    open() {
      let last = Promise.resolve();
      return {
        play(audio, rate) {
          played.push({ bytes: Array.from(audio), rate });
          const before = last;
          last = new Promise((resolve) => ends.push(resolve));
          return before;
        },
        drain: () => last,
        stop: () => {
          stopped += 1;
        },
      };
    },
  };
  const notices: ReadAloudNotice[] = [];
  const reader = createReadAloud({ api, output }, (notice) => notices.push(notice));
  return {
    api,
    reader,
    played,
    notices,
    openedTexts,
    cancelled,
    stopped: () => stopped,
    setStatus(next: StatusResult) {
      status = next;
    },
    endPiece: async () => {
      ends.shift()?.();
      await flush();
    },
  };
}

function translator(catalog: typeof en | typeof ko): T {
  return ((key: keyof typeof en, params?: Record<string, string | number>) => {
    const message = catalog[key];
    const text = typeof message === 'string' ? message : message.one;
    return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
      params && name in params ? String(params[name]) : whole,
    );
  }) as T;
}

const trEn = translator(en);
const trKo = translator(ko);

test('Read aloud plays pieces in order at their rates, reads one piece ahead, and ends idle', async () => {
  const fixture = setup([
    piece([0, 0x40], 24_000),
    piece([0, 0xc0], 44_100),
    piece([0, 0x20], 44_100, true),
  ]);
  fixture.reader.toggle('reply-1', 'Hello there. How are you?');
  assert.deepEqual(fixture.reader.getState(), { phase: 'loading', run: 1, reply: 'reply-1' });
  await flush();
  assert.deepEqual(fixture.openedTexts, ['Hello there. How are you?']);
  assert.deepEqual(fixture.reader.getState(), { phase: 'playing', run: 1, reply: 'reply-1' });
  assert.deepEqual(fixture.played, [
    { bytes: [0, 0x40], rate: 24_000 },
    { bytes: [0, 0xc0], rate: 44_100 },
  ]);
  await fixture.endPiece();
  assert.deepEqual(fixture.played.at(-1), { bytes: [0, 0x20], rate: 44_100 });
  await fixture.endPiece();
  assert.equal(fixture.reader.getState().phase, 'playing');
  await fixture.endPiece();
  assert.equal(fixture.reader.getState().phase, 'idle');
  assert.deepEqual(fixture.cancelled, []);
});

test('pressing the same reply while reading stops it and cancels the session at once', async () => {
  const fixture = setup([piece([0, 0x40], 24_000), piece([0, 0x40], 24_000)]);
  fixture.reader.toggle('reply-1', 'Hello');
  await flush();
  assert.equal(fixture.reader.getState().phase, 'playing');
  fixture.reader.toggle('reply-1', 'Hello');
  assert.equal(fixture.reader.getState().phase, 'idle');
  assert.equal(fixture.stopped(), 1);
  assert.deepEqual(fixture.cancelled, ['tts-1']);
});

test('pressing another reply stops the first and reads only one at a time', async () => {
  const fixture = setup([
    piece([0, 0x40], 24_000),
    piece([0, 0x40], 24_000),
    piece([0, 0x40], 24_000, true),
  ]);
  fixture.reader.toggle('reply-1', 'First');
  await flush();
  fixture.reader.toggle('reply-2', 'Second');
  assert.equal(fixture.stopped(), 1);
  assert.deepEqual(fixture.cancelled, ['tts-1']);
  await flush();
  assert.deepEqual(fixture.openedTexts, ['First', 'Second']);
  assert.deepEqual(fixture.reader.getState(), { phase: 'playing', run: 2, reply: 'reply-2' });
});

test('leaving stops only the reply that is reading', async () => {
  const fixture = setup([piece([0, 0x40], 24_000), piece([0, 0x40], 24_000)]);
  fixture.reader.toggle('reply-1', 'Hello');
  await flush();
  fixture.reader.leave('reply-2');
  assert.equal(fixture.reader.getState().phase, 'playing');
  fixture.reader.leave('reply-1');
  assert.equal(fixture.reader.getState().phase, 'idle');
  assert.equal(fixture.stopped(), 1);
});

test('cancels a session that opens after the person already stopped', async () => {
  const fixture = setup();
  let answer: (result: { ok: true; value: { session: string } }) => void = () => undefined;
  fixture.api.ttsOpen = () => new Promise((resolve) => (answer = resolve));
  fixture.reader.toggle('reply-1', 'Hello');
  fixture.reader.toggle('reply-1', 'Hello');
  answer({ ok: true, value: { session: 'tts-late' } });
  await flush();
  assert.deepEqual(fixture.cancelled, ['tts-late']);
  assert.deepEqual(fixture.played, []);
});

test('sends at most 20,000 characters of a long reply', async () => {
  const fixture = setup();
  fixture.reader.toggle('reply-1', 'a'.repeat(VOICE_TTS_TEXT_MAX + 50));
  await flush();
  assert.equal(fixture.openedTexts[0]?.length, VOICE_TTS_TEXT_MAX);
});

test('play starts once per reply, switches cleanly, and stop ends playback', async () => {
  const fixture = setup([
    piece([0, 0x40], 24_000),
    piece([0, 0x40], 24_000),
    piece([0, 0x40], 24_000),
    piece([0, 0x40], 24_000),
  ]);
  fixture.reader.play('reply-1', 'First reply');
  await flush();
  fixture.reader.play('reply-1', 'First reply');
  assert.deepEqual(fixture.openedTexts, ['First reply']);
  assert.deepEqual(fixture.reader.getState(), { phase: 'playing', run: 1, reply: 'reply-1' });

  fixture.reader.play('reply-2', 'Second reply');
  assert.equal(fixture.stopped(), 1);
  assert.deepEqual(fixture.cancelled, ['tts-1']);
  await flush();
  assert.deepEqual(fixture.reader.getState(), { phase: 'playing', run: 2, reply: 'reply-2' });

  fixture.reader.stop();
  assert.equal(fixture.reader.getState().phase, 'idle');
  assert.equal(fixture.stopped(), 2);
  assert.deepEqual(fixture.cancelled, ['tts-1', 'tts-2']);
});

test('Read aloud notices cover unspeakable replies, unready engines, missing lists, and failures', async () => {
  {
    const fixture = setup();
    fixture.api.ttsOpen = async () => ({ ok: false, code: 'invalid_params', error: 'nothing' });
    fixture.reader.toggle('reply-1', '```');
    await flush();
    assert.deepEqual(fixture.notices, [{ kind: 'unspeakable' }]);
    assert.equal(fixture.reader.getState().phase, 'idle');
  }
  {
    const fixture = setup();
    fixture.api.ttsOpen = async () => ({ ok: false, code: 'unavailable', error: 'unavailable' });
    fixture.setStatus({
      ok: true,
      value: { stt: [], tts: [{ ...SUPERTONIC, ready: false, reason: 'not_installed' }] },
    });
    fixture.reader.toggle('reply-1', 'Hello');
    await flush();
    assert.deepEqual(fixture.notices, [{ kind: 'not-installed', engine: 'supertonic' }]);
  }
  {
    const fixture = setup();
    fixture.api.ttsOpen = async () => ({ ok: false, code: 'unavailable', error: 'unavailable' });
    fixture.setStatus({ ok: true, value: { stt: [], tts: [] } });
    fixture.reader.toggle('reply-1', 'Hello');
    await flush();
    assert.deepEqual(fixture.notices, [{ kind: 'no-engine' }]);
  }
  {
    const fixture = setup();
    fixture.api.ttsOpen = async () => ({ ok: false, code: 'unavailable', error: 'engine crashed' });
    fixture.reader.toggle('reply-1', 'Hello');
    await flush();
    assert.deepEqual(fixture.notices, [{ kind: 'failed', error: 'engine crashed' }]);
  }
  {
    const fixture = setup();
    fixture.api.ttsOpen = async () => ({ ok: false, code: 'unknown_method', error: 'old server' });
    fixture.reader.toggle('reply-1', 'Hello');
    await flush();
    assert.deepEqual(fixture.notices, [{ kind: 'outdated' }]);
  }
});

test('a later read failure stops the sound and cancels the session', async () => {
  const fixture = setup([
    piece([0, 0x40], 24_000),
    { ok: false, code: 'failed', error: 'engine crashed' },
  ]);
  fixture.reader.toggle('reply-1', 'Hello');
  await flush();
  assert.deepEqual(fixture.notices, [{ kind: 'failed', error: 'engine crashed' }]);
  assert.equal(fixture.reader.getState().phase, 'idle');
  assert.equal(fixture.stopped(), 1);
  assert.deepEqual(fixture.cancelled, ['tts-1']);
});

test('Read aloud notice copy names the install command and is localized', () => {
  assert.equal(
    readAloudNoticeText(trEn, { kind: 'not-installed', engine: 'canora-korean' }),
    'Read aloud needs the built-in voice engine. Install it with `classify settings set --voice-install`.',
  );
  assert.equal(
    readAloudNoticeText(trEn, { kind: 'not-installed', engine: 'gpu-tts' }),
    'Read aloud needs the GPU voice pack. Install it with `classify settings set --voice-install-gpu`.',
  );
  assert.equal(
    readAloudNoticeText(trKo, { kind: 'not-installed', engine: 'gpu-tts' }),
    '소리 내어 읽기에는 GPU 음성 팩이 필요해요. `classify settings set --voice-install-gpu`로 설치해 주세요.',
  );
  assert.equal(
    readAloudNoticeText(trEn, { kind: 'no-model', engine: 'gpu-tts' }),
    'Read aloud needs a GPU voice pack model on Classify Server.',
  );
  assert.equal(
    readAloudNoticeText(trEn, { kind: 'unspeakable' }),
    'This reply has nothing to read aloud.',
  );
  assert.equal(
    readAloudNoticeText(trEn, { kind: 'failed', error: 'engine crashed' }),
    'Read aloud failed. engine crashed',
  );
});

test('Read aloud is hidden while checking and when the server does not list voice.tts.open', () => {
  assert.equal(serverFeature(false, null, 'voice.tts.open'), 'checking');
  assert.equal(serverFeature(true, undefined, 'voice.tts.open'), 'checking');
  assert.equal(serverFeature(true, ['hello', 'voice.status'], 'voice.tts.open'), 'missing');
  assert.equal(serverFeature(true, ['hello', 'voice.tts.open'], 'voice.tts.open'), 'ready');
  assert.equal(serverFeature(true, null, 'voice.tts.open'), 'ready');
});
