import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { DeviceParams, DeviceRequestName, DeviceResult } from "@chaeyn/classify-protocol";
import { deviceAsks } from "../join/ask.js";
import { MethodError } from "../protocol/errors.js";
import { ASIDE_SYNC_OFF_MESSAGE, asideSyncEnabled } from "../settings/memory.js";
import type { ExternalWorld } from "./external-scan.js";

const ASIDE_STATUS_TIMEOUT_MS = 30_000;

export const ASIDE_NOT_INSTALLED_MESSAGE = "Aside is not installed on this device.";

export function requireAsideSync(db: DatabaseSync): void {
  if (!asideSyncEnabled(db)) throw new MethodError("conflict", ASIDE_SYNC_OFF_MESSAGE);
}

export async function asideInstallStatus(world: ExternalWorld): Promise<DeviceResult<"memory.aside.status">> {
  const platform = world.platform ?? process.platform;
  if (platform !== "darwin") return { installed: false };
  const configured = world.home ?? world.env["HOME"];
  const home = configured !== undefined && configured !== "" ? configured : homedir();
  const candidates =
    world.asideInfoPaths !== undefined
      ? world.asideInfoPaths
      : ["/Applications/Aside.app/Contents/Info.plist", join(home, "Applications", "Aside.app", "Contents", "Info.plist")];
  for (const infoPath of candidates) {
    const version = await asideVersionAt(infoPath);
    if (version === null) continue;
    return version === undefined ? { installed: true } : { installed: true, version };
  }
  return { installed: false };
}

async function asideVersionAt(infoPath: string): Promise<string | undefined | null> {
  let found: Awaited<ReturnType<typeof lstat>>;
  try {
    found = await lstat(infoPath);
  } catch {
    return null;
  }
  if (!found.isFile()) return null;
  try {
    const plist = await readFile(infoPath, "utf8");
    const match = /<key>\s*CFBundleShortVersionString\s*<\/key>\s*<string>([^<]+)<\/string>/u.exec(plist);
    const version = match?.[1]?.trim();
    return version !== undefined && version.length > 0 && version.length <= 128 ? version : undefined;
  } catch {
    return undefined;
  }
}

export interface AsideCheckPort {
  supports(device: string, name: DeviceRequestName): boolean;
  ask<N extends DeviceRequestName>(
    device: string,
    name: N,
    params: DeviceParams<N>,
    options?: { readonly timeoutMs?: number | null },
  ): Promise<DeviceResult<N>>;
}

export interface AsideCheckHost {
  readonly db: DatabaseSync;
  readonly port?: AsideCheckPort;
  readonly localWorld?: ExternalWorld;
  readonly runEnv?: NodeJS.ProcessEnv;
}

export interface AsideDeviceInstall {
  readonly online: boolean;
  readonly installed: boolean;
  readonly version: string | null;
}

export async function asideInstallOnDevice(
  host: AsideCheckHost,
  device: { readonly id: string; readonly kind: string },
  online: boolean,
): Promise<AsideDeviceInstall> {
  if (!online) return { online: false, installed: false, version: null };
  if (device.kind === "primary") {
    const result = await asideInstallStatus(host.localWorld ?? { env: host.runEnv ?? process.env });
    return { online: true, installed: result.installed, version: result.version ?? null };
  }
  const port = host.port ?? deviceAsks(host.db);
  if (!port.supports(device.id, "memory.aside.status")) return { online: true, installed: false, version: null };
  const result = await port.ask(device.id, "memory.aside.status", {}, { timeoutMs: ASIDE_STATUS_TIMEOUT_MS });
  return { online: true, installed: result.installed, version: result.version ?? null };
}
