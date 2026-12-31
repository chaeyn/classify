import type { DatabaseSync } from "node:sqlite";
import {
  SEND_LATENCY_EVENT,
  type EventData,
  type EventFrame,
  type Params,
} from "@chaeyn/classify-protocol";
import { newestSeq } from "../db/database.js";
import type { Subscriber } from "./hub.js";

const MAX_INTERVAL_MS = 3_600_000;

type SendLatencyData = EventData<"send.latency">;
type MutableSendLatencyData = {
  -readonly [K in keyof SendLatencyData]: SendLatencyData[K];
};

type Tracker = {
  readonly db: DatabaseSync;
  readonly origin: Subscriber;
  readonly requestId: string;
  readonly ingressAt: number;
  ackAt: number | null;
  turnId: string | null;
  done: boolean;
  composeSystemMs: number;
  composeSystemMeasured: boolean;
  streamCallAt: number | null;
  firstTextAt: number | null;
  streamEndAt: number | null;
  outboundAt: number | null;
};

export type SendLatencyHandle = {
  bindTurn(turnId: string): void;
  drop(): void;
  noteAck(): void;
};

export type ComposeSystemTiming = {
  readonly tracker: Tracker;
  readonly startedAt: number;
};

const trackers = new Set<Tracker>();
const bySubscriber = new WeakMap<Subscriber, Set<Tracker>>();
const byTurn = new WeakMap<DatabaseSync, Map<string, Tracker>>();

function duration(from: number | null, to: number | null): number | null {
  if (from === null || to === null) return null;
  const ms = Math.round(to - from);
  return ms >= 0 && ms <= MAX_INTERVAL_MS ? ms : null;
}

function turnMap(db: DatabaseSync): Map<string, Tracker> {
  let map = byTurn.get(db);
  if (map === undefined) {
    map = new Map();
    byTurn.set(db, map);
  }
  return map;
}

function removeTracker(tracker: Tracker): void {
  if (tracker.done) return;
  tracker.done = true;
  trackers.delete(tracker);
  const subscribers = bySubscriber.get(tracker.origin);
  if (subscribers !== undefined) {
    subscribers.delete(tracker);
    if (subscribers.size === 0) bySubscriber.delete(tracker.origin);
  }
  if (tracker.turnId !== null) {
    const map = byTurn.get(tracker.db);
    if (map?.get(tracker.turnId) === tracker) {
      map.delete(tracker.turnId);
      if (map.size === 0) byTurn.delete(tracker.db);
    }
  }
}

export function beginSendLatency(
  db: DatabaseSync,
  origin: Subscriber,
  params: Params<"conversation.send">,
): SendLatencyHandle | null {
  if (origin.events?.has(SEND_LATENCY_EVENT) !== true) return null;
  const tracker: Tracker = {
    db,
    origin,
    requestId: params.id,
    ingressAt: performance.now(),
    ackAt: null,
    turnId: null,
    done: false,
    composeSystemMs: 0,
    composeSystemMeasured: false,
    streamCallAt: null,
    firstTextAt: null,
    streamEndAt: null,
    outboundAt: null,
  };
  trackers.add(tracker);
  let subscribers = bySubscriber.get(origin);
  if (subscribers === undefined) {
    subscribers = new Set();
    bySubscriber.set(origin, subscribers);
  }
  subscribers.add(tracker);
  return {
    bindTurn(turnId: string) {
      if (tracker.done || tracker.turnId !== null) return;
      tracker.turnId = turnId;
      const map = turnMap(db);
      const existing = map.get(turnId);
      if (existing !== undefined && existing !== tracker)
        removeTracker(existing);
      map.set(turnId, tracker);
    },
    drop() {
      removeTracker(tracker);
    },
    noteAck() {
      if (tracker.done || tracker.ackAt !== null) return;
      tracker.ackAt = performance.now();
    },
  };
}

export function dropSendLatencySubscriber(origin: Subscriber): void {
  const subscribers = bySubscriber.get(origin);
  if (subscribers === undefined) return;
  for (const tracker of [...subscribers]) removeTracker(tracker);
}

export function dropSendLatencyTurn(db: DatabaseSync, turnId: string): void {
  const map = byTurn.get(db);
  const tracker = map?.get(turnId);
  if (tracker !== undefined) removeTracker(tracker);
}

function trackerForTurn(db: DatabaseSync, turnId: string): Tracker | undefined {
  return byTurn.get(db)?.get(turnId);
}

export function noteSendLatencyOutbound(
  origin: Subscriber,
  frame: EventFrame,
): void {
  if (frame.event !== "message.delta" && frame.event !== "message") return;
  const subscribers = bySubscriber.get(origin);
  if (subscribers === undefined) return;
  for (const tracker of subscribers) {
    if (
      tracker.done ||
      tracker.turnId === null ||
      tracker.firstTextAt === null ||
      tracker.outboundAt !== null
    ) {
      continue;
    }
    if (frame.event === "message.delta") {
      if (
        frame.data.turn === tracker.turnId &&
        frame.data.text.trim().length > 0
      ) {
        tracker.outboundAt = performance.now();
      }
    } else if (
      frame.data.kind === "assistant" &&
      frame.data.turn === tracker.turnId &&
      frame.data.post !== "progress" &&
      frame.data.text.trim().length > 0
    ) {
      tracker.outboundAt = performance.now();
    }
  }
}

export function noteSendLatencyStreamCall(
  db: DatabaseSync,
  turnId: string,
): void {
  const tracker = trackerForTurn(db, turnId);
  if (tracker === undefined) return;
  tracker.streamCallAt = performance.now();
  tracker.firstTextAt = null;
  tracker.streamEndAt = null;
  tracker.outboundAt = null;
}

export function noteSendLatencyText(
  db: DatabaseSync,
  turnId: string,
  text: string,
): void {
  const tracker = trackerForTurn(db, turnId);
  if (
    tracker === undefined ||
    tracker.firstTextAt !== null ||
    text.trim().length === 0
  )
    return;
  tracker.firstTextAt = performance.now();
}

export function noteSendLatencyStreamEnd(
  db: DatabaseSync,
  turnId: string,
): void {
  const tracker = trackerForTurn(db, turnId);
  if (tracker === undefined) return;
  tracker.streamEndAt = performance.now();
}

export function resetSendLatencyCandidate(
  db: DatabaseSync,
  turnId: string,
): void {
  const tracker = trackerForTurn(db, turnId);
  if (tracker === undefined) return;
  tracker.firstTextAt = null;
  tracker.streamEndAt = null;
  tracker.outboundAt = null;
}

export function beginSendLatencyComposeSystem(
  db: DatabaseSync,
  turnId: string,
): ComposeSystemTiming | null {
  const tracker = trackerForTurn(db, turnId);
  if (tracker === undefined) return null;
  return { tracker, startedAt: performance.now() };
}

export function finishSendLatencyComposeSystem(
  timing: ComposeSystemTiming,
): void {
  if (timing.tracker.done) return;
  const ms = duration(timing.startedAt, performance.now());
  if (ms === null) return;
  timing.tracker.composeSystemMeasured = true;
  timing.tracker.composeSystemMs += ms;
}

export function commitSendLatencyAnswer(
  db: DatabaseSync,
  turnId: string,
  text: string,
): void {
  const tracker = trackerForTurn(db, turnId);
  if (tracker === undefined) return;
  if (text.trim().length === 0 || tracker.firstTextAt === null) {
    removeTracker(tracker);
    return;
  }
  const data: MutableSendLatencyData = { request: tracker.requestId };
  const ingressToAckMs = duration(tracker.ingressAt, tracker.ackAt);
  const ackToFirstAnswerMs = duration(tracker.ackAt, tracker.firstTextAt);
  const composeSystemMs = tracker.composeSystemMeasured
    ? Math.min(MAX_INTERVAL_MS, tracker.composeSystemMs)
    : null;
  const streamCallToFirstAnswerMs = duration(
    tracker.streamCallAt,
    tracker.firstTextAt,
  );
  const firstAnswerToStreamEndMs = duration(
    tracker.firstTextAt,
    tracker.streamEndAt,
  );
  const firstAnswerToOutboundMs = duration(
    tracker.firstTextAt,
    tracker.outboundAt,
  );
  if (ingressToAckMs !== null) data.ingressToAckMs = ingressToAckMs;
  if (ackToFirstAnswerMs !== null) data.ackToFirstAnswerMs = ackToFirstAnswerMs;
  if (composeSystemMs !== null) data.composeSystemMs = composeSystemMs;
  if (streamCallToFirstAnswerMs !== null)
    data.streamCallToFirstAnswerMs = streamCallToFirstAnswerMs;
  if (firstAnswerToStreamEndMs !== null)
    data.firstAnswerToStreamEndMs = firstAnswerToStreamEndMs;
  if (firstAnswerToOutboundMs !== null)
    data.firstAnswerToOutboundMs = firstAnswerToOutboundMs;
  const hasTiming = Object.keys(data).length > 1;
  removeTracker(tracker);
  if (!hasTiming) return;
  try {
    const frame: EventFrame = {
      event: SEND_LATENCY_EVENT,
      seq: newestSeq(db),
      data,
    };
    tracker.origin.send(frame);
  } catch {} // oxlint-disable-line no-empty
}

export function activeSendLatencyCount(): number {
  return trackers.size;
}
