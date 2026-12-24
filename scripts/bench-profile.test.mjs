import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  callCounts,
  callersOf,
  parseArgs,
  selfTimes,
  sourceLocator,
} from "./bench-profile.mjs";

test("parseArgs reads the options and keeps the defaults", () => {
  assert.deepEqual(parseArgs([]), {
    scenario: "stream",
    messages: 600,
    top: 25,
    out: null,
    profile: null,
    callers: null,
    counts: false,
    skipBuild: false,
  });
  assert.deepEqual(
    parseArgs([
      "--scenario",
      "switch",
      "--messages",
      "50",
      "--top",
      "5",
      "--out",
      "a.cpuprofile",
      "--counts",
      "--skip-build",
    ]),
    {
      scenario: "switch",
      messages: 50,
      top: 5,
      out: "a.cpuprofile",
      profile: null,
      callers: null,
      counts: true,
      skipBuild: true,
    },
  );
});

test("parseArgs rejects bad input", () => {
  assert.throws(() => parseArgs(["--scenario", "fly"]), /is one of/);
  assert.throws(() => parseArgs(["--top", "0"]), /positive whole number/);
  assert.throws(() => parseArgs(["--fast"]), /unknown option/);
});

const frame = (functionName, url, lineNumber = 0, columnNumber = 0) => ({
  functionName,
  url,
  lineNumber,
  columnNumber,
});

test("selfTimes adds up sample time by function and by file", () => {
  const profile = {
    nodes: [
      {
        id: 1,
        children: [2, 3],
        callFrame: frame("render", "file:///app/a.js", 9),
      },
      { id: 2, callFrame: frame("parse", "file:///app/b.js", 4) },
      { id: 3, callFrame: frame("", "file:///app/a.js", 20) },
    ],
    samples: [1, 2, 1, 3, 9],
    timeDeltas: [1000, 2000, 3000, 500, 700],
  };
  const result = selfTimes(profile, (at) => ({
    name: at.functionName || "(anonymous)",
    file: path.basename(at.url),
    line: at.lineNumber + 1,
  }));
  assert.equal(result.total, 6.5);
  assert.deepEqual(result.files, [
    ["a.js", 4.5],
    ["b.js", 2],
  ]);
  assert.deepEqual(result.functions, [
    ["render a.js:10", 4],
    ["parse b.js:5", 2],
    ["(anonymous) a.js:21", 0.5],
  ]);
  assert.deepEqual(result.inclusive, [
    ["render a.js:10", 6.5],
    ["parse b.js:5", 2],
    ["(anonymous) a.js:21", 0.5],
  ]);
});

test("sourceLocator maps a frame back to its source file", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "classify-bench-profile-"));
  try {
    const bundle = path.join(dir, "index.js");
    writeFileSync(
      `${bundle}.map`,
      JSON.stringify({
        version: 3,
        sources: ["../../../src/renderer/assistant/Thread.tsx"],
        names: ["Thread"],
        mappings: "AAAAA",
      }),
    );
    const locate = sourceLocator(dir);
    assert.deepEqual(locate(frame("a", pathToFileURL(bundle).href)), {
      name: "Thread",
      file: "src/renderer/assistant/Thread.tsx",
      line: 1,
    });
    assert.deepEqual(
      locate(frame("b", pathToFileURL(path.join(dir, "other.js")).href, 6)),
      { name: "b", file: "other.js", line: 7 },
    );
    assert.deepEqual(locate(frame("(garbage collector)", "")), {
      name: "(garbage collector)",
      file: "((garbage collector))",
      line: 0,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("callersOf lists the functions above a function", () => {
  const profile = {
    nodes: [
      { id: 1, children: [2], callFrame: frame("Row", "src/Row.tsx", 4) },
      { id: 2, children: [3], callFrame: frame("commit", "react.js") },
      { id: 3, children: [4], callFrame: frame("anchor", "src/anchor.ts", 8) },
      { id: 4, callFrame: frame("querySelector", "") },
      { id: 5, callFrame: frame("querySelector", "") },
    ],
    samples: [4, 4, 5, 3],
    timeDeltas: [1000, 500, 250, 4000],
  };
  const locate = (at) => ({
    name: at.functionName,
    file: at.url,
    line: at.lineNumber + 1,
  });
  assert.deepEqual(callersOf(profile, locate, "querySelector"), [
    ["anchor src/anchor.ts:9 < commit react.js:1 < Row src/Row.tsx:5", 1.5],
    ["(no caller)", 0.25],
  ]);
});

test("callCounts adds up how often each named function ran", () => {
  const source = "function Row() {}\nfunction helper() {}\n";
  const coverage = [
    {
      url: "file:///app.js",
      functions: [
        { functionName: "Row", ranges: [{ startOffset: 0, count: 3 }] },
        { functionName: "helper", ranges: [{ startOffset: 18, count: 2 }] },
        { functionName: "unused", ranges: [{ startOffset: 18, count: 0 }] },
        { functionName: "", ranges: [{ startOffset: 0, count: 9 }] },
      ],
    },
    {
      url: "file:///gone.js",
      functions: [{ functionName: "lost", ranges: [{ startOffset: 0, count: 1 }] }],
    },
  ];
  const locate = (frame) => ({
    name: frame.functionName,
    file: "src/app.tsx",
    line: frame.lineNumber + 1,
  });
  const sourceOf = (url) => (url.endsWith("app.js") ? source : null);
  assert.deepEqual(callCounts(coverage, sourceOf, locate), [
    ["Row src/app.tsx:1", 3],
    ["helper src/app.tsx:2", 2],
  ]);
});
