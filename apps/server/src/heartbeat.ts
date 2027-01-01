export type HeartbeatSide = "primary" | "joined";

export type HeartbeatTrigger =
  | "ping-interval"
  | "pong-turnaround"
  | "missing-pong"
  | "missing-ping"
  | "event-loop-delay"
  | "buffered-bytes"
  | "auto-pong-skipped";

export type HeartbeatSampleKind =
  | "ping-interval"
  | "pong-turnaround"
  | "missing-pong"
  | "missing-ping"
  | "auto-pong-handled"
  | "auto-pong-skipped"
  | "event-loop-delay"
  | "buffered-bytes";

export interface HeartbeatSample {
  readonly kind: HeartbeatSampleKind;
  readonly value: number;
}

export type HeartbeatLog = (
  level: "warn",
  event: "heartbeat-anomaly",
  fields: Readonly<Record<string, string | number>>,
) => void;

export interface EventLoopSampler {
  subscribe(listener: (delayMs: number) => void): () => void;
}

export class TimerEventLoopSampler implements EventLoopSampler {
  readonly #now: () => number;
  readonly #intervalMs: number;
  readonly #listeners = new Set<(delayMs: number) => void>();
  #timer: NodeJS.Timeout | null = null;
  #expected: number | null = null;

  constructor(now: () => number = () => performance.now(), intervalMs = 1_000) {
    this.#now = now;
    this.#intervalMs = intervalMs;
  }

  subscribe(listener: (delayMs: number) => void): () => void {
    this.#listeners.add(listener);
    try {
      if (this.#timer === null) this.#start();
    } catch {
      this.#listeners.delete(listener);
    }
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size === 0) this.#stop();
    };
  }

  #start(): void {
    this.#expected = this.#now() + this.#intervalMs;
    this.#schedule();
  }

  #schedule(): void {
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#sample();
      if (this.#listeners.size > 0) this.#schedule();
    }, this.#intervalMs);
    this.#timer.unref();
  }

  #sample(): void {
    try {
      const now = this.#now();
      const expected = this.#expected ?? now;
      const delay = Math.max(0, now - expected);
      this.#expected = now + this.#intervalMs;
      for (const listener of [...this.#listeners]) {
        try {
          listener(delay);
        } catch {
          continue;
        }
      }
    } catch {
      return;
    }
  }

  #stop(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#expected = null;
  }
}

const sharedEventLoopSampler = new TimerEventLoopSampler();

export function readBufferedBytes(socket: { readonly bufferedAmount: number }): number {
  try {
    return socket.bufferedAmount;
  } catch {
    return 0;
  }
}

export interface HeartbeatOverrides {
  readonly now?: () => number;
  readonly sampler?: EventLoopSampler;
  readonly pingIntervalMs?: number;
  readonly pingIntervalToleranceMs?: number;
  readonly pongTurnaroundMs?: number;
  readonly eventLoopDelayMs?: number;
  readonly bufferedBytes?: number;
  readonly rateLimitMs?: number;
  readonly maxSamples?: number;
}

export interface HeartbeatOptions extends HeartbeatOverrides {
  readonly side: HeartbeatSide;
  readonly log: HeartbeatLog;
}

const DEFAULT_PING_INTERVAL_MS = 25_000;
const DEFAULT_EVENT_LOOP_DELAY_MS = 1_000;
const DEFAULT_BUFFERED_BYTES = 1_048_576;
const DEFAULT_RATE_LIMIT_MS = 10_000;
const DEFAULT_MAX_SAMPLES = 16;

export class HeartbeatDiagnostics {
  readonly #side: HeartbeatSide;
  readonly #log: HeartbeatLog;
  readonly #now: () => number;
  readonly #sampler: EventLoopSampler;
  readonly #unsubscribe: () => void;
  readonly #pingIntervalMs: number;
  readonly #pingIntervalToleranceMs: number;
  readonly #pongTurnaroundMs: number;
  readonly #eventLoopDelayMs: number;
  readonly #bufferedBytes: number;
  readonly #rateLimitMs: number;
  readonly #maxSamples: number;
  #active = true;
  readonly #startedAt: number;
  #windowStartedAt: number;
  #lastEmitAt: number | null = null;
  #lastPingSentAt: number | null = null;
  #outstandingPingAt: number | null = null;
  #lastPingHandledAt: number | null = null;
  #pings = 0;
  #pongs = 0;
  #missing = 0;
  #autoPongHandled = 0;
  #autoPongSkipped = 0;
  #maxPingIntervalMs = 0;
  #maxPongTurnaroundMs = 0;
  #maxOutstandingMs = 0;
  #maxEventLoopDelayMs = 0;
  #maxBufferedBytes = 0;
  #recent: HeartbeatSample[] = [];

  constructor(options: HeartbeatOptions) {
    this.#side = options.side;
    this.#log = options.log;
    this.#now = options.now ?? (() => performance.now());
    this.#pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
    this.#pingIntervalToleranceMs =
      options.pingIntervalToleranceMs ?? Math.max(50, Math.round(this.#pingIntervalMs * 0.2));
    this.#pongTurnaroundMs =
      options.pongTurnaroundMs ?? Math.max(50, Math.floor(this.#pingIntervalMs * 0.5));
    this.#eventLoopDelayMs = options.eventLoopDelayMs ?? DEFAULT_EVENT_LOOP_DELAY_MS;
    this.#bufferedBytes = options.bufferedBytes ?? DEFAULT_BUFFERED_BYTES;
    this.#rateLimitMs = options.rateLimitMs ?? DEFAULT_RATE_LIMIT_MS;
    this.#maxSamples = Math.max(1, options.maxSamples ?? DEFAULT_MAX_SAMPLES);
    this.#sampler = options.sampler ?? sharedEventLoopSampler;
    const now = this.#safeNow();
    this.#startedAt = now ?? 0;
    this.#windowStartedAt = this.#startedAt;
    let unsubscribe: () => void = () => undefined;
    try {
      unsubscribe = this.#sampler.subscribe((delayMs) => {
        this.#recordEventLoopDelay(delayMs);
      });
    } catch {
      unsubscribe = () => undefined;
    }
    this.#unsubscribe = unsubscribe;
  }

  pingSent(bufferedBytes: number): void {
    try {
      this.#pingSent(bufferedBytes);
    } catch {
      return;
    }
  }

  pongReceived(bufferedBytes: number): void {
    try {
      this.#pongReceived(bufferedBytes);
    } catch {
      return;
    }
  }

  missingPong(bufferedBytes: number): void {
    try {
      this.#missingPong(bufferedBytes);
    } catch {
      return;
    }
  }

  pingReceived(autoPongHandled: boolean, bufferedBytes: number): void {
    try {
      this.#pingReceived(autoPongHandled, bufferedBytes);
    } catch {
      return;
    }
  }

  missingPing(bufferedBytes: number): void {
    try {
      this.#missingPing(bufferedBytes);
    } catch {
      return;
    }
  }

  recent(): readonly HeartbeatSample[] {
    try {
      return [...this.#recent];
    } catch {
      return [];
    }
  }

  close(): void {
    try {
      if (!this.#active) return;
      this.#active = false;
    } catch {
      return;
    }
    try {
      this.#unsubscribe();
    } catch {
      this.#clearState();
      return;
    }
    this.#clearState();
  }

  #clearState(): void {
    this.#recent = [];
    this.#lastPingSentAt = null;
    this.#outstandingPingAt = null;
    this.#lastPingHandledAt = null;
    this.#pings = 0;
    this.#pongs = 0;
    this.#missing = 0;
    this.#autoPongHandled = 0;
    this.#autoPongSkipped = 0;
    this.#maxPingIntervalMs = 0;
    this.#maxPongTurnaroundMs = 0;
    this.#maxOutstandingMs = 0;
    this.#maxEventLoopDelayMs = 0;
    this.#maxBufferedBytes = 0;
  }

  #pingSent(bufferedBytes: number): void {
    if (!this.#active) return;
    const now = this.#safeNow();
    if (now === null) return;
    this.#pings += 1;
    let slowInterval = false;
    if (this.#lastPingSentAt !== null) {
      const interval = this.#normalize(now - this.#lastPingSentAt);
      this.#maxPingIntervalMs = Math.max(this.#maxPingIntervalMs, interval);
      this.#push("ping-interval", interval);
      slowInterval = interval > this.#pingIntervalMs + this.#pingIntervalToleranceMs;
    }
    this.#lastPingSentAt = now;
    this.#outstandingPingAt = now;
    const buffered = this.#recordBuffered(bufferedBytes);
    if (slowInterval) this.#trigger(now, "ping-interval", false);
    if (buffered > this.#bufferedBytes) this.#trigger(now, "buffered-bytes", false);
  }

  #pongReceived(bufferedBytes: number): void {
    if (!this.#active) return;
    const now = this.#safeNow();
    if (now === null) return;
    let slow = false;
    if (this.#outstandingPingAt !== null) {
      const turnaround = this.#normalize(now - this.#outstandingPingAt);
      this.#outstandingPingAt = null;
      this.#pongs += 1;
      this.#maxPongTurnaroundMs = Math.max(this.#maxPongTurnaroundMs, turnaround);
      this.#push("pong-turnaround", turnaround);
      slow = turnaround > this.#pongTurnaroundMs;
    }
    const buffered = this.#recordBuffered(bufferedBytes);
    if (slow) this.#trigger(now, "pong-turnaround", false);
    if (buffered > this.#bufferedBytes) this.#trigger(now, "buffered-bytes", false);
  }

  #missingPong(bufferedBytes: number): void {
    if (!this.#active) return;
    const now = this.#safeNow();
    if (now === null) return;
    const outstanding = this.#outstandingPingAt;
    this.#outstandingPingAt = null;
    const duration = outstanding === null ? 0 : this.#normalize(now - outstanding);
    this.#missing += 1;
    this.#maxOutstandingMs = Math.max(this.#maxOutstandingMs, duration);
    this.#push("missing-pong", duration);
    this.#recordBuffered(bufferedBytes);
    this.#trigger(now, "missing-pong", true);
  }

  #pingReceived(autoPongHandled: boolean, bufferedBytes: number): void {
    if (!this.#active) return;
    const now = this.#safeNow();
    if (now === null) return;
    this.#pings += 1;
    if (this.#lastPingHandledAt !== null) {
      const interval = this.#normalize(now - this.#lastPingHandledAt);
      this.#maxPingIntervalMs = Math.max(this.#maxPingIntervalMs, interval);
      this.#push("ping-interval", interval);
    }
    this.#lastPingHandledAt = now;
    if (autoPongHandled) {
      this.#autoPongHandled += 1;
      this.#push("auto-pong-handled", 1);
    } else {
      this.#autoPongSkipped += 1;
      this.#push("auto-pong-skipped", 1);
    }
    const buffered = this.#recordBuffered(bufferedBytes);
    if (!autoPongHandled) this.#trigger(now, "auto-pong-skipped", false);
    if (buffered > this.#bufferedBytes) this.#trigger(now, "buffered-bytes", false);
  }

  #missingPing(bufferedBytes: number): void {
    if (!this.#active) return;
    const now = this.#safeNow();
    if (now === null) return;
    const last = this.#lastPingHandledAt ?? this.#startedAt;
    const duration = this.#normalize(now - last);
    this.#missing += 1;
    this.#maxOutstandingMs = Math.max(this.#maxOutstandingMs, duration);
    this.#push("missing-ping", duration);
    this.#recordBuffered(bufferedBytes);
    this.#trigger(now, "missing-ping", true);
  }

  #recordEventLoopDelay(delayMs: number): void {
    try {
      if (!this.#active) return;
      const delay = this.#normalize(delayMs);
      this.#maxEventLoopDelayMs = Math.max(this.#maxEventLoopDelayMs, delay);
      if (delay <= this.#eventLoopDelayMs) return;
      const now = this.#safeNow();
      if (now === null) return;
      this.#push("event-loop-delay", delay);
      this.#trigger(now, "event-loop-delay", false);
    } catch {
      return;
    }
  }

  #recordBuffered(bufferedBytes: number): number {
    const buffered = this.#normalize(bufferedBytes);
    this.#maxBufferedBytes = Math.max(this.#maxBufferedBytes, buffered);
    if (buffered > this.#bufferedBytes) this.#push("buffered-bytes", buffered);
    return buffered;
  }

  #trigger(now: number, trigger: HeartbeatTrigger, terminal: boolean): void {
    const allowed = this.#lastEmitAt === null || now - this.#lastEmitAt >= this.#rateLimitMs;
    if (!allowed && !terminal) return;
    this.#emit(now, trigger);
  }

  #emit(now: number, trigger: HeartbeatTrigger): void {
    const fields: Record<string, string | number> = {
      side: this.#side,
      trigger,
      windowMs: this.#normalize(now - this.#windowStartedAt),
      pings: this.#pings,
      missing: this.#missing,
      maxPingIntervalMs: this.#maxPingIntervalMs,
      maxOutstandingMs: this.#maxOutstandingMs,
      maxEventLoopDelayMs: this.#maxEventLoopDelayMs,
      maxBufferedBytes: this.#maxBufferedBytes,
    };
    if (this.#side === "primary") {
      fields.pongs = this.#pongs;
      fields.maxPongTurnaroundMs = this.#maxPongTurnaroundMs;
    } else {
      fields.autoPongHandled = this.#autoPongHandled;
      fields.autoPongSkipped = this.#autoPongSkipped;
    }
    this.#lastEmitAt = now;
    this.#pings = 0;
    this.#pongs = 0;
    this.#missing = 0;
    this.#autoPongHandled = 0;
    this.#autoPongSkipped = 0;
    this.#maxPingIntervalMs = 0;
    this.#maxPongTurnaroundMs = 0;
    this.#maxOutstandingMs = 0;
    this.#maxEventLoopDelayMs = 0;
    this.#maxBufferedBytes = 0;
    this.#windowStartedAt = now;
    try {
      this.#log("warn", "heartbeat-anomaly", fields);
    } catch {
      return;
    }
  }

  #push(kind: HeartbeatSampleKind, value: number): void {
    this.#recent.push({ kind, value: this.#normalize(value) });
    if (this.#recent.length > this.#maxSamples) this.#recent.shift();
  }

  #normalize(value: number): number {
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.round(value);
  }

  #safeNow(): number | null {
    try {
      const value = this.#now();
      return Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  }
}
