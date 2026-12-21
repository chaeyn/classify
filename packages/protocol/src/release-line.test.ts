import { describe, expect, it } from "vitest";
import {
  checkPeers,
  compareReleaseVersions,
  desktopUpdateText,
  displayVersion,
  MIN_DESKTOP_VERSION,
  MIN_SERVER_VERSION,
  missingServerText,
  parseReleaseVersion,
  serverUpdateText,
} from "./release-line.js";

describe("parseReleaseVersion", () => {
  it("accepts a stable version and the three prerelease channels", () => {
    expect(parseReleaseVersion("0.1.0")).toMatchObject({ major: 0, minor: 1, patch: 0, channel: null });
    expect(parseReleaseVersion("1.2.3-beta.4")?.channel).toBe("beta");
    expect(parseReleaseVersion("1.2.3-dev.4")?.channel).toBe("dev");
    expect(parseReleaseVersion("1.2.3-nightly.4")?.prerelease).toBe(4);
  });

  it("rejects a leading zero, a bare prerelease, and an empty string", () => {
    expect(parseReleaseVersion("01.2.3")).toBeNull();
    expect(parseReleaseVersion("0.1.0-alpha.1")).toBeNull();
    expect(parseReleaseVersion("")).toBeNull();
  });
});

describe("compareReleaseVersions", () => {
  it("orders stable versions and prereleases of the same base", () => {
    expect(compareReleaseVersions("0.1.0", "0.1.1")).toBe(-1);
    expect(compareReleaseVersions("0.2.0", "0.1.9")).toBe(1);
    expect(compareReleaseVersions("1.0.0", "0.9.9")).toBe(1);
    expect(compareReleaseVersions("0.1.0", "0.1.0")).toBe(0);
    expect(compareReleaseVersions("0.1.0-beta.2", "0.1.0-beta.10")).toBe(-1);
    expect(compareReleaseVersions("0.1.0-beta.9", "0.1.0-dev.1")).toBe(-1);
    expect(compareReleaseVersions("0.1.0-dev.3", "0.1.0-nightly.1")).toBe(-1);
    expect(compareReleaseVersions("0.1.0-nightly.9", "0.1.0")).toBe(-1);
    expect(compareReleaseVersions("nope", "0.1.0")).toBeNull();
  });
});

describe("date versions", () => {
  it("order after the 0.x line, by day, then by the release of that day", () => {
    const order = [
      "0.2.5",
      "20261204.0.0-beta.1",
      "20261204.0.0-beta.2",
      "20261204.0.0",
      "20261204.1.0-beta.1",
      "20261204.1.0",
      "20261205.0.0",
    ];
    for (let i = 1; i < order.length; i++) {
      expect(compareReleaseVersions(order[i - 1] ?? "", order[i] ?? "")).toBe(-1);
    }
  });

  it("are shown without the trailing .0", () => {
    expect(displayVersion("20261204.0.0")).toBe("20261204.0");
    expect(displayVersion("20261204.11.0")).toBe("20261204.11");
    expect(displayVersion("20261204.0.0-beta.3")).toBe("20261204.0-beta.3");
    expect(displayVersion("20261204.0.0-beta.0")).toBe("20261204.0-beta.0");
    expect(displayVersion("0.2.5")).toBe("0.2.5");
    expect(displayVersion("0.2.0")).toBe("0.2.0");
    expect(displayVersion("unknown")).toBe("unknown");
  });

  it("check peers across the switch from 0.x", () => {
    const verdict = checkPeers({ desktop: "20261204.0.0", minServer: "20261204.0.0", server: "0.2.5", minDesktop: MIN_DESKTOP_VERSION });
    expect(verdict).toEqual({ kind: "update", text: serverUpdateText("20261204.0.0", "0.2.5") });
    expect(serverUpdateText("20261204.0.0", "0.2.5")).toBe("Update Classify Server to 20261204.0 or newer. This server is 0.2.5.");
    expect(checkPeers({ desktop: "0.2.5", minServer: MIN_SERVER_VERSION, server: "20261204.0.0", minDesktop: MIN_DESKTOP_VERSION })).toEqual({ kind: "ok" });
  });
});

describe("checkPeers", () => {
  it("accepts both sides on the shared floor", () => {
    expect(
      checkPeers({
        desktop: MIN_DESKTOP_VERSION,
        minServer: MIN_SERVER_VERSION,
        server: MIN_SERVER_VERSION,
        minDesktop: MIN_DESKTOP_VERSION,
      }),
    ).toEqual({ kind: "ok" });
  });

  it("accepts a Beta desktop and a Beta server of the current line", () => {
    expect(
      checkPeers({
        desktop: "0.1.0-beta.2",
        minServer: MIN_SERVER_VERSION,
        server: "0.1.0-beta.1",
        minDesktop: MIN_DESKTOP_VERSION,
      }),
    ).toEqual({ kind: "ok" });
  });

  it("names the desktop when the app is the side below the floor", () => {
    const verdict = checkPeers({
      desktop: "0.1.0",
      minServer: "0.1.0",
      server: "0.2.0",
      minDesktop: "0.2.0",
    });
    expect(verdict).toEqual({ kind: "update", text: desktopUpdateText("0.2.0", "0.1.0") });
  });

  it("names the server when the server is the side below the floor", () => {
    const verdict = checkPeers({
      desktop: "0.2.0",
      minServer: "0.2.0",
      server: "0.1.0",
      minDesktop: "0.1.0",
    });
    expect(verdict).toEqual({ kind: "update", text: serverUpdateText("0.2.0", "0.1.0") });
  });

  it("names the desktop first when both sides are below the floor", () => {
    const verdict = checkPeers({
      desktop: "0.1.0",
      minServer: "0.2.0",
      server: "0.1.0",
      minDesktop: "0.2.0",
    });
    expect(verdict.kind).toBe("update");
    if (verdict.kind === "update") expect(verdict.text).toContain("Update Classify to 0.2.0");
  });

  it("names the server when the server version cannot be read", () => {
    const verdict = checkPeers({
      desktop: "0.1.0",
      minServer: "0.1.0",
      server: "dev",
      minDesktop: "0.1.0",
    });
    expect(verdict).toEqual({ kind: "update", text: serverUpdateText("0.1.0", "dev") });
  });
});

describe("missing server copy", () => {
  it("tells the person to update the server", () => {
    expect(missingServerText("0.1.0")).toContain("did not report a release version");
  });
});
