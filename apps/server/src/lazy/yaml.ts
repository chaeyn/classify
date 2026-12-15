import { createRequire } from "node:module";

export type YamlModule = typeof import("yaml");

let loaded: YamlModule | undefined;
let pending: Promise<YamlModule> | undefined;

export async function loadYaml(): Promise<YamlModule> {
  if (loaded !== undefined) return loaded;
  pending ??= import("yaml").then((module) => {
    loaded = module;
    return module;
  });
  return pending;
}

export function yaml(): YamlModule {
  if (loaded === undefined) loaded = createRequire(import.meta.url)("yaml") as YamlModule;
  return loaded;
}
