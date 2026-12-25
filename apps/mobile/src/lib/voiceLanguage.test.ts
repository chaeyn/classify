/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  VOICE_LANGUAGE_KEY,
  applyVoiceLanguagePreference,
  getVoiceLanguagePreference,
  parseVoiceLanguagePreference,
  readVoiceLanguagePreference,
  resolveVoiceLanguage,
  subscribeVoiceLanguage,
  voiceLocaleFor,
  writeVoiceLanguagePreference,
} from './voiceLanguage.ts';

test('parseVoiceLanguagePreference defaults unknown and empty values to auto', () => {
  assert.equal(parseVoiceLanguagePreference('auto'), 'auto');
  assert.equal(parseVoiceLanguagePreference('ko'), 'ko');
  assert.equal(parseVoiceLanguagePreference('en'), 'en');
  assert.equal(parseVoiceLanguagePreference(null), 'auto');
  assert.equal(parseVoiceLanguagePreference(''), 'auto');
  assert.equal(parseVoiceLanguagePreference('ja'), 'auto');
});

test('auto resolves to Korean when any preferred locale is Korean', () => {
  assert.equal(
    resolveVoiceLanguage('auto', [{ languageCode: 'en', regionCode: 'US' }, { languageCode: 'ko', regionCode: 'KR' }], 'en'),
    'ko',
  );
});

test('auto resolves to Korean when the device region is KR', () => {
  assert.equal(resolveVoiceLanguage('auto', [{ languageCode: 'en', regionCode: 'KR' }], 'en'), 'ko');
});

test('auto follows the app language otherwise', () => {
  assert.equal(resolveVoiceLanguage('auto', [{ languageCode: 'en', regionCode: 'US' }], 'en'), 'en');
  assert.equal(resolveVoiceLanguage('auto', [{ languageCode: 'en', regionCode: 'US' }], 'ko'), 'ko');
  assert.equal(resolveVoiceLanguage('auto', [], 'en'), 'en');
  assert.equal(resolveVoiceLanguage('auto', [], 'ko'), 'ko');
});

test('explicit preferences override locales and the app language', () => {
  assert.equal(resolveVoiceLanguage('en', [{ languageCode: 'ko', regionCode: 'KR' }], 'ko'), 'en');
  assert.equal(resolveVoiceLanguage('ko', [{ languageCode: 'en', regionCode: 'US' }], 'en'), 'ko');
});

test('voiceLocaleFor maps each language to its speech locale', () => {
  assert.equal(voiceLocaleFor('ko'), 'ko-KR');
  assert.equal(voiceLocaleFor('en'), 'en-US');
});

test('the preference is stored under classify.voice.language and defaults to auto', async () => {
  const store = new Map<string, string>();
  const read = async (key: string) => store.get(key) ?? null;
  const write = async (key: string, value: string) => {
    store.set(key, value);
  };
  assert.equal(await readVoiceLanguagePreference(read), 'auto');
  await writeVoiceLanguagePreference(write, 'ko');
  assert.equal(store.get(VOICE_LANGUAGE_KEY), 'ko');
  assert.equal(VOICE_LANGUAGE_KEY, 'classify.voice.language');
  assert.equal(await readVoiceLanguagePreference(read), 'ko');
  store.set(VOICE_LANGUAGE_KEY, 'invalid');
  assert.equal(await readVoiceLanguagePreference(read), 'auto');
});

test('applying the preference updates listeners and ignores unchanged values', () => {
  applyVoiceLanguagePreference('auto');
  let changes = 0;
  const unsubscribe = subscribeVoiceLanguage(() => {
    changes += 1;
  });
  applyVoiceLanguagePreference('auto');
  assert.equal(changes, 0);
  applyVoiceLanguagePreference('en');
  assert.equal(getVoiceLanguagePreference(), 'en');
  assert.equal(changes, 1);
  unsubscribe();
  applyVoiceLanguagePreference('ko');
  assert.equal(getVoiceLanguagePreference(), 'ko');
  assert.equal(changes, 1);
  applyVoiceLanguagePreference('auto');
});
