import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deviceReport, parse } from "@chaeyn/classify-protocol";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { parseGpuCsv, parseGpuOutput, readLocalCapacity, storageReading } from "./capacity-reading.js";

const MIB = 1024 ** 2;
const GPU_LINE = "Test GPU, 42, 24576, 8192";
const GPU = { name: "Test GPU", utilizationPct: 42, memoryTotalBytes: 24576 * MIB, memoryUsedBytes: 8192 * MIB };

afterEach(() => {
  removeTempDirs();
});

function tempDir(): string {
  return dirname(tempDatabaseFile());
}

describe("local capacity reading", () => {
  it("always collects CPU, RAM, GPUs, and storage for the data directory", async () => {
    const dataDir = tempDir();
    const paths: string[] = [];
    const reading = await readLocalCapacity(3, {
      dataDir,
      smi: () => `${GPU_LINE}\nSecond GPU, 0, 8192, 1024\n`,
      statfs: (path) => {
        paths.push(path);
        return { totalBytes: 500_000_000_000, freeBytes: 200_000_000_000 };
      },
    });
    expect(paths).toEqual([dataDir]);
    expect(reading.cores).toBeGreaterThan(0);
    expect(reading.load).toBeGreaterThanOrEqual(0);
    expect(reading.totalMemory).toBeGreaterThan(0);
    expect(reading.freeMemory).toBeGreaterThanOrEqual(0);
    expect(reading.workers).toBe(3);
    expect(reading.gpus).toEqual([
      GPU,
      { name: "Second GPU", utilizationPct: 0, memoryTotalBytes: 8192 * MIB, memoryUsedBytes: 1024 * MIB },
    ]);
    expect(reading.storage).toEqual({ totalBytes: 500_000_000_000, freeBytes: 200_000_000_000 });
    expect(parse(deviceReport, reading).ok).toBe(true);
  });

  it("reports up to eight GPUs and an empty list when the machine has none", async () => {
    const many = Array.from({ length: 9 }, (_unused, index) => `GPU ${String(index)}, ${String(index)}, 1024, 0`).join("\n");
    expect((await readLocalCapacity(0, { dataDir: tempDir(), smi: () => many, statfs: () => null })).gpus).toHaveLength(8);
    expect((await readLocalCapacity(0, { dataDir: tempDir(), smi: () => "", statfs: () => null })).gpus).toEqual([]);
    expect((await readLocalCapacity(0, { dataDir: tempDir(), smi: () => null, statfs: () => null, platformGpus: () => null })).gpus).toEqual([]);
  });

  it("uses platform facts only when they are supplied and does not guess missing GPUs", async () => {
    const platform = { name: "Integrated GPU", utilizationPct: 0, memoryTotalBytes: 8 * 1024 ** 3, memoryUsedBytes: 2 * 1024 ** 3 };
    const withPlatform = await readLocalCapacity(0, {
      dataDir: tempDir(),
      smi: () => null,
      statfs: () => null,
      platformGpus: () => [platform],
    });
    expect(withPlatform.gpus).toEqual([platform]);
    const invalidSmi = await readLocalCapacity(0, {
      dataDir: tempDir(),
      smi: () => "Test GPU, N/A, 1024, 0",
      statfs: () => null,
      platformGpus: () => [platform],
    });
    expect(invalidSmi.gpus).toEqual([platform]);
  });

  it("omits storage when the filesystem cannot be read or its numbers are invalid", async () => {
    const base = { dataDir: tempDir(), smi: () => null };
    expect(await readLocalCapacity(0, { ...base, statfs: () => null })).not.toHaveProperty("storage");
    expect(await readLocalCapacity(0, { ...base, statfs: () => ({ totalBytes: 100, freeBytes: 200 }) })).not.toHaveProperty("storage");
    expect(await readLocalCapacity(0, { ...base, statfs: () => ({ totalBytes: 0, freeBytes: 0 }) })).not.toHaveProperty("storage");
    expect(await readLocalCapacity(0, { ...base, statfs: () => ({ totalBytes: -1, freeBytes: 0 }) })).not.toHaveProperty("storage");
  });

  it("reads real storage for the nearest existing directory above the data directory", async () => {
    const missing = join(tempDir(), "missing", "nested");
    const reading = await readLocalCapacity(0, { dataDir: missing, smi: () => null });
    expect(reading.gpus).toEqual([]);
    expect(reading.storage).toBeDefined();
    expect(reading.storage?.totalBytes).toBeGreaterThan(0);
    expect(reading.storage?.freeBytes).toBeGreaterThanOrEqual(0);
    expect(reading.storage?.freeBytes).toBeLessThanOrEqual(reading.storage?.totalBytes ?? 0);
  });

  it("runs GPU, memory, and storage probes together without waiting on each other", async () => {
    const started: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = <T>(name: string, value: T) => {
      started.push(name);
      return gate.then(() => value);
    };
    const pending = readLocalCapacity(1, {
      dataDir: tempDir(),
      smi: () => slow<string | null>("gpu", null),
      statfs: () => slow("storage", { totalBytes: 100, freeBytes: 50 }),
      memory: () => slow("memory", 1024),
    });
    expect(pending).toBeInstanceOf(Promise);
    expect(started.sort()).toEqual(["gpu", "memory", "storage"]);
    release();
    expect(await pending).toMatchObject({
      workers: 1,
      freeMemory: 1024,
      gpus: [],
      storage: { totalBytes: 100, freeBytes: 50 },
    });
  });
});

describe("GPU and storage parsing", () => {
  it("reads a comma-separated GPU line with the name, utilization, and MiB memory", () => {
    expect(parseGpuCsv(GPU_LINE)).toEqual(GPU);
    expect(parseGpuCsv("Test GPU, Pro, 10, 1000, 500")).toEqual({
      name: "Test GPU, Pro",
      utilizationPct: 10,
      memoryTotalBytes: 1000 * MIB,
      memoryUsedBytes: 500 * MIB,
    });
    expect(parseGpuCsv(", 10, 1000, 500")?.name).toBeNull();
    expect(parseGpuCsv("G".repeat(200) + ", 10, 1000, 500")?.name).toHaveLength(120);
  });

  it("rejects malformed GPU and storage values", () => {
    for (const bad of [
      "Test GPU",
      "Test GPU, N/A, 1000, 500",
      "Test GPU, -1, 1000, 500",
      "Test GPU, 101, 1000, 500",
      "Test GPU, 10, 0, 0",
      "Test GPU, 10, 1000, 2000",
      "Test GPU, 10, 1000",
    ]) {
      expect(parseGpuCsv(bad)).toBeNull();
    }
    expect(parseGpuOutput("Test GPU, 10, 1000, 500\nbad line")).toBeNull();
    expect(parseGpuOutput("")).toEqual([]);
    expect(storageReading(100, 50)).toEqual({ totalBytes: 100, freeBytes: 50 });
    expect(storageReading(100, 100)).toEqual({ totalBytes: 100, freeBytes: 100 });
    expect(storageReading(100, 101)).toBeNull();
    expect(storageReading(0, 0)).toBeNull();
    expect(storageReading(-1, 0)).toBeNull();
    expect(storageReading(Number.NaN, 0)).toBeNull();
  });
});
