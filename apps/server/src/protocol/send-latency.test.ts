import type { EventFrame } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { migrate, newestSeq, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import type { Subscriber } from "./hub.js";
import {
  activeSendLatencyCount,
  beginSendLatency,
  commitSendLatencyAnswer,
  dropSendLatencySubscriber,
  dropSendLatencyTurn,
  noteSendLatencyContextReady,
  noteSendLatencyOutbound,
  noteSendLatencyStreamCall,
  noteSendLatencyStreamEnd,
  noteSendLatencyText,
  resetSendLatencyCandidate,
} from "./send-latency.js";

afterEach(() => {
  vi.restoreAllMocks();
  removeTempDirs();
});

function fixture(events?: readonly string[]) {
  const db = openDatabase(tempDatabaseFile());
  migrate(db);
  const frames: EventFrame[] = [];
  const origin: Subscriber = {
    device: "dev-test",
    sentSeq: 0,
    ...(events === undefined ? {} : { events: new Set(events) }),
    send: (frame) => frames.push(frame),
    close: () => undefined,
  };
  const params = { conversation: "conv-main", id: "msg-1", text: "hi" };
  return { db, frames, origin, params };
}

describe("send latency trackers", () => {
  it("reads no clock and emits nothing for disabled or old-peer connections", () => {
    const clock = vi.spyOn(performance, "now");
    const off = fixture();
    const silent = fixture(["message"]);
    try {
      const first = beginSendLatency(off.db, off.origin, off.params);
      const second = beginSendLatency(silent.db, silent.origin, silent.params);
      expect(first).toBeNull();
      expect(second).toBeNull();
      dropSendLatencySubscriber(off.origin);
      dropSendLatencySubscriber(silent.origin);
      dropSendLatencyTurn(off.db, "turn-1");
      noteSendLatencyContextReady(off.db, "turn-1");
      noteSendLatencyStreamCall(off.db, "turn-1");
      noteSendLatencyText(off.db, "turn-1", "hi");
      noteSendLatencyStreamEnd(off.db, "turn-1");
      resetSendLatencyCandidate(off.db, "turn-1");
      commitSendLatencyAnswer(off.db, "turn-1", "hi");
      noteSendLatencyOutbound(off.origin, {
        event: "message.delta",
        seq: 1,
        data: { conversation: "conv-main", turn: "turn-1", message: "msg-1", text: "hi" },
      });
      expect(clock).not.toHaveBeenCalled();
      expect(activeSendLatencyCount()).toBe(0);
      expect(off.frames).toEqual([]);
      expect(silent.frames).toEqual([]);
    } finally {
      off.db.close();
      silent.db.close();
    }
  });

  it("records monotonic intervals for one request and emits only allowed fields", () => {
    const { db, frames, origin, params } = fixture(["send.latency"]);
    try {
      let clock = 100;
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      const handle = beginSendLatency(db, origin, params);
      expect(handle).not.toBeNull();
      if (handle === null) return;
      expect(activeSendLatencyCount()).toBe(1);
      clock = 101;
      handle.bindTurn("turn-1");
      clock = 102;
      handle.noteAck();
      clock = 103;
      noteSendLatencyContextReady(db, "turn-1");
      clock = 104;
      noteSendLatencyStreamCall(db, "turn-1");
      clock = 120;
      noteSendLatencyText(db, "turn-1", "Hello");
      clock = 122;
      noteSendLatencyOutbound(origin, {
        event: "message.delta",
        seq: 1,
        data: { conversation: "conv-main", turn: "turn-1", message: "msg-1", text: "Hello" },
      });
      clock = 130;
      noteSendLatencyStreamEnd(db, "turn-1");
      const seqBefore = newestSeq(db);
      clock = 140;
      commitSendLatencyAnswer(db, "turn-1", "Hello");
      expect(activeSendLatencyCount()).toBe(0);
      expect(frames).toEqual([
        {
          event: "send.latency",
          seq: seqBefore,
          data: {
            request: "msg-1",
            ingressToAckMs: 2,
            ingressToContextReadyMs: 3,
            contextReadyToStreamCallMs: 1,
            ackToFirstAnswerMs: 18,
            streamCallToFirstAnswerMs: 16,
            firstAnswerToStreamEndMs: 10,
            firstAnswerToOutboundMs: 2,
          },
        },
      ]);
      expect(Object.keys(frames[0]?.data ?? {}).sort()).toEqual(
        [
          "ackToFirstAnswerMs",
          "contextReadyToStreamCallMs",
          "firstAnswerToOutboundMs",
          "firstAnswerToStreamEndMs",
          "ingressToAckMs",
          "ingressToContextReadyMs",
          "request",
          "streamCallToFirstAnswerMs",
        ].sort(),
      );
      expect(newestSeq(db)).toBe(seqBefore);
    } finally {
      db.close();
    }
  });

  it("drops narration and measures the resumed stream from the same attempt context", () => {
    const { db, frames, origin, params } = fixture(["send.latency"]);
    try {
      let clock = 0;
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      const handle = beginSendLatency(db, origin, params);
      if (handle === null) return;
      handle.bindTurn("turn-1");
      clock = 1;
      handle.noteAck();
      clock = 5;
      noteSendLatencyContextReady(db, "turn-1");
      clock = 10;
      noteSendLatencyStreamCall(db, "turn-1");
      clock = 15;
      noteSendLatencyText(db, "turn-1", "Let me look.");
      clock = 16;
      noteSendLatencyOutbound(origin, {
        event: "message.delta",
        seq: 1,
        data: { conversation: "conv-main", turn: "turn-1", message: "m1", text: "Let me look." },
      });
      expect(frames).toEqual([]);
      resetSendLatencyCandidate(db, "turn-1");
      clock = 20;
      noteSendLatencyStreamCall(db, "turn-1");
      clock = 30;
      noteSendLatencyText(db, "turn-1", "The answer.");
      clock = 31;
      noteSendLatencyOutbound(origin, {
        event: "message.delta",
        seq: 1,
        data: { conversation: "conv-main", turn: "turn-1", message: "m2", text: "The answer." },
      });
      clock = 40;
      noteSendLatencyStreamEnd(db, "turn-1");
      clock = 41;
      commitSendLatencyAnswer(db, "turn-1", "The answer.");
      expect(frames).toHaveLength(1);
      const data = frames[0]?.data as Record<string, number | string>;
      expect(data.request).toBe("msg-1");
      expect(data.ingressToAckMs).toBe(1);
      expect(data.ingressToContextReadyMs).toBe(5);
      expect(data.contextReadyToStreamCallMs).toBe(15);
      expect(data.streamCallToFirstAnswerMs).toBe(10);
      expect(data.firstAnswerToStreamEndMs).toBe(10);
      expect(data.firstAnswerToOutboundMs).toBe(1);
      expect(data.ackToFirstAnswerMs).toBe(29);
    } finally {
      db.close();
    }
  });

  it("resets all attempt boundaries when a fallback or retry starts a new context", () => {
    const { db, frames, origin, params } = fixture(["send.latency"]);
    try {
      let clock = 0;
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      const handle = beginSendLatency(db, origin, params);
      if (handle === null) return;
      handle.bindTurn("turn-1");
      clock = 1;
      handle.noteAck();
      clock = 5;
      noteSendLatencyContextReady(db, "turn-1");
      clock = 6;
      noteSendLatencyStreamCall(db, "turn-1");
      clock = 7;
      noteSendLatencyText(db, "turn-1", "First attempt.");
      clock = 8;
      noteSendLatencyOutbound(origin, {
        event: "message.delta",
        seq: 1,
        data: { conversation: "conv-main", turn: "turn-1", message: "m1", text: "First attempt." },
      });
      clock = 10;
      noteSendLatencyStreamEnd(db, "turn-1");
      resetSendLatencyCandidate(db, "turn-1");
      clock = 20;
      noteSendLatencyContextReady(db, "turn-1");
      clock = 21;
      noteSendLatencyStreamCall(db, "turn-1");
      clock = 30;
      noteSendLatencyText(db, "turn-1", "The answer.");
      clock = 31;
      noteSendLatencyOutbound(origin, {
        event: "message.delta",
        seq: 1,
        data: { conversation: "conv-main", turn: "turn-1", message: "m2", text: "The answer." },
      });
      clock = 40;
      noteSendLatencyStreamEnd(db, "turn-1");
      clock = 41;
      commitSendLatencyAnswer(db, "turn-1", "The answer.");
      expect(frames).toEqual([
        {
          event: "send.latency",
          seq: 0,
          data: {
            request: "msg-1",
            ingressToAckMs: 1,
            ingressToContextReadyMs: 20,
            contextReadyToStreamCallMs: 1,
            ackToFirstAnswerMs: 29,
            streamCallToFirstAnswerMs: 9,
            firstAnswerToStreamEndMs: 10,
            firstAnswerToOutboundMs: 1,
          },
        },
      ]);
    } finally {
      db.close();
    }
  });

  it("ignores stream events before a context-ready attempt exists", () => {
    const { db, frames, origin, params } = fixture(["send.latency"]);
    try {
      let clock = 0;
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      const handle = beginSendLatency(db, origin, params);
      if (handle === null) return;
      handle.bindTurn("turn-1");
      clock = 1;
      handle.noteAck();
      clock = 2;
      noteSendLatencyStreamCall(db, "turn-1");
      clock = 3;
      noteSendLatencyText(db, "turn-1", "orphan");
      clock = 4;
      noteSendLatencyStreamEnd(db, "turn-1");
      clock = 5;
      commitSendLatencyAnswer(db, "turn-1", "orphan");
      expect(frames).toEqual([]);
      expect(activeSendLatencyCount()).toBe(0);
    } finally {
      db.close();
    }
  });

  it("drops pending trackers on disconnect, turn cleanup, cancellation, and empty answers", () => {
    const { db, frames, origin, params } = fixture(["send.latency"]);
    try {
      let clock = 0;
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      const first = beginSendLatency(db, origin, params);
      if (first === null) return;
      first.bindTurn("turn-1");
      noteSendLatencyContextReady(db, "turn-1");
      dropSendLatencySubscriber(origin);
      expect(activeSendLatencyCount()).toBe(0);
      noteSendLatencyStreamCall(db, "turn-1");
      noteSendLatencyText(db, "turn-1", "late");
      noteSendLatencyStreamEnd(db, "turn-1");
      clock = 50;
      commitSendLatencyAnswer(db, "turn-1", "late");
      expect(frames).toEqual([]);

      const second = beginSendLatency(db, origin, { ...params, id: "msg-2" });
      if (second === null) return;
      second.bindTurn("turn-2");
      noteSendLatencyContextReady(db, "turn-2");
      noteSendLatencyStreamCall(db, "turn-2");
      noteSendLatencyText(db, "turn-2", "partial");
      dropSendLatencyTurn(db, "turn-2");
      expect(activeSendLatencyCount()).toBe(0);
      commitSendLatencyAnswer(db, "turn-2", "partial");
      expect(frames).toEqual([]);

      const third = beginSendLatency(db, origin, { ...params, id: "msg-3" });
      if (third === null) return;
      third.bindTurn("turn-3");
      noteSendLatencyContextReady(db, "turn-3");
      noteSendLatencyStreamCall(db, "turn-3");
      noteSendLatencyText(db, "turn-3", "text");
      noteSendLatencyStreamEnd(db, "turn-3");
      commitSendLatencyAnswer(db, "turn-3", "   ");
      expect(activeSendLatencyCount()).toBe(0);
      expect(frames).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("counts a zero-length context interval and omits unobserved endpoints", () => {
    const { db, frames, origin, params } = fixture(["send.latency"]);
    try {
      let clock = 5;
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      const handle = beginSendLatency(db, origin, params);
      if (handle === null) return;
      handle.bindTurn("turn-1");
      noteSendLatencyContextReady(db, "turn-1");
      clock = 10;
      noteSendLatencyText(db, "turn-1", "Answer");
      commitSendLatencyAnswer(db, "turn-1", "Answer");
      expect(frames).toEqual([
        {
          event: "send.latency",
          seq: 0,
          data: {
            request: "msg-1",
            ingressToContextReadyMs: 0,
          },
        },
      ]);
    } finally {
      db.close();
    }
  });

  it("rejects negative raw deltas before rounding and keeps zero and small positive fractions", () => {
    const { db, frames, origin, params } = fixture(["send.latency"]);
    try {
      let clock = 100;
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      const handle = beginSendLatency(db, origin, params);
      if (handle === null) return;
      handle.bindTurn("turn-1");
      clock = 99.6;
      handle.noteAck();
      clock = 100;
      noteSendLatencyContextReady(db, "turn-1");
      clock = 100.4;
      noteSendLatencyStreamCall(db, "turn-1");
      clock = 101.4;
      noteSendLatencyText(db, "turn-1", "Answer");
      clock = 101;
      noteSendLatencyStreamEnd(db, "turn-1");
      clock = 101.4;
      noteSendLatencyOutbound(origin, {
        event: "message.delta",
        seq: 1,
        data: { conversation: "conv-main", turn: "turn-1", message: "msg-1", text: "Answer" },
      });
      commitSendLatencyAnswer(db, "turn-1", "Answer");
      expect(activeSendLatencyCount()).toBe(0);
      expect(frames).toEqual([
        {
          event: "send.latency",
          seq: 0,
          data: {
            request: "msg-1",
            ingressToContextReadyMs: 0,
            contextReadyToStreamCallMs: 0,
            ackToFirstAnswerMs: 2,
            streamCallToFirstAnswerMs: 1,
            firstAnswerToOutboundMs: 0,
          },
        },
      ]);
    } finally {
      db.close();
    }
  });

  it("rejects over-limit raw deltas before rounding and keeps the exact upper limit", () => {
    const { db, frames, origin, params } = fixture(["send.latency"]);
    try {
      let clock = 0;
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      const handle = beginSendLatency(db, origin, params);
      if (handle === null) return;
      handle.bindTurn("turn-1");
      clock = 3_600_000;
      handle.noteAck();
      clock = 3_600_000.4;
      noteSendLatencyContextReady(db, "turn-1");
      noteSendLatencyStreamCall(db, "turn-1");
      noteSendLatencyText(db, "turn-1", "Answer");
      clock = 3_600_000.8;
      noteSendLatencyStreamEnd(db, "turn-1");
      commitSendLatencyAnswer(db, "turn-1", "Answer");
      expect(activeSendLatencyCount()).toBe(0);
      expect(frames).toEqual([
        {
          event: "send.latency",
          seq: 0,
          data: {
            request: "msg-1",
            ingressToAckMs: 3_600_000,
            contextReadyToStreamCallMs: 0,
            ackToFirstAnswerMs: 0,
            streamCallToFirstAnswerMs: 0,
            firstAnswerToStreamEndMs: 0,
          },
        },
      ]);
    } finally {
      db.close();
    }
  });

  it("omits nonfinite raw deltas without emitting or leaking trackers", () => {
    const { db, frames, origin, params } = fixture(["send.latency"]);
    try {
      let clock = 0;
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      const handle = beginSendLatency(db, origin, params);
      if (handle === null) return;
      handle.bindTurn("turn-1");
      clock = Number.NaN;
      handle.noteAck();
      clock = 10;
      noteSendLatencyContextReady(db, "turn-1");
      noteSendLatencyStreamCall(db, "turn-1");
      clock = 10.4;
      noteSendLatencyText(db, "turn-1", "Answer");
      clock = Number.POSITIVE_INFINITY;
      noteSendLatencyStreamEnd(db, "turn-1");
      noteSendLatencyOutbound(origin, {
        event: "message.delta",
        seq: 1,
        data: { conversation: "conv-main", turn: "turn-1", message: "msg-1", text: "Answer" },
      });
      commitSendLatencyAnswer(db, "turn-1", "Answer");
      expect(activeSendLatencyCount()).toBe(0);
      expect(frames).toEqual([
        {
          event: "send.latency",
          seq: 0,
          data: {
            request: "msg-1",
            ingressToContextReadyMs: 10,
            contextReadyToStreamCallMs: 0,
            streamCallToFirstAnswerMs: 0,
          },
        },
      ]);
    } finally {
      db.close();
    }
  });

  it("emits nothing and cleans up when every raw delta is rejected", () => {
    const { db, frames, origin, params } = fixture(["send.latency"]);
    try {
      let clock = 10;
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      const handle = beginSendLatency(db, origin, params);
      if (handle === null) return;
      handle.bindTurn("turn-1");
      clock = Number.NEGATIVE_INFINITY;
      handle.noteAck();
      clock = Number.POSITIVE_INFINITY;
      noteSendLatencyContextReady(db, "turn-1");
      noteSendLatencyStreamCall(db, "turn-1");
      clock = 10.4;
      noteSendLatencyText(db, "turn-1", "Answer");
      commitSendLatencyAnswer(db, "turn-1", "Answer");
      expect(activeSendLatencyCount()).toBe(0);
      expect(frames).toEqual([]);
    } finally {
      db.close();
    }
  });
});
