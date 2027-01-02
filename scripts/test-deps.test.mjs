import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { indirectDependencies, testsAffectedIndirectly } from "./test-deps.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(files) {
  const root = mkdtempSync(path.join(tmpdir(), "classify-test-deps-"));
  dirs.push(root);
  for (const [file, text] of Object.entries(files)) {
    const full = path.join(root, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return root;
}

const SPAWN_BIN = `import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, "cli/bin.ts");
spawn(process.execPath, [bin], { stdio: "ignore" });
`;

const SERVER_FILES = {
  "apps/server/src/cli/bin.ts": `import { run } from "./run.js";\nvoid run;\n`,
  "apps/server/src/cli/run.ts": `import { a } from "../a.js";\nexport const run = async () => { void a; await import("../lazy.js"); };\n`,
  "apps/server/src/a.ts": "export const a = 1;\n",
  "apps/server/src/lazy.ts": "export const lazy = 2;\n",
  "apps/server/src/unrelated.ts": "export const unrelated = 3;\n",
  "apps/server/src/startup.test.ts": SPAWN_BIN,
};

test("a spawned entry covers its static and dynamic import graph", () => {
  const root = fixture(SERVER_FILES);
  const tests = ["apps/server/src/startup.test.ts"];
  assert.deepEqual(indirectDependencies(root, tests[0]), [
    "apps/server/src/a.ts",
    "apps/server/src/cli/bin.ts",
    "apps/server/src/cli/run.ts",
    "apps/server/src/lazy.ts",
  ]);
  assert.deepEqual(testsAffectedIndirectly(root, ["apps/server/src/lazy.ts"], tests), tests);
  assert.deepEqual(testsAffectedIndirectly(root, ["apps/server/src/a.ts"], tests), tests);
  assert.deepEqual(testsAffectedIndirectly(root, ["apps/server/src/unrelated.ts"], tests), []);
});

test("a newly added spawned test is selected without registration", () => {
  const root = fixture({
    ...SERVER_FILES,
    "apps/server/src/probe.test.ts": `import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
execFileSync(process.execPath, [join(here, "cli/bin.ts")]);
`,
  });
  const tests = ["apps/server/src/startup.test.ts", "apps/server/src/probe.test.ts"];
  assert.deepEqual(testsAffectedIndirectly(root, ["apps/server/src/lazy.ts"], tests), [
    "apps/server/src/probe.test.ts",
    "apps/server/src/startup.test.ts",
  ]);
});

test("a spawned dist entry maps to its source", () => {
  const root = fixture({
    ...SERVER_FILES,
    "apps/server/src/acceptance.test.ts": `import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
spawn(process.execPath, [join(here, "../dist/cli/bin.js")]);
`,
  });
  assert.deepEqual(testsAffectedIndirectly(root, ["apps/server/src/cli/run.ts"], ["apps/server/src/acceptance.test.ts"]), [
    "apps/server/src/acceptance.test.ts",
  ]);
});

test("a file read and a dynamic require select the test", () => {
  const root = fixture({
    "scripts/install.sh": "#!/bin/sh\n",
    "apps/desktop/scripts/after-pack.cjs": "module.exports = {};\n",
    "apps/desktop/src/main/install-sync.test.ts": `import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
readFileSync(resolve(here, "../../../../scripts/install.sh"), "utf8");
`,
    "apps/desktop/src/main/after-pack.test.ts": `import { createRequire } from "node:module";

createRequire(import.meta.url)("../../scripts/after-pack.cjs");
`,
  });
  const tests = ["apps/desktop/src/main/install-sync.test.ts", "apps/desktop/src/main/after-pack.test.ts"];
  assert.deepEqual(testsAffectedIndirectly(root, ["scripts/install.sh"], tests), ["apps/desktop/src/main/install-sync.test.ts"]);
  assert.deepEqual(testsAffectedIndirectly(root, ["apps/desktop/scripts/after-pack.cjs"], tests), [
    "apps/desktop/src/main/after-pack.test.ts",
  ]);
});

test("a spawn whose cwd is a repository directory covers that directory", () => {
  const root = fixture({
    "workers/relay/src/index.ts": "export default {};\n",
    "workers/relay/wrangler.jsonc": `{ "main": "src/index.ts" }\n`,
    "workers/relay/src/relay.test.ts": `import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const workerDir = join(dirname(fileURLToPath(import.meta.url)), "..");
spawn(process.execPath, ["wrangler.js"], { cwd: workerDir });
`,
  });
  const tests = ["workers/relay/src/relay.test.ts"];
  assert.deepEqual(testsAffectedIndirectly(root, ["workers/relay/src/index.ts"], tests), tests);
  assert.deepEqual(testsAffectedIndirectly(root, ["workers/relay/wrangler.jsonc"], tests), tests);
  assert.deepEqual(testsAffectedIndirectly(root, ["workers/google-mcp/src/index.ts"], tests), []);
});

test("a join with an unknown middle segment does not link unrelated files", () => {
  const root = fixture({
    "packages/demo/package.json": `{ "name": "@example/demo" }\n`,
    "packages/demo/src/index.ts": "export {};\n",
    "apps/server/src/index.ts": "export {};\n",
    "packages/demo/src/read.test.ts": `import { readdirSync } from "node:fs";
import { join } from "node:path";

for (const name of readdirSync(".")) join("packages", name, "src", "index.ts");
`,
  });
  assert.deepEqual(testsAffectedIndirectly(root, ["apps/server/src/index.ts"], ["packages/demo/src/read.test.ts"]), []);
});

test("server startup import tests cover the server startup graph", () => {
  const tests = [
    "apps/server/src/cli/startup-imports.test.ts",
    "apps/server/src/providers/agent/mcp-stdio.test.ts",
    "apps/server/src/startup-imports.test.ts",
  ];
  assert.deepEqual(testsAffectedIndirectly(repoRoot, ["apps/server/src/engines/dsh.ts"], tests), [
    "apps/server/src/cli/startup-imports.test.ts",
    "apps/server/src/startup-imports.test.ts",
  ]);
});

test("an imported helper and a template path select the spawned worker", () => {
  const root = fixture({
    "apps/server/src/voice/resident.ts": `import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
export function workerScript(name: string): string {
  const here = fileURLToPath(import.meta.url);
  return join(dirname(here), \`\${name}\${here.endsWith(".ts") ? ".ts" : ".js"}\`);
}
`,
    "apps/server/src/voice/canora-worker.ts": "export const worker = 1;\n",
    "apps/server/src/voice/canora.ts": `import { workerScript } from "./resident.js";
export const script = workerScript("canora-worker");
`,
    "apps/server/src/voice/canora.test.ts": `import { script } from "./canora.js";
void script;
`,
  });
  const tests = ["apps/server/src/voice/canora.test.ts"];
  assert.deepEqual(testsAffectedIndirectly(root, ["apps/server/src/voice/canora-worker.ts"], tests), tests);
  assert.deepEqual(testsAffectedIndirectly(root, ["apps/server/src/voice/resident.ts"], tests), []);
});

test("a default-parameter helper and its template path select the test", () => {
  const root = fixture({
    "apps/server/src/providers/agent/mcp-config.ts": `import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
export function mcpStdioScriptPath(moduleUrl: string = import.meta.url): string {
  const here = fileURLToPath(moduleUrl);
  const ext = here.endsWith(".ts") ? ".ts" : ".js";
  return join(dirname(here), \`mcp-stdio\${ext}\`);
}
`,
    "apps/server/src/providers/agent/mcp-stdio.ts": "export const mcp = 1;\n",
    "apps/server/src/providers/agent/mcp-config.test.ts": `import { mcpStdioScriptPath } from "./mcp-config.js";
void mcpStdioScriptPath();
`,
  });
  const tests = ["apps/server/src/providers/agent/mcp-config.test.ts"];
  assert.deepEqual(testsAffectedIndirectly(root, ["apps/server/src/providers/agent/mcp-stdio.ts"], tests), tests);
});

test("a local helper building a Python asset path selects the test", () => {
  const root = fixture({
    "apps/server/src/voice/gpu-tts.ts": `import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
function workerAsset(name: string): string {
  return join(dirname(fileURLToPath(import.meta.url)), name);
}
export const worker = workerAsset("gpu-tts-worker.py");
`,
    "apps/server/src/voice/gpu-tts-worker.py": "",
    "apps/server/src/voice/gpu-tts.test.ts": `import { worker } from "./gpu-tts.js";
void worker;
`,
  });
  const tests = ["apps/server/src/voice/gpu-tts.test.ts"];
  assert.deepEqual(testsAffectedIndirectly(root, ["apps/server/src/voice/gpu-tts-worker.py"], tests), tests);
});

test("a test helper module carries its path references to the test", () => {
  const root = fixture({
    "apps/server/src/voice/canora-worker.ts": "export const worker = 1;\n",
    "apps/server/src/voice/voice-stubs.test-util.ts": `import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
export const script = join(dirname(fileURLToPath(import.meta.url)), "canora-worker.ts");
`,
    "apps/server/src/voice/canora.test.ts": `import { script } from "./voice-stubs.test-util.js";
void script;
`,
  });
  const tests = ["apps/server/src/voice/canora.test.ts"];
  assert.deepEqual(testsAffectedIndirectly(root, ["apps/server/src/voice/canora-worker.ts"], tests), tests);
});

test("a project global setup helper selects every test in the project", () => {
  const root = fixture({
    "apps/server/vitest.config.ts": `export default { test: { globalSetup: ["./src/test/sweep.global.ts"] } };\n`,
    "apps/server/src/test/sweep.global.ts": `import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
export function setup(): void {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
  execFileSync(process.execPath, [resolve(root, "scripts/sweep-test-processes.mjs")]);
}
`,
    "scripts/sweep-test-processes.mjs": "",
    "apps/server/src/plain.test.ts": `import { expect } from "vitest";
void expect;
`,
  });
  const tests = ["apps/server/src/plain.test.ts"];
  assert.deepEqual(testsAffectedIndirectly(root, ["scripts/sweep-test-processes.mjs"], tests), tests);
});

test("voice worker helpers and the MCP template path reach the real tests", () => {
  const tests = [
    "apps/server/src/providers/agent/mcp-config.test.ts",
    "apps/server/src/voice/canora.test.ts",
    "apps/server/src/voice/gpu-tts.test.ts",
  ];
  assert.deepEqual(testsAffectedIndirectly(repoRoot, ["apps/server/src/voice/canora-worker.ts"], tests), [
    "apps/server/src/voice/canora.test.ts",
    "apps/server/src/voice/gpu-tts.test.ts",
  ]);
  assert.deepEqual(testsAffectedIndirectly(repoRoot, ["apps/server/src/voice/gpu-tts-worker.py"], tests), [
    "apps/server/src/voice/canora.test.ts",
    "apps/server/src/voice/gpu-tts.test.ts",
  ]);
  assert.deepEqual(testsAffectedIndirectly(repoRoot, ["apps/server/src/providers/agent/mcp-stdio.ts"], tests), [
    "apps/server/src/providers/agent/mcp-config.test.ts",
  ]);
  assert.deepEqual(testsAffectedIndirectly(repoRoot, ["apps/server/src/voice/gpu-tts-requirements.txt"], ["apps/server/src/voice/gpu-runtime.test.ts"]), [
    "apps/server/src/voice/gpu-runtime.test.ts",
  ]);
});
