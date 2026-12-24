import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gpuAsset, prepareGpu } from "./gpu-runtime.js";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("GPU runtime install", () => {
  it("finds the worker requirements file next to the server code", () => {
    expect(readFileSync(gpuAsset("gpu-tts-requirements.txt"), "utf8")).toContain("--hash=sha256:");
  });

  it("runs uv venv and hashed uv pip install into the voice data folder and removes the cache", async () => {
    const folder = mkdtempSync(join(tmpdir(), "classify-gpu-runtime-test-"));
    folders.push(folder);
    const calls: string[] = [];
    const envs: NodeJS.ProcessEnv[] = [];
    const dataDir = join(folder, "data");
    const runtime = join(dataDir, "voice", "gpu-runtime");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(runtime, "uv"), { recursive: true });
    writeFileSync(join(runtime, "uv", "uv"), "#!/bin/sh\n");
    const requirements = join(folder, "requirements.txt");
    writeFileSync(requirements, "numpy==1.0 --hash=sha256:00\n");
    await prepareGpu({
      dataDir,
      requirements,
      run: (label, _cli, args, options) => {
        calls.push(`${label}:${args.join(" ")}`);
        envs.push(options.env);
        return Promise.resolve("");
      },
    });
    expect(calls).toEqual([
      `uv venv:venv --python 3.12.16 --clear ${join(runtime, "venv")}`,
      `uv pip install:pip install --python ${join(runtime, "venv", "bin", "python")} --require-hashes -r ${requirements}`,
    ]);
    expect(envs[0]).toMatchObject({
      UV_CACHE_DIR: join(dataDir, "voice", ".uv-cache"),
      UV_PYTHON_INSTALL_DIR: join(runtime, "python"),
      UV_PYTHON_PREFERENCE: "only-managed",
    });
  });

  it("does not pair --managed-python with UV_PYTHON_PREFERENCE for uv venv", async () => {
    const folder = mkdtempSync(join(tmpdir(), "classify-gpu-runtime-test-"));
    folders.push(folder);
    const dataDir = join(folder, "data");
    const runtime = join(dataDir, "voice", "gpu-runtime");
    const calls: { args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
    await prepareGpu({
      dataDir,
      requirements: join(folder, "requirements.txt"),
      run: (label, _cli, args, options) => {
        if (label !== "uv venv") return Promise.resolve("");
        calls.push({ args, env: options.env });
        const managedFlag = args.includes("--managed-python") || options.env.UV_MANAGED_PYTHON !== undefined;
        const preference =
          options.env.UV_PYTHON_PREFERENCE !== undefined || args.some((arg) => arg === "--python-preference" || arg.startsWith("--python-preference="));
        return managedFlag && preference
          ? Promise.reject(new Error("uv venv exited with code 2: error: the argument `--managed-python` cannot be used with `--python-preference`"))
          : Promise.resolve("");
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.env.UV_PYTHON_PREFERENCE).toBe("only-managed");
    expect(calls[0]?.env.UV_PYTHON_INSTALL_DIR).toBe(join(runtime, "python"));
    expect(calls[0]?.args).toEqual(["venv", "--python", "3.12.16", "--clear", join(runtime, "venv")]);
  });
});
