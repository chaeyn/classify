/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  VOICE_LOCALE_AUTO,
  VOICE_LOCALE_KEY,
  applyVoiceLocalePreference,
  getVoiceLocalePreference,
  isVoiceLocaleTag,
  parseVoiceLocalePreference,
  readVoiceLocalePreference,
  resolveVoiceLocale,
  subscribeVoiceLocale,
  voiceLanguageCode,
  writeVoiceLocalePreference,
} from './voiceLanguage.ts';

test('parseVoiceLocalePreference accepts auto and BCP-47 tags and defaults anything else', () => {
  assert.equal(parseVoiceLocalePreference('auto'), 'auto');
  assert.equal(parseVoiceLocalePreference('ko-KR'), 'ko-KR');
  assert.equal(parseVoiceLocalePreference('en-US'), 'en-US');
  assert.equal(parseVoiceLocalePreference('ja-JP'), 'ja-JP');
  assert.equal(parseVoiceLocalePreference('zh-Hant-TW'), 'zh-Hant-TW');
  assert.equal(parseVoiceLocalePreference(null), 'auto');
  assert.equal(parseVoiceLocalePreference(''), 'auto');
  assert.equal(parseVoiceLocalePreference('k'), 'auto');
  assert.equal(parseVoiceLocalePreference('ko_KR'), 'auto');
  assert.equal(parseVoiceLocalePreference('ko-KR-'), 'auto');
  assert.equal(parseVoiceLocalePreference('en-123456789'), 'auto');
  assert.equal(parseVoiceLocalePreference('123'), 'auto');
});

test('isVoiceLocaleTag checks the BCP-47 shape', () => {
  assert.equal(isVoiceLocaleTag('ko-KR'), true);
  assert.equal(isVoiceLocaleTag('ja'), true);
  assert.equal(isVoiceLocaleTag('zh-Hant-TW'), true);
  assert.equal(isVoiceLocaleTag('auto'), false);
  assert.equal(isVoiceLocaleTag('ko_KR'), false);
  assert.equal(isVoiceLocaleTag(''), false);
});

test('auto follows the app UI language and explicit tags are kept', () => {
  assert.equal(resolveVoiceLocale('auto', 'ko'), 'ko-KR');
  assert.equal(resolveVoiceLocale('auto', 'en'), 'en-US');
  assert.equal(resolveVoiceLocale('ko-KR', 'en'), 'ko-KR');
  assert.equal(resolveVoiceLocale('en-US', 'ko'), 'en-US');
  assert.equal(resolveVoiceLocale('ja-JP', 'en'), 'ja-JP');
});

test('invalid or empty preferences fall back to the app language', () => {
  assert.equal(resolveVoiceLocale('', 'ko'), 'ko-KR');
  assert.equal(resolveVoiceLocale('not a locale', 'en'), 'en-US');
  assert.equal(resolveVoiceLocale(null as unknown as string, 'ko'), 'ko-KR');
  assert.equal(VOICE_LOCALE_AUTO, 'auto');
});

test('voiceLanguageCode extracts the base language for the server', () => {
  assert.equal(voiceLanguageCode('ko-KR'), 'ko');
  assert.equal(voiceLanguageCode('en-US'), 'en');
  assert.equal(voiceLanguageCode('ja-JP'), 'ja');
  assert.equal(voiceLanguageCode('pt-BR'), 'pt');
  assert.equal(voiceLanguageCode('KO-kr'), 'ko');
});

test('the preference is stored under classify.voiceLanguage and defaults to auto', async () => {
  const store = new Map<string, string>();
  const read = async (key: string) => store.get(key) ?? null;
  const write = async (key: string, value: string) => {
    store.set(key, value);
  };
  assert.equal(await readVoiceLocalePreference(read), 'auto');
  await writeVoiceLocalePreference(write, 'ja-JP');
  assert.equal(store.get(VOICE_LOCALE_KEY), 'ja-JP');
  assert.equal(VOICE_LOCALE_KEY, 'classify.voiceLanguage');
  assert.equal(await readVoiceLocalePreference(read), 'ja-JP');
  store.set(VOICE_LOCALE_KEY, 'not a locale');
  assert.equal(await readVoiceLocalePreference(read), 'auto');
});

test('applying the preference updates listeners and ignores unchanged values', () => {
  applyVoiceLocalePreference('auto');
  let changes = 0;
  const unsubscribe = subscribeVoiceLocale(() => {
    changes += 1;
  });
  applyVoiceLocalePreference('auto');
  assert.equal(changes, 0);
  applyVoiceLocalePreference('en-US');
  assert.equal(getVoiceLocalePreference(), 'en-US');
  assert.equal(changes, 1);
  unsubscribe();
  applyVoiceLocalePreference('ja-JP');
  assert.equal(getVoiceLocalePreference(), 'ja-JP');
  assert.equal(changes, 1);
  applyVoiceLocalePreference('auto');
});
