#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundleSizes } from "./bench-desktop.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const baselinesFile = path.join(root, "perf", "baselines.json");

/**
 * @param {Record<string, { value: number, marginPct: number }>} baseline
 * @param {Record<string, number>} measured
 */
export function regressions(baseline, measured) {
  const found = [];
  for (const [name, { value, marginPct }] of Object.entries(baseline)) {
    const now = measured[name];
    if (typeof now !== "number" || !Number.isFinite(now)) {
      found.push({ name, value, limit: value, now: null });
      continue;
    }
    const limit = value * (1 + marginPct / 100);
    if (now > limit) found.push({ name, value, limit, now });
  }
  return found;
}

/**
 * @param {readonly { id: string, value: number }[]} rows
 */
export function rowsToMeasured(rows) {
  return Object.fromEntries(rows.map((row) => [row.id, row.value]));
}

/**
 * @param {string} rootDir
 * @param {NodeJS.ProcessEnv} env
 */
export function serverMeasured(rootDir, env = process.env) {
  const dir = mkdtempSync(path.join(tmpdir(), "maru-check-perf-"));
  const file = path.join(dir, "server.json");
  try {
    const result = spawnSync(process.execPath, [path.join(rootDir, "apps", "server", "bench", "baselines.mjs"), "--json", file], {
      cwd: rootDir,
      env,
      encoding: "utf8",
      timeout: 180_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0) {
      throw new Error(`server baselines failed\n${result.stderr}`);
    }
    return rowsToMeasured(JSON.parse(readFileSync(file, "utf8")).rows);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const baselines = JSON.parse(readFileSync(baselinesFile, "utf8"));
  const failures = [
    ...regressions(baselines.bundle, bundleSizes()).map((failure) => ({ ...failure, label: failure.name })),
    ...regressions(baselines.server, serverMeasured(root)).map((failure) => ({ ...failure, label: `server.${failure.name}` })),
  ];
  if (failures.length === 0) {
    console.log("perf baselines hold");
    return;
  }
  for (const { label, value, limit, now } of failures)
    console.error(
      now === null
        ? `${label}: not measured`
        : `${label}: ${now} is over the limit ${limit.toFixed(1)} (baseline ${value}). Reduce it, or raise the baseline in perf/baselines.json and say why in the PR.`,
    );
  process.exit(1);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
