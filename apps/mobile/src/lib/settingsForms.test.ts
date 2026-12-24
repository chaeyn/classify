/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { en, ko } from '../i18n/messages.ts';
import type { T } from '../i18n';
import {
  addableWebSearchProviders,
  moveProvider,
  planVoiceExternalSave,
  scrubSecrets,
  typesafeView,
  validateHttpUrl,
  validateVoiceApiKey,
  validateWebSearchKey,
  voiceBuiltinView,
  voiceBusyInstalling,
  voiceGpuCanInstall,
  voiceTtsVoiceLabel,
} from './settingsForms.ts';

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

test('web search helpers list unadded providers and move rows within bounds', () => {
  assert.deepEqual(addableWebSearchProviders(['exa', 'searxng']), ['brave', 'tavily', 'google']);
  assert.deepEqual(addableWebSearchProviders(['exa', 'brave', 'tavily', 'google', 'searxng']), []);
  assert.deepEqual(moveProvider(['exa', 'brave', 'tavily'], 1, -1), ['brave', 'exa', 'tavily']);
  assert.deepEqual(moveProvider(['exa', 'brave', 'tavily'], 1, 1), ['exa', 'tavily', 'brave']);
  assert.equal(moveProvider(['exa', 'brave'], 0, -1), null);
  assert.equal(moveProvider(['exa', 'brave'], 1, 1), null);
  assert.equal(moveProvider(['exa'], 0, 1), null);
});

test('secret and URL validation trims input and reports readable errors', () => {
  assert.deepEqual(validateWebSearchKey('  key-123  ', trEn), { ok: true, value: 'key-123' });
  assert.deepEqual(validateWebSearchKey('   ', trEn), { ok: false, error: 'Enter a value.' });
  assert.deepEqual(validateWebSearchKey('x'.repeat(4097), trKo), { ok: false, error: '값이 너무 깁니다.' });
  assert.deepEqual(validateHttpUrl('http://gpu-box:8000', trEn), { ok: true, value: 'http://gpu-box:8000' });
  assert.deepEqual(validateHttpUrl('gpu-box:8000', trEn), {
    ok: false,
    error: 'Use a full address that starts with http:// or https://.',
  });
  assert.deepEqual(validateHttpUrl('', trEn, 'settings.error.baseUrlRequired'), {
    ok: false,
    error: 'Enter a base URL.',
  });
  assert.deepEqual(validateVoiceApiKey('v'.repeat(513), trEn), { ok: false, error: 'That value is too long.' });
  assert.deepEqual(validateVoiceApiKey('  voice-key  ', trEn), { ok: true, value: 'voice-key' });
});

test('scrubSecrets removes every submitted secret from error text', () => {
  assert.equal(
    scrubSecrets('check failed for sk-secret and tok-1', ['sk-secret', 'tok-1']),
    'check failed for [redacted] and [redacted]',
  );
  assert.equal(scrubSecrets('no secrets here', ['', '   ']), 'no secrets here');
});

test('typesafeView reflects none, set, and invalid states in both languages', () => {
  assert.deepEqual(typesafeView({ status: 'none' }, trEn), {
    label: 'No key',
    detail: null,
    tone: 'neutral',
    hasKey: false,
  });
  assert.deepEqual(typesafeView({ status: 'set', last4: '7f2e' }, trEn), {
    label: 'Key saved · ••••7f2e',
    detail: null,
    tone: 'success',
    hasKey: true,
  });
  assert.deepEqual(typesafeView({ status: 'invalid', last4: '1234' }, trKo), {
    label: '키가 작동하지 않음 · ••••1234',
    detail: 'TypeSafe가 이 키를 거부했어요. 새 키를 붙여넣으세요.',
    tone: 'danger',
    hasKey: true,
  });
  assert.deepEqual(typesafeView(null, trEn), {
    label: 'No key',
    detail: null,
    tone: 'neutral',
    hasKey: false,
  });
});

test('voiceBuiltinView covers missing, progress, installed, failed, and unsupported', () => {
  assert.deepEqual(voiceBuiltinView({ phase: 'missing' }, trEn), {
    label: 'Built-in engine',
    detail: 'Not installed',
    tone: 'neutral',
    percent: null,
    canInstall: true,
  });
  assert.deepEqual(
    voiceBuiltinView({ phase: 'installing', done: 512 * 1024 * 1024, total: 1024 * 1024 * 1024 }, trEn),
    {
      label: 'Built-in engine',
      detail: '512 MB of 1024 MB',
      tone: 'warning',
      percent: 50,
      canInstall: false,
    },
  );
  assert.deepEqual(voiceBuiltinView({ phase: 'installing' }, trKo), {
    label: '내장 엔진',
    detail: '설치 중…',
    tone: 'warning',
    percent: null,
    canInstall: false,
  });
  assert.equal(voiceBuiltinView({ phase: 'installed' }, trEn).canInstall, false);
  assert.equal(voiceBuiltinView({ phase: 'installed' }, trEn).tone, 'success');
  assert.deepEqual(voiceBuiltinView({ phase: 'failed', error: 'disk full' }, trEn), {
    label: 'Built-in engine',
    detail: 'The install failed: disk full',
    tone: 'danger',
    percent: null,
    canInstall: true,
  });
  assert.deepEqual(voiceBuiltinView({ phase: 'unsupported' }, trEn), {
    label: 'Built-in engine',
    detail: 'Not available on this system',
    tone: 'neutral',
    percent: null,
    canInstall: false,
  });
});

test('voice install helpers only offer install for available GPU packs and track progress', () => {
  assert.equal(voiceGpuCanInstall({ available: true, state: { phase: 'missing' } }), true);
  assert.equal(voiceGpuCanInstall({ available: true, state: { phase: 'failed' } }), true);
  assert.equal(voiceGpuCanInstall({ available: true, state: { phase: 'installed' } }), false);
  assert.equal(voiceGpuCanInstall({ available: false, state: { phase: 'missing' } }), false);
  assert.equal(voiceBusyInstalling({ builtin: { phase: 'installing' } }), true);
  assert.equal(voiceBusyInstalling({ gpu: { state: { phase: 'installing' } } }), true);
  assert.equal(voiceBusyInstalling({ builtin: { phase: 'installed' } }), false);
});

test('planVoiceExternalSave chooses the address-only or key-bearing method', () => {
  assert.deepEqual(planVoiceExternalSave('http://gpu-box:8000', '', false, trEn), {
    ok: true,
    mode: 'gpu',
    url: 'http://gpu-box:8000',
  });
  assert.deepEqual(planVoiceExternalSave('http://gpu-box:8000', '', true, trEn), {
    ok: true,
    mode: 'external',
    url: 'http://gpu-box:8000',
  });
  assert.deepEqual(planVoiceExternalSave('http://gpu-box:8000', '  voice-key ', false, trEn), {
    ok: true,
    mode: 'external',
    url: 'http://gpu-box:8000',
    apiKey: 'voice-key',
  });
  assert.equal(planVoiceExternalSave('', '', false, trEn).ok, false);
  assert.equal(planVoiceExternalSave('ftp://gpu-box', '', false, trEn).ok, false);
  assert.equal(planVoiceExternalSave('http://gpu-box', 'k'.repeat(513), false, trEn).ok, false);
});

test('voiceTtsVoiceLabel localizes the built-in voices', () => {
  assert.equal(voiceTtsVoiceLabel('seoyeon', trEn), 'Seoyeon');
  assert.equal(voiceTtsVoiceLabel('minjun', trKo), '민준');
  assert.equal(voiceTtsVoiceLabel('other', trEn), 'other');
});
