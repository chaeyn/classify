#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rendererDir = path.join(root, "apps", "desktop", "out", "renderer");
const BASE64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** @param {string[]} argv */
export function parseArgs(argv) {
  const options = { top: 30, skipBuild: false };
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at];
    if (arg === "--skip-build") options.skipBuild = true;
    else if (arg === "--top") {
      const top = Number(argv[++at]);
      if (!Number.isInteger(top) || top < 1)
        throw new Error("--top needs a positive whole number");
      options.top = top;
    } else throw new Error(`unknown option ${arg}`);
  }
  return options;
}

/** @param {string} html */
export function startupScripts(html) {
  return [...html.matchAll(/(?:src|href)="\.\/([^"]+\.js)"/g)].map(
    (match) => match[1],
  );
}

/** @param {string} segment */
function decodeSegment(segment) {
  const values = [];
  let value = 0;
  let shift = 0;
  for (const char of segment) {
    const digit = BASE64.indexOf(char);
    value |= (digit & 31) << shift;
    if (digit & 32) shift += 5;
    else {
      values.push(value & 1 ? -(value >> 1) : value >> 1);
      value = 0;
      shift = 0;
    }
  }
  return values;
}

/**
 * @param {string} code
 * @param {{ sources: string[], mappings: string }} map
 * @returns {Map<string, number>}
 */
export function bytesBySource(code, map) {
  const bytes = new Map();
  const lines = code.split("\n");
  let source = 0;
  map.mappings.split(";").forEach((line, lineIndex) => {
    const segments = [];
    let column = 0;
    for (const segment of line.split(",")) {
      if (!segment) continue;
      const values = decodeSegment(segment);
      column += values[0];
      if (values.length > 1) source += values[1];
      segments.push([column, values.length > 1 ? source : -1]);
    }
    const length = (lines[lineIndex] ?? "").length;
    segments.forEach(([start, index], at) => {
      const end = at + 1 < segments.length ? segments[at + 1][0] : length;
      const name = index < 0 ? "(unmapped)" : map.sources[index];
      bytes.set(name, (bytes.get(name) ?? 0) + end - start);
    });
  });
  return bytes;
}

/** @param {string} source */
export function ownerOf(source) {
  const dependency = source.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
  if (dependency) return dependency[1];
  return source.replace(/^(?:\.\.\/)+/, "");
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.skipBuild) {
    console.log("==> building apps/desktop with source maps");
    const build = spawnSync(
      "npm",
      ["run", "build", "-w", "@chaeyn/classify-desktop", "--", "--sourcemap"],
      { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
    );
    if (build.status) process.exit(build.status);
  }
  const html = readFileSync(path.join(rendererDir, "index.html"), "utf8");
  const owners = new Map();
  let total = 0;
  console.log("\nJS that index.html loads before first paint");
  for (const file of startupScripts(html)) {
    const code = readFileSync(path.join(rendererDir, file), "utf8");
    total += code.length;
    console.log(
      `  ${(code.length / 1024).toFixed(1).padStart(8)} kB  ${file}`,
    );
    const mapFile = path.join(rendererDir, `${file}.map`);
    if (!existsSync(mapFile)) continue;
    const map = JSON.parse(readFileSync(mapFile, "utf8"));
    for (const [source, bytes] of bytesBySource(code, map)) {
      const owner = ownerOf(source);
      owners.set(owner, (owners.get(owner) ?? 0) + bytes);
    }
  }
  console.log(`  ${(total / 1024).toFixed(1).padStart(8)} kB  total`);
  if (owners.size === 0) {
    console.log("\nno source maps: run without --skip-build to see what is in it");
    return;
  }
  console.log("\nWhat is in it (packages and app files, largest first)");
  for (const [owner, bytes] of [...owners]
    .sort((a, b) => b[1] - a[1])
    .slice(0, options.top))
    console.log(`  ${(bytes / 1024).toFixed(1).padStart(8)} kB  ${owner}`);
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
