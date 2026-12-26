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
    const real = header.indexOf("int classify_speech_real_module(void);");
    const last = header.indexOf("void classify_speech_release(void *session);");
    assert.ok(open !== -1, "macos-speech.h needs an extern \"C\" block");
    assert.ok(first !== -1 && real !== -1 && last !== -1, "macos-speech.h is missing the classify_speech exports");
    assert.ok(open < first && first < real && real < last && last < close, "classify_speech exports must be inside extern \"C\"");
  });

  it("exports the real-module marker from Swift and both addon builds", () => {
    const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
    const swift = read("../apps/desktop/src/main/macos-speech.swift");
    const bridge = read("../apps/desktop/src/main/macos-speech.mm");
    const stub = read("../apps/desktop/src/main/macos-speech-stub.mm");
    assert.match(swift, /@_cdecl\("classify_speech_real_module"\)/, "the real Swift module must export the marker");
    assert.match(swift, /return SpeechTranscriber\.isAvailable \? 1 : 0/, "isSupported must report device availability");
    assert.match(bridge, /classify_speech_real_module\(\) != 0 \? "real" : "stub"/, "the bridge must report the build kind");
    assert.match(bridge, /\{"buildKind", nullptr, buildKind/, "the real module must expose buildKind()");
    assert.match(stub, /napi_create_string_utf8\(env, "stub"/, "the stub must report buildKind() stub");
    assert.match(stub, /\{"buildKind", nullptr, buildKind/, "the stub must expose buildKind()");
  });
});
describe("speech module release gate", () => {
  it("loads the module in node, requires buildKind() real, and does not gate on isSupported() being true", () => {
    const script = readFileSync(new URL("./ci-mac-verify-speech.sh", import.meta.url), "utf8");
    assert.match(script, /require\(path\.resolve\(file\)\)/, "verify script must load the built module at runtime");
    assert.match(script, /speech\.buildKind\(\) !== 'real'/, "verify script must tell the stub from the real module by buildKind()");
    assert.match(script, /speech\.isSupported\(\)/, "verify script must call isSupported() so a missing Swift symbol fails");
    assert.match(script, /typeof available !== 'boolean'/, "verify script must only check the type of isSupported()");
    assert.doesNotMatch(script, /!speech\.isSupported\(\)/, "verify script must not require on-device speech on the runner");
    assert.match(script, /nm -gU/, "verify script must check the C symbols are exported");
    assert.match(script, /_classify_speech_real_module\$/, "verify script must check the real-module marker symbol");
  });

  it("runs the verify script from the signed beta and stable macOS jobs", () => {
    for (const workflow of ["desktop-beta-build.yml", "desktop-build.yml"]) {
      const yaml = readFileSync(new URL(`../.github/workflows/${workflow}`, import.meta.url), "utf8");
      assert.match(yaml, /scripts\/ci-mac-verify-speech\.sh/, `${workflow} must verify the speech module`);
    }
  });
});
