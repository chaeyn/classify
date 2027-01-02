import { serverVersion } from "../release/version.js";
import { describe, expect, it } from "vitest";
import type { Params } from "@chaeyn/classify-protocol";
import { createJoinWriter } from "./join-write.js";
import type { JoinRecord } from "./files.js";
import { reportMachine, startCapacityReports } from "./report.js";

const REPORT: Params<"device.report"> = { cores: 4, load: 0.5, totalMemory: 8_000, freeMemory: 2_000, workers: 0 };

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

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
    await flush();
    expect(sent).toEqual([]);
    connected = true;
    reporter.report();
    await flush();
    expect(sent).toEqual([REPORT]);
    ticks[0]?.();
    await flush();
    expect(sent).toEqual([REPORT, REPORT]);
    refuse = true;
    ticks[0]?.();
    await flush();
    expect(failures).toEqual(["primary unreachable"]);
    reporter.stop();
    expect(stopped).toBe(1);
  });

  it("waits for a slow read, skips a tick while reporting, and drops a report after disconnect", async () => {
    const sent: Params<"device.report">[] = [];
    const ticks: (() => void)[] = [];
    let finish: (report: Params<"device.report">) => void = () => undefined;
    let reads = 0;
    let connected = true;
    const reporter = startCapacityReports({
      read: () => {
        reads += 1;
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
      send: (report) => {
        sent.push(report);
        return Promise.resolve();
      },
      connected: () => connected,
      fail: () => undefined,
      timer: (tick) => {
        ticks.push(tick);
        return () => undefined;
      },
    });
    ticks[0]?.();
    ticks[0]?.();
    reporter.report();
    expect(reads).toBe(1);
    finish(REPORT);
    await flush();
    expect(sent).toEqual([REPORT]);
    ticks[0]?.();
    expect(reads).toBe(2);
    connected = false;
    finish(REPORT);
    await flush();
    expect(sent).toEqual([REPORT]);
    reporter.stop();
  });
});

describe("machine reports from a replacement daemon", () => {
  it("retries on an older primary and keeps the proof until the primary accepts it", async () => {
    const writer = createJoinWriter<JoinRecord>(() => Promise.resolve(), {
      primary: "https://example.com", device: "new", publicKey: "abc", lastSeq: null, previousSignature: "proof",
    });
    const calls: unknown[] = [];
    const machineId = "a".repeat(64);
    await reportMachine({
      call: (_method, params) => {
        calls.push(params);
        return calls.length === 1
          ? Promise.resolve({ id: 1, ok: false, error: { code: "invalid_params", message: "unknown field" } })
          : Promise.resolve({ id: 2, ok: true, result: {} });
      },
    }, writer, machineId);
    expect(calls).toEqual([
      { machineId, version: serverVersion(), previousSignature: "proof" },
      { machineId, version: serverVersion() },
    ]);
    expect(writer.current().previousSignature).toBe("proof");
    await reportMachine({ call: () => Promise.resolve({ id: 3, ok: true, result: {} }) }, writer, machineId);
    expect(writer.current().previousSignature).toBeUndefined();
  });
});
