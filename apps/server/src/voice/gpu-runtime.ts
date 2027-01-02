import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureScratchDir } from "../daemon/paths.js";
import { voiceDir } from "./install.js";
import { GPU_RUNTIME_DIR } from "./pinned.js";
import { run } from "./program.js";

const VENV_TIMEOUT_MS = 600_000;
const INSTALL_TIMEOUT_MS = 1_800_000;
const GPU_PYTHON_VERSION = "3.12.16";

export function gpuAsset(name: string): string {
  return join(dirname(fileURLToPath(import.meta.url)), name);
}

export interface PrepareRuntimeOptions {
  readonly dataDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly requirements?: string;
  readonly pythonVersion?: string;
  readonly venvTimeoutMs?: number;
  readonly installTimeoutMs?: number;
  readonly run?: typeof run;
  readonly runtimeDir?: string;
  readonly requireHashes?: boolean;
}

export async function prepareRuntime(options: PrepareRuntimeOptions): Promise<void> {
  const runCommand = options.run ?? run;
  const root = voiceDir(options.dataDir);
  const runtime = join(root, options.runtimeDir ?? GPU_RUNTIME_DIR);
  const uv = join(runtime, "uv", "uv");
  const venv = join(runtime, "venv");
  const cache = join(root, ".uv-cache");
  const signal = new AbortController().signal;
  const scratch = await ensureScratchDir(options.dataDir, "voice");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...options.env,
    TMPDIR: scratch,
    UV_CACHE_DIR: cache,
    UV_PYTHON_INSTALL_DIR: join(runtime, "python"),
    UV_PYTHON_PREFERENCE: "only-managed",
    UV_NO_PROGRESS: "1",
  };
  try {
    await runCommand("uv venv", uv, ["venv", "--python", options.pythonVersion ?? GPU_PYTHON_VERSION, "--clear", venv], {
      env,
      cwd: scratch,
      timeoutMs: options.venvTimeoutMs ?? VENV_TIMEOUT_MS,
      signal,
    });
    await runCommand(
      "uv pip install",
      uv,
      [
        "pip",
        "install",
        "--python",
        join(venv, "bin", "python"),
        ...(options.requireHashes === false ? [] : ["--require-hashes"]),
        "-r",
        options.requirements ?? gpuAsset("gpu-tts-requirements.txt"),
      ],
      { env, cwd: scratch, timeoutMs: options.installTimeoutMs ?? INSTALL_TIMEOUT_MS, signal },
    );
  } finally {
    await rm(cache, { recursive: true, force: true });
  }
}

export function prepareGpu(options: PrepareRuntimeOptions): Promise<void> {
  return prepareRuntime(options);
}
