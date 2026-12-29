import { finishMemoryExport, putMemoryExportFile } from "../memory/export-device.js";
import type { ExternalWorld } from "../memory/external-scan.js";
import type { DeviceRequestHandlers } from "./requests.js";

export function memoryExportHandlers(world: ExternalWorld): DeviceRequestHandlers {
  return {
    "memory.export.put": (params) => putMemoryExportFile(world, params),
    "memory.export.finish": (params) => finishMemoryExport(world, params),
  };
}
