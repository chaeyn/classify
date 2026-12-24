#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync, ftruncateSync, writeSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./bench-desktop.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const classifyBin = path.join(root, "apps", "server", "dist", "cli", "bin.js");
const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function serverEnv(world) {
  return {
    PATH: process.env.PATH ?? "",
    HOME: world.serverHome,
    MARU_HOME: world.dataDir,
    CREDENTIALS_DIRECTORY: world.credentials,
    TMUX_TMPDIR: world.serverHome,
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    LANG: "en_US.UTF-8",
  };
}

async function startDaemon(world) {
  const port = await freePort();
  const child = spawn(process.execPath, [classifyBin, "serve", "--port", String(port)], {
    env: serverEnv(world),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += String(chunk)));
  child.stderr.on("data", (chunk) => (output += String(chunk)));
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`classify serve exited:\n${output}`);
    if (output.includes('"event":"listening"')) {
      return {
        url: `ws://127.0.0.1:${String(port)}`,
        pid: child.pid,
        close: async () => {
          if (child.exitCode !== null) return;
          child.kill("SIGTERM");
          await Promise.race([new Promise((resolve) => child.once("exit", resolve)), sleep(5000).then(() => child.kill("SIGKILL"))]);
        },
      };
    }
    await sleep(50);
  }
  child.kill("SIGKILL");
  throw new Error(`classify serve did not start listening:\n${output}`);
}

function pairingCode(world) {
  const paired = spawnSync(process.execPath, [classifyBin, "device", "pair", "bench-box"], {
    env: serverEnv(world),
    encoding: "utf8",
  });
  const code = /^code: (\S+)$/m.exec(paired.stdout)?.[1];
  if (!code) throw new Error(`no pairing code\n${paired.stderr}`);
  return code;
}

function status(pid) {
  const text = readFileSync(`/proc/${String(pid)}/status`, "utf8");
  const kib = (name) => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(text)?.[1] ?? 0) * 1024;
  return { rss: kib("VmRSS"), hwm: kib("VmHWM") };
}

function sparseFile(file, size) {
  const fd = openSync(file, "w");
  try {
    ftruncateSync(fd, size);
    const stamp = Buffer.from(`classify upload bench ${String(Date.now())}\n`);
    for (let at = 0; at < size; at += 64 * MIB) writeSync(fd, stamp, 0, stamp.length, at);
  } finally {
    closeSync(fd);
  }
}

function startUpload(file, upload) {
  window.__benchProgress = null;
  return window.classify.assistant.upload(
    { upload, source: { kind: "path", path: file, mimeType: "application/octet-stream" } },
    (progress) => {
      window.__benchProgress = progress;
    },
  );
}

function lastProgress() {
  return window.__benchProgress;
}

function mediaTmpFiles(dataDir) {
  try {
    return readdirSync(path.join(dataDir, "media", "tmp"));
  } catch {
    return [];
  }
}

function mib(bytes) {
  return `${(bytes / MIB).toFixed(0)} MiB`;
}

export async function run({ size = GIB, keep = false } = {}) {
  const base = mkdtempSync(path.join(tmpdir(), "classify-upload-"));
  const world = {
    serverHome: path.join(base, "server-home"),
    dataDir: path.join(base, "data"),
    credentials: path.join(base, "cred"),
    appHome: path.join(base, "app-home"),
  };
  for (const dir of [world.serverHome, world.credentials, world.appHome]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(world.credentials, "maru-sealing-key"), Buffer.alloc(32, 7));
  const file = path.join(base, "big.bin");
  sparseFile(file, size);
  let daemon = null;
  let app = null;
  try {
    daemon = await startDaemon(world);
    app = await launch({ fake: false, home: world.appHome });
    const paired = await app.cdp.evaluate(
      (url, code) => window.classify.connection.classifyServer.pair({ url, code }),
      daemon.url,
      pairingCode(world),
    );
    if (!paired.ok) throw new Error(`pairing failed: ${paired.error}`);
    await sleep(3000);
    const before = { main: status(app.pid), server: status(daemon.pid) };
    const upload = crypto.randomUUID();
    let peakMain = 0;
    let peakServer = 0;
    const sampler = setInterval(() => {
      try {
        peakMain = Math.max(peakMain, status(app.pid).rss);
        peakServer = Math.max(peakServer, status(daemon.pid).rss);
      } catch {}
    }, 50);
    const started = performance.now();
    const result = await app.cdp.evaluate(startUpload, file, upload);
    const seconds = (performance.now() - started) / 1000;
    clearInterval(sampler);
    const progress = await app.cdp.evaluate(lastProgress);
    const after = { main: status(app.pid), server: status(daemon.pid) };
    if (!result.ok) throw new Error(`upload failed: ${result.error}`);
    const lines = [
      `file: ${mib(size)} (sparse), uploaded in ${seconds.toFixed(1)} s as media ${result.attachment.media.slice(0, 12)}`,
      `last progress event: ${progress ? `${mib(progress.sent)} of ${mib(progress.total)}` : "none"}`,
      `main RSS: before ${mib(before.main.rss)}, sampled peak during upload ${mib(peakMain)}, VmHWM ${mib(before.main.hwm)} -> ${mib(after.main.hwm)}`,
      `server RSS: before ${mib(before.server.rss)}, sampled peak during upload ${mib(peakServer)}, VmHWM ${mib(before.server.hwm)} -> ${mib(after.server.hwm)}`,
      `media/tmp after upload: ${String(mediaTmpFiles(world.dataDir).length)} files`,
    ];
    return lines;
  } finally {
    await app?.close();
    await daemon?.close();
    if (keep) console.log(`kept ${base}`);
    else rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const sizeArg = args.find((arg) => arg.startsWith("--mib="));
  const size = sizeArg ? Number(sizeArg.slice(6)) * MIB : GIB;
  const lines = await run({ size, keep: args.includes("--keep") });
  console.log(lines.join("\n"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
