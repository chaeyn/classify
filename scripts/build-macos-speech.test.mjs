import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

describe("speech native C interface", () => {
  it("declares the Swift @_cdecl exports with C linkage for the C++ bridge", () => {
    const header = readFileSync(
      new URL("../apps/desktop/src/main/macos-speech.h", import.meta.url),
      "utf8",
    );
    const open = header.indexOf('extern "C" {');
    const close = header.lastIndexOf("}");
    const first = header.indexOf("int maru_speech_supported(void);");
    const last = header.indexOf("void maru_speech_release(void *session);");
    assert.ok(open !== -1, "macos-speech.h needs an extern \"C\" block");
    assert.ok(first !== -1 && last !== -1, "macos-speech.h is missing the maru_speech exports");
    assert.ok(open < first && last < close, "maru_speech exports must be inside extern \"C\"");
  });
});
