/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Worker } from '../protocol';
import {
  LIVE_ACTIVITY_SNAPSHOT_KEYS,
  LIVE_ACTIVITY_STALE_MS,
  type WorkerLiveActivitySnapshot,
} from '../../modules/classify-live-activity/src/contract.ts';
import {
  buildLiveActivitySnapshot,
  createLiveActivitySync,
  liveActivitySignature,
  type LiveActivityNative,
  type LiveActivitySchedule,
} from './liveActivity.ts';

const NOW = Date.parse('2026-01-02T12:00:00.000Z');

function worker(id: string, status: Worker['status'], extra: Partial<Worker> = {}): Worker {
  return {
    id,
    bot: `bot-${id}`,
    conversation: `conv-${id}`,
    turn: null,
    kind: 'local-agent',
    engine: 'claude',
    prompt: 'Do the task',
    status,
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
    startedAt: new Date(NOW - 60_000).toISOString(),
    updatedAt: new Date(NOW - 10_000).toISOString(),
    ...extra,
  } as Worker;
}

function snapshotCounts(snapshot: WorkerLiveActivitySnapshot) {
  return {
    active: snapshot.active,
    queued: snapshot.queued,
    running: snapshot.running,
    waiting: snapshot.waiting,
    blocked: snapshot.blocked,
    needsInput: snapshot.needsInput,
  };
}

class FakeNative implements LiveActivityNative {
  readonly calls: { method: 'start' | 'update' | 'end'; snapshot?: WorkerLiveActivitySnapshot }[] = [];
  enabled = true;

  available(): boolean {
    return this.enabled;
  }

  start(snapshot: WorkerLiveActivitySnapshot): void {
    this.calls.push({ method: 'start', snapshot });
  }

  update(snapshot: WorkerLiveActivitySnapshot): void {
    this.calls.push({ method: 'update', snapshot });
  }

  end(): void {
    this.calls.push({ method: 'end' });
  }
}

function createScheduler() {
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = [];
  const schedule: LiveActivitySchedule = (run, ms) => {
    const timer = { run, ms, cancelled: false };
    timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  return {
    schedule,
    flush() {
      const timer = timers.find((entry) => !entry.cancelled);
      if (!timer) return false;
      timer.cancelled = true;
      timer.run();
      return true;
    },
    pending() {
      return timers.filter((entry) => !entry.cancelled).length;
    },
    delays() {
      return timers.map((entry) => entry.ms);
    },
  };
}

function secretStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(secretStrings);
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).flatMap(secretStrings);
  }
  return [];
}

test('the snapshot builder counts only live statuses by bucket and returns null when none live', () => {
  assert.equal(buildLiveActivitySnapshot([], NOW), null);
  assert.equal(
    buildLiveActivitySnapshot(
      [
        worker('done', 'done'),
        worker('failed', 'failed'),
        worker('cancelled', 'cancelled'),
        worker('stale', 'stale'),
      ],
      NOW,
    ),
    null,
  );
  const snapshot = buildLiveActivitySnapshot(
    [
      worker('q', 'queued'),
      worker('r1', 'running'),
      worker('r2', 'running'),
      worker('w', 'waiting'),
      worker('b', 'blocked'),
      worker('n', 'needs-input'),
      worker('done', 'done'),
    ],
    NOW,
  );
  assert.ok(snapshot);
  assert.deepEqual(snapshotCounts(snapshot), {
    active: 6,
    queued: 1,
    running: 2,
    waiting: 1,
    blocked: 1,
    needsInput: 1,
  });
  assert.equal(snapshot.updatedAt, NOW);
  assert.equal(snapshot.staleAt, NOW + LIVE_ACTIVITY_STALE_MS);
  assert.equal(
    buildLiveActivitySnapshot([worker('r', 'running')], NOW, 5_000)?.staleAt,
    NOW + 5_000,
  );
});

test('the snapshot never carries sensitive Worker fields', () => {
  const secrets = {
    title: 'PRIVATE_TITLE_42',
    prompt: 'PRIVATE_PROMPT_42',
    progress: 'PRIVATE_PROGRESS_42',
    activity: 'PRIVATE_ACTIVITY_42',
    command: 'PRIVATE_COMMAND_42',
    folder: '/private/folder/42',
    link: 'https://private.example/secret-42',
    prLink: 'https://private.example/pr-42',
    logPath: '/private/log-42',
    transcript: 'private-transcript-42',
    bot: 'private-bot-42',
    conversation: 'private-conversation-42',
    address: 'wss://private-host-42.example',
    engine: 'private-engine-42',
    model: 'private-model-42',
    account: 'private-account-42',
    placement: 'pinned for private job 42',
  };
  const statuses: Worker['status'][] = ['queued', 'running', 'waiting', 'blocked', 'needs-input'];
  const workers = statuses.map((status, index) =>
    worker(`secret-${index}`, status, {
      bot: secrets.bot,
      conversation: secrets.conversation,
      title: secrets.title,
      prompt: secrets.prompt,
      progress: secrets.progress,
      activity: secrets.activity,
      folder: secrets.folder,
      links: { url: secrets.link, prUrl: secrets.prLink, logPath: secrets.logPath },
      transcript: secrets.transcript,
      engine: secrets.engine,
      model: secrets.model,
      account: secrets.account,
      placement: secrets.placement,
      command: secrets.command,
      address: secrets.address,
    } as Partial<Worker>),
  );
  const snapshot = buildLiveActivitySnapshot(workers, NOW);
  assert.ok(snapshot);
  assert.deepEqual(Object.keys(snapshot).sort(), [...LIVE_ACTIVITY_SNAPSHOT_KEYS].sort());
  for (const value of Object.values(snapshot)) {
    assert.equal(typeof value, 'number');
    assert.ok(Number.isFinite(value));
  }
  const serialized = JSON.stringify(snapshot);
  for (const secret of secretStrings(secrets)) {
    assert.equal(serialized.includes(secret), false, secret);
  }
  for (const field of [
    'title',
    'prompt',
    'progress',
    'activity',
    'command',
    'folder',
    'links',
    'transcript',
    'conversation',
    'bot',
    'address',
    'engine',
    'model',
    'account',
  ]) {
    assert.equal(Object.hasOwn(snapshot, field), false, field);
  }
});

test('the sync helper is a no-op without an available native module', () => {
  const live = [worker('r', 'running')];
  assert.doesNotThrow(() => createLiveActivitySync(null).sync(live, NOW));
  const fake = new FakeNative();
  fake.enabled = false;
  const sync = createLiveActivitySync(fake);
  sync.sync(live, NOW);
  sync.sync([], NOW);
  assert.deepEqual(fake.calls, []);
});

test('the sync helper starts on live Workers, updates on aggregate changes, and ends when none are live', () => {
  const fake = new FakeNative();
  const scheduler = createScheduler();
  const sync = createLiveActivitySync(fake, {
    throttleMs: 5_000,
    schedule: scheduler.schedule,
  });
  const live = [
    worker('r1', 'running'),
    worker('r2', 'running'),
    worker('n', 'needs-input'),
  ];
  sync.sync(live, NOW);
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].method, 'start');
  assert.deepEqual(snapshotCounts(fake.calls[0].snapshot!), {
    active: 3,
    queued: 0,
    running: 2,
    waiting: 0,
    blocked: 0,
    needsInput: 1,
  });
  assert.equal(fake.calls[0].snapshot!.updatedAt, NOW);
  assert.equal(fake.calls[0].snapshot!.staleAt, NOW + LIVE_ACTIVITY_STALE_MS);

  sync.sync(
    [
      worker('r1', 'running', { activity: 'changed activity text', title: 'changed title' }),
      worker('r2', 'running'),
      worker('n', 'needs-input'),
    ],
    NOW + 500,
  );
  assert.equal(fake.calls.length, 1);
  assert.equal(scheduler.pending(), 0);

  sync.sync([worker('r1', 'running'), worker('r2', 'done')], NOW + 1_000);
  assert.equal(fake.calls.length, 1);
  assert.equal(scheduler.pending(), 1);
  assert.equal(scheduler.delays()[0], 4_000);

  sync.sync([worker('r1', 'waiting'), worker('r2', 'done')], NOW + 2_000);
  assert.equal(fake.calls.length, 1);
  assert.equal(scheduler.pending(), 1);

  scheduler.flush();
  assert.equal(fake.calls.length, 2);
  assert.equal(fake.calls[1].method, 'update');
  assert.deepEqual(snapshotCounts(fake.calls[1].snapshot!), {
    active: 1,
    queued: 0,
    running: 0,
    waiting: 1,
    blocked: 0,
    needsInput: 0,
  });

  sync.sync([worker('r1', 'blocked')], NOW + 12_000);
  assert.equal(fake.calls.length, 3);
  assert.equal(fake.calls[2].method, 'update');
  assert.equal(scheduler.pending(), 0);

  sync.sync([worker('r1', 'done')], NOW + 13_000);
  assert.equal(fake.calls.length, 4);
  assert.equal(fake.calls[3].method, 'end');
  sync.sync([worker('r1', 'failed')], NOW + 14_000);
  assert.equal(fake.calls.length, 4);

  sync.sync([worker('r1', 'running')], NOW + 15_000);
  assert.equal(fake.calls.length, 5);
  assert.equal(fake.calls[4].method, 'start');
});

test('the sync helper throttles frequent events and sends the latest aggregate once', () => {
  const fake = new FakeNative();
  const scheduler = createScheduler();
  const sync = createLiveActivitySync(fake, {
    throttleMs: 10_000,
    schedule: scheduler.schedule,
  });
  sync.sync([worker('a', 'running')], NOW);
  assert.equal(fake.calls.length, 1);
  sync.sync([worker('a', 'waiting')], NOW + 1_000);
  sync.sync([worker('a', 'blocked')], NOW + 2_000);
  sync.sync([worker('a', 'queued')], NOW + 3_000);
  assert.equal(fake.calls.length, 1);
  assert.equal(scheduler.pending(), 1);
  assert.equal(scheduler.delays()[0], 9_000);
  scheduler.flush();
  assert.equal(fake.calls.length, 2);
  assert.equal(fake.calls[1].method, 'update');
  assert.deepEqual(snapshotCounts(fake.calls[1].snapshot!), {
    active: 1,
    queued: 1,
    running: 0,
    waiting: 0,
    blocked: 0,
    needsInput: 0,
  });
  assert.equal(scheduler.pending(), 0);
  assert.equal(sync.sync !== undefined, true);
});

test('the sync helper can force a refresh after the throttle window and cancels pending work on dispose', () => {
  const fake = new FakeNative();
  const scheduler = createScheduler();
  const sync = createLiveActivitySync(fake, {
    throttleMs: 5_000,
    schedule: scheduler.schedule,
  });
  sync.sync([worker('a', 'running')], NOW);
  sync.sync([worker('a', 'running')], NOW + 6_000, true);
  assert.equal(fake.calls.length, 2);
  assert.equal(fake.calls[1].method, 'update');
  assert.equal(fake.calls[1].snapshot!.updatedAt, NOW + 6_000);
  assert.equal(fake.calls[1].snapshot!.staleAt, NOW + 6_000 + LIVE_ACTIVITY_STALE_MS);

  sync.sync([worker('a', 'waiting')], NOW + 7_000);
  assert.equal(scheduler.pending(), 1);
  sync.dispose();
  assert.equal(scheduler.pending(), 0);
  assert.equal(scheduler.flush(), false);
  assert.equal(fake.calls.length, 2);
  sync.sync([worker('a', 'blocked')], NOW + 20_000);
  assert.equal(fake.calls.length, 2);
});

test('the aggregate signature changes only when counts change', () => {
  const base = buildLiveActivitySnapshot([worker('a', 'running')], NOW)!;
  const later = buildLiveActivitySnapshot([worker('a', 'running')], NOW + 60_000)!;
  const changed = buildLiveActivitySnapshot([worker('a', 'running'), worker('b', 'done')], NOW)!;
  const added = buildLiveActivitySnapshot([worker('a', 'running'), worker('b', 'waiting')], NOW)!;
  assert.equal(liveActivitySignature(base), liveActivitySignature(later));
  assert.equal(liveActivitySignature(base), liveActivitySignature(changed));
  assert.notEqual(liveActivitySignature(base), liveActivitySignature(added));
});
