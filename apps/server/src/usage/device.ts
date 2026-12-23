import { engineName } from "@chaeyn/classify-protocol";
import type { DeviceRequestHandler } from "../join/requests.js";
import { readAgent, readFailure, systemUsageDeps, type UsageDeps } from "./read.js";

export function usageRequestHandlers(options: {
  readonly runEnv: NodeJS.ProcessEnv;
  readonly dataDir?: string;
  readonly usage?: UsageDeps;
}): { readonly "usage.read": DeviceRequestHandler<"usage.read"> } {
  return {
    "usage.read": async (params) => {
      const deps = options.usage ?? systemUsageDeps(options.runEnv, () => new Date(), options.dataDir);
      try {
        const reading = await readAgent(engineName(params.agent), deps);
        return { plan: reading.plan, limits: [...reading.limits], unknown: reading.unknown };
      } catch (error) {
        return { plan: null, limits: [], unknown: readFailure(engineName(params.agent), error) };
      }
    },
  };
}
