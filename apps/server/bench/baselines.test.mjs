import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  markGroups,
  markSteps,
  median,
  parseArgs,
  parseMarkLines,
  renderMarkTable,
  summarizeMarkSamples,
} from "./baselines.mjs";

describe("server baselines bench", () => {
  it("reads options and keeps the defaults", () => {
    expect(parseArgs([])).toEqual({ samples: 10, scale: 1, json: null, marks: false });
    expect(parseArgs(["--samples", "4", "--scale", "0.5", "--json", "out.json", "--marks"])).toEqual({
      samples: 4,
      scale: 0.5,
      json: "out.json",
      marks: true,
    });
  });

  it("rejects bad options", () => {
    expect(() => parseArgs(["--samples", "1"])).toThrow(/at least 2/);
    expect(() => parseArgs(["--scale", "0"])).toThrow(/positive number/);
    expect(() => parseArgs(["--fast"])).toThrow(/unknown argument/);
  });

  it("takes the median of an even and an odd count", () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([9, 2, 5])).toBe(5);
  });

  it("builds the step table from a recorded stderr fixture", () => {
    const text = readFileSync(fileURLToPath(new URL("./fixtures/marks.stderr", import.meta.url)), "utf8");
    const groups = markGroups(parseMarkLines(text));
    expect(groups).toHaveLength(3);
    const samples = groups.map((group) => markSteps(group));
    for (const sample of samples) {
      expect(sample.roster).toBeGreaterThan(0);
      expect(sample.historyTotal).toBeGreaterThanOrEqual(sample.history);
      expect(
        sample.roster + sample.compact + sample.history + sample.routeTotal + sample.request + sample.rest,
      ).toBeCloseTo(sample.total, 6);
    }
    const rows = summarizeMarkSamples(samples);
    const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
    expect(byKey.roster.median).toBeCloseTo(4.479, 3);
    expect(byKey.compact.median).toBeCloseTo(5.593, 3);
    expect(byKey.history.median).toBeCloseTo(2.7825, 3);
    expect(byKey.request.median).toBeCloseTo(2.3711, 3);
    expect(byKey.total.median).toBeCloseTo(29.9231, 3);
    expect(byKey.total.max).toBeGreaterThanOrEqual(byKey.total.median);
    expect(byKey.total.min).toBeLessThanOrEqual(byKey.total.median);
    expect(renderMarkTable(rows, "turn start marks")).toContain("| total: send to model request");
  });
});
