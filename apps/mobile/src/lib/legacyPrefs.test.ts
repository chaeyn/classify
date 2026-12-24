/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LEGACY_PREFIX, legacyPrefKey, readWithLegacy } from './legacyPrefs.ts';

test('maps every Classify local preference key to its legacy Maru key', () => {
  assert.equal(LEGACY_PREFIX, 'maru.');
  assert.equal(legacyPrefKey('classify.language'), 'maru.language');
  assert.equal(legacyPrefKey('classify.theme'), 'maru.theme');
  assert.equal(legacyPrefKey('classify.notifications'), 'maru.notifications');
  assert.equal(legacyPrefKey('classify.notifications.preview'), 'maru.notifications.preview');
  assert.equal(legacyPrefKey('classify.device.secretKey'), 'maru.device.secretKey');
  assert.equal(legacyPrefKey('classify.pairing'), 'maru.pairing');
  assert.equal(legacyPrefKey('other.key'), null);
});

test('reads the new key first and falls back to the legacy key', async () => {
  const store = new Map<string, string>([
    ['maru.theme', 'dark'],
    ['maru.language', 'ko'],
  ]);
  const read = async (key: string) => store.get(key) ?? null;
  assert.equal(await readWithLegacy(read, 'classify.theme'), 'dark');
  assert.equal(await readWithLegacy(read, 'classify.language'), 'ko');
  assert.equal(await readWithLegacy(read, 'classify.notifications'), null);
  store.set('classify.theme', 'light');
  assert.equal(await readWithLegacy(read, 'classify.theme'), 'light');
});
