/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { en, ko } from '../i18n/messages.ts';
import type { T } from '../i18n';
import {
  engineDetail,
  gpuTtsView,
  iosMajorVersion,
  onDeviceSpeechStatus,
  onDeviceSpeechView,
  voiceLocaleOptions,
  voiceLocaleShortLabel,
  type VoiceGpuState,
} from './voiceSettings.ts';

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

test('iosMajorVersion reads iOS version strings and numbers and ignores other platforms', () => {
  assert.equal(iosMajorVersion('ios', '26.0'), 26);
  assert.equal(iosMajorVersion('ios', 26), 26);
  assert.equal(iosMajorVersion('ios', '18.6'), 18);
  assert.equal(iosMajorVersion('ios', '26'), 26);
  assert.equal(iosMajorVersion('ios', ''), null);
  assert.equal(iosMajorVersion('android', '36'), null);
  assert.equal(iosMajorVersion('web', '26'), null);
});

test('onDeviceSpeechStatus shows only on iOS 26 and later', () => {
  assert.deepEqual(onDeviceSpeechStatus('ios', '26.0', true), { available: true });
  assert.deepEqual(onDeviceSpeechStatus('ios', 26, false), { available: false });
  assert.equal(onDeviceSpeechStatus('ios', '18.6', true), null);
  assert.equal(onDeviceSpeechStatus('android', '36', true), null);
});

test('onDeviceSpeechView renders the on-device row copy on iOS 26 and later', () => {
  assert.deepEqual(onDeviceSpeechView('ios', '26.0', true, trEn), {
    available: true,
    label: 'On-device speech recognition',
    detail: 'Runs on this iPhone. Audio stays on the device.',
    tone: 'success',
  });
  assert.deepEqual(onDeviceSpeechView('ios', 26, false, trKo), {
    available: false,
    label: '기기 내 음성 인식',
    detail: '이 iPhone에서는 사용할 수 없어요. 음성 입력은 Classify Server를 사용해요.',
    tone: 'neutral',
  });
  assert.equal(onDeviceSpeechView('ios', '18.6', true, trEn), null);
  assert.equal(onDeviceSpeechView('android', '36', true, trEn), null);
});

test('engineDetail localizes known reasons and keeps unknown ones from newer servers', () => {
  assert.equal(
    engineDetail(
      { engine: 'gpu-tts', backend: 'builtin', remote: false, ready: false, reason: 'no_gpu' },
      trEn,
    ),
    'builtin · No GPU',
  );
  assert.equal(
    engineDetail(
      { engine: 'gpu-tts', backend: 'builtin', remote: false, ready: false, reason: 'not_installed' },
      trKo,
    ),
    'builtin · 설치 안 됨',
  );
  assert.equal(
    engineDetail(
      { engine: 'external', backend: 'external', remote: true, ready: false, reason: 'not_chosen' },
      trEn,
    ),
    'external · remote · Not chosen',
  );
  assert.equal(
    engineDetail(
      { engine: 'gpu-tts', backend: 'builtin', remote: false, ready: false, reason: 'gpu-offline' },
      trEn,
    ),
    'builtin · gpu-offline',
  );
  assert.equal(
    engineDetail(
      { engine: 'canora-korean', backend: 'builtin', remote: false, ready: true, reason: null },
      trEn,
    ),
    'builtin · Ready',
  );
});

const installedGpu: VoiceGpuState = {
  available: true,
  name: 'Test GPU',
  state: { phase: 'installed' },
};

test('gpuTtsView shows the GPU name and install state', () => {
  assert.deepEqual(gpuTtsView(installedGpu, trEn), {
    label: 'Test GPU',
    detail: 'Installed',
    tone: 'success',
    percent: null,
  });
  assert.deepEqual(
    gpuTtsView({ available: false, name: null, state: { phase: 'unsupported' } }, trEn),
    {
      label: 'No supported GPU',
      detail: 'Not available on this server',
      tone: 'neutral',
      percent: null,
    },
  );
  assert.deepEqual(gpuTtsView({ ...installedGpu, state: { phase: 'missing' } }, trKo), {
    label: 'Test GPU',
    detail: '설치 안 됨',
    tone: 'neutral',
    percent: null,
  });
});

test('voiceLocaleOptions always shows auto, Korean, and English even with no native list', () => {
  assert.deepEqual(voiceLocaleOptions([], trEn), [
    { value: 'auto', label: 'Same as app language' },
    { value: 'ko-KR', label: '한국어' },
    { value: 'en-US', label: 'English' },
  ]);
  assert.deepEqual(voiceLocaleOptions([], trKo)[0], { value: 'auto', label: '앱 언어와 같음' });
});

test('voiceLocaleOptions adds native locales without duplicating Korean or English', () => {
  assert.deepEqual(
    voiceLocaleOptions(['ja-JP', 'ko-KR', 'en-US', 'fr-FR', 'ko-kr', 'ja-jp', 'bad_tag', 'auto'], trEn),
    [
      { value: 'auto', label: 'Same as app language' },
      { value: 'ko-KR', label: '한국어' },
      { value: 'en-US', label: 'English' },
      { value: 'fr-FR', label: 'fr-FR' },
      { value: 'ja-JP', label: 'ja-JP' },
    ],
  );
});

test('voiceLocaleShortLabel shows Korean, English, or the BCP-47 tag', () => {
  assert.equal(voiceLocaleShortLabel('ko-KR', trEn), '한국어');
  assert.equal(voiceLocaleShortLabel('ko-kr', trKo), '한국어');
  assert.equal(voiceLocaleShortLabel('en-US', trKo), 'English');
  assert.equal(voiceLocaleShortLabel('ja-JP', trEn), 'ja-JP');
  assert.equal(voiceLocaleShortLabel('zh-Hant-TW', trKo), 'zh-Hant-TW');
});

test('gpuTtsView reports progress while installing and failures with the server error', () => {
  assert.deepEqual(
    gpuTtsView(
      {
        available: true,
        name: 'Test GPU',
        state: { phase: 'installing', done: 1_048_576, total: 2_097_152 },
      },
      trEn,
    ),
    {
      label: 'Test GPU',
      detail: 'Installing · 1 MB of 2 MB',
      tone: 'warning',
      percent: 50,
    },
  );
  assert.deepEqual(
    gpuTtsView(
      { available: true, name: 'Test GPU', state: { phase: 'installing', done: 0, total: 0 } },
      trEn,
    ),
    {
      label: 'Test GPU',
      detail: 'Installing…',
      tone: 'warning',
      percent: null,
    },
  );
  assert.deepEqual(
    gpuTtsView(
      {
        available: true,
        name: 'Test GPU',
        state: { phase: 'failed', error: 'checksum mismatch' },
      },
      trEn,
    ),
    {
      label: 'Test GPU',
      detail: 'Install failed: checksum mismatch',
      tone: 'danger',
      percent: null,
    },
  );
});
