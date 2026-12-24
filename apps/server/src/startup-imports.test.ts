import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { freePort } from "./daemon/temp-home.test-util.js";

const serverSrc = dirname(fileURLToPath(import.meta.url));
const bin = join(serverSrc, "cli/bin.ts");

const HEAVY: readonly { readonly name: string; readonly marker: string }[] = [
  { name: "@modelcontextprotocol/client", marker: "/node_modules/@modelcontextprotocol/client/" },
  { name: "@modelcontextprotocol/server", marker: "/node_modules/@modelcontextprotocol/server/" },
  { name: "yjs", marker: "/node_modules/yjs/" },
  { name: "@xterm/headless", marker: "/node_modules/@xterm/headless/" },
  { name: "yaml", marker: "/node_modules/yaml/" },
];

const HOOK = `import { appendFileSync, existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const log = process.env.CLASSIFY_IMPORT_LOG;
function record(url) {
  appendFileSync(log, url + "\\n");
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      const resolved = nextResolve(specifier, context);
      record(resolved.url);
      return resolved;
    } catch (error) {
      if (!specifier.startsWith(".") || !specifier.endsWith(".js") || context.parentURL === undefined) throw error;
      const candidate = new URL(specifier.replace(/\\.js$/, ".ts"), context.parentURL);
      if (candidate.protocol !== "file:" || !existsSync(fileURLToPath(candidate))) throw error;
      const resolved = nextResolve(candidate.href, context);
      record(resolved.url);
      return resolved;
    }
  },
});
`;

const dirs: string[] = [];
const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function waitForListening(child: ChildProcess, read: () => string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`the daemon exited early\n${read()}`);
    if (read().includes('"event":"listening"')) return;
    await sleep(20);
  }
  throw new Error(`the daemon did not listen\n${read()}`);
}

it(
  "does not resolve the heavy packages before the first request",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "classify-startup-imports-"));
    dirs.push(dir);
    const home = join(dir, "home");
    const dataDir = join(home, "maru");
    const credentials = join(dir, "credentials");
    const hookPath = join(dir, "hook.mjs");
    const logPath = join(dir, "resolved.log");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(credentials, { recursive: true });
    writeFileSync(join(credentials, "maru-sealing-key"), Buffer.alloc(32, 7));
    writeFileSync(hookPath, HOOK);
    writeFileSync(logPath, "");
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: home,
      MARU_HOME: dataDir,
      TMPDIR: tmpdir(),
      TMUX_TMPDIR: home,
      LANG: process.env.LANG ?? "C.UTF-8",
      CREDENTIALS_DIRECTORY: credentials,
      CLASSIFY_IMPORT_LOG: logPath,
    };
    const port = await freePort();
    const child = spawn(process.execPath, ["--import", hookPath, bin, "serve", "--port", String(port)], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    await waitForListening(child, () => stderr, 30_000);
    const hmr = await fetch(`http://127.0.0.1:${String(port)}/healthz`);
    expect(hmr.status).toBe(200);
    const resolved = readFileSync(logPath, "utf8").split("\n").filter((line) => line.length > 0);
    expect(resolved.length).toBeGreaterThan(20);
    const loaded = HEAVY.filter((pkg) => resolved.some((url) => url.includes(pkg.marker))).map((pkg) => pkg.name);
    expect(loaded).toEqual([]);
    child.kill("SIGTERM");
  },
  60_000,
);

it("fails when a heavy package is resolved at startup", async () => {
  const dir = mkdtempSync(join(tmpdir(), "classify-startup-imports-probe-"));
  dirs.push(dir);
  const logPath = join(dir, "resolved.log");
  const hookPath = join(dir, "hook.mjs");
  writeFileSync(hookPath, HOOK);
  writeFileSync(logPath, "");
  const child = spawn(process.execPath, ["--import", hookPath, "--input-type=module", "-e", 'import "yaml";'], {
    cwd: serverSrc,
    env: { PATH: process.env.PATH ?? "", CLASSIFY_IMPORT_LOG: logPath },
    stdio: "ignore",
  });
  children.push(child);
  await new Promise<void>((done) => {
    child.once("exit", () => {
      done();
    });
  });
  const resolved = readFileSync(logPath, "utf8").split("\n").filter((line) => line.length > 0);
  const loaded = HEAVY.filter((pkg) => resolved.some((url) => url.includes(pkg.marker))).map((pkg) => pkg.name);
  expect(loaded).toEqual(["yaml"]);
  expect(readdirSync(dir)).toContain("hook.mjs");
});

