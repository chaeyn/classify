import { describe, expect, it } from "vitest";
import type { Params } from "@chaeyn/classify-protocol";
import { startCapacityReports } from "./report.js";

const REPORT: Params<"device.report"> = { cores: 4, load: 0.5, totalMemory: 8_000, freeMemory: 2_000, workers: 0 };

describe("capacity reports from a joined daemon", () => {
  it("sends on every tick while connected and nothing while offline", async () => {
    const sent: Params<"device.report">[] = [];
    const failures: string[] = [];
    const ticks: (() => void)[] = [];
    const intervals: number[] = [];
    let connected = false;
    let stopped = 0;
    let refuse = false;
    const reporter = startCapacityReports({
      read: () => REPORT,
      send: (report) => {
        if (refuse) return Promise.reject(new Error("primary unreachable"));
        sent.push(report);
        return Promise.resolve();
      },
      connected: () => connected,
      fail: (message) => {
        failures.push(message);
      },
      timer: (tick, intervalMs) => {
        ticks.push(tick);
        intervals.push(intervalMs);
        return () => {
          stopped += 1;
        };
      },
    });
    expect(intervals).toEqual([30_000]);
    ticks[0]?.();
    expect(sent).toEqual([]);
    connected = true;
    reporter.report();
    ticks[0]?.();
    expect(sent).toEqual([REPORT, REPORT]);
    refuse = true;
    ticks[0]?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(failures).toEqual(["primary unreachable"]);
    reporter.stop();
    expect(stopped).toBe(1);
  });
});
