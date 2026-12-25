import { describe, expect, it } from "vitest";
import { METHODS } from "./methods.js";
import { parse } from "./schema.js";

const AT = "2026-01-02T03:04:05.000Z";
const CAPACITY = {
  cores: 8,
  load: 0.5,
  totalMemory: 16_000,
  freeMemory: 9_000,
  workers: 2,
  gpus: [],
  storage: { totalBytes: 500_000_000_000, freeBytes: 200_000_000_000 },
  reportedAt: AT,
};
const GPU = { name: "Test GPU", utilizationPct: 40, memoryTotalBytes: 8_000_000_000, memoryUsedBytes: 1_000_000_000 };
const PRIMARY_MACHINE = {
  id: "dev-primary",
  name: "primary",
  merged: false,
  app: null,
  daemon: {
    id: "dev-primary",
    kind: "primary",
    lastSeenAt: null,
    state: "online",
    version: "0.1.0",
    capacity: CAPACITY,
  },
};

describe("machine capacity refresh protocol", () => {
  it("accepts machine.list with no params or refresh true and rejects other refresh values", () => {
    const params = METHODS["machine.list"].params;
    expect(parse(params, {})).toEqual({ ok: true, value: {} });
    expect(parse(params, { refresh: true })).toEqual({ ok: true, value: { refresh: true } });
    expect(parse(params, { refresh: false }).ok).toBe(false);
    expect(parse(params, { refresh: "true" }).ok).toBe(false);
    expect(parse(params, { refresh: null }).ok).toBe(false);
    expect(parse(params, { refresh: 1 }).ok).toBe(false);
    expect(parse(params, { refresh: true, extra: 1 }).ok).toBe(false);
  });

  it("leaves device.list without a refresh param", () => {
    expect(parse(METHODS["device.list"].params, {})).toEqual({ ok: true, value: {} });
    expect(parse(METHODS["device.list"].params, { refresh: true }).ok).toBe(false);
  });

  it("accepts a primary machine part with live GPUs and storage", () => {
    const result = METHODS["machine.list"].result;
    expect(parse(result, { machines: [PRIMARY_MACHINE] }).ok).toBe(true);
    const withGpu = {
      ...PRIMARY_MACHINE,
      daemon: { ...PRIMARY_MACHINE.daemon, capacity: { ...CAPACITY, gpus: [GPU] } },
    };
    expect(parse(result, { machines: [withGpu] }).ok).toBe(true);
    const invalid = {
      ...PRIMARY_MACHINE,
      daemon: { ...PRIMARY_MACHINE.daemon, capacity: { ...CAPACITY, storage: { totalBytes: -1, freeBytes: 0 } } },
    };
    expect(parse(result, { machines: [invalid] }).ok).toBe(false);
  });
});
