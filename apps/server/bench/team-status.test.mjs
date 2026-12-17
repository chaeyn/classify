import { describe, expect, it } from "vitest";
import { FRAME_MS, median, parseArgs, statusEvents, summarize } from "./team-status.mjs";

const entry = (at, frame) => ({ at, frame });

describe("team status bench helpers", () => {
  it("reads the run count, the fake-model delay, and the frame limit", () => {
    expect(parseArgs([])).toEqual({ runs: 5, delay: 2000, limitMs: null, json: null });
    expect(parseArgs(["--runs", "3", "--delay", "250", "--limit-ms", "16.7", "--json", "out.json"])).toEqual({
      runs: 3,
      delay: 250,
      limitMs: 16.7,
      json: "out.json",
    });
    expect(FRAME_MS).toBeCloseTo(16.666, 2);
    expect(() => parseArgs(["--runs", "0"])).toThrow("--runs");
    expect(() => parseArgs(["--delay", "-1"])).toThrow("--delay");
  });

  it("takes the median and keeps the range", () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(summarize([6, 2, 4])).toEqual({ n: 3, median: 4, min: 2, max: 6 });
    expect(summarize([])).toEqual({ n: 0, median: null, min: null, max: null });
  });

  it("finds classifying events for the post and the turn event for the turn", () => {
    const events = [
      entry(1, { event: "team.classifying", seq: 1, data: { conversation: "team-1", post: "p1", bot: "lead" } }),
      entry(2, { event: "team.classifying", seq: 2, data: { conversation: "team-1", post: "p1", bot: "ada" } }),
      entry(3, { event: "team.classifying", seq: 3, data: { conversation: "team-1", post: "p1", bot: null } }),
      entry(4, { event: "team.classifying", seq: 4, data: { conversation: "team-1", post: "p2", bot: "lead" } }),
      entry(5, { event: "turn", seq: 5, data: { id: "turn-1", state: "running" } }),
      entry(6, { event: "turn", seq: 6, data: { id: "turn-2", state: "running" } }),
    ];
    const found = statusEvents(events, "p1", "turn-1");
    expect(found.classifying.map((item) => item.frame.data.bot)).toEqual(["lead", "ada"]);
    expect(found.turn?.at).toBe(5);
  });
});
