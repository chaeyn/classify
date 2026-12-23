#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { SourceMap } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  benchReplies,
  launch,
  loadServerFakes,
  pageReady,
  scrollThread,
  sendFromComposer,
  sendThroughBridge,
  SERVER_BOTS,
  switchBot,
  waitForStreamEnd,
  withServer,
} from "./bench-desktop.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appDir = path.join(root, "apps", "desktop");
const SCENARIOS = ["stream", "long-stream", "switch", "scroll", "idle"];

/** @param {string[]} argv */
export function parseArgs(argv) {
  const options = {
    scenario: "stream",
    messages: 600,
    top: 25,
    out: null,
    profile: null,
    callers: null,
    counts: false,
    skipBuild: false,
  };
  const whole = (value, name) => {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1)
      throw new Error(`${name} needs a positive whole number`);
    return number;
  };
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at];
    if (arg === "--skip-build") options.skipBuild = true;
    else if (arg === "--counts") options.counts = true;
    else if (arg === "--scenario") {
      const scenario = argv[++at];
      if (!SCENARIOS.includes(scenario))
        throw new Error(`--scenario is one of ${SCENARIOS.join(", ")}`);
      options.scenario = scenario;
    } else if (arg === "--messages")
      options.messages = whole(argv[++at], "--messages");
    else if (arg === "--top") options.top = whole(argv[++at], "--top");
    else if (arg === "--out") options.out = argv[++at] ?? null;
    else if (arg === "--profile") options.profile = argv[++at] ?? null;
    else if (arg === "--callers") options.callers = argv[++at] ?? null;
    else throw new Error(`unknown option ${arg}`);
  }
  return options;
}

/**
 * @param {{ nodes: { id: number, children?: number[], callFrame: { functionName: string, url: string, lineNumber: number, columnNumber: number } }[], samples: number[], timeDeltas: number[] }} profile
 * @param {(frame: { functionName: string, url: string, lineNumber: number, columnNumber: number }) => { name: string, file: string, line: number }} locate
 */
export function selfTimes(profile, locate) {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const parents = new Map();
  for (const node of profile.nodes)
    for (const child of node.children ?? []) parents.set(child, node.id);
  const keys = new Map();
  const keyOf = (id) => {
    if (!keys.has(id)) {
      const where = locate(nodes.get(id).callFrame);
      keys.set(id, {
        file: where.file,
        label: `${where.name} ${where.file}:${where.line}`,
      });
    }
    return keys.get(id);
  };
  const byFunction = new Map();
  const byFile = new Map();
  const inclusive = new Map();
  let total = 0;
  profile.samples.forEach((id, index) => {
    const ms = (profile.timeDeltas[index] ?? 0) / 1000;
    if (!nodes.has(id) || ms <= 0) return;
    total += ms;
    const own = keyOf(id);
    byFunction.set(own.label, (byFunction.get(own.label) ?? 0) + ms);
    byFile.set(own.file, (byFile.get(own.file) ?? 0) + ms);
    const seen = new Set();
    for (let at = id; at !== undefined; at = parents.get(at)) {
      const { label } = keyOf(at);
      if (seen.has(label)) continue;
      seen.add(label);
      inclusive.set(label, (inclusive.get(label) ?? 0) + ms);
    }
  });
  const sorted = (map) => [...map].sort((a, b) => b[1] - a[1]);
  return {
    total,
    functions: sorted(byFunction),
    files: sorted(byFile),
    inclusive: sorted(inclusive),
  };
}

/**
 * @param {Parameters<typeof selfTimes>[0]} profile
 * @param {Parameters<typeof selfTimes>[1]} locate
 * @param {string} name
 */
export function callersOf(profile, locate, name, depth = 5) {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const parents = new Map();
  for (const node of profile.nodes)
    for (const child of node.children ?? []) parents.set(child, node.id);
  const stacks = new Map();
  profile.samples.forEach((id, index) => {
    const ms = (profile.timeDeltas[index] ?? 0) / 1000;
    if (!nodes.has(id) || ms <= 0) return;
    const path_ = [];
    let found = false;
    for (let at = id; at !== undefined; at = parents.get(at)) {
      const where = locate(nodes.get(at).callFrame);
      if (!found && where.name !== name) continue;
      if (!found) {
        found = true;
        continue;
      }
      if (where.file.startsWith("(")) continue;
      path_.push(`${where.name} ${where.file}:${where.line}`);
      if (path_.length === depth) break;
    }
    if (!found) return;
    const key = path_.join(" < ") || "(no caller)";
    stacks.set(key, (stacks.get(key) ?? 0) + ms);
  });
  return [...stacks].sort((a, b) => b[1] - a[1]);
}

/**
 * @param {{ url: string, functions: { functionName: string, ranges: { startOffset: number, count: number }[] }[] }[]} coverage
 * @param {(url: string) => string | null} sourceOf
 * @param {Parameters<typeof selfTimes>[1]} locate
 */
export function callCounts(coverage, sourceOf, locate) {
  const counts = new Map();
  for (const script of coverage) {
    const called = script.functions.filter(
      (entry) => entry.functionName && (entry.ranges[0]?.count ?? 0) > 0,
    );
    if (called.length === 0) continue;
    const source = sourceOf(script.url);
    if (source === null) continue;
    const lineStarts = [0];
    for (let at = source.indexOf("\n"); at >= 0; at = source.indexOf("\n", at + 1))
      lineStarts.push(at + 1);
    const position = (offset) => {
      let low = 0;
      let high = lineStarts.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (lineStarts[middle] <= offset) low = middle;
        else high = middle - 1;
      }
      return { lineNumber: low, columnNumber: offset - lineStarts[low] };
    };
    for (const entry of called) {
      const range = entry.ranges[0];
      const where = locate({
        functionName: entry.functionName,
        url: script.url,
        ...position(range.startOffset),
      });
      const key = `${where.name} ${where.file}:${where.line}`;
      counts.set(key, (counts.get(key) ?? 0) + range.count);
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1]);
}

export function sourceLocator(assetsDir) {
  const maps = new Map();
  const mapOf = (url) => {
    if (maps.has(url)) return maps.get(url);
    let map = null;
    try {
      const file = `${fileURLToPath(url)}.map`;
      if (file.startsWith(assetsDir) && existsSync(file))
        map = new SourceMap(JSON.parse(readFileSync(file, "utf8")));
    } catch {}
    maps.set(url, map);
    return map;
  };
  return (frame) => {
    const name = frame.functionName || "(anonymous)";
    if (!frame.url) return { name, file: `(${name})`, line: 0 };
    const map = frame.url.startsWith("file:") ? mapOf(frame.url) : null;
    const origin = map?.findOrigin(frame.lineNumber + 1, frame.columnNumber + 1);
    if (origin && "fileName" in origin && origin.fileName) {
      const file = origin.fileName
        .replace(/^.*\/node_modules\//, "node_modules/")
        .replace(/^(?:\.\.\/)+/, "");
      return { name: origin.name || name, file, line: origin.lineNumber };
    }
    return {
      name,
      file: path.basename(frame.url.split("?")[0]),
      line: frame.lineNumber + 1,
    };
  };
}

function threadComplete() {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const check = () => {
      if (performance.getEntriesByName("classify:thread-complete").length > 0)
        requestAnimationFrame(() => resolve(true));
      else if (performance.now() - start > 60_000)
        reject(new Error("the thread never finished mounting"));
      else setTimeout(check, 20);
    };
    check();
  });
}

async function runScenario(scenario, cdp) {
  const mac = process.platform === "darwin";
  if (scenario === "stream" || scenario === "long-stream") {
    const send =
      scenario === "stream"
        ? await sendFromComposer(cdp)
        : await sendThroughBridge(`agent:${SERVER_BOTS[0].id}:main`)(cdp);
    return async () => {
      await send();
      await cdp.evaluate(waitForStreamEnd);
    };
  }
  if (scenario === "switch")
    return async () => {
      for (let round = 0; round < 10; round += 1) {
        await cdp.evaluate(switchBot, 2, mac, false);
        await cdp.evaluate(switchBot, 1, mac, true);
      }
    };
  if (scenario === "scroll")
    return async () => {
      await cdp.evaluate(scrollThread, 60);
    };
  return () => new Promise((resolve) => setTimeout(resolve, 5000));
}

function needsXvfb() {
  return (
    process.platform === "linux" &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY
  );
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  let profile;
  let coverage = null;
  if (options.profile) {
    profile = JSON.parse(readFileSync(options.profile, "utf8"));
  } else {
    if (needsXvfb()) {
      const result = spawnSync(
        "xvfb-run",
        [
          "-a",
          "-s",
          "-screen 0 1440x900x24",
          process.execPath,
          ...process.execArgv,
          ...process.argv.slice(1),
        ],
        { stdio: "inherit" },
      );
      process.exit(result.status ?? 1);
    }
    if (!options.skipBuild) {
      console.log("==> building apps/desktop with source maps");
      const build = spawnSync(
        "npm",
        ["run", "build", "-w", "@chaeyn/classify-desktop", "--", "--sourcemap"],
        { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
      );
      if (build.status) process.exit(build.status);
    }
    ({ profile, coverage } = await recordScenario(options));
  }
  report(options, profile, coverage);
}

async function recordScenario(options) {
  if (options.scenario !== "long-stream")
    return record(options, { messages: options.messages });
  const fakes = await loadServerFakes();
  return withServer(
    fakes,
    options.messages,
    (server) => record(options, { messages: options.messages, ...server }),
    [benchReplies(fakes.text).longest],
  );
}

async function record(options, launchOptions) {
  let profile = null;
  let coverage = null;
  const app = await launch(launchOptions);
  try {
    const { cdp } = app;
    await cdp.evaluate(pageReady);
    await cdp.evaluate(threadComplete);
    const run = await runScenario(options.scenario, cdp);
    await cdp.send("Profiler.enable");
    if (options.counts) {
      await cdp.send("Profiler.startPreciseCoverage", {
        callCount: true,
        detailed: false,
      });
      await cdp.send("Profiler.takePreciseCoverage");
      await run();
      const { result } = await cdp.send("Profiler.takePreciseCoverage");
      coverage = result;
    } else {
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
      await cdp.send("Profiler.start");
      await run();
      ({ profile } = await cdp.send("Profiler.stop"));
    }
  } finally {
    await app.close();
  }
  return { profile, coverage };
}

function report(options, profile, coverage) {
  if (options.out && profile) {
    writeFileSync(options.out, JSON.stringify(profile));
    console.log(`wrote ${options.out}`);
  }
  const locate = sourceLocator(path.join(appDir, "out", "renderer", "assets"));
  if (coverage) {
    const sourceOf = (url) => {
      try {
        return url.startsWith("file:")
          ? readFileSync(fileURLToPath(url.split("?")[0]), "utf8")
          : null;
      } catch {
        return null;
      }
    };
    const counts = callCounts(coverage, sourceOf, locate);
    const print = (title, rows) => {
      console.log(`\n${title}`);
      for (const [name, count] of rows.slice(0, options.top))
        console.log(`  ${String(count).padStart(8)}  ${name}`);
    };
    console.log(
      `\nCall counts: ${options.scenario}, ${options.messages}-message thread`,
    );
    print(
      "Components (functions in .tsx files named like a component)",
      counts.filter(([name]) => /^[A-Z]\w* src\/.*\.tsx:/.test(name)),
    );
    print(
      "Other app functions",
      counts.filter(
        ([name]) => / src\//.test(name) && !/^[A-Z]\w* src\/.*\.tsx:/.test(name),
      ),
    );
    return;
  }
  const { total, functions, files, inclusive } = selfTimes(profile, locate);
  const row = ([name, ms]) =>
    `  ${ms.toFixed(0).padStart(7)} ms ${((ms / total) * 100).toFixed(1).padStart(5)} %  ${name}`;
  if (options.callers) {
    console.log(`\nCallers of ${options.callers}, nearest first`);
    for (const entry of callersOf(profile, locate, options.callers).slice(
      0,
      options.top,
    ))
      console.log(row(entry));
    return;
  }
  console.log(
    `\nCPU profile: ${options.scenario}, ${options.messages}-message thread, ${total.toFixed(0)} ms sampled`,
  );
  console.log("\nSelf time by source file");
  for (const entry of files.slice(0, options.top)) console.log(row(entry));
  console.log("\nSelf time by function");
  for (const entry of functions.slice(0, options.top)) console.log(row(entry));
  console.log("\nTime in app functions, with everything they call");
  for (const entry of inclusive
    .filter(([label]) => / src\//.test(label))
    .slice(0, options.top))
    console.log(row(entry));
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
