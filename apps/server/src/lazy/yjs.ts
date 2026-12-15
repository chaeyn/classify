import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export type YModule = typeof import("yjs");

let loaded: YModule | undefined;
let pending: Promise<YModule> | undefined;

export async function loadYjs(): Promise<YModule> {
  if (loaded !== undefined) return loaded;
  pending ??= import("yjs").then((module) => {
    loaded = module;
    return module;
  });
  return pending;
}

export function yjs(): YModule {
  if (loaded === undefined) {
    loaded = createRequire(import.meta.url)(fileURLToPath(import.meta.resolve("yjs"))) as YModule;
  }
  return loaded;
}
