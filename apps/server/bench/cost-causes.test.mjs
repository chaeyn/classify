import { describe, expect, it } from "vitest";

import { causes, classify, ENGINES, parseEvents, project, render, weigh } from "./cost-causes.mjs";

const turn = (at, over = {}) => ({
  conversation: "c1",
  bot: "b1",
  account: "claude-a",
  model: "m",
  trigger: "user",
  input: 1000,
  read: 900,
  write: 100,
  output: 0,
  startedAt: `2026-12-12T${at}:00.000Z`,
  endedAt: `2026-12-12T${at}:50.000Z`,
  ...over,
});
const event = (at, name, reason) => ({ ts: `2026-12-12T${at}:10.000Z`, event: `claude process ${name}`, conversation: "c1", bot: "b1", reason });

describe("cost causes", () => {
  it("reads only session starts and reuses from the log", () => {
    const text = [JSON.stringify(event("01:00", "start", "first turn")), JSON.stringify(event("01:01", "stop", "idle")), "not json", JSON.stringify({ event: "stopping" })].join("\n");
    expect(parseEvents(text).map((row) => row.reason)).toEqual(["first turn"]);
  });

  it("weighs a 1-hour write at 2 and a routine's 5-minute write at 1.25", () => {
    expect(weigh(turn("01:00"))).toBe(900 * 0.05 + 100 * 2);
    expect(weigh(turn("01:00", { trigger: "routine" }))).toBe(900 * 0.05 + 100 * 1.25);
    expect(weigh(turn("01:00", { output: 10, write: 0 }), ENGINES.antigravity.weights)).toBe(100 + 900 * 0.05 + 50);
  });

  it("joins each turn with its session event and marks the cache window", () => {
    const rows = classify(
      [turn("01:00"), turn("01:10"), turn("03:00"), turn("03:10", { account: "claude-b" }), turn("03:20", { account: "claude-b" }), turn("04:00", { conversation: "c2" })],
      [event("01:00", "start", "first turn"), event("01:10", "reuse"), event("03:00", "start", "restart after idle"), event("03:10", "start", "account changed"), event("03:20", "start", "history changed")],
      [{ conversation: "c1", at: "2026-12-12T03:15:00.000Z" }],
    );
    expect(rows.map((row) => [row.reason, row.window, row.compacted])).toEqual([
      ["first turn", "new", false],
      ["reuse", "warm", false],
      ["restart after idle", "expired", false],
      ["account changed", "other account or model", false],
      ["history changed", "warm", true],
    ]);
  });

  it("ranks causes by written tokens", () => {
    const rows = [
      { ...turn("01:00"), reason: "reuse", window: "warm", write: 100 },
      { ...turn("01:01"), reason: "history changed", window: "warm", write: 300 },
    ];
    expect(causes(rows).map((row) => [row.reason, row.share])).toEqual([
      ["history changed", 0.75],
      ["reuse", 0.25],
    ]);
  });

  it("projects only warm restarts with no compaction, and keeps input the same", () => {
    const base = { reason: "history changed", window: "warm", compacted: false, input: 10_000, read: 0, write: 10_000 };
    const rows = [
      { ...turn("01:00"), reason: "reuse", window: "warm", compacted: false, input: 1000, read: 900, write: 100 },
      { ...turn("01:01"), ...base },
      { ...turn("01:02"), ...base, window: "expired" },
      { ...turn("01:03"), ...base, compacted: true },
    ];
    const result = project(rows, [{ id: "ledger", label: "ledger", reasons: ["history changed"] }]);
    expect(result.residual).toBe(100);
    expect(result.before).toBe(245 + 3 * 20_000);
    expect(result.steps[0].after).toBe(245 + 9900 * 0.05 + 200 + 2 * 20_000);
  });

  it("prints no account, bot or conversation id", () => {
    const rows = classify([turn("01:00")], [event("01:00", "start", "first turn")]);
    expect(render(rows)).not.toMatch(/claude-a|b1|c1/);
  });
});
