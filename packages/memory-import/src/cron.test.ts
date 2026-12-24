import { describe, expect, it } from "vitest";
import { cronToSchedule } from "./cron.js";

function ok(expression: string, timezone = "Asia/Seoul") {
  const result = cronToSchedule(expression, timezone);
  if (!result.ok) throw new Error(`expected a schedule, got ${result.reason}`);
  return result.schedule;
}

function refused(expression: string, timezone = "Asia/Seoul") {
  const result = cronToSchedule(expression, timezone);
  if (result.ok) throw new Error("expected a refusal");
  return result.reason;
}

describe("cronToSchedule", () => {
  it.each([
    ["0 8 * * 1-5", { kind: "weekly", days: [1, 2, 3, 4, 5], times: [{ hour: 8, minute: 0 }], tz: "Asia/Seoul" }],
    ["30 7 * * *", { kind: "weekly", days: [0, 1, 2, 3, 4, 5, 6], times: [{ hour: 7, minute: 30 }], tz: "Asia/Seoul" }],
    ["0 9,18 * * 0,6", { kind: "weekly", days: [0, 6], times: [{ hour: 9, minute: 0 }, { hour: 18, minute: 0 }], tz: "Asia/Seoul" }],
    ["15 6 * * 7", { kind: "weekly", days: [0], times: [{ hour: 6, minute: 15 }], tz: "Asia/Seoul" }],
    ["0 9 * * 1-5/2", { kind: "weekly", days: [1, 3, 5], times: [{ hour: 9, minute: 0 }], tz: "Asia/Seoul" }],
    [
      "5,45 9 * * 3",
      {
        kind: "weekly",
        days: [3],
        times: [
          { hour: 9, minute: 5 },
          { hour: 9, minute: 45 },
        ],
        tz: "Asia/Seoul",
      },
    ],
  ])("reads %s as a weekly schedule", (expression, schedule) => {
    expect(ok(expression)).toEqual(schedule);
  });

  it.each([
    ["*/30 * * * *", { kind: "every", minutes: 30 }],
    ["*/15 * * * *", { kind: "every", minutes: 15 }],
    ["* * * * *", { kind: "every", minutes: 1 }],
  ])("reads %s as an interval", (expression, schedule) => {
    expect(ok(expression)).toEqual(schedule);
  });

  it.each([
    ["0 9 1 * *"],
    ["0 9 * 1 *"],
    ["0 9 * * mon"],
    ["0 9 * *"],
    ["0 9 * * 1-5 extra"],
    ["61 9 * * *"],
    ["0 24 * * *"],
    ["*/7 * * * *"],
    ["0 */2 * * *"],
  ])("refuses %s", (expression) => {
    expect(refused(expression)).toMatch(/Classify form|five-field|read|divide/);
  });

  it("refuses an expression with no usable time zone", () => {
    expect(refused("0 8 * * *", "")).toMatch(/no time zone/);
    expect(refused("0 8 * * *", "Mars/Olympus")).toMatch(/IANA/);
  });
});
