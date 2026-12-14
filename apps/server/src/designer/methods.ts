import type { Params, Result } from "@chaeyn/maru-protocol";
import type { Caller, Services } from "../protocol/dispatch.js";
import { recommendDesigner } from "./recommend.js";
import { forgetSignalPacks, listSignalPacks } from "./signals.js";
import { ensureDesigner } from "./state.js";

export function designerEnsure(services: Services): Promise<Result<"designer.ensure">> {
  return ensureDesigner(services);
}

export function designerRecommend(
  services: Services,
  caller: Caller,
  params: Params<"designer.recommend">,
): Result<"designer.recommend"> {
  return recommendDesigner(services, caller, params);
}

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