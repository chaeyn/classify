import { afterEach, describe, expect, it, vi } from "vitest";
import { BotEndedTurn, Cancelled, type ModelEvent } from "../providers/index.js";
import { nextStreamEvent, trackStreamDrain, trackStreamWork, type StreamRead } from "./fallback.js";

function silent(): AsyncIterator<ModelEvent> {
  return { next: () => new Promise<IteratorResult<ModelEvent>>(() => undefined) };
}

interface Feed {
  readonly iterator: AsyncIterator<ModelEvent>;
  readonly next: (event: ModelEvent) => void;
}

function feed(): Feed {
  const queued: ModelEvent[] = [];
  let waiting: ((event: ModelEvent) => void) | undefined;
  return {
    iterator: {
      next: () => {
        const event = queued.shift();
        if (event !== undefined) return Promise.resolve({ done: false, value: event });
        return new Promise<IteratorResult<ModelEvent>>((resolve) => {
          waiting = (value) => {
            resolve({ done: false, value });
          };
        });
      },
    },
    next: (event) => {
      const resolve = waiting;
      if (resolve === undefined) {
        queued.push(event);
        return;
      }
      waiting = undefined;
      resolve(event);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("trackStreamWork", () => {
  it("asks for the whole idle time while work is under way, and the rest of it after the work ended", async () => {
    let clock = 1000;
    const work = trackStreamWork(() => clock);
    expect(work.remaining(120)).toBe(0);
    let release: () => void = () => undefined;
    const running = work.run(() => new Promise<void>((resolve) => (release = resolve)));
    clock = 5000;
    expect(work.remaining(120)).toBe(120);
    release();
    await running;
    clock = 5030;
    expect(work.remaining(120)).toBe(90);
    clock = 5200;
    expect(work.remaining(120)).toBe(0);
  });

  it("counts the end of failed work too", async () => {
    let clock = 0;
    const work = trackStreamWork(() => clock);
    await expect(work.run(() => Promise.reject(new Error("no")))).rejects.toThrow("no");
    clock = 10;
    expect(work.remaining(50)).toBe(40);
  });
});

describe("nextStreamEvent with work", () => {
  it("does not call a silent stream idle while a tool call is under way", async () => {
    vi.useFakeTimers();
    const work = trackStreamWork();
    const attempt = new AbortController();
    let release: () => void = () => undefined;
    const tool = work.run(() => new Promise<void>((resolve) => (release = resolve)));
    let settled: string | null = null;
    const read = nextStreamEvent(silent(), new AbortController().signal, attempt, 30, work, trackStreamDrain()).then((result) => {
      settled = result.kind;
      return result;
    });
    await vi.advanceTimersByTimeAsync(120);
    expect(settled).toBeNull();
    expect(attempt.signal.aborted).toBe(false);
    release();
    await tool;
    await vi.advanceTimersByTimeAsync(30);
    const result = await read;
    expect(result.kind).toBe("idle");
    expect(attempt.signal.aborted).toBe(true);
  });

  it("still calls a stream idle when no work is under way", async () => {
    vi.useFakeTimers();
    const attempt = new AbortController();
    const read = nextStreamEvent(silent(), new AbortController().signal, attempt, 20, trackStreamWork(), trackStreamDrain());
    await vi.advanceTimersByTimeAsync(20);
    const result = await read;
    expect(result.kind).toBe("idle");
    expect(attempt.signal.aborted).toBe(true);
  });
});

describe("nextStreamEvent after the bot ends the turn", () => {
  it("shares one drain deadline across reads instead of restarting it per event", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    controller.abort(new BotEndedTurn());
    const attempt = new AbortController();
    const stream = feed();
    const drain = trackStreamDrain();
    const read = (): Promise<StreamRead> => nextStreamEvent(stream.iterator, controller.signal, attempt, 120_000, undefined, drain);

    const first = read();
    await vi.advanceTimersByTimeAsync(1_000);
    stream.next({ type: "usage", input: 10, output: 2, cacheRead: 0, cacheWrite: 0 });
    expect(await first).toMatchObject({ kind: "event", result: { value: { type: "usage" } } });

    const second = read();
    await vi.advanceTimersByTimeAsync(2_000);
    stream.next({ type: "text", text: "late" });
    expect(await second).toMatchObject({ kind: "event", result: { value: { type: "text" } } });

    const third = read();
    await vi.advanceTimersByTimeAsync(1_500);
    stream.next({ type: "text", text: "later" });
    expect(await third).toMatchObject({ kind: "event", result: { value: { type: "text" } } });

    const fourth = read();
    await vi.advanceTimersByTimeAsync(500);
    expect(await fourth).toMatchObject({ kind: "idle" });
    expect(attempt.signal.aborted).toBe(true);
  });

  it("resolves idle at the drain deadline even when the stream never settles", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    controller.abort(new BotEndedTurn());
    const attempt = new AbortController();
    const drain = trackStreamDrain();
    const read = nextStreamEvent(silent(), controller.signal, attempt, 120_000, undefined, drain);
    await vi.advanceTimersByTimeAsync(4_999);
    let settled = false;
    void read.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await read).toMatchObject({ kind: "idle" });
  });

  it("cancels at once when the person stops the turn instead of draining it", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const attempt = new AbortController();
    const stream = feed();
    const drain = trackStreamDrain();
    const read = nextStreamEvent(stream.iterator, controller.signal, attempt, 120_000, undefined, drain);
    controller.abort();
    await expect(read).rejects.toBeInstanceOf(Cancelled);
    expect(attempt.signal.aborted).toBe(false);
  });
});
