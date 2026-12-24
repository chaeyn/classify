import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gpuInfoFromSmi, gpuProbe, NO_GPU } from "./gpu.js";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("GPU probe", () => {
  it("reads the GPU name and picks the one with the most free memory", () => {
    expect(gpuInfoFromSmi("NVIDIA GeForce RTX 5070 Ti, 8113\nNVIDIA GeForce RTX 5070 Ti, 9020\n")).toEqual({
      available: true,
      name: "NVIDIA GeForce RTX 5070 Ti",
      index: 1,
    });
    expect(gpuInfoFromSmi("")).toEqual(NO_GPU);
    expect(gpuInfoFromSmi("  \n")).toEqual(NO_GPU);
    expect(gpuInfoFromSmi("Test GPU, 100\nTest GPU")).toEqual({ available: true, name: "Test GPU", index: 0 });
    expect(gpuInfoFromSmi(`${"x".repeat(100)}, 1`)).toMatchObject({ available: true, name: "x".repeat(64) });
  });

  it("reports no GPU on other platforms or architectures", async () => {
    await expect(gpuProbe({ platform: "darwin", arch: "arm64" })()).resolves.toEqual(NO_GPU);
    await expect(gpuProbe({ platform: "win32", arch: "x64" })()).resolves.toEqual(NO_GPU);
    await expect(gpuProbe({ platform: "linux", arch: "arm64" })()).resolves.toEqual(NO_GPU);
  });

  it("probes nvidia-smi on Linux x64 and reports no GPU when the command fails", async () => {
    const folder = mkdtempSync(join(tmpdir(), "classify-gpu-probe-test-"));
    folders.push(folder);
    const bin = join(folder, "bin");
    mkdirSync(bin);
    const script = join(bin, "nvidia-smi");
    writeFileSync(script, "#!/bin/sh\nprintf 'Test GPU, 4096\\nOther GPU, 1024\\n'\n");
    chmodSync(script, 0o755);
    const before = process.env["PATH"] ?? "";
    process.env["PATH"] = `${bin}:${before}`;
    try {
      await expect(gpuProbe({ platform: "linux", arch: "x64" })()).resolves.toEqual({ available: true, name: "Test GPU", index: 0 });
      process.env["PATH"] = `${folder}/missing`;
      const missing = gpuProbe({ platform: "linux", arch: "x64" });
      await expect(missing()).resolves.toEqual(NO_GPU);
    } finally {
      process.env["PATH"] = before;
    }
  });
});
