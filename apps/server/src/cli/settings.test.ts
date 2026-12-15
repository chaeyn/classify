import { describe, expect, it } from "vitest";
import { UsageError } from "../daemon/errors.js";
import { parseSettingsArgs } from "./settings.js";

describe("maru settings set --name", () => {
  it("sets and clears the person's name", () => {
    expect(parseSettingsArgs(["set", "--name", "Test Person"])).toMatchObject({
      action: "set",
      personName: "Test Person",
    });
    expect(parseSettingsArgs(["set", "--name=Test Person"])).toMatchObject({
      personName: "Test Person",
    });
    expect(parseSettingsArgs(["set", "--no-name"])).toMatchObject({
      personName: null,
    });
  });

  it("refuses an empty, padded, multi-line, or over-long name and a repeated flag", () => {
    for (const bad of ["", " Test", "Test ", "a\nb", "x".repeat(41)]) {
      expect(() => parseSettingsArgs(["set", "--name", bad])).toThrow(
        UsageError,
      );
    }
    expect(() =>
      parseSettingsArgs(["set", "--name", "A", "--no-name"]),
    ).toThrow(UsageError);
    expect(() =>
      parseSettingsArgs(["set", "--name", "A", "--name", "B"]),
    ).toThrow(UsageError);
  });
});

describe("maru settings set --reply-suggest", () => {
  it("sets reply suggestions on and off", () => {
    expect(parseSettingsArgs(["set", "--reply-suggest", "on"])).toMatchObject({ action: "set", replySuggest: true });
    expect(parseSettingsArgs(["set", "--reply-suggest=off"])).toMatchObject({ action: "set", replySuggest: false });
  });

  it("refuses a bad value or a repeated flag", () => {
    expect(() => parseSettingsArgs(["set", "--reply-suggest", "maybe"])).toThrow(UsageError);
    expect(() => parseSettingsArgs(["set", "--reply-suggest", "on", "--reply-suggest", "off"])).toThrow(UsageError);
  });
});
