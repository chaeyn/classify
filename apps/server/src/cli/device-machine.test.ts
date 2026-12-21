import { describe, expect, it } from "vitest";
import { UsageError } from "../daemon/errors.js";
import { parseDeviceArgs } from "./device.js";

describe("classify device machine commands", () => {
  it("parses machines, revoke-machine, and stop-daemon", () => {
    expect(parseDeviceArgs(["machines"])).toEqual({ action: "machines" });
    expect(parseDeviceArgs(["revoke-machine", "m-1"])).toEqual({ action: "revoke-machine", id: "m-1" });
    expect(parseDeviceArgs(["stop-daemon", "m-1"])).toEqual({ action: "stop-daemon", id: "m-1" });
  });

  it("names the usage when an argument is missing or extra", () => {
    expect(() => parseDeviceArgs(["machines", "x"])).toThrow(UsageError);
    expect(() => parseDeviceArgs(["revoke-machine"])).toThrow("usage: classify device revoke-machine <id>");
    expect(() => parseDeviceArgs(["stop-daemon", "a", "b"])).toThrow("usage: classify device stop-daemon <id>");
  });
});
