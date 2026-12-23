import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "@chaeyn/classify-protocol";
import { SCHEMA_VERSION } from "../db/schema.js";
import {
  factBlockers,
  installCommand,
  lingerNotes,
  sshFix,
} from "./target-check.js";
import type { TargetFacts } from "./target.js";

const GIB = 1024 ** 3;

const READY: TargetFacts = {
  platform: "linux",
  node: "24.1.0",
  tmux: "3.2a",
  freeBytes: 10 * GIB,
  protocol: PROTOCOL_VERSION,
  schema: SCHEMA_VERSION,
  sealing: "systemd",
  holds: "nothing",
};

describe("the target section of primary.check", () => {
  it("has no blocker for a ready target", () => {
    expect(factBlockers("test-box", READY, 2 * GIB, "install-it")).toEqual([]);
  });

  it("names each thing the target lacks", () => {
    const texts = factBlockers(
      "test-box",
      {
        platform: "win32",
        node: "22.3.0",
        tmux: "3.1c",
        freeBytes: GIB,
        protocol: PROTOCOL_VERSION + 1,
        schema: SCHEMA_VERSION - 1,
        sealing: "none",
        holds: "primary",
      },
      3 * GIB,
      "install-it",
    ).map((blocker) => blocker.text);
    expect(texts).toEqual([
      "test-box runs win32. The main device must run Linux or macOS.",
      "test-box has Node 22.3.0. Classify needs Node 24 or newer.",
      "test-box needs tmux 3.2 or newer.",
      "test-box has 1.0 GB free. The move needs 3.0 GB.",
      "Classify on test-box is another version. Install the same line there, then check again.",
      "test-box already holds a main device with its own data. Classify never overwrites it.",
    ]);
  });

  it("blocks a target with no tmux and one that runs as a joined device", () => {
    expect(
      factBlockers("test-box", { ...READY, tmux: null, holds: "joined" }, GIB, "install-it"),
    ).toEqual([
      { on: "target", text: "test-box needs tmux 3.2 or newer.", fix: "sudo apt install tmux" },
      {
        on: "target",
        text: "test-box runs as a joined device. Moving to a joined device is not built yet.",
      },
    ]);
  });

  it("gives each fixable blocker its command, and none to the ones only a person can settle", () => {
    const blockers = factBlockers(
      "test-box",
      { ...READY, platform: "darwin", node: "22.3.0", tmux: null, protocol: PROTOCOL_VERSION + 1, holds: "primary" },
      GIB,
      "install-it",
    );
    expect(blockers.map((blocker) => blocker.fix)).toEqual([
      "brew install node@24",
      "brew install tmux",
      "install-it",
      undefined,
    ]);
    expect(factBlockers("test-box", { ...READY, node: "20.0.0" }, GIB, "install-it")[0]?.fix).toBe(
      "nvm install 24 && nvm alias default 24",
    );
  });

  it("builds the install command for the channel of the main device", () => {
    expect(installCommand("20261211.0.0-beta.3")).toBe(
      "curl -fsSL https://maru.chaeyn.com/install.sh | MARU_CHANNEL=beta sh -s -- --server --service",
    );
    expect(installCommand("20261207.1.0")).toContain("MARU_CHANNEL=stable ");
  });

  it("notes a target that does not linger, and nothing for one that does or one that cannot say", () => {
    expect(lingerNotes("test-box", { ...READY, linger: false })[0]).toContain("sudo loginctl enable-linger $USER");
    expect(lingerNotes("test-box", { ...READY, linger: true })).toEqual([]);
    expect(lingerNotes("test-box", READY)).toEqual([]);
  });
});

describe("the fix for an ssh device the target cannot reach", () => {
  it.each([
    [
      "ssh: Could not resolve hostname gpu: Name or service not known",
      "Add the Host gpu entry of ~/.ssh/config on this computer to ~/.ssh/config on test-box.",
    ],
    [
      "Host key verification failed.",
      "Run ssh gpu once on test-box and accept its host key.",
    ],
    [
      "test@gpu: Permission denied (publickey).",
      "On test-box, run ssh-copy-id gpu, or copy the key this computer uses for gpu to test-box.",
    ],
    [
      "ssh: connect to host gpu port 22: Connection timed out",
      "test-box cannot reach gpu on the network. Check its address and firewall from test-box.",
    ],
    ["exit 1", "Run ssh gpu on test-box to see why it fails."],
  ])("answers %s", (reason, fix) => {
    expect(sshFix("test-box", "gpu", reason)).toBe(fix);
  });
});
