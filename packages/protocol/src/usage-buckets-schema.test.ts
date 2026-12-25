import { describe, expect, it } from "vitest";
import { METHODS } from "./methods.js";
import { MAX_TOKEN_USAGE_BUCKETS, tokenUsageBucket } from "./model.js";
import { parse } from "./schema.js";

const BASE = { since: "2026-03-10T00:00:00.000Z", until: "2026-03-10T12:00:00.000Z", rows: [] };

function bucket(index: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const from = new Date(Date.UTC(2026, 2, 10, index * 4)).toISOString();
  const to = new Date(Date.UTC(2026, 2, 10, (index + 1) * 4)).toISOString();
  return {
    from,
    to,
    input: 100 * index,
    output: 10 * index,
    cacheInput: 80 * index,
    cacheRead: 70 * index,
    cacheWrite: 5 * index,
    costUsd: index === 0 ? null : 0.01 * index,
    ...extra,
  };
}

describe("usage.tokens buckets", () => {
  it("accepts a response with buckets and one without it", () => {
    const result = METHODS["usage.tokens"].result;
    expect(parse(result, { ...BASE, buckets: [bucket(0), bucket(1)] }).ok).toBe(true);
    expect(parse(result, { ...BASE, buckets: [] }).ok).toBe(true);
    expect(parse(result, BASE).ok).toBe(true);
  });

  it("keeps the older rows, skipped, and posts shape", () => {
    const row = { bot: null, botName: null, model: null, kind: "chat", calls: 1, input: 1, output: 1, cacheRead: null, cacheWrite: null, cacheInput: 0, costUsd: null };
    const result = { ...BASE, rows: [row], buckets: [bucket(0)] };
    expect(parse(METHODS["usage.tokens"].result, result).ok).toBe(true);
    const { buckets: _buckets, ...older } = result;
    expect(parse(METHODS["usage.tokens"].result, older).ok).toBe(true);
    expect(parse(METHODS["usage.tokens"].result, { ...result, buckets: [{ ...bucket(0), extra: true }] }).ok).toBe(false);
  });

  it("rejects bucket counts, costs, times, and fields outside the bounds", () => {
    const at = (extra: Record<string, unknown>) => parse(tokenUsageBucket, bucket(1, extra)).ok;
    expect(at({})).toBe(true);
    expect(at({ costUsd: null })).toBe(true);
    expect(at({ costUsd: 0 })).toBe(true);
    expect(at({ input: -1 })).toBe(false);
    expect(at({ output: 1.5 })).toBe(false);
    expect(at({ cacheInput: "10" })).toBe(false);
    expect(at({ cacheRead: -1 })).toBe(false);
    expect(at({ cacheWrite: null })).toBe(false);
    expect(at({ costUsd: -0.01 })).toBe(false);
    expect(at({ costUsd: "0.01" })).toBe(false);
    expect(at({ from: "yesterday" })).toBe(false);
    expect(at({ to: "2026-03-10" })).toBe(false);
    expect(at({ extra: true })).toBe(false);
    const { to: _to, ...missing } = bucket(1);
    expect(parse(tokenUsageBucket, missing).ok).toBe(false);
  });

  it("caps a result at 31 buckets", () => {
    expect(MAX_TOKEN_USAGE_BUCKETS).toBe(31);
    const make = (count: number) => Array.from({ length: count }, (_unused, index) => bucket(index % 2));
    expect(parse(METHODS["usage.tokens"].result, { ...BASE, buckets: make(31) }).ok).toBe(true);
    expect(parse(METHODS["usage.tokens"].result, { ...BASE, buckets: make(32) }).ok).toBe(false);
  });
});
