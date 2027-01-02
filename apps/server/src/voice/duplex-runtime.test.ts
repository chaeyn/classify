import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareDuplex } from "./duplex-runtime.js";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "classify-duplex-runtime-"));
  folders.push(path);
  return path;
}

const SOURCE_MODULES: Readonly<Record<string, string>> = {
  torch: "torch",
  transformers: "transformers",
  tokenizers: "tokenizers",
  safetensors: "safetensors",
  numpy: "numpy",
  huggingface_hub: "huggingface-hub",
};

function requirementNames(lock: string): string[] {
  return lock
    .split("\n")
    .filter((line) => /^[A-Za-z0-9_.-]+==/.test(line))
    .map((line) => line.slice(0, line.indexOf("==")).toLowerCase());
}

describe("duplex Python runtime pin", () => {
  const lock = readFileSync(new URL("./duplex-requirements.txt", import.meta.url), "utf8");

  it("ships a full hashed lock covering every third-party module the pinned source imports", () => {
    const entries = lock.split("\n").filter((line) => /^[A-Za-z0-9_.-]+==/.test(line));
    expect(entries.length).toBeGreaterThan(20);
    const hashedBlocks = lock.split(/\n(?=[A-Za-z0-9_.-]+==)/).filter((block) => block.includes("--hash=sha256:"));
    expect(hashedBlocks.length).toBe(entries.length);
    const names = requirementNames(lock);
    for (const pkg of Object.values(SOURCE_MODULES)) {
      expect(names, pkg).toContain(pkg);
    }
    expect(names).toEqual(expect.arrayContaining(["torch", "transformers", "tokenizers", "safetensors", "numpy", "scipy", "soundfile", "huggingface-hub"]));
  });

  it("installs the lock with hashes required and the duplex runtime directory", async () => {
    const dir = folder();
    const dataDir = join(dir, "data");
    const runtime = join(dataDir, "voice", "duplex-runtime");
    mkdirSync(join(runtime, "uv"), { recursive: true });
    writeFileSync(join(runtime, "uv", "uv"), "#!/bin/sh\n");
    const calls: string[] = [];
    await prepareDuplex({
      dataDir,
      run: (_label, _cli, args) => {
        calls.push(args.join(" "));
        return Promise.resolve("");
      },
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain("--require-hashes");
    expect(calls[1]).toContain("duplex-requirements.txt");
    expect(calls[0]).toContain(join(runtime, "venv"));
  });
});
