import { readFileSync } from "node:fs";
import { compareReleaseVersions } from "@chaeyn/classify-protocol";
import { describe, expect, it } from "vitest";
import { serverVersion, versionFrom } from "./version.js";

describe("serverVersion", () => {
  it("reports a checkout without a stamp below every Beta build of its line", () => {
    const line = (
      JSON.parse(
        readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
      ) as { version: string }
    ).version;
    expect(serverVersion()).toBe(`${line}-beta.0`);
    expect(compareReleaseVersions(serverVersion(), `${line}-beta.1`)).toBe(-1);
  });
});

describe("versionFrom", () => {
  it("reports the stamped Beta version, so app and server of one Beta build match", () => {
    expect(versionFrom("0.1.0-beta.5", "0.1.0")).toBe("0.1.0-beta.5");
  });

  it("reports the stamped stable version", () => {
    expect(versionFrom("0.2.0", "0.2.0")).toBe("0.2.0");
  });

  it("ignores a stamp that is not a release version", () => {
    expect(versionFrom("main", "0.1.0")).toBe("0.1.0-beta.0");
  });

  it("keeps a prerelease package version as it is", () => {
    expect(versionFrom(null, "0.2.0-nightly.3")).toBe("0.2.0-nightly.3");
  });
});
