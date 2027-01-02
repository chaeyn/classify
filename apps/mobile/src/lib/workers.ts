import type { Conversation, Worker, WorkerPstack } from '../protocol';
import type { MessageKey, T } from '../i18n';

export const WORKER_FINISHED_WINDOW_MS = 24 * 60 * 60 * 1000;
export const WORKER_LOAD_CONCURRENCY = 3;

export type WorkerListGate = 'offline' | 'checking' | 'unsupported' | 'ready';
export type WorkerStatusBucket = 'queued' | 'running' | 'waiting' | 'blocked' | 'needsInput';
export type WorkerScope = { readonly bot: string } | { readonly team: string };
export type WorkerListParams = { bot?: string; team?: string; finishedBefore?: string };
export type WorkerRecord = Record<string, Worker>;

export type WorkerSections = {
  readonly active: readonly Worker[];
  readonly finished: readonly Worker[];
};

export type WorkerListItem =
  | { readonly kind: 'section'; readonly section: 'active' | 'finished' }
  | { readonly kind: 'worker'; readonly worker: Worker };

const LIVE_STATUSES: ReadonlySet<Worker['status']> = new Set([
  'queued',
  'running',
  'waiting',
  'blocked',
  'needs-input',
]);

export const WORKER_STATUS_KEYS: Record<Worker['status'], MessageKey> = {
  queued: 'worker.status.queued',
  running: 'worker.status.running',
  waiting: 'worker.status.waiting',
  blocked: 'worker.status.blocked',
  done: 'worker.status.done',
  failed: 'worker.status.failed',
  cancelled: 'worker.status.cancelled',
  stale: 'worker.status.stale',
  'needs-input': 'worker.status.needs-input',
};

export const WORKER_KIND_KEYS: Record<Worker['kind'], MessageKey> = {
  terminal: 'worker.kind.terminal',
  'local-agent': 'worker.kind.local-agent',
  'cloud-agent': 'worker.kind.cloud-agent',
  ci: 'worker.kind.ci',
  pr: 'worker.kind.pr',
  command: 'worker.kind.command',
  other: 'worker.kind.other',
};

const ENGINE_NAMES: Readonly<Record<string, string>> = {
  claude: 'Claude Code',
  'claude-code': 'Claude Code',
  'claude-sdk': 'Claude Agent SDK',
  grok: 'Grok Build',
  codex: 'Codex',
  antigravity: 'Antigravity',
  agy: 'Antigravity',
  'cursor-cloud': 'Cursor Cloud',
  github: 'GitHub',
  dsh: 'DeepSeek Harness',
};

export type WorkerPstackRow = {
  readonly state: WorkerPstack['state'];
  readonly text: string;
};

const PSTACK_STATES: ReadonlySet<string> = new Set([
  'active',
  'loaded',
  'missing',
  'unsupported',
  'disabled',
]);

function timeOf(iso: string): number {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : 0;
}

export function isLiveWorker(worker: Pick<Worker, 'status'>): boolean {
  return LIVE_STATUSES.has(worker.status);
}

export function workerStatusBucket(status: Worker['status']): WorkerStatusBucket | null {
  switch (status) {
    case 'queued':
    case 'running':
    case 'waiting':
    case 'blocked':
      return status;
    case 'needs-input':
      return 'needsInput';
    default:
      return null;
  }
}

export function workerStatusKey(status: Worker['status']): MessageKey {
  return WORKER_STATUS_KEYS[status];
}

export function workerKindKey(kind: Worker['kind']): MessageKey {
  return WORKER_KIND_KEYS[kind];
}

export function workerEngineName(engine: string | null | undefined): string | null {
  if (!engine) return null;
  return ENGINE_NAMES[engine] ?? engine;
}

export function workerListSupported(
  features: readonly string[] | null | undefined,
): boolean | null {
  if (features === undefined) return null;
  return features === null || features.includes('worker.list');
}

export function workerListGate(
  connected: boolean,
  features: readonly string[] | null | undefined,
): WorkerListGate {
  if (!connected) return 'offline';
  const supported = workerListSupported(features);
  if (supported === null) return 'checking';
  return supported ? 'ready' : 'unsupported';
}

export function workerListScope(
  conversation: Pick<Conversation, 'id' | 'kind' | 'bot'>,
): WorkerScope {
  return conversation.kind === 'team' ? { team: conversation.id } : { bot: conversation.bot };
}

export function workerBotListParams(
  bot: string,
  now: number,
  windowMs = WORKER_FINISHED_WINDOW_MS,
): { bot: string; finishedBefore: string } {
  return { bot, finishedBefore: new Date(now - windowMs).toISOString() };
}

export function workerTeamListParams(
  team: string,
  now: number,
  windowMs = WORKER_FINISHED_WINDOW_MS,
): { team: string; finishedBefore: string } {
  return { team, finishedBefore: new Date(now - windowMs).toISOString() };
}

export function workerListParams(
  conversation: Pick<Conversation, 'id' | 'kind' | 'bot'>,
  now: number,
  windowMs = WORKER_FINISHED_WINDOW_MS,
): WorkerListParams {
  return {
    ...workerListScope(conversation),
    finishedBefore: new Date(now - windowMs).toISOString(),
  };
}

function finishedWithin(worker: Worker, now: number, windowMs: number): boolean {
  const updated = Date.parse(worker.updatedAt);
  return Number.isFinite(updated) && now - updated <= windowMs;
}

export function workersForChat(
  workers: readonly Worker[],
  conversation: Pick<Conversation, 'id' | 'kind' | 'bot' | 'members' | 'seats'>,
  now: number,
  windowMs = WORKER_FINISHED_WINDOW_MS,
): Worker[] {
  let matches: (worker: Worker) => boolean;
  if (conversation.kind === 'team') {
    const memberIds = new Set<string>();
    for (const member of conversation.members ?? []) memberIds.add(member.bot);
    for (const seat of conversation.seats ?? []) memberIds.add(seat.bot);
    const seatIds = new Set((conversation.seats ?? []).map((seat) => seat.conversation));
    matches = (worker) =>
      memberIds.has(worker.bot) ||
      worker.conversation === conversation.id ||
      seatIds.has(worker.conversation);
  } else {
    matches = (worker) => worker.bot === conversation.bot;
  }
  return workers.filter(
    (worker) => matches(worker) && (isLiveWorker(worker) || finishedWithin(worker, now, windowMs)),
  );
}

function byUpdatedThenStarted(a: Worker, b: Worker): number {
  return (
    timeOf(b.updatedAt) - timeOf(a.updatedAt) ||
    timeOf(b.startedAt) - timeOf(a.startedAt) ||
    a.id.localeCompare(b.id)
  );
}

export function workerSections(
  workers: readonly Worker[],
  now: number,
  windowMs = WORKER_FINISHED_WINDOW_MS,
): WorkerSections {
  return {
    active: workers.filter(isLiveWorker).sort(byUpdatedThenStarted),
    finished: workers
      .filter((worker) => !isLiveWorker(worker) && finishedWithin(worker, now, windowMs))
      .sort(byUpdatedThenStarted),
  };
}

export function sortWorkers(
  workers: readonly Worker[],
  now: number,
  windowMs = WORKER_FINISHED_WINDOW_MS,
): Worker[] {
  const { active, finished } = workerSections(workers, now, windowMs);
  return [...active, ...finished];
}

export function workerListItems(
  workers: readonly Worker[],
  now: number,
  windowMs = WORKER_FINISHED_WINDOW_MS,
): WorkerListItem[] {
  const { active, finished } = workerSections(workers, now, windowMs);
  const items: WorkerListItem[] = [];
  if (active.length > 0) {
    items.push({ kind: 'section', section: 'active' });
    for (const worker of active) items.push({ kind: 'worker', worker });
  }
  if (finished.length > 0) {
    items.push({ kind: 'section', section: 'finished' });
    for (const worker of finished) items.push({ kind: 'worker', worker });
  }
  return items;
}

export function workerElapsedMs(
  worker: Pick<Worker, 'status' | 'startedAt' | 'updatedAt'>,
  now: number,
): number {
  const started = Date.parse(worker.startedAt);
  const ended = isLiveWorker(worker) ? now : Date.parse(worker.updatedAt);
  if (!Number.isFinite(started) || !Number.isFinite(ended)) return 0;
  return Math.max(0, ended - started);
}

function pstackRow(pstack: WorkerPstack, t: T): WorkerPstackRow {
  switch (pstack.state) {
    case 'active': {
      const base = pstack.version
        ? t('worker.pstack.active', { version: pstack.version })
        : t('worker.pstack.activeNoVersion');
      const entry =
        pstack.entry === 'default'
          ? t('worker.pstack.entryDefault')
          : pstack.entry === 'explicit'
            ? t('worker.pstack.entryExplicit')
            : null;
      return { state: 'active', text: entry ? `${base} · ${entry}` : base };
    }
    case 'loaded':
      return {
        state: 'loaded',
        text: pstack.version
          ? t('worker.pstack.loaded', { version: pstack.version })
          : t('worker.pstack.loadedNoVersion'),
      };
    case 'missing':
      return {
        state: 'missing',
        text: pstack.reason
          ? t('worker.pstack.missingReason', { reason: pstack.reason })
          : t('worker.pstack.missing'),
      };
    case 'unsupported':
      return {
        state: 'unsupported',
        text: pstack.reason
          ? t('worker.pstack.unsupportedReason', { reason: pstack.reason })
          : t('worker.pstack.unsupported'),
      };
    case 'disabled':
      return { state: 'disabled', text: t('worker.pstack.disabled') };
  }
}

export function workerPstackRow(worker: Worker, t: T): WorkerPstackRow | null {
  if (worker.kind !== 'local-agent' && worker.kind !== 'terminal') return null;
  const pstack = worker.pstack;
  if (!pstack || !PSTACK_STATES.has(pstack.state)) return null;
  return pstackRow(pstack, t);
}

export function formatWorkerElapsed(ms: number, t: T): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return t('worker.elapsed.seconds', { seconds });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return t('worker.elapsed.minutes', { minutes, seconds: seconds % 60 });
  }
  const hours = Math.floor(minutes / 60);
  return t('worker.elapsed.hours', { hours, minutes: minutes % 60 });
}

function firstLine(text: string | null | undefined): string | null {
  const trimmed = text?.trim();
  if (!trimmed) return null;
  const line = trimmed
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  return line ?? null;
}

export function workerActivityPreview(
  worker: Pick<Worker, 'status' | 'activity' | 'progress'>,
): string | null {
  const activity = firstLine(worker.activity);
  const progress = firstLine(worker.progress);
  return isLiveWorker(worker) ? (activity ?? progress) : (progress ?? activity);
}

function sameWorker(left: Worker, right: Worker): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function upsertWorker(current: WorkerRecord, incoming: Worker): WorkerRecord {
  const existing = current[incoming.id];
  if (existing !== undefined && sameWorker(existing, incoming)) return current;
  return { ...current, [incoming.id]: incoming };
}

export function upsertWorkers(
  current: WorkerRecord,
  incoming: readonly Worker[],
): WorkerRecord {
  let next = current;
  for (const worker of incoming) next = upsertWorker(next, worker);
  return next;
}

export function mergeWorkers(
  current: WorkerRecord,
  incoming: readonly Worker[],
): WorkerRecord {
  return upsertWorkers(current, incoming);
}

function sameRecord(current: WorkerRecord, next: WorkerRecord): boolean {
  const currentKeys = Object.keys(current);
  const nextKeys = Object.keys(next);
  if (currentKeys.length !== nextKeys.length) return false;
  return currentKeys.every(
    (key) => next[key] !== undefined && sameWorker(current[key], next[key]),
  );
}

export function replaceScopedWorkers(
  current: WorkerRecord,
  botIds: ReadonlySet<string>,
  incoming: readonly Worker[],
): WorkerRecord {
  const next: WorkerRecord = {};
  for (const [id, worker] of Object.entries(current)) {
    if (!botIds.has(worker.bot)) next[id] = worker;
  }
  for (const worker of incoming) next[worker.id] = worker;
  return sameRecord(current, next) ? current : next;
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const workers = Math.min(Math.max(1, Math.floor(limit)), items.length);
  let next = 0;
  const loop = async (): Promise<void> => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await run(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: workers }, () => loop()));
  return results;
}
