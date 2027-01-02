import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HeartbeatDiagnostics,
  TimerEventLoopSampler,
  type EventLoopSampler,
  type HeartbeatLog,
  type HeartbeatOptions,
  type HeartbeatOverrides,
  type HeartbeatTrigger,
} from "./heartbeat.js";

interface Logged {
  readonly level: string;
  readonly event: string;
  readonly fields: Readonly<Record<string, string | number>>;
}

interface FakeSampler extends EventLoopSampler {
  emit(delayMs: number): void;
  count(): number;
}

const PRIMARY_FIELDS = [
  "maxBufferedBytes",
  "maxEventLoopDelayMs",
  "maxOutstandingMs",
  "maxPingIntervalMs",
  "maxPongTurnaroundMs",
  "missing",
  "pings",
  "pongs",
  "side",
  "trigger",
  "windowMs",
];

const JOINED_FIELDS = [
  "autoPongHandled",
  "autoPongSkipped",
  "maxBufferedBytes",
  "maxEventLoopDelayMs",
  "maxOutstandingMs",
  "maxPingIntervalMs",
  "missing",
  "pings",
  "side",
  "trigger",
  "windowMs",
];

const TRIGGERS: readonly HeartbeatTrigger[] = [
  "ping-interval",
  "pong-turnaround",
  "missing-pong",
  "missing-ping",
  "event-loop-delay",
  "buffered-bytes",
  "auto-pong-skipped",
];

function fakeSampler(): FakeSampler {
  const listeners = new Set<(delayMs: number) => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(delayMs) {
      for (const listener of [...listeners]) listener(delayMs);
    },
    count() {
      return listeners.size;
    },
  };
}

function capture(): { readonly logs: Logged[]; readonly log: HeartbeatLog } {
  const logs: Logged[] = [];
  return {
    logs,
    log: (level, event, fields) => {
      logs.push({ level, event, fields });
    },
  };
}

interface Harness {
  readonly now: () => number;
  readonly advance: (ms: number) => void;
  readonly sampler: FakeSampler;
  readonly logs: Logged[];
  readonly diagnostics: HeartbeatDiagnostics;
}

const open: Harness[] = [];

afterEach(() => {
  for (const item of open.splice(0)) item.diagnostics.close();
  vi.useRealTimers();
});

function harness(side: HeartbeatOptions["side"], overrides: HeartbeatOverrides = {}): Harness {
  let current = 0;
  const sampler = fakeSampler();
  const { logs, log } = capture();
  const now = () => current;
  const advance = (ms: number) => {
    current += ms;
  };
  const diagnostics = new HeartbeatDiagnostics({
    now,
    sampler,
    log,
    side,
    ...overrides,
  });
  const item = { now, advance, sampler, logs, diagnostics };
  open.push(item);
  return item;
}

function expectAllowlisted(logs: readonly Logged[], side: "primary" | "joined"): void {
  const keys = side === "primary" ? PRIMARY_FIELDS : JOINED_FIELDS;
  for (const entry of logs) {
    expect(entry.level).toBe("warn");
    expect(entry.event).toBe("heartbeat-anomaly");
    expect(Object.keys(entry.fields).sort()).toEqual(keys);
    expect(entry.fields.side).toBe(side);
    expect(TRIGGERS).toContain(entry.fields.trigger);
    for (const [key, value] of Object.entries(entry.fields)) {
      if (key === "side" || key === "trigger") {
        expect(typeof value).toBe("string");
      } else {
        expect(typeof value).toBe("number");
        expect(Number.isSafeInteger(value)).toBe(true);
        expect(value as number).toBeGreaterThanOrEqual(0);
      }
    }
  }
}

describe("primary heartbeat diagnostics", () => {
  it("stays silent on healthy pings and pongs", () => {
    const { diagnostics, logs, advance, sampler } = harness("primary", {
      pingIntervalMs: 1_000,
    });
    diagnostics.pingSent(0);
    advance(100);
    diagnostics.pongReceived(0);
    advance(900);
    diagnostics.pingSent(0);
    advance(100);
    diagnostics.pongReceived(0);
    advance(900);
    diagnostics.pingSent(0);
    advance(100);
    diagnostics.pongReceived(0);
    sampler.emit(20);
    expect(logs).toEqual([]);
    expect(diagnostics.recent()).toEqual([
      { kind: "pong-turnaround", value: 100 },
      { kind: "ping-interval", value: 1_000 },
      { kind: "pong-turnaround", value: 100 },
      { kind: "ping-interval", value: 1_000 },
      { kind: "pong-turnaround", value: 100 },
    ]);
  });

  it("reports delayed ping intervals and slow pong turnaround", () => {
    const slowInterval = harness("primary", { pingIntervalMs: 1_000 });
    slowInterval.diagnostics.pingSent(0);
    slowInterval.advance(2_000);
    slowInterval.diagnostics.pingSent(0);
    expect(slowInterval.logs).toHaveLength(1);
    expect(slowInterval.logs[0]?.fields).toMatchObject({
      side: "primary",
      trigger: "ping-interval",
      windowMs: 2_000,
      pings: 2,
      pongs: 0,
      maxPingIntervalMs: 2_000,
      maxPongTurnaroundMs: 0,
    });
    expectAllowlisted(slowInterval.logs, "primary");

    const slowPong = harness("primary", { pingIntervalMs: 1_000 });
    slowPong.diagnostics.pingSent(0);
    slowPong.advance(600);
    slowPong.diagnostics.pongReceived(0);
    expect(slowPong.logs).toHaveLength(1);
    expect(slowPong.logs[0]?.fields).toMatchObject({
      side: "primary",
      trigger: "pong-turnaround",
      windowMs: 600,
      pings: 1,
      pongs: 1,
      maxPongTurnaroundMs: 600,
    });
    expectAllowlisted(slowPong.logs, "primary");
  });

  it("reports event-loop delay and queued outbound bytes", () => {
    const loop = harness("primary", { eventLoopDelayMs: 1_000 });
    loop.advance(100);
    loop.sampler.emit(1_500);
    expect(loop.logs).toHaveLength(1);
    expect(loop.logs[0]?.fields).toMatchObject({
      side: "primary",
      trigger: "event-loop-delay",
      windowMs: 100,
      maxEventLoopDelayMs: 1_500,
    });
    expectAllowlisted(loop.logs, "primary");

    const queued = harness("primary", { bufferedBytes: 1_024 });
    queued.advance(50);
    queued.diagnostics.pingSent(2_048);
    expect(queued.logs).toHaveLength(1);
    expect(queued.logs[0]?.fields).toMatchObject({
      side: "primary",
      trigger: "buffered-bytes",
      windowMs: 50,
      pings: 1,
      maxBufferedBytes: 2_048,
    });
    expectAllowlisted(queued.logs, "primary");
  });

  it("reports a missing pong with its outstanding duration", () => {
    const { diagnostics, logs, advance } = harness("primary", { pingIntervalMs: 25_000 });
    diagnostics.pingSent(0);
    advance(25_000);
    diagnostics.missingPong(0);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.fields).toMatchObject({
      side: "primary",
      trigger: "missing-pong",
      windowMs: 25_000,
      pings: 1,
      pongs: 0,
      missing: 1,
      maxPingIntervalMs: 0,
      maxOutstandingMs: 25_000,
    });
    expectAllowlisted(logs, "primary");
  });

  it("keeps recent samples bounded and clears them on close", () => {
    const { diagnostics, advance, sampler } = harness("primary", {
      pingIntervalMs: 1_000,
      maxSamples: 3,
    });
    diagnostics.pingSent(0);
    advance(100);
    diagnostics.pongReceived(0);
    advance(900);
    diagnostics.pingSent(0);
    advance(100);
    diagnostics.pongReceived(0);
    advance(900);
    diagnostics.pingSent(0);
    const recent = diagnostics.recent();
    expect(recent).toHaveLength(3);
    expect(recent.map((sample) => sample.kind)).toEqual([
      "ping-interval",
      "pong-turnaround",
      "ping-interval",
    ]);
    diagnostics.close();
    expect(diagnostics.recent()).toEqual([]);
    expect(sampler.count()).toBe(0);
    diagnostics.pingSent(4096);
    diagnostics.pongReceived(4096);
    sampler.emit(5_000);
    expect(diagnostics.recent()).toEqual([]);
  });

  it("rate limits non-terminal summaries and still emits terminal missing responses", () => {
    const { diagnostics, logs, advance, sampler } = harness("primary", {
      pingIntervalMs: 1_000,
      bufferedBytes: 1_024,
      rateLimitMs: 10_000,
    });
    diagnostics.pingSent(2_000);
    expect(logs).toHaveLength(1);
    advance(1_000);
    diagnostics.pingSent(2_000);
    expect(logs).toHaveLength(1);
    advance(10_000);
    diagnostics.pongReceived(0);
    expect(logs).toHaveLength(2);
    expect(logs[1]?.fields).toMatchObject({
      trigger: "pong-turnaround",
      maxBufferedBytes: 2_000,
      maxPongTurnaroundMs: 10_000,
    });
    advance(1_000);
    diagnostics.pingSent(0);
    advance(1_000);
    diagnostics.missingPong(0);
    expect(logs).toHaveLength(3);
    expect(logs[2]?.fields).toMatchObject({
      trigger: "missing-pong",
      missing: 1,
      maxOutstandingMs: 1_000,
    });
    expectAllowlisted(logs, "primary");
    sampler.emit(10);
  });

  it("never throws from a broken clock or logger", () => {
    const sampler = fakeSampler();
    let broken = false;
    const diagnostics = new HeartbeatDiagnostics({
      side: "primary",
      log: () => {
        throw new Error("logger failed");
      },
      now: () => {
        if (broken) throw new Error("clock failed");
        return 0;
      },
      sampler,
      pingIntervalMs: 1_000,
      bufferedBytes: 1_024,
    });
    expect(() => {
      diagnostics.pingSent(2_000);
      broken = true;
      diagnostics.pingSent(0);
      diagnostics.pongReceived(0);
      diagnostics.missingPong(0);
      sampler.emit(2_000);
      diagnostics.close();
    }).not.toThrow();
  });
});

describe("joined heartbeat diagnostics", () => {
  it("stays silent on healthy pings with observable auto-pong handling", () => {
    const { diagnostics, logs, advance } = harness("joined");
    diagnostics.pingReceived(true, 0);
    advance(25_000);
    diagnostics.pingReceived(true, 0);
    advance(25_000);
    diagnostics.pingReceived(true, 0);
    expect(logs).toEqual([]);
    expect(diagnostics.recent()).toEqual([
      { kind: "auto-pong-handled", value: 1 },
      { kind: "ping-interval", value: 25_000 },
      { kind: "auto-pong-handled", value: 1 },
      { kind: "ping-interval", value: 25_000 },
      { kind: "auto-pong-handled", value: 1 },
    ]);
  });

  it("reports event-loop delay, queued bytes, and skipped auto-pong without inventing receipt", () => {
    const loop = harness("joined", { eventLoopDelayMs: 1_000 });
    loop.diagnostics.pingReceived(true, 0);
    loop.advance(25_000);
    loop.diagnostics.pingReceived(true, 0);
    loop.sampler.emit(1_500);
    expect(loop.logs).toHaveLength(1);
    expect(loop.logs[0]?.fields).toMatchObject({
      side: "joined",
      trigger: "event-loop-delay",
      windowMs: 25_000,
      pings: 2,
      autoPongHandled: 2,
      autoPongSkipped: 0,
      maxPingIntervalMs: 25_000,
      maxEventLoopDelayMs: 1_500,
    });
    expect(loop.logs[0]?.fields).not.toHaveProperty("pongs");
    expect(loop.logs[0]?.fields).not.toHaveProperty("maxPongTurnaroundMs");
    expectAllowlisted(loop.logs, "joined");

    const queued = harness("joined", { bufferedBytes: 1_024 });
    queued.diagnostics.pingReceived(true, 2_048);
    expect(queued.logs).toHaveLength(1);
    expect(queued.logs[0]?.fields).toMatchObject({
      side: "joined",
      trigger: "buffered-bytes",
      pings: 1,
      autoPongHandled: 1,
      maxBufferedBytes: 2_048,
    });
    expectAllowlisted(queued.logs, "joined");

    const skipped = harness("joined");
    skipped.diagnostics.pingReceived(false, 0);
    expect(skipped.logs).toHaveLength(1);
    expect(skipped.logs[0]?.fields).toMatchObject({
      side: "joined",
      trigger: "auto-pong-skipped",
      pings: 1,
      autoPongHandled: 0,
      autoPongSkipped: 1,
    });
    expectAllowlisted(skipped.logs, "joined");
  });

  it("reports a missing ping with the local silence duration", () => {
    const first = harness("joined");
    first.advance(1_000);
    first.diagnostics.pingReceived(true, 0);
    first.advance(60_000);
    first.diagnostics.missingPing(0);
    expect(first.logs).toHaveLength(1);
    expect(first.logs[0]?.fields).toMatchObject({
      side: "joined",
      trigger: "missing-ping",
      windowMs: 61_000,
      pings: 1,
      missing: 1,
      autoPongHandled: 1,
      autoPongSkipped: 0,
      maxOutstandingMs: 60_000,
    });
    expectAllowlisted(first.logs, "joined");

    const never = harness("joined");
    never.advance(60_000);
    never.diagnostics.missingPing(0);
    expect(never.logs).toHaveLength(1);
    expect(never.logs[0]?.fields).toMatchObject({
      side: "joined",
      trigger: "missing-ping",
      pings: 0,
      missing: 1,
      maxOutstandingMs: 60_000,
    });
    expectAllowlisted(never.logs, "joined");
  });

  it("keeps recent samples bounded and clears them on close", () => {
    const { diagnostics, advance, sampler } = harness("joined", { maxSamples: 3 });
    diagnostics.pingReceived(true, 0);
    advance(25_000);
    diagnostics.pingReceived(true, 0);
    advance(25_000);
    diagnostics.pingReceived(true, 0);
    const recent = diagnostics.recent();
    expect(recent).toHaveLength(3);
    expect(recent.map((sample) => sample.kind)).toEqual([
      "auto-pong-handled",
      "ping-interval",
      "auto-pong-handled",
    ]);
    diagnostics.close();
    expect(diagnostics.recent()).toEqual([]);
    expect(sampler.count()).toBe(0);
    diagnostics.pingReceived(true, 0);
    diagnostics.missingPing(0);
    sampler.emit(5_000);
    expect(diagnostics.recent()).toEqual([]);
  });

  it("rate limits repeated joined anomalies", () => {
    const { diagnostics, logs, advance } = harness("joined", {
      bufferedBytes: 1_024,
      rateLimitMs: 10_000,
    });
    diagnostics.pingReceived(true, 2_000);
    expect(logs).toHaveLength(1);
    advance(1_000);
    diagnostics.pingReceived(true, 2_000);
    expect(logs).toHaveLength(1);
    advance(10_000);
    diagnostics.pingReceived(false, 2_000);
    expect(logs).toHaveLength(2);
    expect(logs[1]?.fields.trigger).toBe("auto-pong-skipped");
    expect(logs[1]?.fields.maxBufferedBytes).toBe(2_000);
    expectAllowlisted(logs, "joined");
  });

  it("never throws from a broken clock or logger", () => {
    let broken = false;
    const diagnostics = new HeartbeatDiagnostics({
      side: "joined",
      log: () => {
        throw new Error("logger failed");
      },
      now: () => {
        if (broken) throw new Error("clock failed");
        return 0;
      },
      sampler: fakeSampler(),
    });
    expect(() => {
      diagnostics.pingReceived(true, 0);
      broken = true;
      diagnostics.pingReceived(true, 0);
      diagnostics.missingPing(0);
      diagnostics.close();
    }).not.toThrow();
  });
});

describe("timer event-loop sampler", () => {
  it("measures late timer firing and stops its timer when the last listener leaves", () => {
    vi.useFakeTimers();
    let current = 1_000;
    const sampler = new TimerEventLoopSampler(() => current, 1_000);
    const delays: number[] = [];
    const unsubscribe = sampler.subscribe((delay) => {
      delays.push(delay);
    });
    current = 3_600;
    vi.advanceTimersByTime(1_000);
    expect(delays).toEqual([1_600]);
    unsubscribe();
    current = 9_000;
    vi.advanceTimersByTime(5_000);
    expect(delays).toEqual([1_600]);
  });
});
