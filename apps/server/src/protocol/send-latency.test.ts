import type { EventFrame } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { migrate, newestSeq, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import type { Subscriber } from "./hub.js";
import {
  activeSendLatencyCount,
  beginSendLatency,
  beginSendLatencyComposeSystem,
  commitSendLatencyAnswer,
  dropSendLatencySubscriber,
  dropSendLatencyTurn,
  finishSendLatencyComposeSystem,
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
      clock = 102;
      handle.noteAck();
      handle.bindTurn("turn-1");
      clock = 104;
      const compose = beginSendLatencyComposeSystem(db, "turn-1");
      expect(compose).not.toBeNull();
      if (compose === null) return;
      clock = 106;
      finishSendLatencyComposeSystem(compose);
      clock = 107;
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
            ackToFirstAnswerMs: 18,
            composeSystemMs: 2,
            streamCallToFirstAnswerMs: 13,
            firstAnswerToStreamEndMs: 10,
            firstAnswerToOutboundMs: 2,
          },
        },
      ]);
      expect(Object.keys(frames[0]?.data ?? {}).sort()).toEqual(
        [
          "ackToFirstAnswerMs",
          "composeSystemMs",
          "firstAnswerToOutboundMs",
          "firstAnswerToStreamEndMs",
          "ingressToAckMs",
          "request",
          "streamCallToFirstAnswerMs",
        ].sort(),
      );
      expect(newestSeq(db)).toBe(seqBefore);
    } finally {
      db.close();
    }
  });

  it("drops narration and earlier attempts before committing the valid answer", () => {
    const { db, frames, origin, params } = fixture(["send.latency"]);
    try {
      let clock = 0;
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      const handle = beginSendLatency(db, origin, params);
      if (handle === null) return;
      handle.bindTurn("turn-1");
      clock = 1;
      handle.noteAck();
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
      expect(data.streamCallToFirstAnswerMs).toBe(10);
      expect(data.firstAnswerToStreamEndMs).toBe(10);
      expect(data.firstAnswerToOutboundMs).toBe(1);
      expect(data.ackToFirstAnswerMs).toBe(29);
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
      noteSendLatencyStreamCall(db, "turn-2");
      noteSendLatencyText(db, "turn-2", "partial");
      dropSendLatencyTurn(db, "turn-2");
      expect(activeSendLatencyCount()).toBe(0);
      commitSendLatencyAnswer(db, "turn-2", "partial");
      expect(frames).toEqual([]);

      const third = beginSendLatency(db, origin, { ...params, id: "msg-3" });
      if (third === null) return;
      third.bindTurn("turn-3");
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

  it("counts composeSystem even when it measures zero and omits missing endpoints", () => {
    const { db, frames, origin, params } = fixture(["send.latency"]);
    try {
      let clock = 5;
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      const handle = beginSendLatency(db, origin, params);
      if (handle === null) return;
      handle.bindTurn("turn-1");
      const compose = beginSendLatencyComposeSystem(db, "turn-1");
      if (compose === null) return;
      finishSendLatencyComposeSystem(compose);
      noteSendLatencyStreamCall(db, "turn-1");
      clock = 10;
      noteSendLatencyText(db, "turn-1", "Answer");
      commitSendLatencyAnswer(db, "turn-1", "Answer");
      expect(frames).toEqual([
        {
          event: "send.latency",
          seq: 0,
          data: {
            request: "msg-1",
            composeSystemMs: 0,
            streamCallToFirstAnswerMs: 5,
          },
        },
      ]);
    } finally {
      db.close();
    }
  });
});
