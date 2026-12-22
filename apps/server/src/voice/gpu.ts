import { execFile } from "node:child_process";

export type GpuInfo =
  | { readonly available: true; readonly name: string; readonly index: number }
  | { readonly available: false; readonly name: null; readonly index: null };

export type GpuProbe = () => Promise<GpuInfo>;

export const NO_GPU: GpuInfo = { available: false, name: null, index: null };

const PROBE_TIMEOUT_MS = 3_000;
const NAME_MAX = 64;

export function gpuInfoFromSmi(output: string): GpuInfo {
  let best: { readonly name: string; readonly index: number; readonly free: number } | null = null;
  for (const [index, line] of output.split("\n").entries()) {
    const row = line.trim();
    if (row.length === 0) continue;
    const [rawName, rawFree] = row.split(",").map((part) => part.trim());
    const name = rawName?.slice(0, NAME_MAX) ?? "";
    if (name.length === 0) continue;
    const parsed = Number.parseInt(rawFree ?? "", 10);
    const free = Number.isFinite(parsed) ? parsed : -1;
    if (best === null || free > best.free) best = { name, index, free };
  }
  return best === null ? NO_GPU : { available: true, name: best.name, index: best.index };
}

export function gpuProbe(options: { readonly platform?: NodeJS.Platform; readonly arch?: string; readonly timeoutMs?: number } = {}): GpuProbe {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  if (platform !== "linux" || arch !== "x64") return () => Promise.resolve(NO_GPU);
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  let cached: Promise<GpuInfo> | null = null;
  return () =>
    (cached ??= new Promise<GpuInfo>((resolve) => {
      execFile(
        "nvidia-smi",
        ["--query-gpu=name,memory.free", "--format=csv,noheader,nounits"],
        { timeout: timeoutMs, windowsHide: true },
        (error, stdout) => {
          resolve(error === null ? gpuInfoFromSmi(stdout) : NO_GPU);
        },
      );
    }));
}
