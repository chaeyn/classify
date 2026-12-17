import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

export interface GcOptions {
  readonly type: "major";
  readonly execution: "sync";
  readonly flavor: "last-resort";
}

export interface QuietGcClock {
  now(): number;
  setTimeout(run: () => void, ms: number): { cancel(): void };
}

interface HeapSize {
  readonly heapTotal: number;
  readonly heapUsed: number;
}

interface QuietGcOptions {
  readonly log: (pauseMs: number) => void;
  readonly gc?: (options: GcOptions) => void;
  readonly heap?: () => HeapSize;
  readonly clock?: QuietGcClock;
  readonly firstDelayMs?: number;
  readonly quietMs?: number;
}

export interface QuietGc {
  activity(): void;
  stream(open: boolean): void;
  start(): void;
  stop(): void;
}

const FIRST_DELAY_MS = 1_000;
const QUIET_MS = 10_000;
const CHECK_MS = 1_000;
const GROWTH_MARGIN = 16 * 1024 * 1024;

const systemClock: QuietGcClock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return {
      cancel: () => {
        clearTimeout(timer);
      },
    };
  },
};

export function exposeGc(): (options: GcOptions) => void {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as ((options: GcOptions) => void) | undefined;
  if (typeof gc !== "function") throw new Error("gc is not available after --expose-gc");
  return gc;
}

export function createQuietGc(options: QuietGcOptions): QuietGc {
  const clock = options.clock ?? systemClock;
  const readHeap = options.heap ?? (() => process.memoryUsage());
  const firstDelayMs = options.firstDelayMs ?? FIRST_DELAY_MS;
  const quietMs = options.quietMs ?? QUIET_MS;
  let gc: ((options: GcOptions) => void) | null = options.gc ?? null;
  let started = false;
  let stopped = false;
  let firstDue = 0;
  let firstDone = false;
  let lastActivity = Number.NEGATIVE_INFINITY;
  let streams = 0;
  let quietDone = false;
  let settledUsed = 0;
  let timer: { cancel(): void } | null = null;
  let checkTimer: { cancel(): void } | null = null;

  const cancel = (): void => {
    timer?.cancel();
    timer = null;
  };

  const dueAt = (): number => (firstDone ? lastActivity + quietMs : Math.max(firstDue, lastActivity + quietMs));

  const schedule = (): void => {
    cancel();
    if (!started || stopped || streams > 0 || quietDone) return;
    const due = dueAt();
    timer = clock.setTimeout(run, Math.max(0, due - clock.now()));
  };

  const collect = (): void => {
    const tools = gc ?? (gc = exposeGc());
    const startedAt = clock.now();
    tools({ type: "major", execution: "sync", flavor: "last-resort" });
    settledUsed = readHeap().heapUsed;
    options.log(clock.now() - startedAt);
  };

  const scheduleCheck = (): void => {
    if (!started || stopped) return;
    checkTimer = clock.setTimeout(check, CHECK_MS);
  };

  const check = (): void => {
    checkTimer = null;
    if (!started || stopped) return;
    scheduleCheck();
    if (readHeap().heapTotal - settledUsed > GROWTH_MARGIN) collect();
  };

  const run = (): void => {
    timer = null;
    if (!started || stopped || streams > 0 || quietDone) {
      return;
    }
    if (clock.now() < dueAt()) {
      schedule();
      return;
    }
    quietDone = true;
    firstDone = true;
    collect();
  };

  const activity = (): void => {
    if (stopped) return;
    lastActivity = clock.now();
    quietDone = false;
    schedule();
  };

  return {
    activity,
    stream(open: boolean): void {
      if (stopped) return;
      if (open) {
        streams += 1;
        cancel();
        lastActivity = clock.now();
        quietDone = false;
        return;
      }
      if (streams > 0) streams -= 1;
      lastActivity = clock.now();
      quietDone = false;
      if (streams === 0) schedule();
    },
    start(): void {
      if (started || stopped) return;
      started = true;
      settledUsed = readHeap().heapUsed;
      firstDue = clock.now() + firstDelayMs;
      schedule();
      scheduleCheck();
    },
    stop(): void {
      stopped = true;
      cancel();
      if (checkTimer !== null) {
        checkTimer.cancel();
        checkTimer = null;
      }
    },
  };
}
