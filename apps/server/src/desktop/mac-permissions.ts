type PermissionState = "granted" | "denied" | "not_required" | "unknown";

type MacPermissions = {
  readonly accessibility: PermissionState;
  readonly screenRecording: PermissionState;
};

const STATES = new Set<PermissionState>(["granted", "denied", "not_required", "unknown"]);

const GUIDE = new Set(["started", "already_running", "not_needed"]);

const PERMISSION_FIX =
  "Run cua-driver permissions grant, then allow Classify Server (or CuaDriver, for a cua-driver installed on its own) in System Settings > Privacy & Security.";

const SERVER_BUNDLE_IDS = new Set(["com.chaeyn.classify.server", "com.chaeyn.maru.server"]);
const APP_BUNDLE_IDS = new Set(["com.chaeyn.classify", "com.chaeyn.maru"]);

const DISPLAY_NAME = /^[\x20-\x7e]{1,80}$/;

export function allPermissionsGranted(permissions: MacPermissions): boolean {
  return (
    (permissions.accessibility === "granted" || permissions.accessibility === "not_required") &&
    (permissions.screenRecording === "granted" || permissions.screenRecording === "not_required")
  );
}

export function parsePermissions(stdout: string): MacPermissions {
  const permissions = permissionsOf(stdout);
  return {
    accessibility: stateOf(permissions?.["accessibility"]),
    screenRecording: stateOf(permissions?.["screen_recording"] ?? permissions?.["screenRecording"]),
  };
}

export function parsePermissionTarget(stdout: string): string | null {
  const row = dataOf(stdout);
  const source = row === null ? null : objectOf(row["source"]);
  if (source === null) return null;
  if (source["attribution"] === "driver-daemon") return "CuaDriver";
  if (source["attribution"] !== "host") return null;
  const bundleId = typeof source["responsible_bundle_id"] === "string" ? source["responsible_bundle_id"] : null;
  if (bundleId !== null && SERVER_BUNDLE_IDS.has(bundleId)) return "Classify Server";
  if (bundleId !== null && APP_BUNDLE_IDS.has(bundleId)) return "Classify";
  const executable = typeof source["responsible_executable"] === "string" ? source["responsible_executable"] : null;
  const fromExecutable = executable === null ? null : executableDisplayName(executable);
  if (fromExecutable !== null) return fromExecutable;
  const hostBundleId = typeof source["host_bundle_id"] === "string" ? source["host_bundle_id"] : null;
  if (hostBundleId !== null && SERVER_BUNDLE_IDS.has(hostBundleId)) return "Classify Server";
  return null;
}

export function permissionFixText(target?: string | null): string {
  if (target === "Classify Server" || target === "Maru Server" || target === "CuaDriver") {
    return `Run cua-driver permissions grant, then allow ${target} in System Settings > Privacy & Security.`;
  }
  if (target !== null && target !== undefined && target !== "") {
    return `Run cua-driver permissions grant, then allow ${target} in System Settings > Privacy & Security (or run classify service install so permissions belong to Classify Server).`;
  }
  return PERMISSION_FIX;
}

export function permissionText(permissions: MacPermissions, target?: string | null): string {
  const lines = [`accessibility ${permissions.accessibility}`, `screen recording ${permissions.screenRecording}`];
  if (permissions.accessibility === "denied" || permissions.screenRecording === "denied") {
    lines.push(permissionFixText(target));
  }
  return lines.join("\n");
}

export function parseGuide(stdout: string): string {
  const data = dataOf(stdout);
  const guide = data?.["guide"];
  if (typeof guide === "string" && GUIDE.has(guide)) return `permissions guide ${guide}`;
  return "permissions guide started";
}

function permissionsOf(stdout: string): Record<string, unknown> | null {
  const row = dataOf(stdout);
  if (row === null) return null;
  const nested = objectOf(row["permissions"]);
  if (nested !== null) return nested;
  if ("accessibility" in row || "screen_recording" in row || "screenRecording" in row) return row;
  return null;
}

function dataOf(stdout: string): Record<string, unknown> | null {
  try {
    const row = objectOf(JSON.parse(stdout) as unknown);
    if (row === null) return null;
    const data = objectOf(row["data"]);
    return data ?? row;
  } catch {
    return null;
  }
}

function stateOf(value: unknown): PermissionState {
  if (typeof value === "string" && STATES.has(value as PermissionState)) return value as PermissionState;
  if (value === true) return "granted";
  if (value === false) return "denied";
  return "unknown";
}

function executableDisplayName(executable: string): string | null {
  const appMatch = /\/([^/]+)\.app\/Contents\//.exec(executable);
  const candidate = (appMatch?.[1] ?? executable.split("/").pop() ?? "").trim();
  return DISPLAY_NAME.test(candidate) ? candidate : null;
}

function objectOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
