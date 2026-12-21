import { describe, expect, it } from "vitest";
import { allPermissionsGranted, parseGuide, parsePermissions, parsePermissionTarget, permissionFixText, permissionText } from "./mac-permissions.js";

describe("mac permissions", () => {
  it("keeps permission states and drops other status fields", () => {
    const stdout = JSON.stringify({
      data: {
        permissions: { accessibility: "granted", screen_recording: "denied" },
        clipboard: "secret-phrase",
      },
    });
    const parsed = parsePermissions(stdout);
    expect(parsed).toEqual({ accessibility: "granted", screenRecording: "denied" });
    expect(allPermissionsGranted(parsed)).toBe(false);
    expect(JSON.stringify(parsed)).not.toContain("secret-phrase");
    expect(permissionText(parsed)).toContain("cua-driver permissions grant");
  });

  it("reads top-level booleans from embedded check_permissions and names both Classify and legacy Maru bundles", () => {
    const legacyServer = JSON.stringify({
      accessibility: true,
      screen_recording: false,
      clipboard: "secret-phrase",
      source: {
        attribution: "host",
        host_bundle_id: "com.chaeyn.maru.server",
        embedded: true,
        responsible_bundle_id: "com.chaeyn.maru.server",
        responsible_executable: "/Users/test-person/Library/Application Support/Maru/Maru Server.app/Contents/MacOS/Maru Server",
      },
    });
    const parsed = parsePermissions(legacyServer);
    expect(parsed).toEqual({ accessibility: "granted", screenRecording: "denied" });
    expect(parsePermissionTarget(legacyServer)).toBe("Classify Server");
    expect(permissionFixText(parsePermissionTarget(legacyServer))).toBe(
      "Run cua-driver permissions grant, then allow Classify Server in System Settings > Privacy & Security.",
    );
    expect(JSON.stringify(parsed)).not.toContain("secret-phrase");

    const classifyServer = JSON.stringify({
      source: {
        attribution: "host",
        host_bundle_id: "com.chaeyn.classify.server",
        responsible_bundle_id: "com.chaeyn.classify.server",
      },
    });
    expect(parsePermissionTarget(classifyServer)).toBe("Classify Server");

    const classifyApp = JSON.stringify({
      source: {
        attribution: "host",
        responsible_bundle_id: "com.chaeyn.classify",
      },
    });
    expect(parsePermissionTarget(classifyApp)).toBe("Classify");

    const legacyApp = JSON.stringify({
      source: {
        attribution: "host",
        responsible_bundle_id: "com.chaeyn.maru",
      },
    });
    expect(parsePermissionTarget(legacyApp)).toBe("Classify");

    const hostFallback = JSON.stringify({
      source: {
        attribution: "host",
        host_bundle_id: "com.chaeyn.classify.server",
      },
    });
    expect(parsePermissionTarget(hostFallback)).toBe("Classify Server");
  });

  it("identifies standalone CuaDriver and non-helper host processes without leaking paths", () => {
    const standalone = JSON.stringify({
      accessibility: false,
      screen_recording: false,
      source: { attribution: "driver-daemon", bundle_id: "com.trycua.driver" },
    });
    expect(parsePermissionTarget(standalone)).toBe("CuaDriver");
    expect(permissionFixText(parsePermissionTarget(standalone))).toBe(
      "Run cua-driver permissions grant, then allow CuaDriver in System Settings > Privacy & Security.",
    );

    const terminal = JSON.stringify({
      accessibility: false,
      screen_recording: false,
      source: {
        attribution: "host",
        host_bundle_id: "com.chaeyn.maru.server",
        responsible_bundle_id: "com.apple.Terminal",
        responsible_executable: "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal",
      },
    });
    expect(parsePermissionTarget(terminal)).toBe("Terminal");
    const fix = permissionFixText(parsePermissionTarget(terminal));
    expect(fix).toContain("allow Terminal");
    expect(fix).toContain("classify service install");
    expect(fix).not.toContain("/System/Applications");
  });

  it("treats unknown status payloads with no booleans as unknown", () => {
    const unknown = JSON.stringify({ daemon_running: false, status: "unknown", reason: "CuaDriver is not running" });
    expect(parsePermissions(unknown)).toEqual({ accessibility: "unknown", screenRecording: "unknown" });
    expect(parsePermissionTarget(unknown)).toBeNull();
  });

  it("reads a guide result without returning the raw payload", () => {
    expect(parseGuide(JSON.stringify({ guide: "started", clipboard: "secret-phrase" }))).toBe("permissions guide started");
    expect(parseGuide(JSON.stringify({ data: { guide: "already_running", clipboard: "secret-phrase" } }))).toBe(
      "permissions guide already_running",
    );
  });
});
