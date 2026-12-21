import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { speechBuildKind } from "../apps/desktop/scripts/build-macos-speech.mjs";

describe("speech native build selection", () => {
  it("builds the real module when the macOS 26 SDK is installed", () => {
    assert.equal(speechBuildKind("26.0"), "real");
    assert.equal(speechBuildKind("26.2"), "real");
    assert.equal(speechBuildKind("27.0"), "real");
  });

  it("builds the unsupported stub on older SDKs", () => {
    assert.equal(speechBuildKind("15.4"), "stub");
    assert.equal(speechBuildKind("14.5"), "stub");
    assert.equal(speechBuildKind(""), "stub");
    assert.equal(speechBuildKind(undefined), "stub");
  });
});
