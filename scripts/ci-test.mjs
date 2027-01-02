#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { changedFiles, testsAffectedIndirectly } from "./test-deps.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.env.CLASSIFY_TEST_MODE ?? "full";
const shard = process.env.CLASSIFY_TEST_SHARD;
const vitest = path.join(root, "node_modules", "vitest", "vitest.mjs");
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

const parts = ["vitest", "node"];
const selected = process.argv.slice(2);
const unknown = selected.filter((name) => !parts.includes(name));
if (unknown.length > 0) {
  console.error(`Unknown test part: ${unknown.join(", ")} (known: ${parts.join(", ")})`);
  process.exit(2);
}
const runs = (part) => selected.length === 0 || selected.includes(part);

function run(command, commandArgs) {
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: "inherit", env: process.env });
  if (result.status) process.exit(result.status ?? 1);
}

function vitestFiles(extraArgs) {
  const result = spawnSync(process.execPath, [vitest, "list", "--filesOnly", ...extraArgs], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", VITE_CONFIG_NATIVE_IGNORE_WARNING: "true" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status) process.exit(result.status ?? 1);
  const files = [];
  for (const raw of result.stdout.split("\n")) {
    const line = raw.replace(ANSI, "").trim();
    if (line.length === 0) continue;
    const prefixed = /^\[[^\]]+\]\s+(.+)$/.exec(line);
    const file = (prefixed ? prefixed[1] : line).replace(/\\/g, "/");
    if (/\.test\.(?:[cm]?[jt]sx?)$/.test(file)) files.push(file);
  }
  return files;
}

function changedVitestFiles(since) {
  const specs = vitestFiles([]);
  const affected = vitestFiles(["--changed", since]);
  const changed = changedFiles(root, since);
  const indirect = testsAffectedIndirectly(root, changed, specs);
  const specSet = new Set(specs);
  const changedSpecs = changed.filter((file) => specSet.has(file));
  const files = [...new Set([...affected, ...indirect, ...changedSpecs])].sort();
  for (const file of indirect) console.log(`indirect test: ${file}`);
  return files;
}

if (mode !== "changed" && mode !== "full") {
  console.error(`Unknown CLASSIFY_TEST_MODE=${mode}`);
  process.exit(2);
}

const args = ["run"];
let changedSelection = null;
if (mode === "changed") {
  const since = process.env.CLASSIFY_TEST_CHANGED;
  if (!since) {
    console.error("CLASSIFY_TEST_CHANGED is required when CLASSIFY_TEST_MODE=changed");
    process.exit(2);
  }
  changedSelection = changedVitestFiles(since);
  console.log(`changed tests: ${changedSelection.length}`);
  args.push(...changedSelection);
}
if (shard) args.push("--shard", shard);
if (mode === "changed" || shard) args.push("--passWithNoTests");

if (runs("vitest")) {
  if (mode === "changed" && changedSelection.length === 0) console.log("No changed tests selected.");
  else run(process.execPath, [vitest, ...args]);
}
if (runs("node")) {
  run("npm", ["run", "test:skills"]);
  run("npm", ["run", "test:scripts"]);
}
