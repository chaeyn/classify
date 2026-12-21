import { describe, expect, it } from "vitest";
import { parseDeviceArgs } from "./device.js";
import { parseDeviceWorkArgs } from "./device-work.js";

describe("classify device exec, find, read, pull, and push", () => {
  it("parses a command, a pipe on the device, a glob, and a path", () => {
    expect(parseDeviceArgs(["exec", "mac", "--cwd", "~/work", "--stdin-from", "base64 -i ~/test.p12", "--wait", "30", "--", "gh", "secret", "set", "TEST_NAME"])).toEqual({
      action: "exec",
      device: "mac",
      cwd: "~/work",
      stdinFrom: "base64 -i ~/test.p12",
      waitSeconds: 30,
      interactive: false,
      command: ["gh", "secret", "set", "TEST_NAME"],
    });
    expect(parseDeviceWorkArgs("find", ["mac", "AuthKey_*.p8", "--limit", "10"])).toEqual({
      action: "find",
      device: "mac",
      glob: "AuthKey_*.p8",
      limit: 10,
    });
    expect(parseDeviceArgs(["read", "mac", "~/notes/config.toml", "--max-bytes", "100"])).toEqual({
      action: "read",
      device: "mac",
      path: "~/notes/config.toml",
      maxBytes: 100,
    });
    expect(parseDeviceArgs(["pull", "gpu", "~/out/report.pdf", "--out", "./report.pdf", "--wait", "5"])).toEqual({
      action: "pull",
      device: "gpu",
      path: "~/out/report.pdf",
      out: "./report.pdf",
      waitSeconds: 5,
    });
    expect(parseDeviceArgs(["push", "gpu", "./report.pdf", "~/in/report.pdf"])).toEqual({
      action: "push",
      device: "gpu",
      local: "./report.pdf",
      path: "~/in/report.pdf",
    });
  });

  it("refuses a command with no divider and a number past the limit", () => {
    expect(() => parseDeviceArgs(["exec", "mac", "echo", "ok"])).toThrow(/usage: classify device exec/);
    expect(() => parseDeviceArgs(["find", "mac"])).toThrow(/usage: classify device find/);
    expect(() => parseDeviceArgs(["read", "mac", "notes.txt", "--max-bytes", "0"])).toThrow(/the number must be/);
    expect(() => parseDeviceArgs(["pull", "mac", "a.bin", "--max-bytes", "1"])).toThrow(/usage: classify device pull/);
    expect(() => parseDeviceArgs(["push", "mac", "a.bin"])).toThrow(/usage: classify device push/);
  });
});
