import { describe, expect, it } from "vitest";
import { formatMediaSize, parseMediaCommand } from "./media.js";

describe("media size command", () => {
  it("parses only size", () => {
    expect(parseMediaCommand(["size"])).toEqual({ command: "media" });
    expect(() => parseMediaCommand([])).toThrow("usage: classify media size");
    expect(() => parseMediaCommand(["size", "x"])).toThrow("usage: classify media size");
  });

  it("prints the count and the size", () => {
    expect(formatMediaSize({ files: 0, bytes: 0 })).toBe("0 files, 0 bytes\n");
    expect(formatMediaSize({ files: 1, bytes: 1_610_612_736 })).toBe("1 file, 1.5 GB\n");
  });
});
