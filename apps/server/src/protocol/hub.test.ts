import { afterEach, describe, expect, it, vi } from "vitest";
import type { EventFrame } from "@chaeyn/classify-protocol";
import { appendEvent, migrate, newestSeq, openDatabase } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { readSettings } from "../settings/settings.js";
import { REPLAY_LIMIT } from "./events.js";
import { Hub, type Subscriber } from "./hub.js";

const calls = vi.hoisted(() => ({ events: 0, renders: 0 }));

vi.mock("../db/database.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../db/database.js")>();
  return {
    ...actual,
    eventsAfter(db: Parameters<typeof actual.eventsAfter>[0], seq: number) {
      calls.events += 1;
      return actual.eventsAfter(db, seq);
    },
  };
});

vi.mock("./events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./events.js")>();
  return {
    ...actual,
    renderEvent(...args: Parameters<typeof actual.renderEvent>) {
      calls.renders += 1;
      return actual.renderEvent(...args);
    },
  };
});

const NOW = "2026-01-02T03:04:05.000Z";

afterEach(() => {
  removeTempDirs();
});

describe("event fan-out", () => {
  it("delivers one rendered batch to every subscriber, in order", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      const hub = new Hub(db);
      const caughtUp = newestSeq(db);
      const first = sink(caughtUp);
      const second = sink(caughtUp);
      hub.add(first);
      hub.add(second);
      const stored = appendEvent(db, { type: "settings", ref: "permission", createdAt: NOW });
      const live: EventFrame = { event: "settings", seq: stored.seq + 1, data: readSettings(db) };
      hub.pass(live);

      expect(first.frames.map((frame) => frame.seq)).toEqual([stored.seq, stored.seq + 1]);
      expect(second.frames).toEqual(first.frames);
      expect(first.frames[0]).toMatchObject({ event: "settings", data: readSettings(db) });
      expect(first.sentSeq).toBe(stored.seq);
      expect(second.sentSeq).toBe(stored.seq);
    } finally {
      db.close();
    }
  });

  it("does not replay events a subscriber has already seen", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      const older = appendEvent(db, { type: "settings", ref: "permission", createdAt: NOW });
      const newer = appendEvent(db, { type: "settings", ref: "effort", createdAt: NOW });
      const hub = new Hub(db);
      const behind = sink(older.seq);
      const current = sink(newer.seq);
      hub.add(behind);
      hub.add(current);
      behind.sentSeq = older.seq;
      behind.frames.length = 0;
      current.frames.length = 0;
      hub.flush();

      expect(behind.frames.map((frame) => frame.seq)).toEqual([newer.seq]);
      expect(current.frames).toEqual([]);
      expect(behind.sentSeq).toBe(newestSeq(db));
      expect(current.sentSeq).toBe(newestSeq(db));
    } finally {
      db.close();
    }
  });

  it("reads and renders each stored event once for every subscriber", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      const hub = new Hub(db);
      const caughtUp = newestSeq(db);
      hub.add(sink(caughtUp));
      hub.add(sink(caughtUp));
      const eventsBefore = calls.events;
      const rendersBefore = calls.renders;
      appendEvent(db, { type: "settings", ref: "permission", createdAt: NOW });
      hub.flush();
      expect(calls.events - eventsBefore).toBe(1);
      expect(calls.renders - rendersBefore).toBe(1);
    } finally {
      db.close();
    }
  });
});

describe("event trim", () => {
  it("keeps the replay window and every event an open subscriber has not been sent", () => {
    const db = openDatabase(tempDatabaseFile());
    try {
      migrate(db);
      const hub = new Hub(db);
      const behind = sink(newestSeq(db));
      hub.add(behind);
      for (let index = 0; index < REPLAY_LIMIT + 50; index += 1) {
        appendEvent(db, { type: "settings", ref: "permission", createdAt: NOW });
      }
      const waiting = behind.sentSeq;
      hub.trim();
      expect(oldestSeq(db)).toBe(waiting + 1);

      hub.flush();
      hub.trim();
      expect(oldestSeq(db)).toBe(newestSeq(db) - REPLAY_LIMIT + 1);

      hub.remove(behind);
      appendEvent(db, { type: "settings", ref: "permission", createdAt: NOW });
      hub.trim();
      expect(oldestSeq(db)).toBe(newestSeq(db) - REPLAY_LIMIT + 1);
      expect(db.prepare("SELECT count(*) AS n FROM events").get()).toEqual({ n: REPLAY_LIMIT });
    } finally {
      db.close();
    }
  });
});

function oldestSeq(db: ReturnType<typeof openDatabase>): unknown {
  return db.prepare("SELECT min(seq) AS oldest FROM events").get()?.oldest;
}

function sink(sentSeq: number): Subscriber & { frames: EventFrame[] } {
  return {
    device: "device-1",
    sentSeq,
    frames: [],
    send(frame) {
      this.frames.push(frame);
    },
    close() {
      return undefined;
    },
  };
}
