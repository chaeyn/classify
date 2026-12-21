import { describe, expect, it } from "vitest";
import { UsageError } from "../daemon/errors.js";
import { parseRunAsk } from "./ask-run.js";
import { parseDeviceArgs } from "./device.js";

describe("classify device exec", () => {
  it("takes the device, options, and the command after --", () => {
    expect(parseDeviceArgs(["exec", "test-box", "--", "echo", "ok"])).toEqual({
      action: "exec",
      device: "test-box",
      command: ["echo", "ok"],
      interactive: false,
    });
    expect(
      parseDeviceArgs(["exec", "--interactive", "test-box", "--cwd", "~/work", "--timeout", "120", "--", "gh", "secret", "set", "--env", "release"]),
    ).toEqual({
      action: "exec",
      device: "test-box",
      command: ["gh", "secret", "set", "--env", "release"],
      interactive: true,
      cwd: "~/work",
      timeout: 120,
    });
  });

  it("refuses a missing command, a bad timeout, and words before --", () => {
    expect(() => parseDeviceArgs(["exec", "test-box", "echo"])).toThrow(UsageError);
    expect(() => parseDeviceArgs(["exec", "test-box", "--"])).toThrow(UsageError);
    expect(() => parseDeviceArgs(["exec", "--", "echo"])).toThrow(UsageError);
    expect(() => parseDeviceArgs(["exec", "test-box", "--timeout", "0", "--", "echo"])).toThrow("--timeout is a whole number");
    expect(() => parseDeviceArgs(["exec", "test-box", "extra", "--", "echo"])).toThrow("put the command after --");
  });
});

describe("classify ask --run --device", () => {
  it("accepts any program with or without a device, and no shell operators", () => {
    expect(parseRunAsk(["--run", "gh secret set TEST_KEY", "--device", "test-box", "Store", "the", "key"])).toEqual({
      command: "gh secret set TEST_KEY",
      reason: "Store the key",
      device: "test-box",
    });
    expect(parseRunAsk(["--run", "gh secret set TEST_KEY", "Store"])).toEqual({ command: "gh secret set TEST_KEY", reason: "Store" });
    expect(() => parseRunAsk(["--run", "gh secret set X | tee y", "--device", "test-box", "Store"])).toThrow("no shell operators");
  });
});
