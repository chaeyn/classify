import { describe, expect, it } from "vitest";
import { median, parseArgs } from "./baselines.mjs";

describe("server baselines bench", () => {
  it("reads options and keeps the defaults", () => {
    expect(parseArgs([])).toEqual({ samples: 10, scale: 1, json: null });
    expect(parseArgs(["--samples", "4", "--scale", "0.5", "--json", "out.json"])).toEqual({
      samples: 4,
      scale: 0.5,
      json: "out.json",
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
});
