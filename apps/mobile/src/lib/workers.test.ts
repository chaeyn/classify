/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Conversation, Worker } from '../protocol';
import { en, ko } from '../i18n/messages.ts';
import {
  WORKER_FINISHED_WINDOW_MS,
  WORKER_KIND_KEYS,
  WORKER_STATUS_KEYS,
  formatWorkerElapsed,
  isLiveWorker,
  mapWithConcurrency,
  mergeWorkers,
  replaceScopedWorkers,
  sortWorkers,
  upsertWorker,
  upsertWorkers,
  workerActivityPreview,
  workerBotListParams,
  workerElapsedMs,
  workerEngineName,
  workerKindKey,
  workerListGate,
  workerListItems,
  workerListParams,
  workerListScope,
  workerListSupported,
  workerPstackRow,
  workerSections,
  workerStatusBucket,
  workerStatusKey,
  workersForChat,
} from './workers.ts';

type Catalog = Readonly<Record<string, string | { readonly one: string; readonly other: string }>>;

function translator(catalog: Catalog) {
  return (key: string, params?: Readonly<Record<string, string | number>>) => {
    const message = catalog[key];
    const text = typeof message === 'string' ? message : '';
    return text.replace(/\{(\w+)\}/g, (match, name: string) =>
      params && name in params ? String(params[name]) : match,
    );
  };
}

const tEn = translator(en);
const tKo = translator(ko);

const NOW = Date.parse('2026-01-02T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

function worker(id: string, extra: Partial<Worker> = {}): Worker {
  return {
    id,
    bot: 'bot-a',
    conversation: 'conv-a',
    turn: null,
    kind: 'local-agent',
    engine: 'claude',
    prompt: 'Do the secret task',
    status: 'running',
    title: `Worker ${id}`,
    progress: null,
    activity: null,
    stopRequested: false,
    seen: true,
    device: null,
    folder: null,
    placement: null,
    tmux: null,
    transcript: null,
    capabilities: [],
    links: null,
    startedAt: new Date(NOW - 10 * 60 * 1000).toISOString(),
    updatedAt: new Date(NOW - 60 * 1000).toISOString(),
    ...extra,
  } as Worker;
}

function conversation(id: string, bot: string, kind: Conversation['kind'], extra: Partial<Conversation> = {}): Conversation {
  return {
    id,
    bot,
    kind,
    title: null,
    model: null,
    effort: null,
    permission: null,
    lastSeq: 1,
    readSeq: 1,
    unread: 0,
    lastAt: new Date(NOW).toISOString(),
    preview: null,
    ...extra,
  } as Conversation;
}

const kinds = ['terminal', 'local-agent', 'cloud-agent', 'ci', 'pr', 'command', 'other'] as const;
const statuses = ['queued', 'running', 'waiting', 'blocked', 'done', 'failed', 'cancelled', 'stale', 'needs-input'] as const;

test('liveness treats queued, running, waiting, blocked, and needs-input as live', () => {
  for (const status of ['queued', 'running', 'waiting', 'blocked', 'needs-input'] as const) {
    assert.equal(isLiveWorker(worker('w', { status })), true, status);
  }
  for (const status of ['done', 'failed', 'cancelled', 'stale'] as const) {
    assert.equal(isLiveWorker(worker('w', { status })), false, status);
  }
});

test('status buckets keep only live statuses and count needs-input separately', () => {
  assert.equal(workerStatusBucket('queued'), 'queued');
  assert.equal(workerStatusBucket('running'), 'running');
  assert.equal(workerStatusBucket('waiting'), 'waiting');
  assert.equal(workerStatusBucket('blocked'), 'blocked');
  assert.equal(workerStatusBucket('needs-input'), 'needsInput');
  for (const status of ['done', 'failed', 'cancelled', 'stale'] as const) {
    assert.equal(workerStatusBucket(status), null, status);
  }
  for (const status of statuses) {
    assert.equal(workerStatusKey(status), WORKER_STATUS_KEYS[status]);
  }
  for (const kind of kinds) {
    assert.equal(workerKindKey(kind), WORKER_KIND_KEYS[kind]);
  }
});

test('engine labels map known engines and fall back to the engine name', () => {
  assert.equal(workerEngineName('claude'), 'Claude Code');
  assert.equal(workerEngineName('codex'), 'Codex');
  assert.equal(workerEngineName('dsh'), 'DeepSeek Harness');
  assert.equal(workerEngineName(worker('dsh-worker', { engine: 'dsh' }).engine), 'DeepSeek Harness');
  assert.equal(workerEngineName('custom-engine'), 'custom-engine');
  assert.equal(workerEngineName(null), null);
  assert.equal(workerEngineName(undefined), null);
});

test('pstack rows mirror desktop wording for every state', () => {
  const cases: { pstack: Worker['pstack']; en: string; ko?: string }[] = [
    { pstack: { state: 'active', version: '1.2.3', entry: 'default' }, en: 'pstack 1.2.3 active · default entry', ko: 'pstack 1.2.3 활성 · 기본 진입' },
    { pstack: { state: 'active', version: '1.2.3', entry: 'explicit' }, en: 'pstack 1.2.3 active · explicit entry', ko: 'pstack 1.2.3 활성 · 명시적 진입' },
    { pstack: { state: 'active', version: '1.2.3' }, en: 'pstack 1.2.3 active' },
    { pstack: { state: 'active' }, en: 'pstack active', ko: 'pstack 활성' },
    { pstack: { state: 'loaded', version: '1.2.3' }, en: 'pstack 1.2.3 loaded · skill invocation not confirmed', ko: 'pstack 1.2.3 로드됨 · 스킬 호출은 확인되지 않음' },
    { pstack: { state: 'loaded' }, en: 'pstack loaded · skill invocation not confirmed', ko: 'pstack 로드됨 · 스킬 호출은 확인되지 않음' },
    { pstack: { state: 'missing' }, en: 'pstack missing', ko: 'pstack 없음' },
    { pstack: { state: 'missing', reason: 'binary not found' }, en: 'pstack missing · binary not found', ko: 'pstack 없음 · binary not found' },
    { pstack: { state: 'unsupported' }, en: 'pstack unsupported', ko: 'pstack 지원되지 않음' },
    { pstack: { state: 'unsupported', reason: 'engine has no pstack' }, en: 'pstack unsupported · engine has no pstack', ko: 'pstack 지원되지 않음 · engine has no pstack' },
    { pstack: { state: 'disabled' }, en: 'Started without pstack', ko: '이 Worker는 pstack을 끄고 시작함' },
  ];
  for (const entry of cases) {
    const row = workerPstackRow(worker('w', { kind: 'local-agent', pstack: entry.pstack }), tEn as never);
    assert.ok(row, entry.en);
    assert.equal(row.state, entry.pstack?.state);
    assert.equal(row.text, entry.en);
    if (entry.pstack?.state === 'loaded') assert.doesNotMatch(row.text, /active/);
    if (entry.ko) {
      const korean = workerPstackRow(worker('w', { kind: 'terminal', pstack: entry.pstack }), tKo as never);
      assert.equal(korean?.text, entry.ko);
    }
  }
});

test('pstack rows are absent for excluded kinds, missing pstack, and unknown states', () => {
  assert.equal(workerPstackRow(worker('cloud', { kind: 'cloud-agent', pstack: { state: 'active' } }), tEn as never), null);
  assert.equal(workerPstackRow(worker('command', { kind: 'command', pstack: { state: 'active' } }), tEn as never), null);
  assert.equal(workerPstackRow(worker('ci', { kind: 'ci', pstack: { state: 'active' } }), tEn as never), null);
  assert.equal(workerPstackRow(worker('unknown', { kind: 'local-agent', pstack: { state: 'bogus' } as never }), tEn as never), null);

  const legacy = worker('legacy', { kind: 'local-agent' });
  const before = JSON.stringify(legacy);
  assert.equal('pstack' in legacy, false);
  assert.equal(workerPstackRow(legacy, tEn as never), null);
  assert.equal(JSON.stringify(legacy), before);
  assert.equal('pstack' in legacy, false);
});

test('sections put active Workers first, sort newest first, and bound finished ones', () => {
  const activeOld = worker('active-old', { status: 'running', updatedAt: new Date(NOW - 20 * 1000).toISOString() });
  const activeNew = worker('active-new', { status: 'waiting', updatedAt: new Date(NOW - 5 * 1000).toISOString() });
  const finishedRecent = worker('finished-recent', { status: 'done', updatedAt: new Date(NOW - 2 * HOUR).toISOString() });
  const finishedNewer = worker('finished-newer', { status: 'failed', updatedAt: new Date(NOW - 30 * 60 * 1000).toISOString() });
  const staleRecent = worker('stale-recent', { status: 'stale', updatedAt: new Date(NOW - 3 * HOUR).toISOString() });
  const finishedOld = worker('finished-old', { status: 'done', updatedAt: new Date(NOW - WORKER_FINISHED_WINDOW_MS - 1).toISOString() });
  const activeOldStart = worker('active-old-start', { status: 'queued', startedAt: new Date(NOW - 3 * HOUR).toISOString(), updatedAt: new Date(NOW - 5 * HOUR).toISOString() });

  const sections = workerSections(
    [finishedOld, activeOld, finishedRecent, activeNew, staleRecent, finishedNewer, activeOldStart],
    NOW,
  );
  assert.deepEqual(
    sections.active.map((entry) => entry.id),
    ['active-new', 'active-old', 'active-old-start'],
  );
  assert.deepEqual(
    sections.finished.map((entry) => entry.id),
    ['finished-newer', 'finished-recent', 'stale-recent'],
  );
  assert.deepEqual(
    sortWorkers(
      [finishedOld, activeOld, finishedRecent, activeNew, staleRecent, finishedNewer],
      NOW,
    ).map((entry) => entry.id),
    ['active-new', 'active-old', 'finished-newer', 'finished-recent', 'stale-recent'],
  );
  assert.deepEqual(
    workerListItems([finishedRecent, activeNew], NOW).map((item) =>
      item.kind === 'section' ? `section:${item.section}` : `worker:${item.worker.id}`,
    ),
    ['section:active', 'worker:active-new', 'section:finished', 'worker:finished-recent'],
  );
});

test('list scoping splits bot and team chats and bounds finished Workers to the last day', () => {
  const botChat = conversation('conv-a', 'bot-a', 'main');
  const teamChat = conversation('team-1', 'bot-a', 'team', {
    members: [
      { bot: 'bot-a', role: 'leader' },
      { bot: 'bot-b', role: 'member' },
    ],
    seats: [
      { bot: 'bot-a', conversation: 'seat-a' },
      { bot: 'bot-b', conversation: 'seat-b' },
    ],
  });

  assert.deepEqual(workerListScope(botChat), { bot: 'bot-a' });
  assert.deepEqual(workerListScope(teamChat), { team: 'team-1' });
  assert.deepEqual(workerListScope(conversation('seat-a', 'bot-a', 'seat', { team: 'team-1' })), { bot: 'bot-a' });
  assert.deepEqual(workerListParams(botChat, NOW), {
    bot: 'bot-a',
    finishedBefore: new Date(NOW - WORKER_FINISHED_WINDOW_MS).toISOString(),
  });
  assert.deepEqual(workerListParams(teamChat, NOW), {
    team: 'team-1',
    finishedBefore: new Date(NOW - WORKER_FINISHED_WINDOW_MS).toISOString(),
  });
  assert.deepEqual(workerBotListParams('bot-a', NOW), workerListParams(botChat, NOW));

  const aRunning = worker('a-running', { bot: 'bot-a', status: 'running' });
  const aOldFinished = worker('a-old-finished', {
    bot: 'bot-a',
    status: 'done',
    updatedAt: new Date(NOW - WORKER_FINISHED_WINDOW_MS - 1).toISOString(),
  });
  const aOldActive = worker('a-old-active', {
    bot: 'bot-a',
    status: 'waiting',
    updatedAt: new Date(NOW - WORKER_FINISHED_WINDOW_MS - 1).toISOString(),
  });
  const bNeedsInput = worker('b-needs-input', {
    bot: 'bot-b',
    conversation: 'seat-b',
    status: 'needs-input',
  });
  const bFinished = worker('b-finished', {
    bot: 'bot-b',
    conversation: 'seat-b',
    status: 'done',
    updatedAt: new Date(NOW - HOUR).toISOString(),
  });
  const outsider = worker('outsider', { bot: 'bot-c', status: 'running' });
  const teamDirect = worker('team-direct', {
    bot: 'bot-c',
    conversation: 'team-1',
    status: 'running',
  });
  const all = [aRunning, aOldFinished, aOldActive, bNeedsInput, bFinished, outsider, teamDirect];

  assert.deepEqual(
    workersForChat(all, botChat, NOW).map((entry) => entry.id),
    ['a-running', 'a-old-active'],
  );
  assert.deepEqual(
    workersForChat(all, teamChat, NOW).map((entry) => entry.id).sort(),
    ['a-old-active', 'a-running', 'b-finished', 'b-needs-input', 'team-direct'],
  );
  assert.deepEqual(
    sortWorkers(workersForChat([], botChat, NOW), NOW),
    [],
  );
});

test('elapsed time ticks for live Workers, stops at updatedAt, and formats units', () => {
  const live = worker('live', {
    status: 'running',
    startedAt: new Date(NOW - 75_000).toISOString(),
    updatedAt: new Date(NOW - 60_000).toISOString(),
  });
  assert.equal(workerElapsedMs(live, NOW), 75_000);
  const finished = worker('finished', {
    status: 'done',
    startedAt: new Date(NOW - 10 * 60_000).toISOString(),
    updatedAt: new Date(NOW - 2 * 60_000).toISOString(),
  });
  assert.equal(workerElapsedMs(finished, NOW), 8 * 60_000);
  assert.equal(workerElapsedMs(finished, NOW + HOUR), 8 * 60_000);
  assert.equal(workerElapsedMs(worker('bad', { startedAt: 'not-a-date' }), NOW), 0);

  const t = (key: string, params?: Readonly<Record<string, string | number>>) =>
    `${key}:${Object.values(params ?? {}).join(',')}`;
  assert.equal(formatWorkerElapsed(45_000, t as never), 'worker.elapsed.seconds:45');
  assert.equal(formatWorkerElapsed(125_000, t as never), 'worker.elapsed.minutes:2,5');
  assert.equal(formatWorkerElapsed(3_725_000, t as never), 'worker.elapsed.hours:1,2');
});

test('activity previews prefer the live activity and the finished progress line', () => {
  const live = worker('live', { status: 'running', activity: 'Running tests\nsecond line', progress: '3/5' });
  assert.equal(workerActivityPreview(live), 'Running tests');
  assert.equal(
    workerActivityPreview(worker('live-progress', { status: 'blocked', activity: null, progress: 'Waiting on input' })),
    'Waiting on input',
  );
  const finished = worker('finished', { status: 'done', activity: 'last activity', progress: 'Done summary' });
  assert.equal(workerActivityPreview(finished), 'Done summary');
  assert.equal(
    workerActivityPreview(worker('finished-activity', { status: 'failed', activity: 'exit 1', progress: null })),
    'exit 1',
  );
  assert.equal(workerActivityPreview(worker('empty', { status: 'running', activity: '   ', progress: null })), null);
});

test('event upserts replace by id and duplicate frames are idempotent', () => {
  const first = worker('w1', { status: 'queued', title: 'First' });
  const second = worker('w2', { status: 'running', title: 'Second' });
  const inserted = upsertWorker({}, first);
  assert.deepEqual(Object.keys(inserted), ['w1']);
  assert.equal(upsertWorker(inserted, { ...first }), inserted);
  const updated = worker('w1', { status: 'running', title: 'First updated' });
  const next = upsertWorker(inserted, updated);
  assert.equal(next.w1.status, 'running');
  assert.equal(next.w1.title, 'First updated');
  assert.equal(upsertWorker(next, updated), next);
  const both = upsertWorker(next, second);
  assert.deepEqual(Object.keys(both).sort(), ['w1', 'w2']);

  const merged = mergeWorkers(next, [updated, second, updated]);
  assert.deepEqual(Object.keys(merged).sort(), ['w1', 'w2']);
  const idempotent = upsertWorkers({}, [first, first, first]);
  assert.deepEqual(Object.keys(idempotent), ['w1']);
  assert.equal(idempotent.w1.title, 'First');
});

test('scoped replacement removes only the listed bots and merges by id', () => {
  const current = {
    a: worker('a', { bot: 'bot-a' }),
    b: worker('b', { bot: 'bot-b' }),
  };
  const incoming = [
    worker('a', { bot: 'bot-a', status: 'done', title: 'Fresh' }),
    worker('c', { bot: 'bot-b', status: 'running' }),
  ];
  const next = replaceScopedWorkers(current, new Set(['bot-a']), incoming);
  assert.deepEqual(Object.keys(next).sort(), ['a', 'b', 'c']);
  assert.equal(next.a.title, 'Fresh');
  assert.equal(next.b.id, 'b');
  assert.deepEqual(replaceScopedWorkers(current, new Set(['bot-a']), incoming), next);
  const unchanged = replaceScopedWorkers(current, new Set(['bot-a']), [current.a]);
  assert.equal(unchanged, current);
  const removed = replaceScopedWorkers(current, new Set(['bot-a']), []);
  assert.deepEqual(Object.keys(removed), ['b']);
});

test('feature gating hides worker.list when missing and waits when disconnected or checking', () => {
  assert.equal(workerListSupported(undefined), null);
  assert.equal(workerListSupported(null), true);
  assert.equal(workerListSupported(['bot.list']), false);
  assert.equal(workerListSupported(['bot.list', 'worker.list']), true);

  assert.equal(workerListGate(false, ['worker.list']), 'offline');
  assert.equal(workerListGate(false, null), 'offline');
  assert.equal(workerListGate(true, undefined), 'checking');
  assert.equal(workerListGate(true, ['bot.list']), 'unsupported');
  assert.equal(workerListGate(true, null), 'ready');
  assert.equal(workerListGate(true, ['worker.list']), 'ready');
});

test('bounded loading caps concurrency and keeps result order', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const resolved = await mapWithConcurrency(
    [5, 1, 4, 2, 3],
    2,
    async (value) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return value * 2;
    },
  );
  assert.deepEqual(resolved, [10, 2, 8, 4, 6]);
  assert.equal(maxInFlight, 2);
  assert.deepEqual(await mapWithConcurrency([], 3, async () => 'never'), []);
});
