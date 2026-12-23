import { describe, expect, it } from "vitest";
import type { Schedule } from "@chaeyn/classify-protocol";
import { nextRun } from "./schedule.js";

const seoulMonday: Schedule = {
  kind: "weekly",
  days: [1],
  times: [{ hour: 9, minute: 0 }],
  tz: "Asia/Seoul",
};

const seoulSplit: Schedule = {
  kind: "weekly",
  days: [1, 3],
  times: [
    { hour: 9, minute: 0 },
    { hour: 18, minute: 0 },
  ],
  tz: "Asia/Seoul",
};

const newYorkGap: Schedule = {
  kind: "weekly",
  days: [0],
  times: [{ hour: 2, minute: 30 }],
  tz: "America/New_York",
};

const newYorkFold: Schedule = {
  kind: "weekly",
  days: [0],
  times: [{ hour: 1, minute: 30 }],
  tz: "America/New_York",
};

describe("nextRun", () => {
  it("returns the next weekly instant in the zone, including a time that is now", () => {
    expect(nextRun(seoulMonday, new Date("2026-01-03T15:00:00.000Z"))).toBe("2026-01-05T00:00:00.000Z");
    expect(nextRun(seoulMonday, new Date("2026-01-05T00:00:00.000Z"))).toBe("2026-01-05T00:00:00.000Z");
    expect(nextRun(seoulMonday, new Date("2026-01-05T00:01:00.000Z"))).toBe("2026-01-12T00:00:00.000Z");
    expect(nextRun(seoulSplit, new Date("2026-01-07T01:00:00.000Z"))).toBe("2026-01-07T09:00:00.000Z");
  });

  it("skips a spring-forward gap and keeps both fall-back instants", () => {
    expect(nextRun(newYorkGap, new Date("2026-03-08T06:00:00.000Z"))).toBe("2026-03-15T06:30:00.000Z");
    expect(nextRun(newYorkFold, new Date("2026-11-01T05:00:00.000Z"))).toBe("2026-11-01T05:30:00.000Z");
    expect(nextRun(newYorkFold, new Date("2026-11-01T05:40:00.000Z"))).toBe("2026-11-01T06:30:00.000Z");
    expect(nextRun(newYorkFold, new Date("2026-11-01T06:30:00.000Z"))).toBe("2026-11-01T06:30:00.000Z");
    expect(nextRun(newYorkFold, new Date("2026-11-01T06:31:00.000Z"))).toBe("2026-11-08T06:30:00.000Z");
  });

  it("adds an absolute interval and keeps a future or current once", () => {
    expect(nextRun({ kind: "every", minutes: 30 }, new Date("2026-03-08T06:50:00.000Z"))).toBe("2026-03-08T07:20:00.000Z");
    const at = "2026-06-01T12:00:00.000Z";
    expect(nextRun({ kind: "once", at }, new Date("2026-06-01T11:00:00.000Z"))).toBe(at);
    expect(nextRun({ kind: "once", at }, new Date(at))).toBe(at);
    expect(nextRun({ kind: "once", at }, new Date("2026-06-01T12:00:00.001Z"))).toBeNull();
  });
});
