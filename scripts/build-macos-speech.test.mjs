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
    const first = header.indexOf("int classify_speech_supported(void);");
    const last = header.indexOf("void classify_speech_release(void *session);");
    assert.ok(open !== -1, "macos-speech.h needs an extern \"C\" block");
    assert.ok(first !== -1 && last !== -1, "macos-speech.h is missing the classify_speech exports");
    assert.ok(open < first && last < close, "classify_speech exports must be inside extern \"C\"");
  });
});
describe("speech module release gate", () => {
  it("loads the module in node and calls isSupported in ci-mac-verify-speech.sh", () => {
    const script = readFileSync(new URL("./ci-mac-verify-speech.sh", import.meta.url), "utf8");
    assert.match(script, /require\(path\.resolve\(file\)\)/, "verify script must load the built module at runtime");
    assert.match(script, /speech\.isSupported\(\)/, "verify script must call isSupported() so a stub or missing symbol fails");
    assert.match(script, /nm -gU/, "verify script must check the C symbol is exported");
  });

  it("probes the host speech availability before failing isSupported()", () => {
    const script = readFileSync(new URL("./ci-mac-verify-speech.sh", import.meta.url), "utf8");
    assert.match(script, /SpeechTranscriber\.isAvailable/, "verify script must probe the host SpeechTranscriber availability");
    assert.match(script, /host === 'yes'/, "verify script must only fail when the host supports on-device speech");
  });

  it("runs the verify script from the signed beta and stable macOS jobs", () => {
    for (const workflow of ["desktop-beta-build.yml", "desktop-build.yml"]) {
      const yaml = readFileSync(new URL(`../.github/workflows/${workflow}`, import.meta.url), "utf8");
      assert.match(yaml, /scripts\/ci-mac-verify-speech\.sh/, `${workflow} must verify the speech module`);
    }
  });
});
