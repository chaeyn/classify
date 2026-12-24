/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { en, ko } from './messages.ts';

const texts = (value: string | { one: string; other: string }): string[] =>
  typeof value === 'string' ? [value] : [value.one, value.other];

const allTexts = [en, ko].flatMap((catalog) =>
  Object.values(catalog).flatMap((value) => texts(value)),
);

test('English and Korean catalogs define the same keys', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ko).sort());
});

test('user-visible mobile copy uses Classify and classifies the server as Classify Server', () => {
  for (const key of [
    'banner.moved',
    'pair.heading',
    'pair.error.notClassify',
    'settings.version',
    'notifications.blocked',
    'notifications.blockedBody',
    'settings.connection.movedFooter',
  ] as const) {
    for (const text of [...texts(en[key]), ...texts(ko[key])]) {
      assert.match(text, /Classify/, key);
    }
  }
  for (const key of ['pair.heading', 'pair.error.notClassify'] as const) {
    for (const text of [...texts(en[key]), ...texts(ko[key])]) {
      assert.match(text, /Classify Server/, key);
    }
  }
});

test('mobile copy uses classify CLI command examples', () => {
  for (const text of allTexts) {
    assert.doesNotMatch(text, /\bMaru\b/);
    assert.doesNotMatch(text, /마루/);
    const withoutCommands = text.replace(/\bclassify device (pair|revoke)\b/g, '');
    assert.doesNotMatch(withoutCommands, /\bmaru\b/i, text);
  }
  for (const catalog of [en, ko]) {
    for (const text of texts(catalog['pair.error.401'])) assert.match(text, /classify device pair/);
    for (const text of texts(catalog['pair.error.409'])) assert.match(text, /classify device revoke/);
    for (const text of texts(catalog['settings.connection.unpairFooter'])) {
      assert.match(text, /classify device revoke/);
    }
  }
});

test('home section labels and the person fallback are localized in both catalogs', () => {
  assert.equal(en['home.pinnedBots'], 'Pinned bots');
  assert.equal(ko['home.pinnedBots'], '고정된 봇');
  assert.equal(en['person.you'], 'You');
  assert.equal(ko['person.you'], '나');
});

test('voice setup copy points to the CLI install command and the current settings screen', () => {
  for (const catalog of [en, ko]) {
    for (const key of ['chat.voice.notInstalled', 'chat.voice.noEngine', 'voice.cliHint'] as const) {
      assert.match(texts(catalog[key]).join(' '), /classify settings set --voice-install/, key);
    }
    for (const text of Object.values(catalog).flatMap((value) => texts(value))) {
      assert.doesNotMatch(text, /Settings > Voice|설정 > 음성/);
    }
  }
});
