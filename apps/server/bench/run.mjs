#!/usr/bin/env node
import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";
import { startFakeModel } from "./fake-model.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, "..");
const bin = path.join(serverDir, "dist/cli/bin.js");

export const TARGETS = [
  { id: "cli", label: "maru CLI start", limitMs: 100, unit: "ms" },
  { id: "ready", label: "daemon ready", limitMs: 1000, unit: "ms" },
  { id: "idle", label: "idle memory", limitBytes: 150 * 1024 * 1024, unit: "MB" },
  { id: "send", label: "send to model request", limitMs: 100, unit: "ms" },
  { id: "stored", label: "stored per short turn", limitBytes: 5 * 1024, unit: "KB" },
];

const RUNS = 5;
const SHORT_TEXT = "A short question with no attachments.";
const REPLY = "Hi. The fake model answered.";

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

function tempDir(name) {
  return mkdtempSync(path.join(tmpdir(), `classify-bench-${name}-`));
}

function credentialsDir() {
  const dir = tempDir("cred");
  writeFileSync(path.join(dir, "maru-sealing-key"), Buffer.alloc(32, 7));
  return dir;
}

function cliEnv(home, dataDir, credentials) {
  return {
    PATH: process.env.PATH ?? "",
    HOME: home,
    MARU_HOME: dataDir,
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    LANG: process.env.LANG ?? "C.UTF-8",
    CREDENTIALS_DIRECTORY: credentials,
  };
}

function rpc(socketPath, method, params) {
  const body = JSON.stringify({ id: 1, method, params });
  return new Promise((resolve, reject) => {
    const call = request(
      { socketPath, path: "/rpc", method: "POST", headers: { "content-type": "application/json" } },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => {
          chunks.push(chunk);
        });
        response.on("end", () => {
          let frame;
          try {
            frame = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch (error) {
            reject(new Error(`the daemon answered ${method} with non-JSON`, { cause: error }));
            return;
          }
          if (frame.ok !== true) {
            reject(new Error(`${method} failed: ${frame.error?.code} ${frame.error?.message}`));
            return;
          }
          resolve(frame.result);
        });
      },
    );
    call.on("error", reject);
    call.end(body);
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => {
        resolve(port);
      });
    });
  });
}

async function startServe(env) {
  const port = await freePort();
  const child = spawn(process.execPath, [bin, "serve", "--port", String(port)], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state = { stderr: "", port: null, child };
  const read = (chunk) => {
    state.stderr += chunk;
    const match = /"event":"listening".*?"port":(\d+)/.exec(state.stderr);
    if (state.port === null && match !== null) state.port = Number(match[1]);
  };
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", read);
  return state;
}

async function waitForListening(state, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (state.port === null) {
    if (state.child.exitCode !== null) throw new Error(`the daemon exited early\n${state.stderr}`);
    if (Date.now() > deadline) throw new Error(`the daemon did not listen\n${state.stderr}`);
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  return state.port;
}

async function stopServe(state) {
  if (state.child.exitCode !== null) return;
  const exited = new Promise((resolve) => {
    state.child.once("exit", resolve);
  });
  state.child.kill("SIGTERM");
  const killer = setTimeout(() => {
    state.child.kill("SIGKILL");
  }, 5000);
  await exited;
  clearTimeout(killer);
}

function rssBytes(pid) {
  const status = readFileSync(`/proc/${String(pid)}/status`, "utf8");
  const match = /^VmRSS:\s+(\d+) kB$/m.exec(status);
  if (match === null) throw new Error("no VmRSS in /proc status");
  return Number(match[1]) * 1024;
}

function storedBytes(databasePath) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = db.prepare("SELECT sum(pgsize) AS bytes FROM dbstat").get();
    return Number(row.bytes);
  } finally {
    db.close();
  }
}

async function turnDone(socketPath, conversation, turn) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const page = await rpc(socketPath, "conversation.read", { conversation });
    const row = page.turns.find((item) => item.id === turn);
    if (row !== undefined && row.state !== "running" && row.state !== "queued") return row;
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  throw new Error(`turn ${turn} did not finish`);
}

async function conversationOf(socketPath, bot) {
  const listed = await rpc(socketPath, "bot.list", {});
  const found = listed.conversations.find((item) => item.bot === bot);
  if (found === undefined) throw new Error(`no conversation for ${bot}`);
  return found.id;
}

async function measureCliStart(env) {
  const samples = [];
  for (let run = 0; run < RUNS + 1; run += 1) {
    const started = performance.now();
    const result = spawnSync(process.execPath, [bin, "--help"], { env, encoding: "utf8" });
    const elapsed = performance.now() - started;
    if (result.status !== 0) throw new Error(`maru --help exited ${String(result.status)}\n${result.stderr}`);
    if (run > 0) samples.push(elapsed);
  }
  return median(samples);
}

async function measureReady(env) {
  const samples = [];
  for (let run = 0; run < RUNS + 1; run += 1) {
    const started = performance.now();
    const serve = await startServe(env);
    try {
      await waitForListening(serve);
      const elapsed = performance.now() - started;
      if (run > 0) samples.push(elapsed);
    } finally {
      await stopServe(serve);
    }
  }
  return median(samples);
}

function report(rows) {
  const width = Math.max(...rows.map((row) => row.label.length));
  const lines = ["", `targets (${String(process.platform)}, node ${process.version})`, ""];
  for (const row of rows) {
    const verdict = row.ok ? "pass" : "FAIL";
    lines.push(`  ${row.label.padEnd(width)}  ${row.measured.padEnd(12)} ${row.target.padEnd(14)} ${verdict}`);
  }
  lines.push("");
  process.stdout.write(`${lines.join("\n")}\n`);
  return rows.every((row) => row.ok);
}

async function main() {
  if (!existsSync(bin)) {
    throw new Error(`missing ${bin}. Run: npm run build -w @chaeyn/classify-server`);
  }

  const home = tempDir("home");
  const dataDir = path.join(home, "maru");
  const credentials = credentialsDir();
  const env = cliEnv(home, dataDir, credentials);
  mkdirSync(dataDir, { recursive: true });

  const rows = [];
  try {
    const cliMs = await measureCliStart(env);
    rows.push({
      label: TARGETS[0].label,
      measured: `${cliMs.toFixed(1)} ms`,
      target: "< 100 ms",
      ok: cliMs < TARGETS[0].limitMs,
    });

    const readyMs = await measureReady(env);
    rows.push({
      label: TARGETS[1].label,
      measured: `${readyMs.toFixed(1)} ms`,
      target: "< 1000 ms",
      ok: readyMs < TARGETS[1].limitMs,
    });

    const model = await startFakeModel();
    const serve = await startServe(env);
    try {
      const port = await waitForListening(serve);
      const socketPath = path.join(dataDir, "server.sock");

      await new Promise((resolve) => {
        setTimeout(resolve, 2000);
      });
      const idle = rssBytes(serve.child.pid);
      rows.push({
        label: TARGETS[2].label,
        measured: `${(idle / (1024 * 1024)).toFixed(1)} MB`,
        target: "< 150 MB",
        ok: idle < TARGETS[2].limitBytes,
      });

      await rpc(socketPath, "account.add", {
        kind: "api-key",
        id: "bench-account",
        label: "Bench",
        provider: "anthropic",
        apiKey: "bench-not-a-key",
        baseUrl: model.baseUrl,
      });
      await rpc(socketPath, "bot.create", {
        id: "bench-timing",
        name: "Timing",
        chain: [{ account: "bench-account", model: "fake-model" }],
      });
      const timingConversation = await conversationOf(socketPath, "bench-timing");

      const sendSamples = [];
      for (let run = 0; run < RUNS + 1; run += 1) {
        const before = model.requestCount();
        const started = performance.now();
        const sent = await rpc(socketPath, "conversation.send", {
          conversation: timingConversation,
          id: `timing-${String(run)}`,
          text: SHORT_TEXT,
        });
        while (model.requestCount() === before) {
          await new Promise((resolve) => {
            setTimeout(resolve, 1);
          });
        }
        const elapsed = model.lastArrival() - started;
        if (run > 0) sendSamples.push(elapsed);
        await turnDone(socketPath, timingConversation, sent.turn);
      }
      const sendMs = median(sendSamples);
      rows.push({
        label: TARGETS[3].label,
        measured: `${sendMs.toFixed(1)} ms`,
        target: "< 100 ms",
        ok: sendMs < TARGETS[3].limitMs,
      });

      await rpc(socketPath, "bot.create", {
        id: "bench-storage",
        name: "Storage",
        chain: [{ account: "bench-account", model: "fake-model" }],
      });
      const storageConversation = await conversationOf(socketPath, "bench-storage");
      const databasePath = path.join(dataDir, "maru.db");
      const beforeBytes = storedBytes(databasePath);
      for (let run = 0; run < RUNS; run += 1) {
        const sent = await rpc(socketPath, "conversation.send", {
          conversation: storageConversation,
          id: `storage-${String(run)}`,
          text: SHORT_TEXT,
        });
        await turnDone(socketPath, storageConversation, sent.turn);
      }
      const perTurn = (storedBytes(databasePath) - beforeBytes) / RUNS;
      rows.push({
        label: TARGETS[4].label,
        measured: `${(perTurn / 1024).toFixed(2)} KB`,
        target: "< 5 KB",
        ok: perTurn < TARGETS[4].limitBytes,
      });

      process.stdout.write(`daemon: ${String(port)} on 127.0.0.1, reply ${JSON.stringify(REPLY).slice(0, 12)}…\n`);
    } finally {
      await stopServe(serve);
      await model.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(credentials, { recursive: true, force: true });
  }

  return report(rows);
}

main().then(
  (ok) => {
    process.exitCode = ok || !process.argv.includes("--strict") ? 0 : 1;
  },
  (error) => {
    process.stderr.write(`bench: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
