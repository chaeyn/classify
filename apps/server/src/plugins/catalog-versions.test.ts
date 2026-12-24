import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadCatalog, shippedCatalogRoot } from "./catalog.js";
import { readPlugin } from "./read.js";

const RECORD = join(dirname(fileURLToPath(import.meta.url)), "catalog-versions.json");

type Recorded = Record<string, { version: string; hash: string }>;

beforeEach(() => {
  vi.stubEnv("CLASSIFY_GOOGLE_MCP", "1");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("catalog plugin versions", () => {
  it("bumps a plugin's version whenever its files change", () => {
    const root = shippedCatalogRoot();
    if (root === null) throw new Error("shipped catalog missing");
    const current: Recorded = {};
    for (const entry of loadCatalog(root)) {
      current[entry.id] = { version: entry.version, hash: readPlugin(entry.dir).hash };
    }
    if (process.env["CLASSIFY_WRITE_CATALOG_VERSIONS"] === "1") {
      writeFileSync(RECORD, `${JSON.stringify(current, null, 2)}\n`);
    }
    const recorded = JSON.parse(readFileSync(RECORD, "utf8")) as Recorded;
    const unbumped = Object.keys(current).filter((id) => {
      const before = recorded[id];
      const now = current[id];
      return before !== undefined && now !== undefined && before.version === now.version && before.hash !== now.hash;
    });
    expect(unbumped, "these catalog plugins changed without a version bump in catalog.json and plugin.json").toEqual([]);
    expect(current, "run this test with CLASSIFY_WRITE_CATALOG_VERSIONS=1 to record the new versions").toEqual(recorded);
  });
});
