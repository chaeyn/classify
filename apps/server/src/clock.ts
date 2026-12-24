import { readFileSync } from "node:fs";

export type ClockTimer = {
  clear(): void;
};

type PendingTimer = {
  readonly due: number;
  readonly run: () => void;
};

const pending = new Set<PendingTimer>();
let ticker: ReturnType<typeof setInterval> | undefined;
const TICK_MS = 10;

function clockFile(): string | null {
  const file = process.env["CLASSIFY_TEST_CLOCK_FILE"];
  return file === undefined || file.length === 0 ? null : file;
}

function offsetMs(): number {
  const file = clockFile();
  if (file === null) return 0;
  try {
    const parsed = Number(readFileSync(file, "utf8").trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function now(): number {
  return Date.now() + offsetMs();
}

function stopTicker(): void {
  if (ticker === undefined) return;
  clearInterval(ticker);
  ticker = undefined;
}

function startTicker(): void {
  if (ticker !== undefined) return;
  const interval = setInterval(() => {
    const current = now();
    for (const entry of [...pending]) {
      if (entry.due > current) continue;
      pending.delete(entry);
      entry.run();
    }
    if (pending.size === 0) stopTicker();
  }, TICK_MS);
  interval.unref();
  ticker = interval;
}

export function scheduleTimer(run: () => void, ms: number): ClockTimer {
  if (clockFile() === null) {
    const timer = setTimeout(run, ms);
    timer.unref();
    return {
      clear: () => {
        clearTimeout(timer);
      },
    };
  }
  const entry: PendingTimer = { due: now() + ms, run };
  pending.add(entry);
  startTicker();
  return {
    clear: () => {
      pending.delete(entry);
      if (pending.size === 0) stopTicker();
    },
  };
}
