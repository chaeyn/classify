import { beforeEach, describe, expect, it, vi } from "vitest";
import { formatUsage, parseUsageCommand, runTokenUsage, runUsage, USAGE_CALL_TIMEOUT_MS } from "./usage.js";

const callMethod = vi.hoisted(() => vi.fn());

vi.mock("./client.js", () => ({ callMethod }));

const AT = "2026-03-10T09:00:00.000Z";

describe("runUsage", () => {
  beforeEach(() => {
    callMethod.mockReset();
  });

  it("polls after a refresh until no row is refreshing", async () => {
    const reading = { agent: "claude", device: "Test box", plan: null, limits: [], unknown: null, checkedAt: AT };
    callMethod
      .mockResolvedValueOnce({ agents: [{ ...reading, refreshing: true }], checkedAt: AT })
      .mockResolvedValueOnce({ agents: [{ ...reading, refreshing: true }], checkedAt: AT })
      .mockResolvedValueOnce({ agents: [{ ...reading, limits: [{ name: "All models", usedPercent: 12, resetsAt: null, window: 300 }] }], checkedAt: AT });
    const waits: number[] = [];
    const text = await runUsage(true, "test.sock", undefined, (ms) => {
      waits.push(ms);
      return Promise.resolve();
    });
    expect(callMethod.mock.calls.map((call: unknown[]) => call[2])).toEqual([{ refresh: true }, {}, {}]);
    expect(waits).toHaveLength(2);
    expect(text).toContain("All models  5-hour  12%");
    expect(text).not.toContain("refreshing");
  });

  it("waits longer than one agent CLI read", async () => {
    callMethod.mockResolvedValue({ agents: [], checkedAt: AT });
    await runUsage(true, "test.sock");
    expect(callMethod).toHaveBeenCalledWith("test.sock", "usage.list", { refresh: true }, USAGE_CALL_TIMEOUT_MS, undefined);
    expect(USAGE_CALL_TIMEOUT_MS).toBeGreaterThan(45_000);
  });
});

describe("parseUsageCommand", () => {
  it("reads --refresh and refuses anything else", () => {
    expect(parseUsageCommand([])).toEqual({ command: "usage", refresh: false });
    expect(parseUsageCommand(["--refresh"])).toEqual({ command: "usage", refresh: true });
    expect(() => parseUsageCommand(["--all"])).toThrow("usage: classify usage [--refresh]");
  });

  it("reads tokens with an optional number of days", () => {
    expect(parseUsageCommand(["tokens"])).toEqual({ command: "usage-tokens", days: 1 });
    expect(parseUsageCommand(["tokens", "--days", "30"])).toEqual({ command: "usage-tokens", days: 30 });
    for (const bad of [["tokens", "--days", "0"], ["tokens", "--days", "7.5"], ["tokens", "--days"], ["tokens", "--all"]]) {
      expect(() => parseUsageCommand(bad)).toThrow("usage: classify usage tokens [--days <1-366>]");
    }
  });
});

describe("runTokenUsage", () => {
  beforeEach(() => {
    callMethod.mockReset();
  });

  it("asks from the start of the local day n-1 days ago and prints CSV", async () => {
    const now = new Date(2026, 2, 10, 15, 30);
    callMethod.mockResolvedValue({ since: AT, until: AT, rows: [] });
    const text = await runTokenUsage(7, "test.sock", undefined, now);
    expect(callMethod).toHaveBeenCalledWith("test.sock", "usage.tokens", { since: new Date(2026, 2, 4).toISOString() }, undefined, undefined);
    expect(text.split("\r\n")[0]).toMatch(/^since,until,bot_id,bot_name,model,kind,/);
  });
});

describe("formatUsage", () => {
  it("prints one line per seat with its device, plan, account, and every limit", () => {
    const text = formatUsage({
      agents: [
        {
          agent: "claude",
          device: "Test box",
          plan: null,
          limits: [
            { name: "All models", usedPercent: 46.4, resetsAt: "2026-03-10T10:39:00.000Z", window: 300 },
            { name: "Fable", usedPercent: 96, resetsAt: null, window: 10_080 },
          ],
          unknown: null,
          checkedAt: AT,
        },
        {
          agent: "claude",
          device: "Test laptop",
          devices: ["Test laptop", "Test gpu"],
          account: "person@example.com",
          plan: "Max",
          limits: [{ name: "All models", usedPercent: 10, resetsAt: null, window: 300 }],
          unknown: null,
          checkedAt: AT,
        },
        { agent: "codex", device: "Test box", plan: "Free", limits: [{ name: "Codex", usedPercent: 42, resetsAt: null, window: 43_200 }], unknown: null, checkedAt: AT },
        { agent: "grok", device: "Test box", plan: "Ultra", limits: [], unknown: "Grok Build reports no usage", checkedAt: AT },
      ],
      checkedAt: AT,
    });
    expect(text).toBe(
      [
        "claude  Test box  All models  5-hour  46%  resets 2026-03-10T10:39:00.000Z; Fable  weekly  96%",
        "claude  Test laptop, Test gpu  Max  person@example.com  All models  5-hour  10%",
        "codex  Test box  Free  Codex  30-day  42%",
        "grok  Test box  Ultra  unknown  Grok Build reports no usage",
        `checked ${AT}`,
        "",
      ].join("\n"),
    );
  });

  it("names an offline device and the age of its last reading", () => {
    const earlier = "2026-03-10T07:00:00.000Z";
    const text = formatUsage({
      agents: [
        {
          agent: "claude",
          device: "Test mac",
          plan: "Pro",
          limits: [{ name: "All models", usedPercent: 20, resetsAt: null, window: 300 }],
          unknown: null,
          offline: true,
          checkedAt: earlier,
        },
        { agent: "codex", device: "Test mac", plan: null, limits: [], unknown: "Device offline", offline: true, checkedAt: AT },
      ],
      checkedAt: AT,
    });
    expect(text.split("\n").slice(0, 2)).toEqual([
      `claude  Test mac  Pro  All models  5-hour  20%  (device offline, read ${earlier})`,
      "codex  Test mac  unknown  Device offline",
    ]);
  });
});
