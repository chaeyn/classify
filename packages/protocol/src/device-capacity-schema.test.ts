import { describe, expect, it } from "vitest";
import { METHODS } from "./methods.js";
import { deviceCapacity, deviceGpu, deviceReading, deviceReport, deviceStorage, machinePart, MAX_CAPACITY_GPUS } from "./model.js";
import { parse } from "./schema.js";

const BASE = { cores: 8, load: 0.5, totalMemory: 16_000, freeMemory: 9_000, workers: 2 };
const REPORTED = { ...BASE, reportedAt: "2026-03-10T12:00:00.000Z" };
const GPU = { name: "Test GPU", utilizationPct: 42.5, memoryTotalBytes: 8_000_000_000, memoryUsedBytes: 2_000_000_000 };
const STORAGE = { totalBytes: 500_000_000_000, freeBytes: 200_000_000_000 };

describe("device capacity GPUs and storage", () => {
  it("accepts a stored capacity without GPUs or storage and a new one with them", () => {
    expect(parse(deviceCapacity, REPORTED).ok).toBe(true);
    expect(parse(deviceCapacity, { ...REPORTED, gpus: [], storage: STORAGE }).ok).toBe(true);
    expect(parse(deviceCapacity, { ...REPORTED, gpus: [GPU], storage: STORAGE }).ok).toBe(true);
    expect(parse(deviceCapacity, { ...REPORTED, gpus: [{ ...GPU, name: null }] }).ok).toBe(true);
  });

  it("accepts old and new device reports", () => {
    expect(parse(METHODS["device.report"].params, BASE).ok).toBe(true);
    expect(parse(METHODS["device.report"].params, { ...BASE, gpus: [GPU], storage: STORAGE }).ok).toBe(true);
    expect(parse(deviceReport, { ...BASE, storage: STORAGE }).ok).toBe(true);
    expect(parse(deviceReading, { cores: BASE.cores, load: BASE.load, totalMemory: BASE.totalMemory, freeMemory: BASE.freeMemory }).ok).toBe(true);
  });

  it("keeps GPUs and storage optional and rejects unknown fields", () => {
    expect(parse(deviceCapacity, { ...REPORTED, gpus: [GPU] }).ok).toBe(true);
    expect(parse(deviceCapacity, { ...REPORTED, storage: STORAGE }).ok).toBe(true);
    expect(parse(deviceCapacity, { ...REPORTED, gpus: [GPU], extra: true }).ok).toBe(false);
    expect(parse(deviceCapacity, { ...REPORTED, gpus: [GPU], storage: { ...STORAGE, extra: 1 } }).ok).toBe(false);
  });

  it("bounds GPUs, utilization, memory, and storage", () => {
    expect(parse(deviceGpu, GPU).ok).toBe(true);
    expect(parse(deviceGpu, { ...GPU, utilizationPct: 0 }).ok).toBe(true);
    expect(parse(deviceGpu, { ...GPU, utilizationPct: 100 }).ok).toBe(true);
    expect(parse(deviceGpu, { ...GPU, utilizationPct: -1 }).ok).toBe(false);
    expect(parse(deviceGpu, { ...GPU, utilizationPct: 100.1 }).ok).toBe(false);
    expect(parse(deviceGpu, { ...GPU, memoryUsedBytes: -1 }).ok).toBe(false);
    expect(parse(deviceGpu, { ...GPU, name: "" }).ok).toBe(false);
    expect(parse(deviceGpu, { ...GPU, name: "G".repeat(121) }).ok).toBe(false);
    expect(parse(deviceGpu, { ...GPU, extra: 1 }).ok).toBe(false);
    expect(parse(deviceStorage, STORAGE).ok).toBe(true);
    expect(parse(deviceStorage, { totalBytes: -1, freeBytes: 0 }).ok).toBe(false);
    expect(parse(deviceStorage, { totalBytes: 10, freeBytes: -1 }).ok).toBe(false);
    expect(MAX_CAPACITY_GPUS).toBe(8);
    const make = (count: number) => Array.from({ length: count }, () => GPU);
    expect(parse(deviceCapacity, { ...REPORTED, gpus: make(8) }).ok).toBe(true);
    expect(parse(deviceCapacity, { ...REPORTED, gpus: make(9) }).ok).toBe(false);
  });

  it("carries capacity on machine parts, with or without GPUs and storage", () => {
    const part = { id: "dev-1", kind: "joined", lastSeenAt: null, state: "online" };
    expect(parse(machinePart, part).ok).toBe(true);
    expect(parse(machinePart, { ...part, capacity: REPORTED }).ok).toBe(true);
    expect(parse(machinePart, { ...part, capacity: REPORTED, extra: true }).ok).toBe(false);
    expect(parse(machinePart, { ...part, capacity: { ...REPORTED, gpus: [GPU], storage: STORAGE } }).ok).toBe(true);
    expect(parse(machinePart, { ...part, capacity: { ...REPORTED, gpus: [{ ...GPU, utilizationPct: 101 }] } }).ok).toBe(false);
  });

  it("carries capacity on machine.list parts", () => {
    const part = { id: "dev-1", kind: "joined", lastSeenAt: null, state: "online" };
    const machine = {
      id: "machine-1",
      name: "pc",
      merged: false,
      app: null,
      daemon: { ...part, capacity: { ...REPORTED, gpus: [GPU], storage: STORAGE } },
    };
    expect(parse(METHODS["machine.list"].result, { machines: [machine] }).ok).toBe(true);
    expect(parse(METHODS["machine.list"].result, { machines: [{ ...machine, daemon: part }] }).ok).toBe(true);
    expect(
      parse(METHODS["machine.list"].result, {
        machines: [{ ...machine, daemon: { ...part, capacity: { ...REPORTED, storage: { totalBytes: -1, freeBytes: 0 } } } }],
      }).ok,
    ).toBe(false);
  });
});
