import { createHash } from 'node:crypto';
import { createRosterCache, createRosterTimer } from './rosterCache.ts';

const DELAY_MS = 300;
const RUNS = 3;

const digest = async (text) => createHash('sha256').update(text).digest('hex');

function memoryStorage() {
  const files = new Map();
  return {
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
    },
  };
}

const scope = { url: 'wss://bench.example.com', device: 'bench-device' };
const roster = {
  bots: [
    {
      id: 'bot-a',
      name: 'Alpha',
      appearance: { avatar: 'ball', color: '#66CDF9' },
      orchestrator: false,
      chain: [{ model: 'test-model' }],
      effort: null,
      permission: null,
      allowlist: [],
      device: null,
      createdAt: '2026-12-20T10:00:00.000Z',
    },
  ],
  conversations: [
    {
      id: 'main-a',
      bot: 'bot-a',
      kind: 'main',
      title: null,
      model: null,
      effort: null,
      permission: null,
      lastSeq: 1,
      readSeq: 1,
      unread: 0,
      lastAt: '2026-12-22T10:00:00.000Z',
      preview: null,
    },
  ],
  pins: ['bot-a'],
  hidden: [],
};

const delayedBotList = () =>
  new Promise((resolve) => {
    setTimeout(() => resolve(roster), DELAY_MS);
  });

async function measure(withCache) {
  const cache = createRosterCache({ storage: memoryStorage(), digest });
  if (withCache) await cache.write(scope, roster, 'a'.repeat(32));
  const timer = createRosterTimer();
  timer.start();
  if (withCache) {
    const cached = await cache.read(scope);
    if (cached) timer.firstList();
  }
  await delayedBotList();
  timer.firstList();
  timer.serverSync();
  return timer.snapshot();
}

const rows = [];
for (let i = 0; i < RUNS; i += 1) {
  const before = await measure(false);
  const after = await measure(true);
  rows.push({ run: i + 1, delayMs: DELAY_MS, beforeMs: before.firstListMs, afterMs: after.firstListMs, serverSyncMs: after.serverSyncMs });
}
console.log(JSON.stringify({ delayMs: DELAY_MS, rows }, null, 2));
