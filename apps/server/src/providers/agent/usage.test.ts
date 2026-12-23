import { describe, expect, it } from "vitest";
import { parse, usageWindow, type UsageWindow } from "@chaeyn/classify-protocol";
import { claudeLimitFromRateLimit, claudeLimitFromUsage, claudeUsageFromLimits, claudeUsageFromRateLimit, claudeUsageLeft } from "./usage.js";

const NOW = new Date("2026-01-02T03:04:05.000Z");
const IN_AN_HOUR = Math.floor(NOW.getTime() / 1000) + 3600;
const IN_AN_HOUR_ISO = new Date(IN_AN_HOUR * 1000).toISOString();

describe("Claude Code rate limit info", () => {
  const cases: readonly { name: string; info: unknown; windows: UsageWindow[] }[] = [
    {
      name: "a warning on the 5-hour window",
      info: { status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.9, resetsAt: IN_AN_HOUR },
      windows: [{ id: "five-hour", label: "5-hour limit", usedPercent: 90, resetsAt: IN_AN_HOUR_ISO }],
    },
    {
      name: "the weekly window",
      info: { status: "allowed", rateLimitType: "seven_day", utilization: 0.25 },
      windows: [{ id: "seven-day", label: "Weekly limit", usedPercent: 25, resetsAt: null }],
    },
    {
      name: "the weekly Opus window",
      info: { status: "allowed", rateLimitType: "seven_day_opus", utilization: 0 },
      windows: [{ id: "seven-day-opus", label: "Weekly Opus limit", usedPercent: 0, resetsAt: null }],
    },
    {
      name: "the weekly Sonnet window",
      info: { status: "allowed_warning", rateLimitType: "seven_day_sonnet", utilization: 0.755, resetsAt: IN_AN_HOUR },
      windows: [{ id: "seven-day-sonnet", label: "Weekly Sonnet limit", usedPercent: 75.5, resetsAt: IN_AN_HOUR_ISO }],
    },
    {
      name: "a rejected window with no figure",
      info: { status: "rejected", rateLimitType: "five_hour", resetsAt: IN_AN_HOUR },
      windows: [{ id: "five-hour", label: "5-hour limit", usedPercent: 100, resetsAt: IN_AN_HOUR_ISO }],
    },
    {
      name: "a rejected window with a lower figure",
      info: { status: "rejected", rateLimitType: "seven_day", utilization: 0.97 },
      windows: [{ id: "seven-day", label: "Weekly limit", usedPercent: 100, resetsAt: null }],
    },
    { name: "an allowed window with no figure", info: { status: "allowed", rateLimitType: "five_hour", resetsAt: IN_AN_HOUR }, windows: [] },
    { name: "no window type", info: { status: "allowed_warning", utilization: 0.9, resetsAt: IN_AN_HOUR }, windows: [] },
    { name: "extra usage", info: { status: "allowed", rateLimitType: "overage", utilization: 0.4 }, windows: [] },
    { name: "a window type from a later release", info: { status: "allowed", rateLimitType: "thirty_day", utilization: 0.4 }, windows: [] },
    { name: "a property name that is not a window", info: { status: "allowed", rateLimitType: "constructor", utilization: 0.4 }, windows: [] },
    {
      name: "a figure over the whole window",
      info: { status: "allowed_warning", rateLimitType: "five_hour", utilization: 1.3 },
      windows: [{ id: "five-hour", label: "5-hour limit", usedPercent: 100, resetsAt: null }],
    },
    { name: "a negative figure", info: { status: "allowed", rateLimitType: "five_hour", utilization: -0.2 }, windows: [] },
    { name: "a figure that is not a number", info: { status: "allowed", rateLimitType: "five_hour", utilization: "0.5" }, windows: [] },
    { name: "a figure that is not finite", info: { status: "allowed", rateLimitType: "five_hour", utilization: Number.NaN }, windows: [] },
    {
      name: "a reset in the past",
      info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.5, resetsAt: IN_AN_HOUR - 7200 },
      windows: [{ id: "five-hour", label: "5-hour limit", usedPercent: 50, resetsAt: null }],
    },
    {
      name: "a reset that is not a number",
      info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.5, resetsAt: "soon" },
      windows: [{ id: "five-hour", label: "5-hour limit", usedPercent: 50, resetsAt: null }],
    },
    {
      name: "a reset in milliseconds",
      info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.5, resetsAt: IN_AN_HOUR * 1000 },
      windows: [{ id: "five-hour", label: "5-hour limit", usedPercent: 50, resetsAt: null }],
    },
    { name: "nothing", info: undefined, windows: [] },
    { name: "a string", info: "rate limited", windows: [] },
    { name: "a list", info: [{ rateLimitType: "five_hour", utilization: 0.5 }], windows: [] },
  ];

  it.each(cases)("reads $name", ({ info, windows }) => {
    const read = claudeUsageFromRateLimit(info, NOW);
    expect(read).toEqual(windows);
    for (const window of read) expect(parse(usageWindow, window).ok).toBe(true);
  });
});

describe("Claude plan limit", () => {
  it("is reached when a window is rejected and no overage pays for it", () => {
    expect(claudeLimitFromRateLimit({ status: "rejected", rateLimitType: "five_hour", resetsAt: IN_AN_HOUR }, NOW)).toEqual({ resetsAt: IN_AN_HOUR_ISO });
    expect(claudeLimitFromRateLimit({ status: "rejected", rateLimitType: "seven_day" }, NOW)).toEqual({ resetsAt: null });
    expect(claudeLimitFromRateLimit({ status: "rejected", overageStatus: "allowed_warning" }, NOW)).toBeNull();
    expect(claudeLimitFromRateLimit({ status: "rejected", isUsingOverage: true }, NOW)).toBeNull();
    expect(claudeLimitFromRateLimit({ status: "allowed_warning", utilization: 0.99 }, NOW)).toBeNull();
    expect(claudeLimitFromRateLimit(undefined, NOW)).toBeNull();
  });

  it("is read from a full plan window until the latest reset, but not from a model window", () => {
    const later = new Date(NOW.getTime() + 7200_000).toISOString();
    const window = (id: string, usedPercent: number, resetsAt: string | null): UsageWindow => ({ id, label: id, usedPercent, resetsAt });
    const usage = (windows: UsageWindow[]) => ({ windows, updatedAt: NOW.toISOString() });
    expect(claudeLimitFromUsage(usage([window("five-hour", 100, IN_AN_HOUR_ISO), window("seven-day", 100, later)]), NOW)).toEqual({ resetsAt: later });
    expect(claudeLimitFromUsage(usage([window("five-hour", 99, IN_AN_HOUR_ISO)]), NOW)).toBeNull();
    expect(claudeLimitFromUsage(usage([window("five-hour", 100, null)]), NOW)).toBeNull();
    expect(claudeLimitFromUsage(usage([window("seven-day-opus", 100, IN_AN_HOUR_ISO)]), NOW)).toBeNull();
    expect(claudeLimitFromUsage(usage([window("seven-day-fable", 100, IN_AN_HOUR_ISO)]), NOW)).toBeNull();
    expect(claudeLimitFromUsage(null, NOW)).toBeNull();
    expect(claudeUsageLeft(usage([window("five-hour", 30, IN_AN_HOUR_ISO), window("seven-day-fable", 100, later)]))).toBe(70);
  });

  it("maps Usage monitor Claude limits into account usage windows", () => {
    const past = new Date(NOW.getTime() - 60_000).toISOString();
    const windows = claudeUsageFromLimits(
      [
        { name: "All models", usedPercent: 25, resetsAt: IN_AN_HOUR_ISO, window: 300 },
        { name: "All models", usedPercent: 40, resetsAt: past, window: 10_080 },
        { name: "Sonnet", usedPercent: 12, resetsAt: IN_AN_HOUR_ISO, window: 10_080 },
        { name: "Fable", usedPercent: 100, resetsAt: IN_AN_HOUR_ISO, window: 10_080 },
      ],
      NOW,
    );
    expect(windows).toEqual([
      { id: "five-hour", label: "5-hour limit", usedPercent: 25, resetsAt: IN_AN_HOUR_ISO },
      { id: "seven-day", label: "Weekly limit", usedPercent: 40, resetsAt: null },
      { id: "seven-day-sonnet", label: "Weekly Sonnet limit", usedPercent: 12, resetsAt: IN_AN_HOUR_ISO },
      { id: "seven-day-fable", label: "Weekly Fable limit", usedPercent: 100, resetsAt: IN_AN_HOUR_ISO },
    ]);
  });
});
