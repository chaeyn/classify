import type { DatabaseSync } from "node:sqlite";
import type { EventFrame } from "@chaeyn/maru-protocol";
import { eventsAfter, newestSeq } from "../db/database.js";
import type { RunsContext } from "../runs/runs.js";
import { REPLAY_LIMIT, renderEvent } from "./events.js";

export interface Subscriber {
  readonly device: string;
  sentSeq: number;
  events?: ReadonlySet<string>;
  viewing?: string | null;
  desktop?: { readonly active: boolean; readonly at: number };
  send(frame: EventFrame): void;
  close(code: number, reason: string): void;
}

export const CLOSE_REVOKED = 4403;

const TRIM_INTERVAL_MS = 60 * 60 * 1000;

function offer(subscriber: Subscriber, frame: EventFrame): void {
  if (subscriber.events === undefined || subscriber.events.has(frame.event)) subscriber.send(frame);
}

export class Hub {
  readonly #db: DatabaseSync;
  readonly #runs: RunsContext | null;
  readonly #subscribers = new Set<Subscriber>();
  readonly #activity: (() => void) | null;

  constructor(db: DatabaseSync, runs?: RunsContext, activity?: () => void) {
    this.#db = db;
    this.#runs = runs ?? null;
    this.#activity = activity ?? null;
  }

  add(subscriber: Subscriber): void {
    this.#subscribers.add(subscriber);
    this.#pump(subscriber);
  }

  has(subscriber: Subscriber): boolean {
    return this.#subscribers.has(subscriber);
  }

  remove(subscriber: Subscriber): void {
    this.#subscribers.delete(subscriber);
  }

  connected(device: string): boolean {
    for (const subscriber of this.#subscribers) {
      if (subscriber.device === device) return true;
    }
    return false;
  }

  viewing(): { device: string; conversation: string }[] {
    const found: { device: string; conversation: string }[] = [];
    for (const subscriber of this.#subscribers) {
      if (typeof subscriber.viewing === "string") found.push({ device: subscriber.device, conversation: subscriber.viewing });
    }
    return found;
  }

  desktopActive(now: number, ttlMs: number): boolean {
    for (const subscriber of this.#subscribers) {
      const desktop = subscriber.desktop;
      if (desktop !== undefined && desktop.active && now - desktop.at <= ttlMs) return true;
    }
    return false;
  }

  flush(): void {
    this.#activity?.();
    const batch = this.#batch();
    for (const subscriber of this.#subscribers) this.#sendBatch(subscriber, batch);
  }

  pass(frame: EventFrame): void {
    this.#activity?.();
    const batch = this.#batch();
    for (const subscriber of this.#subscribers) {
      this.#sendBatch(subscriber, batch);
      offer(subscriber, frame);
    }
  }

  deliver(subscriber: Subscriber, frame: EventFrame): void {
    this.#activity?.();
    if (!this.#subscribers.has(subscriber)) return;
    this.#pump(subscriber);
    offer(subscriber, frame);
  }

  disconnect(device: string): void {
    for (const subscriber of this.#subscribers) {
      if (subscriber.device !== device) continue;
      this.#subscribers.delete(subscriber);
      setImmediate(() => {
        subscriber.close(CLOSE_REVOKED, "revoked");
      });
    }
  }

  trim(): void {
    let through = newestSeq(this.#db) - REPLAY_LIMIT;
    for (const subscriber of this.#subscribers) through = Math.min(through, subscriber.sentSeq);
    if (through > 0) this.#db.prepare("DELETE FROM events WHERE seq <= ?").run(through);
  }

  #batch(): readonly { readonly seq: number; readonly frame: EventFrame | null }[] {
    let oldest = Number.POSITIVE_INFINITY;
    for (const subscriber of this.#subscribers) {
      if (subscriber.sentSeq < oldest) oldest = subscriber.sentSeq;
    }
    if (!Number.isFinite(oldest)) return [];
    return eventsAfter(this.#db, oldest).map((event) => ({
      seq: event.seq,
      frame: renderEvent(this.#db, event, this.#runs),
    }));
  }

  #sendBatch(subscriber: Subscriber, batch: readonly { readonly seq: number; readonly frame: EventFrame | null }[]): void {
    for (const item of batch) {
      if (item.seq <= subscriber.sentSeq) continue;
      if (item.frame !== null) offer(subscriber, item.frame);
      subscriber.sentSeq = item.seq;
    }
  }

  #pump(subscriber: Subscriber): void {
    for (const event of eventsAfter(this.#db, subscriber.sentSeq)) {
      const frame = renderEvent(this.#db, event, this.#runs);
      if (frame !== null) offer(subscriber, frame);
      subscriber.sentSeq = event.seq;
    }
  }
}

export function startEventTrim(hub: Hub): { stop(): void } {
  const trim = (): void => {
    try {
      hub.trim();
    } catch {} // oxlint-disable-line no-empty
  };
  trim();
  const timer = setInterval(trim, TRIM_INTERVAL_MS);
  timer.unref();
  return { stop: () => { clearInterval(timer); } };
}
