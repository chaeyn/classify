import type { Params, Result } from "@chaeyn/maru-protocol";
import type { Services } from "../protocol/dispatch.js";
import { forgetSignalPacks, listSignalPacks } from "./signals.js";

export function designerSources(services: Services): Result<"designer.sources"> {
  return { packs: listSignalPacks(services.db) };
}

export function designerForget(
  services: Services,
  params: Params<"designer.forget">,
): Result<"designer.forget"> {
  const filter: { source?: string; device?: string } = {};
  if (params.source !== undefined) filter.source = params.source;
  if (params.device !== undefined) filter.device = params.device;
  return { removed: forgetSignalPacks(services.db, filter) };
}