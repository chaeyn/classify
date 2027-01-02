import { DUPLEX_RUNTIME_DIR } from "./pinned.js";
import { gpuAsset, prepareRuntime, type PrepareRuntimeOptions } from "./gpu-runtime.js";

export function prepareDuplex(options: PrepareRuntimeOptions): Promise<void> {
  return prepareRuntime({
    ...options,
    runtimeDir: DUPLEX_RUNTIME_DIR,
    requirements: options.requirements ?? gpuAsset("duplex-requirements.txt"),
    requireHashes: false,
  });
}
