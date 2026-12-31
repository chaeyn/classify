/// <reference types="node" />
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { en, ko } from '../i18n/messages.ts';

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

const { createScanGate, decidePairLink, isPairLink, mapPairBodyError, mapPairNetworkError, mapPairStatus } =
  await import('./pairLink.ts');
const { redirectSystemPath } = await import('../app/+native-intent.ts');

const ADDRESS = 'wss://classify.example.com';
const addressLink = (params: string) => `classify://pair?u=${encodeURIComponent(ADDRESS)}&c=ABCDE-FGHJK${params}`;
const KEY_LINK =
  'maru://pair?s=abcdefghijklmnopqrstuvwxyz&k=MCowBQYDK2VwAyEA&r=https%3A%2F%2Frelay.example.com&c=ABCDE-FGHJK';

test('isPairLink recognizes classify and maru pair links only', () => {
  assert.equal(isPairLink(addressLink('')), true);
  assert.equal(isPairLink(KEY_LINK), true);
  assert.equal(isPairLink('classify://pair'), true);
  assert.equal(isPairLink('classify:/pair?u=wss%3A%2F%2Fclassify.example.com&c=ABCDEF'), true);
  assert.equal(isPairLink('https://classify.example.com/pair?u=x&c=ABCDEF'), false);
  assert.equal(isPairLink('classify://settings?u=x'), false);
  assert.equal(isPairLink('not a link'), false);
  assert.equal(isPairLink(''), false);
});

test('decidePairLink accepts an address link and defaults the device name to iPhone', () => {
  assert.deepEqual(decidePairLink(addressLink(''), false), {
    kind: 'address',
    address: ADDRESS,
    code: 'ABCDE-FGHJK',
    name: 'iPhone',
  });
});

test('decidePairLink keeps the device name from n and accepts the maru scheme', () => {
  assert.deepEqual(decidePairLink(addressLink('&n=Test%20Phone').replace('classify://', 'maru://'), false), {
    kind: 'address',
    address: ADDRESS,
    code: 'ABCDE-FGHJK',
    name: 'Test Phone',
  });
});

test('decidePairLink reports a key link as unsupported by this phone build', () => {
  assert.deepEqual(decidePairLink(KEY_LINK, false), { kind: 'key', name: 'iPhone' });
  assert.deepEqual(decidePairLink(KEY_LINK.replace('maru://', 'classify://') + '&n=Test%20Phone', false), {
    kind: 'key',
    name: 'Test Phone',
  });
});

test('decidePairLink keeps an existing pairing and reports already paired', () => {
  assert.deepEqual(decidePairLink(addressLink(''), true), { kind: 'paired' });
  assert.deepEqual(decidePairLink(KEY_LINK, true), { kind: 'paired' });
  assert.deepEqual(decidePairLink('classify://pair?c=bad', true), { kind: 'paired' });
});

test('decidePairLink reports malformed pair links as invalid', () => {
  for (const raw of [
    'classify://pair',
    'classify://pair?u=wss%3A%2F%2Fclassify.example.com',
    'classify://pair?c=ABCDE-FGHJK',
    'classify://pair?u=https%3A%2F%2Fclassify.example.com&c=ABCDE-FGHJK',
    'classify://pair?u=wss%3A%2F%2Fclassify.example.com&c=AB',
    'classify://pair?u=wss%3A%2F%2Fclassify.example.com&c=ABCDE-FGHJK&s=abcdefghijklmnopqrstuvwxyz',
    'maru://pair?s=abcdefghijklmnopqrstuvwxyz&k=MCowBQYDK2VwAyEA&c=ABCDE-FGHJK',
    `classify://pair?u=${encodeURIComponent(ADDRESS)}&c=ABCDE-FGHJK&n=${'a'.repeat(65)}`,
    `classify://pair?${'u=wss%3A%2F%2Fclassify.example.com&'.repeat(60)}c=ABCDE-FGHJK`,
  ]) {
    assert.deepEqual(decidePairLink(raw, false), { kind: 'invalid' }, raw);
  }
});

test('decidePairLink ignores links that are not pairing links', () => {
  for (const raw of [
    'https://classify.example.com/pair?u=wss%3A%2F%2Fclassify.example.com&c=ABCDE-FGHJK',
    'classify://settings?theme=dark',
    'maru://open?conversation=c1',
    'https://example.com',
    'plain text',
    '',
  ]) {
    assert.deepEqual(decidePairLink(raw, false), { kind: 'ignore' }, raw);
  }
});

test('native intent leaves pairing links to the root handler', () => {
  assert.equal(redirectSystemPath({ path: addressLink(''), initial: true }), null);
  assert.equal(redirectSystemPath({ path: KEY_LINK, initial: false }), null);
  assert.equal(redirectSystemPath({ path: '/pair?u=x', initial: false }), null);
  assert.equal(redirectSystemPath({ path: null, initial: true }), null);
  assert.equal(redirectSystemPath({ path: '/settings/general', initial: false }), '/settings/general');
});

test('scan gate debounces the same payload within its window', () => {
  let now = 0;
  const gate = createScanGate({ windowMs: 1500, now: () => now });
  assert.equal(gate.accept('classify://pair?u=x'), true);
  assert.equal(gate.accept('classify://pair?u=x'), false);
  now = 1000;
  assert.equal(gate.accept('classify://pair?u=x'), false);
  assert.equal(gate.accept('https://example.com'), true);
  assert.equal(gate.accept('https://example.com'), false);
  assert.equal(gate.accept('classify://pair?u=x'), true);
  now = 2500;
  assert.equal(gate.accept('classify://pair?u=x'), true);
  assert.equal(gate.accept('   '), false);
});

test('scan gate reset allows the same payload again and uses a real clock by default', () => {
  const gate = createScanGate();
  assert.equal(gate.accept('a'), true);
  assert.equal(gate.accept('a'), false);
  gate.reset();
  assert.equal(gate.accept('a'), true);
});

test('mapPairStatus maps authorization, conflict, access, and generic failures', () => {
  assert.deepEqual(mapPairStatus(401), { key: 'pair.error.401' });
  assert.deepEqual(mapPairStatus(409), { key: 'pair.error.409' });
  assert.deepEqual(mapPairStatus(403), { key: 'pair.error.access', params: { status: 403 } });
  assert.deepEqual(mapPairStatus(302), { key: 'pair.error.access', params: { status: 302 } });
  assert.deepEqual(mapPairStatus(500), { key: 'pair.error.failed', params: { status: 500 } });
});

test('mapPairNetworkError and mapPairBodyError map unreachable and non-Classify responses', () => {
  assert.deepEqual(mapPairNetworkError('Network request failed'), {
    key: 'pair.error.unreachable',
    params: { message: 'Network request failed' },
  });
  assert.deepEqual(mapPairBodyError(200, 'text/html'), {
    key: 'pair.error.notClassify',
    params: { status: 200, type: 'text/html' },
  });
});

test('mapped pairing failures have English and Korean copy', () => {
  const keys = [
    mapPairStatus(401).key,
    mapPairStatus(409).key,
    mapPairStatus(403).key,
    mapPairStatus(500).key,
    mapPairNetworkError('x').key,
    mapPairBodyError(200, 'text/html').key,
  ];
  for (const key of keys) {
    assert.ok(key in en, key);
    assert.ok(key in ko, key);
  }
  for (const text of [String(en['pair.error.401']), String(ko['pair.error.401'])]) {
    assert.match(text, /QR/);
  }
  assert.match(String(en['pair.error.409']), /classify device revoke/);
  assert.match(String(en['pair.error.access']), /Cloudflare Access/);
  assert.match(String(en['pair.error.notClassify']), /Classify Server/);
  assert.match(String(en['pair.invalidLink']), /invalid or incomplete/);
  assert.match(String(en['pair.keyNeedsConnect']), /Connect/);
  assert.match(String(en['pair.keyNeedsConnect']), /address QR/);
  assert.match(String(en['pair.alreadyPaired.body']), /already paired/);
  assert.match(String(en['pair.scan.notPairing']), /Not a Classify pairing QR code/);
  assert.match(String(en['pair.scan.cameraDeniedTitle']), /Camera/);
  assert.match(String(en['pair.scan.cameraUnavailable']), /camera/);
});
