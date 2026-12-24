import { describe, expect, it } from "vitest";
import { formatCheck, parsePrimaryArgs, parseReach } from "./primary.js";

describe("classify primary", () => {
  it("reads a device and an optional reach", () => {
    expect(parsePrimaryArgs(["check", "test-box"])).toEqual({
      action: "check",
      device: "test-box",
    });
    expect(
      parsePrimaryArgs(["check", "test-box", "--reach", "ssh:test-box:9000"]),
    ).toEqual({
      action: "check",
      device: "test-box",
      reach: { kind: "ssh", host: "test-box", port: 9000 },
    });
    expect(parsePrimaryArgs(["status"])).toEqual({ action: "status" });
  });

  it("reads a move with its flags, and the commands the move runs on the target", () => {
    expect(
      parsePrimaryArgs([
        "move",
        "test-box",
        "--reach",
        "wss://classify.example.com",
        "--without-secrets",
        "--yes",
      ]),
    ).toEqual({
      action: "move",
      device: "test-box",
      reach: { kind: "address", url: "wss://classify.example.com" },
      withoutSecrets: true,
      yes: true,
    });
    expect(parsePrimaryArgs(["move", "test-box"])).toEqual({
      action: "move",
      device: "test-box",
      withoutSecrets: false,
      yes: false,
    });
    expect(parsePrimaryArgs(["prepare", "--check"])).toEqual({
      action: "prepare",
      move: null,
    });
    expect(parsePrimaryArgs(["prepare", "--move", "move-1"])).toEqual({
      action: "prepare",
      move: "move-1",
    });
    expect(
      parsePrimaryArgs([
        "receive",
        "--move",
        "move-1",
        "--from",
        "http://127.0.0.1:40000/move/move-1/bundle",
      ]),
    ).toEqual({
      action: "receive",
      move: "move-1",
      from: "http://127.0.0.1:40000/move/move-1/bundle",
    });
  });

  it("reads the host commands of the old main device and of a joined device", () => {
    expect(parsePrimaryArgs(["retire"])).toEqual({ action: "retire" });
    expect(parsePrimaryArgs(["back"])).toEqual({ action: "back", yes: false });
    expect(parsePrimaryArgs(["forget", "--yes"])).toEqual({
      action: "forget",
      yes: true,
    });
    expect(parsePrimaryArgs(["follow", "ssh:test-box"])).toEqual({
      action: "follow",
      reach: { kind: "ssh", host: "test-box", port: 8787 },
    });
    expect(() => parsePrimaryArgs(["back", "--force"])).toThrow("usage");
    expect(() => parsePrimaryArgs(["follow"])).toThrow("usage");
  });

  it("prints what happens to the secrets", () => {
    const base = { blockers: [], notes: [], signIns: [] };
    expect(
      formatCheck({ ...base, secrets: { carry: true, lost: [] } }),
    ).toContain("Secrets carry sealed for the target.");
    expect(
      formatCheck({
        ...base,
        secrets: { carry: false, lost: ["account Test key", "hook Pushes"] },
      }),
    ).toContain(
      "These need their key or sign-in again after the move:\n  account Test key\n  hook Pushes\n",
    );
  });

  it("prints each folder outside the data folder and each ssh device the target cannot reach, with its fix", () => {
    const text = formatCheck({
      blockers: [],
      notes: [],
      signIns: [],
      secrets: { carry: true, lost: [] },
      folders: [{ path: "/home/test/Classify Vault", kind: "vault", fix: "copy it" }],
      ssh: [
        { device: "dev-gpu", name: "gpu", host: "gpu", reached: false, reason: "Permission denied (publickey).", fix: "copy the key" },
        { device: "dev-web", name: "web", host: "web", reached: true, reason: null, fix: null },
      ],
    });
    expect(text).toContain(
      "Folders outside the data folder (they do not move; copy each):\n  vault: /home/test/Classify Vault\n    copy it\n",
    );
    expect(text).toContain(
      "ssh devices the target cannot reach:\n  gpu (gpu): Permission denied (publickey).\n    copy the key\n",
    );
    expect(text).not.toContain("web");
  });

  it("reads a reach as a URL or an ssh host with the default port", () => {
    expect(parseReach("wss://classify.example.com")).toEqual({
      kind: "address",
      url: "wss://classify.example.com",
    });
    expect(parseReach("ssh:test-box")).toEqual({
      kind: "ssh",
      host: "test-box",
      port: 8787,
    });
  });

  it("refuses a malformed command or reach", () => {
    expect(() => parsePrimaryArgs(["check"])).toThrow("usage");
    expect(() => parsePrimaryArgs(["status", "x"])).toThrow(
      "takes no arguments",
    );
    expect(() => parsePrimaryArgs(["move"])).toThrow("usage");
    expect(() => parsePrimaryArgs(["move", "test-box", "--force"])).toThrow(
      "usage",
    );
    expect(() => parsePrimaryArgs(["prepare"])).toThrow("usage");
    expect(() =>
      parsePrimaryArgs([
        "receive",
        "--move",
        "move-1",
        "--from",
        "http://example.com/move/move-1/bundle",
      ]),
    ).toThrow("usage");
    expect(() => parsePrimaryArgs(["check", "test-box", "--reach"])).toThrow(
      "usage",
    );
    expect(() => parseReach("https://classify.example.com")).toThrow(
      "is not a reach",
    );
    expect(() => parseReach("ssh:test-box:70000")).toThrow("is not a reach");
  });
});
