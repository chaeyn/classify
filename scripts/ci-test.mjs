#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.env.CLASSIFY_TEST_MODE ?? "full";
const shard = process.env.CLASSIFY_TEST_SHARD;
const vitest = path.join(root, "node_modules", "vitest", "vitest.mjs");

const parts = ["vitest", "node"];
const selected = process.argv.slice(2);
const unknown = selected.filter((name) => !parts.includes(name));
if (unknown.length > 0) {
  console.error(`Unknown test part: ${unknown.join(", ")} (known: ${parts.join(", ")})`);
  process.exit(2);
}
const runs = (part) => selected.length === 0 || selected.includes(part);

/** @type {string[]} */
const args = ["run"];

if (mode === "changed") {
  const since = process.env.CLASSIFY_TEST_CHANGED;
  if (!since) {
    console.error("CLASSIFY_TEST_CHANGED is required when CLASSIFY_TEST_MODE=changed");
    process.exit(2);
  }
  args.push("--changed", since);
} else if (mode !== "full") {
  console.error(`Unknown CLASSIFY_TEST_MODE=${mode}`);
  process.exit(2);
}

if (shard) args.push("--shard", shard);
if (mode === "changed" || shard) args.push("--passWithNoTests");

/**
 * @param {string} command
 * @param {string[]} commandArgs
 */
function run(command, commandArgs) {
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: "inherit", env: process.env });
  if (result.status) process.exit(result.status ?? 1);
}

if (runs("vitest")) run(process.execPath, [vitest, ...args]);
if (runs("node")) {
  run("npm", ["run", "test:skills"]);
  run("npm", ["run", "test:scripts"]);
}
