import { describe, expect, it } from "vitest";
import { createQuietGc, exposeGc, type GcOptions, type QuietGcClock } from "./quiet-gc.js";

interface Timer {
  readonly at: number;
  readonly run: () => void;
  cancelled: boolean;
}

class FakeClock implements QuietGcClock {
  time = 0;
  readonly timers = new Set<Timer>();

  now(): number {
    return this.time;
  }

  setTimeout(run: () => void, ms: number): { cancel(): void } {
    const timer: Timer = { at: this.time + ms, run, cancelled: false };
    this.timers.add(timer);
    return {
      cancel: () => {
        timer.cancelled = true;
        this.timers.delete(timer);
      },
    };
  }

  advance(ms: number): void {
    const target = this.time + ms;
    for (;;) {
      const next = [...this.timers]
        .filter((timer) => !timer.cancelled && timer.at <= target)
        .sort((left, right) => left.at - right.at)[0];
      if (next === undefined) break;
      this.timers.delete(next);
      this.time = next.at;
      next.run();
    }
    this.time = target;
  }
}

interface Heap {
  heapTotal: number;
  heapUsed: number;
}

function setup(heap: Heap = { heapTotal: 50_000_000, heapUsed: 40_000_000 }) {
  const clock = new FakeClock();
  const pauses: number[] = [];
  const calls: GcOptions[] = [];
  const quiet = createQuietGc({
    clock,
    heap: () => heap,
    log: (pauseMs) => {
      pauses.push(pauseMs);
    },
    gc: (options) => {
      calls.push(options);
      clock.time += 12;
    },
  });
  return { clock, pauses, calls, quiet, heap };
}

describe("quiet GC", () => {
  it("runs one major last-resort GC 1 s after start and logs the pause", () => {
    const { clock, pauses, calls, quiet } = setup();
    quiet.start();
    clock.advance(999);
    expect(calls).toEqual([]);
    clock.advance(1);
    expect(calls).toEqual([{ type: "major", execution: "sync", flavor: "last-resort" }]);
    expect(pauses).toEqual([12]);
    clock.advance(60_000);
    expect(calls).toHaveLength(1);
    expect(pauses).toEqual([12]);
  });

  it("does not collect while a turn, RPC or stream is active and collects once the quiet period passes", () => {
    const { clock, calls, quiet } = setup();
    quiet.start();
    clock.advance(500);
    quiet.activity();
    clock.advance(9_999);
    expect(calls).toEqual([]);
    clock.advance(1);
    expect(calls).toHaveLength(1);
    quiet.activity();
    clock.advance(9_999);
    expect(calls).toHaveLength(1);
    quiet.activity();
    clock.advance(5_000);
    quiet.activity();
    clock.advance(9_999);
    expect(calls).toHaveLength(1);
    clock.advance(1);
    expect(calls).toHaveLength(2);
  });

  it("collects at most once per quiet period", () => {
    const { clock, calls, quiet } = setup();
    quiet.start();
    clock.advance(1_000);
    expect(calls).toHaveLength(1);
    clock.advance(60_000);
    expect(calls).toHaveLength(1);
    quiet.activity();
    clock.advance(10_000);
    expect(calls).toHaveLength(2);
    clock.advance(60_000);
    expect(calls).toHaveLength(2);
  });

  it("does not collect while a stream is open and waits for a quiet period after it closes", () => {
    const { clock, calls, quiet } = setup();
    quiet.start();
    quiet.stream(true);
    clock.advance(20_000);
    expect(calls).toEqual([]);
    quiet.activity();
    clock.advance(20_000);
    expect(calls).toEqual([]);
    quiet.stream(false);
    clock.advance(9_999);
    expect(calls).toEqual([]);
    clock.advance(1);
    expect(calls).toHaveLength(1);
    quiet.stream(true);
    quiet.activity();
    quiet.stream(false);
    clock.advance(9_999);
    expect(calls).toHaveLength(1);
    clock.advance(1);
    expect(calls).toHaveLength(2);
  });

  it("stops scheduling and logging after stop", () => {
    const { clock, pauses, calls, quiet } = setup();
    quiet.start();
    quiet.stop();
    clock.advance(60_000);
    quiet.activity();
    quiet.stream(true);
    quiet.stream(false);
    clock.advance(60_000);
    expect(calls).toEqual([]);
    expect(pauses).toEqual([]);
  });

  it("collects during sustained activity once the heap exceeds its settled size", () => {
    const { clock, pauses, calls, quiet, heap } = setup();
    quiet.start();
    clock.advance(1_000);
    expect(calls).toHaveLength(1);
    quiet.activity();
    quiet.stream(true);
    heap.heapTotal = 57_000_000;
    clock.advance(500);
    quiet.activity();
    clock.advance(499);
    expect(calls).toHaveLength(1);
    heap.heapUsed = 38_000_000;
    clock.advance(1);
    expect(calls).toHaveLength(2);
    expect(pauses).toEqual([12, 12]);
    heap.heapTotal = 70_000_000;
    clock.advance(999);
    expect(calls).toHaveLength(2);
    quiet.activity();
    clock.advance(1);
    expect(calls).toHaveLength(3);
    expect(calls).toEqual([
      { type: "major", execution: "sync", flavor: "last-resort" },
      { type: "major", execution: "sync", flavor: "last-resort" },
      { type: "major", execution: "sync", flavor: "last-resort" },
    ]);
  });

  it("uses the heap at start as the settled size when activity delays the first quiet collection", () => {
    const { clock, pauses, calls, quiet, heap } = setup();
    quiet.start();
    quiet.activity();
    clock.advance(500);
    quiet.activity();
    heap.heapTotal = 70_000_000;
    heap.heapUsed = 55_000_000;
    clock.advance(500);
    expect(calls).toHaveLength(1);
    expect(pauses).toEqual([12]);
    clock.advance(9_500);
    expect(calls).toHaveLength(2);
  });

  it("does not collect for heap growth after stop", () => {
    const { clock, calls, quiet, heap } = setup();
    quiet.start();
    quiet.stop();
    heap.heapTotal = 90_000_000;
    clock.advance(60_000);
    expect(calls).toEqual([]);
  });

  it("exposes a synchronous GC when asked", () => {
    const gc = exposeGc();
    expect(() => {
      gc({ type: "major", execution: "sync", flavor: "last-resort" });
    }).not.toThrow();
  });
});
