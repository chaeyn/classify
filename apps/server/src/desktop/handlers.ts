import type { Params, Result } from "@chaeyn/classify-protocol";
import type { Caller, Services } from "../protocol/dispatch.js";
import { callDesktop } from "./call.js";
import { listDesktops, removeDesktop, startDesktop, stopDesktop } from "./lifecycle.js";
import { startMacDesktop } from "./mac-lifecycle.js";
import { remoteDesktop, remoteDeviceOf, startRemoteDesktop } from "./remote.js";
import { spawnRunner, type CommandRunner } from "./runner.js";
import type { DesktopContext } from "./session.js";

function desktopContext(
  services: Pick<Services, "dataDir" | "now" | "db"> & { readonly desktopRun?: CommandRunner; readonly platform?: NodeJS.Platform },
): DesktopContext {
  return {
    dataDir: services.dataDir,
    now: services.now,
    db: services.db,
    run: services.desktopRun ?? spawnRunner,
    remote: remoteDesktop(services.db),
    ...(services.platform === undefined ? {} : { platform: services.platform }),
  };
}

export function listDesktopSessions(services: Services): Promise<Result<"desktop.list">> {
  return listDesktops(desktopContext(services));
}

export async function startDesktopSession(services: Services, params: Params<"desktop.start">): Promise<Result<"desktop.start">> {
  const ctx = desktopContext(services);
  const input = {
    bot: params.bot,
    ...(params.device === undefined ? {} : { device: params.device }),
    ...(params.network === undefined ? {} : { network: params.network }),
    ...(params.idleMinutes === undefined ? {} : { idleMinutes: params.idleMinutes }),
  };
  const device = params.device === undefined ? await remoteDeviceOf(ctx, params.bot) : params.device;
  const joined = device === null ? null : (ctx.remote?.joined(device) ?? null);
  if (device !== null && joined !== null) return startRemoteDesktop(ctx, input, { id: device, name: joined });
  if ((services.platform ?? process.platform) === "darwin") return startMacDesktop(ctx, input);
  return startDesktop(ctx, input);
}

export function stopDesktopSession(services: Services, params: Params<"desktop.stop">): Promise<Result<"desktop.stop">> {
  return stopDesktop(desktopContext(services), params.bot);
}

export async function removeDesktopSession(services: Services, params: Params<"desktop.remove">): Promise<Record<string, never>> {
  await removeDesktop(desktopContext(services), params.bot);
  return {};
}

export function callDesktopSession(
  services: Services,
  caller: Caller,
  params: Params<"desktop.call">,
): Promise<Result<"desktop.call">> {
  return callDesktop(desktopContext(services), caller, {
    bot: params.bot,
    name: params.name,
    ...(params.arguments === undefined ? {} : { arguments: params.arguments }),
  });
}
