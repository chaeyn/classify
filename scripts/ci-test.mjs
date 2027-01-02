#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { changedFiles, testsAffectedIndirectly } from "./test-deps.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const vitest = path.join(root, "node_modules", "vitest", "vitest.mjs");
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

export function childStatus(result) {
  if (result.error !== undefined && result.error !== null) return 1;
  if (result.signal !== null && result.signal !== undefined) return 1;
  if (result.status === 0) return 0;
  return typeof result.status === "number" ? result.status : 1;
}

export function run(command, commandArgs, options = {}) {
  const spawn = options.spawn ?? spawnSync;
  const exit = options.exit ?? ((code) => process.exit(code));
  const result = spawn(command, commandArgs, { cwd: root, stdio: "inherit", env: process.env });
  const code = childStatus(result);
  if (code !== 0) {
    exit(code);
    return code;
  }
  return 0;
}

export function vitestFiles(extraArgs, options = {}) {
  const spawn = options.spawn ?? spawnSync;
  const exit = options.exit ?? ((code) => process.exit(code));
  const result = spawn(process.execPath, [vitest, "list", "--filesOnly", ...extraArgs], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", VITE_CONFIG_NATIVE_IGNORE_WARNING: "true" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const code = childStatus(result);
  if (code !== 0) {
    exit(code);
    return [];
  }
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

function main() {
  const mode = process.env.CLASSIFY_TEST_MODE ?? "full";
  const shard = process.env.CLASSIFY_TEST_SHARD;
  const parts = ["vitest", "node"];
  const selected = process.argv.slice(2);
  const unknown = selected.filter((name) => !parts.includes(name));
  if (unknown.length > 0) {
    console.error(`Unknown test part: ${unknown.join(", ")} (known: ${parts.join(", ")})`);
    process.exit(2);
  }
  const runs = (part) => selected.length === 0 || selected.includes(part);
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
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
