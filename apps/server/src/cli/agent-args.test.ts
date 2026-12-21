import { describe, expect, it } from "vitest";
import { parseAgentArgs } from "./agent-args.js";

describe("classify agent install", () => {
  it("takes one engine name", () => {
    expect(parseAgentArgs(["install", "claude"])).toEqual({
      action: "install",
      name: "claude",
    });
  });

  it("refuses a missing name, a flag, and extra words", () => {
    for (const argv of [
      ["install"],
      ["install", "--force"],
      ["install", "claude", "codex"],
    ]) {
      expect(() => parseAgentArgs(argv)).toThrow(
        "usage: classify agent install <name>",
      );
    }
  });
});
