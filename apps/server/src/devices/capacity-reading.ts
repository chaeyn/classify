import { availableParallelism, loadavg, totalmem } from "node:os";
import type { DeviceCapacity } from "@chaeyn/classify-protocol";
import { availableMemory } from "./available-memory.js";

const BYTES_PER_GIGABYTE = 1024 ** 3;

export type CapacityReading = Omit<DeviceCapacity, "reportedAt">;

export function readLocalCapacity(workers: number): CapacityReading {
  return {
    cores: Math.max(1, availableParallelism()),
    load: Math.max(0, loadavg()[0] ?? 0),
    totalMemory: totalmem(),
    freeMemory: availableMemory(),
    workers,
  };
}

export function describeCapacity(reading: CapacityReading): string {
  const cores =
    reading.cores === 1 ? "1 core" : `${String(reading.cores)} cores`;
  const workers =
    reading.workers === 1 ? "1 worker" : `${String(reading.workers)} workers`;
  return `${cores}  load ${reading.load.toFixed(2)}  free ${gigabytes(reading.freeMemory)} of ${gigabytes(reading.totalMemory)} GB  ${workers}`;
}

function gigabytes(bytes: number): string {
  return (bytes / BYTES_PER_GIGABYTE).toFixed(1);
}
