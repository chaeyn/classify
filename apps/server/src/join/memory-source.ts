import { asideInstallStatus } from "../memory/aside-install.js";
import { readExternalSourceChunk, scanExternalSource, type ExternalWorld } from "../memory/external-scan.js";
import type { DeviceRequestHandlers } from "./requests.js";

export function memorySourceHandlers(world: ExternalWorld): DeviceRequestHandlers {
  return {
    "memory.aside.status": () => asideInstallStatus(world),
    "memory.source.scan": (params) => scanExternalSource(world, params),
    "memory.source.read": (params) => readExternalSourceChunk(world, params),
  };
}
