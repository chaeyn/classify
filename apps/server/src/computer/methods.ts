import type { Params, Result } from "@chaeyn/classify-protocol";
import { readDepsStatus } from "../deps/background.js";
import { readDevice, readPrimary } from "../devices/devices.js";
import { deviceAsks } from "../join/ask.js";
import { CUA_DRIVER_PIN } from "../desktop/mac-pin.js";
import { MethodError } from "../protocol/errors.js";
import type { Services } from "../protocol/dispatch.js";
import { createMacComputer } from "./device.js";
import { computerStatusOf, grantComputer, type MacRoute } from "./route.js";

function computerRoute(services: Pick<Services, "db" | "desktopRun" | "platform">): MacRoute {
  const platform = services.platform ?? process.platform;
  return {
    db: () => services.db,
    asks: () => deviceAsks(services.db),
    local: platform === "darwin" ? createMacComputer({ platform, ...(services.desktopRun === undefined ? {} : { run: services.desktopRun }) }) : null,
  };
}

export async function computerStatus(
  services: Pick<Services, "db" | "desktopRun" | "platform" | "dataDir">,
  params: Params<"computer.status">,
): Promise<Result<"computer.status">> {
  requireDevice(services, params.device);
  const status = await computerStatusOf(computerRoute(services), params.device);
  return {
    device: params.device,
    installed: status.installed,
    version: status.version,
    pinned: status.pinned,
    accessibility: status.accessibility,
    screenRecording: status.screenRecording,
    reason: (await backgroundInstallNote(services, params.device)) ?? status.reason,
  };
}

async function backgroundInstallNote(services: Pick<Services, "db" | "dataDir">, device: string): Promise<string | null> {
  const found = readDevice(services.db, device);
  if (found?.kind !== "primary" || readPrimary(services.db) !== device) return null;
  const row = (await readDepsStatus(services.dataDir))?.tools.find((tool) => tool.id === "cua-driver");
  if (row?.state === "installing") return `Installing cua-driver ${CUA_DRIVER_PIN} in the background.`;
  return row?.state === "failed" ? row.reason : null;
}

export function computerGrant(services: Services, params: Params<"computer.grant">): Promise<Result<"computer.grant">> {
  requireDevice(services, params.device);
  return grantComputer(computerRoute(services), params.device);
}

function requireDevice(services: Pick<Services, "db">, id: string): void {
  const device = readDevice(services.db, id);
  if (device === null) throw new MethodError("not_found", `no device ${id}`);
  if (device.revoked) throw new MethodError("conflict", `device ${id} is revoked`);
}
