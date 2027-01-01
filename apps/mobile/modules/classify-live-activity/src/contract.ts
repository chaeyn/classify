export const LIVE_ACTIVITY_MODULE_NAME = 'ClassifyLiveActivity';

export const LIVE_ACTIVITY_METHODS = ['available', 'start', 'update', 'end'] as const;

export const LIVE_ACTIVITY_STALE_MS = 15 * 60 * 1000;
export const LIVE_ACTIVITY_THROTTLE_MS = 10 * 1000;

export const LIVE_ACTIVITY_SNAPSHOT_KEYS = [
  'active',
  'queued',
  'running',
  'waiting',
  'blocked',
  'needsInput',
  'updatedAt',
  'staleAt',
] as const;

export type WorkerLiveActivitySnapshot = {
  readonly active: number;
  readonly queued: number;
  readonly running: number;
  readonly waiting: number;
  readonly blocked: number;
  readonly needsInput: number;
  readonly updatedAt: number;
  readonly staleAt: number;
};

export type ClassifyLiveActivityNativeModule = {
  available(): boolean;
  start(snapshot: WorkerLiveActivitySnapshot): Promise<void>;
  update(snapshot: WorkerLiveActivitySnapshot): Promise<void>;
  end(): Promise<void>;
};

export function isLiveActivityAvailable(
  platformOS: string,
  executionEnvironment: string | null | undefined,
  nativeModule: unknown,
): boolean {
  if (platformOS !== 'ios' || executionEnvironment === 'storeClient') return false;
  if (nativeModule === null || typeof nativeModule !== 'object') return false;
  const module = nativeModule as {
    available?: unknown;
    start?: unknown;
    update?: unknown;
    end?: unknown;
  };
  if (
    typeof module.available !== 'function' ||
    typeof module.start !== 'function' ||
    typeof module.update !== 'function' ||
    typeof module.end !== 'function'
  ) {
    return false;
  }
  try {
    return module.available() === true;
  } catch {
    return false;
  }
}
