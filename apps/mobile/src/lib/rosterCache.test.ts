/// <reference types="node" />
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  createRosterCache,
  createRosterTimer,
  parseRosterCache,
  rosterFileName,
  rosterScopeText,
  ROSTER_CACHE_VERSION,
  serializeRosterCache,
  validateRosterCache,
  type RosterCacheEntry,
  type RosterCacheStorage,
  type RosterData,
  type RosterScope,
} from './rosterCache.ts';
import type { Bot, Conversation } from '../protocol';

const digest = async (text: string) => createHash('sha256').update(text).digest('hex');

function memoryStorage(initial: Record<string, string> = {}): RosterCacheStorage & {
  files: Map<string, string>;
  cleared: () => number;
} {
  const files = new Map(Object.entries(initial));
  let clearCount = 0;
  return {
    files,
    cleared: () => clearCount,
    async read(name) {
      return files.get(name) ?? null;
    },
    async write(name, text) {
      files.set(name, text);
    },
    async remove(name) {
      files.delete(name);
    },
    async clear() {
      files.clear();
      clearCount += 1;
    },
  };
}

function bot(id: string, name: string): Bot {
  return {
    id,
    name,
    appearance: { avatar: 'ball', color: '#66CDF9' },
    orchestrator: false,
    chain: [{ model: 'test-model' }],
    effort: null,
    permission: null,
    allowlist: [],
    device: null,
    createdAt: '2026-12-20T10:00:00.000Z',
  } as Bot;
}

function conversation(id: string, botId: string, kind: Conversation['kind'], extra: Partial<Conversation> = {}): Conversation {
  return {
    id,
    bot: botId,
    kind,
    title: null,
    model: null,
    effort: null,
    permission: null,
    lastSeq: 3,
    readSeq: 2,
    unread: 1,
    lastAt: '2026-12-22T10:00:00.000Z',
    preview: 'Latest line',
    ...extra,
  } as Conversation;
}

function roster(prefix = 'a'): RosterData {
  return {
    bots: [bot(`bot-${prefix}-1`, 'Alpha'), bot(`bot-${prefix}-2`, 'Beta')],
    conversations: [
      conversation(`main-${prefix}-1`, `bot-${prefix}-1`, 'main'),
      conversation(`team-${prefix}-1`, `bot-${prefix}-2`, 'team', {
        title: 'Launch week',
        members: [
          { bot: `bot-${prefix}-1`, role: 'leader' },
          { bot: `bot-${prefix}-2`, role: 'member' },
        ],
        seats: [
          { bot: `bot-${prefix}-1`, conversation: `seat-${prefix}-1` },
          { bot: `bot-${prefix}-2`, conversation: `seat-${prefix}-2` },
        ],
      }),
    ],
    pins: [`bot-${prefix}-2`],
    hidden: [`bot-${prefix}-1`],
  };
}

const savedAt = '2026-12-30T12:00:00.000Z';
const scope = (url: string, device: string): RosterScope => ({ url, device });

function rawEntry(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: ROSTER_CACHE_VERSION,
    savedAt,
    dataId: 'a'.repeat(32),
    ...roster('a'),
    ...overrides,
  });
}

test('cache round-trips roster metadata per pairing scope without storing url or device in the file', async () => {
  const storage = memoryStorage();
  const cache = createRosterCache({ storage, digest, now: () => savedAt });
  const target = scope('wss://alpha.example.com', 'device-1');
  const data = roster('a');
  await cache.write(target, data, 'a'.repeat(32));

  assert.equal(storage.files.size, 1);
  const [name, text] = [...storage.files.entries()][0];
  assert.equal(name, rosterFileName(await digest(rosterScopeText(target))));
  assert.match(name, /^roster-[0-9a-f]{64}\.json$/);
  assert.doesNotMatch(name, /alpha|device-1/);
  assert.doesNotMatch(text, /alpha\.example\.com|device-1/);
  assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ['bots', 'conversations', 'dataId', 'hidden', 'pins', 'savedAt', 'version']);

  const loaded = await cache.read(target);
  assert.ok(loaded);
  assert.equal(loaded.version, ROSTER_CACHE_VERSION);
  assert.equal(loaded.savedAt, savedAt);
  assert.equal(loaded.dataId, 'a'.repeat(32));
  assert.deepEqual(loaded.bots, data.bots);
  assert.deepEqual(loaded.conversations, data.conversations);
  assert.deepEqual(loaded.pins, data.pins);
  assert.deepEqual(loaded.hidden, data.hidden);
});

test('cache parser rejects corrupt, wrong-version, and mismatched shapes', () => {
  assert.equal(parseRosterCache(''), null);
  assert.equal(parseRosterCache('{'), null);
  assert.equal(parseRosterCache('null'), null);
  assert.equal(parseRosterCache('[]'), null);
  assert.equal(parseRosterCache('"text"'), null);
  assert.equal(parseRosterCache('{'.repeat(10_000)), null);

  for (const overrides of [
    { version: 0 },
    { version: 2 },
    { version: '1' },
    { savedAt: 'yesterday' },
    { dataId: 42 },
    { dataId: '' },
    { bots: 'not-an-array' },
    { bots: [null] },
    { bots: [{ ...bot('bot-a', 'Alpha'), id: '' }] },
    { bots: [{ ...bot('bot-a', 'Alpha'), appearance: 'ball' }] },
    { bots: [{ ...bot('bot-a', 'Alpha'), chain: 'none' }] },
    { conversations: {} },
    { conversations: [{ ...conversation('main-a', 'bot-a', 'main'), unread: -1 }] },
    { conversations: [{ ...conversation('main-a', 'bot-a', 'main'), kind: 'unknown' }] },
    { conversations: [{ ...conversation('main-a', 'bot-a', 'main'), lastSeq: '3' }] },
    { conversations: [{ ...conversation('main-a', 'bot-a', 'main'), members: [{ bot: 'bot-a', role: 'boss' }] }] },
    { conversations: [{ ...conversation('main-a', 'bot-a', 'main'), seats: [{ bot: 'bot-a' }] }] },
    { pins: 'bot-a' },
    { pins: [''] },
    { hidden: [1] },
  ]) {
    assert.equal(parseRosterCache(rawEntry(overrides)), null, JSON.stringify(overrides));
  }
  assert.equal(validateRosterCache(null), null);
  assert.ok(parseRosterCache(rawEntry()));
});

test('corrupt cached file is discarded and read returns null without throwing', async () => {
  const target = scope('wss://alpha.example.com', 'device-1');
  const name = rosterFileName(await digest(rosterScopeText(target)));
  const storage = memoryStorage({ [name]: '{"version":1,' });
  const cache = createRosterCache({ storage, digest, now: () => savedAt });

  assert.equal(await cache.read(target), null);
  assert.equal(storage.files.has(name), false);
});

test('wrong version or mismatched server data identity is discarded silently', async () => {
  const target = scope('wss://alpha.example.com', 'device-1');
  const name = rosterFileName(await digest(rosterScopeText(target)));
  const wrongVersion = memoryStorage({ [name]: rawEntry({ version: 99 }) });
  const versionCache = createRosterCache({ storage: wrongVersion, digest, now: () => savedAt });
  assert.equal(await versionCache.read(target), null);
  assert.equal(wrongVersion.files.size, 0);

  const mismatch = memoryStorage({ [name]: rawEntry({ dataId: 'a'.repeat(32) }) });
  const identityCache = createRosterCache({ storage: mismatch, digest, now: () => savedAt });
  assert.equal(await identityCache.read(target, 'b'.repeat(32)), null);
  assert.equal(mismatch.files.size, 0);
});

test('cache is isolated per server address and per device', async () => {
  const storage = memoryStorage();
  const cache = createRosterCache({ storage, digest, now: () => savedAt });
  const alpha = scope('wss://alpha.example.com', 'device-1');
  const beta = scope('wss://beta.example.com', 'device-1');
  const otherDevice = scope('wss://alpha.example.com', 'device-2');

  await cache.write(alpha, roster('a'), 'a'.repeat(32));
  assert.ok(await cache.read(alpha));
  assert.equal(await cache.read(beta), null);
  assert.equal(await cache.read(otherDevice), null);
  assert.equal(storage.files.size, 1);
});

test('unpair and identity reset discard cached rosters', async () => {
  const storage = memoryStorage();
  const cache = createRosterCache({ storage, digest, now: () => savedAt });
  const alpha = scope('wss://alpha.example.com', 'device-1');
  await cache.write(alpha, roster('a'), 'a'.repeat(32));
  await cache.discardAll();
  assert.equal(storage.cleared(), 1);
  assert.equal(await cache.read(alpha), null);
  await cache.discardAll();
  assert.equal(await cache.read(alpha), null);
});

test('address change discards the previous server cache', async () => {
  const storage = memoryStorage();
  const cache = createRosterCache({ storage, digest, now: () => savedAt });
  const alpha = scope('wss://alpha.example.com', 'device-1');
  const beta = scope('wss://beta.example.com', 'device-1');
  await cache.write(alpha, roster('a'), 'a'.repeat(32));
  await cache.discard(alpha);
  assert.equal(storage.files.size, 0);
  assert.equal(await cache.read(beta), null);
  assert.equal(await cache.read(alpha), null);
});

test('switching servers never applies the previous server roster, even briefly', async () => {
  const storage = memoryStorage();
  const cache = createRosterCache({ storage, digest, now: () => savedAt });
  const serverA = scope('wss://alpha.example.com', 'device-a');
  const serverB = scope('wss://beta.example.com', 'device-b');
  await cache.write(serverA, roster('a'), 'a'.repeat(32));

  const rosterFileA = rosterFileName(await digest(rosterScopeText(serverA)));
  await cache.discard(serverB);
  const afterSwitch = await cache.read(serverB);
  assert.equal(afterSwitch, null);
  assert.equal(storage.files.has(rosterFileA), true);

  await cache.discardAll();
  assert.equal(storage.files.size, 0);
  assert.equal(await cache.read(serverA), null);
  assert.equal(await cache.read(serverB), null);
});

test('failed digest or storage never throws from cache code', async () => {
  const storage = memoryStorage();
  const brokenDigest = createRosterCache({ storage, digest: async () => 'not-hex', now: () => savedAt });
  const target = scope('wss://alpha.example.com', 'device-1');
  await brokenDigest.write(target, roster('a'), 'a'.repeat(32));
  assert.equal(await brokenDigest.read(target), null);
  assert.equal(storage.files.size, 0);
  assert.throws(() => rosterFileName('bad'));

  const failing: RosterCacheStorage = {
    async read() {
      throw new Error('read failed');
    },
    async write() {
      throw new Error('write failed');
    },
    async remove() {
      throw new Error('remove failed');
    },
    async clear() {
      throw new Error('clear failed');
    },
  };
  const cache = createRosterCache({ storage: failing, digest, now: () => savedAt });
  await cache.write(target, roster('a'), 'a'.repeat(32));
  assert.equal(await cache.read(target), null);
  await cache.discard(target);
  await cache.discardAll();
});

test('cache-first path resolves the roster before a delayed bot.list response', async () => {
  const storage = memoryStorage();
  const cache = createRosterCache({ storage, digest, now: () => savedAt });
  const target = scope('wss://alpha.example.com', 'device-1');
  await cache.write(target, roster('a'), 'a'.repeat(32));

  const timer = createRosterTimer();
  timer.start();
  const cached = await cache.read(target);
  if (cached) timer.firstList();
  await new Promise<void>((resolve) => setTimeout(resolve, 250));
  timer.serverSync();
  const snapshot = timer.snapshot();

  assert.ok(cached);
  assert.ok(snapshot.firstListMs !== null && snapshot.firstListMs < 100);
  assert.ok(snapshot.serverSyncMs !== null && snapshot.serverSyncMs >= 240);
  assert.ok(snapshot.firstListMs! < snapshot.serverSyncMs!);
});

test('roster timer records only the first list and sync marks', () => {
  let now = 1000;
  const timer = createRosterTimer(() => now);
  assert.deepEqual(timer.snapshot(), { startedAt: null, firstListMs: null, serverSyncMs: null });
  timer.start();
  now = 1025;
  timer.firstList();
  now = 1050;
  timer.firstList();
  now = 1300;
  timer.serverSync();
  now = 1400;
  timer.serverSync();
  assert.deepEqual(timer.snapshot(), { startedAt: 1000, firstListMs: 25, serverSyncMs: 300 });
});

test('serialize refuses invalid entries', () => {
  const invalid = { version: ROSTER_CACHE_VERSION, savedAt, bots: [], conversations: [], pins: [''], hidden: [] } as RosterCacheEntry;
  assert.throws(() => serializeRosterCache(invalid));
});
