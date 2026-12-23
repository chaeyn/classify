import type { Params, Result } from "@chaeyn/classify-protocol";
import type { Caller, Services } from "../protocol/dispatch.js";
import { applyDesigner, dismissDesigner } from "./apply.js";
import { recommendDesigner } from "./recommend.js";
import { forgetSignalPacks, listSignalPacks } from "./signals.js";
import { ensureDesigner } from "./state.js";
import { readWeeklyState, setWeekly } from "./weekly.js";

export function designerEnsure(services: Services): Promise<Result<"designer.ensure">> {
  return ensureDesigner(services);
}

export function designerRecommend(
  services: Services,
  caller: Caller,
  params: Params<"designer.recommend">,
): Promise<Result<"designer.recommend">> {
  return recommendDesigner(services, caller, params);
}

export function designerApply(
  services: Services,
  caller: Caller,
  params: Params<"designer.apply">,
): Promise<Result<"designer.apply">> {
  return applyDesigner(services, caller, params);
}

export function designerDismiss(
  services: Services,
  caller: Caller,
  params: Params<"designer.dismiss">,
): Result<"designer.dismiss"> {
  return dismissDesigner(services, caller, params);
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
export function designerWeeklyGet(services: Services): Result<"designer.weekly.get"> {
  return readWeeklyState(services);
}

export function designerWeeklySet(
  services: Services,
  caller: Caller,
  params: Params<"designer.weekly.set">,
): Result<"designer.weekly.set"> {
  return setWeekly(services, caller, params);
}
