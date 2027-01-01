import type { Worker } from '../protocol';
import {
  LIVE_ACTIVITY_STALE_MS,
  LIVE_ACTIVITY_THROTTLE_MS,
  type WorkerLiveActivitySnapshot,
} from '../../modules/classify-live-activity/src/contract.ts';
import { workerStatusBucket } from './workers.ts';

export type { WorkerLiveActivitySnapshot };

export type LiveActivityNative = {
  available(): boolean;
  start(snapshot: WorkerLiveActivitySnapshot): Promise<void> | void;
  update(snapshot: WorkerLiveActivitySnapshot): Promise<void> | void;
  end(): Promise<void> | void;
};

export type LiveActivitySchedule = (run: () => void, ms: number) => () => void;

export type LiveActivitySyncOptions = {
  readonly throttleMs?: number;
  readonly staleMs?: number;
  readonly schedule?: LiveActivitySchedule;
};

export type LiveActivitySync = {
  sync(workers: readonly Worker[], now: number, force?: boolean): void;
  dispose(): void;
};

const defaultSchedule: LiveActivitySchedule = (run, ms) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

export function buildLiveActivitySnapshot(
  workers: readonly Worker[],
  now: number,
  staleMs = LIVE_ACTIVITY_STALE_MS,
): WorkerLiveActivitySnapshot | null {
  const counts = { queued: 0, running: 0, waiting: 0, blocked: 0, needsInput: 0 };
  let active = 0;
  for (const worker of workers) {
    const bucket = workerStatusBucket(worker.status);
    if (bucket === null) continue;
    counts[bucket] += 1;
    active += 1;
  }
  if (active === 0) return null;
  return {
    active,
    queued: counts.queued,
    running: counts.running,
    waiting: counts.waiting,
    blocked: counts.blocked,
    needsInput: counts.needsInput,
    updatedAt: now,
    staleAt: now + staleMs,
  };
}

export function liveActivitySignature(snapshot: WorkerLiveActivitySnapshot): string {
  return [
    snapshot.active,
    snapshot.queued,
    snapshot.running,
    snapshot.waiting,
    snapshot.blocked,
    snapshot.needsInput,
  ].join(':');
}

export function createLiveActivitySync(
  native: LiveActivityNative | null,
  options: LiveActivitySyncOptions = {},
): LiveActivitySync {
  const throttleMs = options.throttleMs ?? LIVE_ACTIVITY_THROTTLE_MS;
  const staleMs = options.staleMs ?? LIVE_ACTIVITY_STALE_MS;
  const schedule = options.schedule ?? defaultSchedule;
  let started = false;
  let lastSignature: string | null = null;
  let lastSentAt = 0;
  let hasSent = false;
  let pending: WorkerLiveActivitySnapshot | null = null;
  let cancelPending: (() => void) | null = null;
  let disposed = false;

  const clearPending = () => {
    cancelPending?.();
    cancelPending = null;
    pending = null;
  };

  const isAvailable = (): boolean => {
    if (native === null) return false;
    try {
      return native.available() === true;
    } catch {
      return false;
    }
  };

  const swallow = (result: Promise<void> | void) => {
    if (result && typeof (result as Promise<void>).then === 'function') {
      (result as Promise<void>).catch(() => {});
    }
  };

  const sendStart = (snapshot: WorkerLiveActivitySnapshot) => {
    if (native === null) return;
    started = true;
    lastSignature = liveActivitySignature(snapshot);
    lastSentAt = snapshot.updatedAt;
    hasSent = true;
    try {
      swallow(native.start(snapshot));
    } catch {
      started = false;
      lastSignature = null;
      hasSent = false;
    }
  };

  const sendUpdate = (snapshot: WorkerLiveActivitySnapshot) => {
    if (native === null) return;
    lastSignature = liveActivitySignature(snapshot);
    lastSentAt = snapshot.updatedAt;
    hasSent = true;
    try {
      swallow(native.update(snapshot));
    } catch {
    }
  };

  const sendEnd = () => {
    if (native === null) return;
    try {
      swallow(native.end());
    } catch {
    }
  };

  const sendTrailing = () => {
    cancelPending = null;
    if (disposed || native === null || !started) {
      pending = null;
      return;
    }
    const next = pending;
    pending = null;
    if (next === null) return;
    sendUpdate(next);
  };

  const queueTrailing = (snapshot: WorkerLiveActivitySnapshot, waitMs: number) => {
    pending = snapshot;
    if (cancelPending !== null) return;
    cancelPending = schedule(sendTrailing, Math.max(0, waitMs));
  };

  const sync = (workers: readonly Worker[], now: number, force = false) => {
    if (disposed) return;
    if (!isAvailable()) return;
    const snapshot = buildLiveActivitySnapshot(workers, now, staleMs);
    if (snapshot === null) {
      clearPending();
      if (started) {
        started = false;
        lastSignature = null;
        lastSentAt = 0;
        hasSent = false;
        sendEnd();
      }
      return;
    }
    const signature = liveActivitySignature(snapshot);
    if (!started) {
      clearPending();
      sendStart(snapshot);
      return;
    }
    if (signature === lastSignature && !force) {
      clearPending();
      return;
    }
    const elapsed = hasSent ? now - lastSentAt : throttleMs;
    if (elapsed >= throttleMs) {
      clearPending();
      sendUpdate(snapshot);
      return;
    }
    queueTrailing(snapshot, throttleMs - elapsed);
  };

  return {
    sync,
    dispose() {
      disposed = true;
      clearPending();
    },
  };
}
