#!/usr/bin/env node
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { cpus, loadavg, tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { helloSignedText, PROTOCOL_VERSION } from "@chaeyn/classify-protocol";
import { WebSocket } from "ws";
import { startFakeModel } from "./fake-model.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(here, "..", "dist/cli/bin.js");

export const FRAME_MS = 1000 / 60;

export function parseArgs(argv) {
  const options = { runs: 5, delay: 2000, limitMs: null, json: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--runs") options.runs = Number(argv[(index += 1)]);
    else if (arg === "--delay") options.delay = Number(argv[(index += 1)]);
    else if (arg === "--limit-ms") options.limitMs = Number(argv[(index += 1)]);
    else if (arg === "--json") options.json = argv[(index += 1)] ?? "";
    else throw new Error(`unknown argument ${arg}`);
  }
  if (!Number.isInteger(options.runs) || options.runs < 1) throw new Error("--runs needs a positive whole number");
  if (!Number.isFinite(options.delay) || options.delay < 0) throw new Error("--delay needs a non-negative number");
  if (options.limitMs !== null && (!Number.isFinite(options.limitMs) || options.limitMs < 0)) {
    throw new Error("--limit-ms needs a non-negative number");
  }
  return options;
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function summarize(values) {
  if (values.length === 0) return { n: 0, median: null, min: null, max: null };
  return { n: values.length, median: median(values), min: Math.min(...values), max: Math.max(...values) };
}

export function statusEvents(events, postId, turnId) {
  const classifying = events.filter(
    (entry) =>
      entry.frame.event === "team.classifying" &&
      entry.frame.data?.post === postId &&
      entry.frame.data?.bot !== null &&
      entry.frame.data?.bot !== undefined,
  );
  const turn = events.find((entry) => entry.frame.event === "turn" && entry.frame.data?.id === turnId) ?? null;
  return { classifying, turn };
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
          const frame = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (frame.ok !== true) reject(new Error(`${method} failed: ${frame.error?.code} ${frame.error?.message}`));
          else resolve(frame.result);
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
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    state.stderr += chunk;
    const match = /"event":"listening".*?"port":(\d+)/.exec(state.stderr);
    if (state.port === null && match !== null) state.port = Number(match[1]);
  });
  return state;
}

async function waitForListening(state, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (state.port === null) {
    if (state.child.exitCode !== null) throw new Error(`the daemon exited early\n${state.stderr}`);
    if (Date.now() > deadline) throw new Error(`the daemon did not listen\n${state.stderr}`);
    await sleep(5);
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
  }, 10_000);
  await exited;
  clearTimeout(killer);
}

function connectApp(port, device) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${String(port)}`);
    const pending = new Map();
    const client = { socket, events: [], call: null };
    let nextId = 1;
    socket.on("error", reject);
    socket.on("message", (raw) => {
      const frame = JSON.parse(raw.toString("utf8"));
      if (frame.event === "challenge") {
        const signature = sign(null, Buffer.from(helloSignedText(frame.data.nonce), "utf8"), device.key).toString("base64url");
        socket.send(
          JSON.stringify({
            id: 0,
            method: "hello",
            params: { protocol: PROTOCOL_VERSION, device: device.id, signature, lastSeq: null },
          }),
        );
        return;
      }
      if (frame.id === 0) {
        if (frame.ok === true) resolve(client);
        else reject(new Error(`hello failed: ${JSON.stringify(frame.error)}`));
        return;
      }
      if (typeof frame.id === "number") {
        const answer = pending.get(frame.id);
        pending.delete(frame.id);
        if (answer === undefined) return;
        if (frame.ok === true) answer.resolve(frame.result);
        else answer.reject(new Error(`${String(answer.method)} failed: ${frame.error?.code} ${frame.error?.message}`));
        return;
      }
      if (frame.event !== undefined) client.events.push({ at: performance.now(), frame });
    });
    client.call = (method, params, onSend) =>
      new Promise((resolveCall, rejectCall) => {
        const id = nextId;
        nextId += 1;
        pending.set(id, { method, resolve: resolveCall, reject: rejectCall });
        socket.send(JSON.stringify({ id, method, params }));
        onSend?.();
      });
  });
}

async function waitTurnEventDone(client, turnId, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const done = client.events.some(
      (entry) =>
        entry.frame.event === "turn" &&
        entry.frame.data?.id === turnId &&
        entry.frame.data?.state !== "running" &&
        entry.frame.data?.state !== "queued",
    );
    if (done) return;
    if (Date.now() > deadline) throw new Error(`turn ${turnId} did not finish`);
    await sleep(5);
  }
}

function machineInfo() {
  const cpu = cpus()[0]?.model ?? "unknown";
  return {
    platform: process.platform,
    arch: process.arch,
    cores: cpus().length,
    cpu: cpu.trim(),
    node: process.version,
    load: loadavg().map((value) => Number(value.toFixed(2))),
  };
}

function renderSummary(result) {
  const cell = (summary, digits = 1) =>
    summary.n === 0
      ? "n/a"
      : `${summary.median.toFixed(digits)} ms [${summary.min.toFixed(digits)} to ${summary.max.toFixed(digits)}]`;
  const lines = [
    "",
    `team status (${result.machine.platform} ${result.machine.arch}, ${result.machine.cpu}, ${String(result.machine.cores)} cores, Node ${result.machine.node}, load ${result.machine.load.join(" ")})`,
    `runs ${String(result.runs)}, fake-model delay ${String(result.delayMs)} ms, one 60 Hz frame ${FRAME_MS.toFixed(1)} ms`,
    "",
    `  send -> first visible status   ${cell(result.status)}`,
    `  send -> team.classifying       ${cell(result.classifying)}`,
    `  send -> turn event             ${cell(result.turn)}`,
    "",
  ];
  return `${lines.join("\n")}\n`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(bin)) throw new Error(`missing ${bin}. Run: npm run build -w @chaeyn/classify-server`);
  const home = mkdtempSync(path.join(tmpdir(), "classify-bench-team-status-"));
  const dataDir = path.join(home, "maru");
  const credentials = mkdtempSync(path.join(tmpdir(), "classify-bench-team-status-cred-"));
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(credentials, "maru-sealing-key"), Buffer.alloc(32, 7));
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    MARU_HOME: dataDir,
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    TMUX_TMPDIR: home,
    LANG: process.env.LANG ?? "C.UTF-8",
    CREDENTIALS_DIRECTORY: credentials,
  };
  const model = await startFakeModel();
  let serve;
  let client;
  try {
    serve = await startServe(env);
    const port = await waitForListening(serve);
    const socketPath = path.join(dataDir, "server.sock");
    await rpc(socketPath, "app.version", { version: "0.0.0", minServer: "0.0.0" }).catch(() => undefined);
    await rpc(socketPath, "account.add", {
      kind: "api-key",
      id: "bench-account",
      label: "Bench",
      provider: "openai-compatible",
      apiKey: "bench-not-a-key",
      baseUrl: model.baseUrl,
    });
    for (const [id, name] of [
      ["lead", "Lead"],
      ["ada", "Ada"],
    ]) {
      await rpc(socketPath, "bot.create", { id, name, chain: [{ account: "bench-account", model: "fake-model" }] });
    }
    const team = await rpc(socketPath, "team.create", {
      id: "team-bench",
      title: "Bench team",
      coordinator: "lead",
      members: ["lead", "ada"],
    });
    const teamId = team.id;
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const jwk = publicKey.export({ format: "jwk" });
    if (typeof jwk.x !== "string") throw new Error("no public key");
    const issued = await rpc(socketPath, "device.add", { name: "Bench app", kind: "client", key: randomUUID() });
    const paired = await fetch(`http://127.0.0.1:${String(port)}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: issued.code, publicKey: jwk.x, name: "Bench app", kind: "client" }),
    });
    if (!paired.ok) throw new Error(`pairing failed with HTTP ${String(paired.status)}`);
    const pairedBody = await paired.json();
    client = await connectApp(port, { id: pairedBody.device, key: privateKey });
    model.setResponseDelayMs(options.delay);
    const samples = [];
    for (let index = 0; index < options.runs; index += 1) {
      const before = client.events.length;
      const postId = `bench-team-post-${String(index + 1)}-${randomUUID().slice(0, 8)}`;
      let sentAt = 0;
      const sent = await client.call(
        "conversation.send",
        { conversation: teamId, id: postId, text: `What should we do about launch item ${String(index + 1)}?` },
        () => {
          sentAt = performance.now();
        },
      );
      await waitTurnEventDone(client, sent.turn);
      const events = client.events.slice(before).filter((entry) => entry.at >= sentAt);
      const { classifying, turn } = statusEvents(events, postId, sent.turn);
      const first = classifying[0] ?? turn;
      if (first === null) throw new Error(`run ${String(index + 1)} produced no visible status`);
      samples.push({
        run: index + 1,
        sendToStatusMs: Number((first.at - sentAt).toFixed(2)),
        sendToClassifyingMs: classifying[0] === undefined ? null : Number((classifying[0].at - sentAt).toFixed(2)),
        sendToTurnMs: turn === null ? null : Number((turn.at - sentAt).toFixed(2)),
        classifyingBots: classifying.map((entry) => entry.frame.data.bot),
      });
    }
    const result = {
      machine: machineInfo(),
      runs: options.runs,
      delayMs: options.delay,
      frameMs: Number(FRAME_MS.toFixed(1)),
      limitMs: options.limitMs,
      samples,
      status: summarize(samples.map((sample) => sample.sendToStatusMs)),
      classifying: summarize(samples.map((sample) => sample.sendToClassifyingMs).filter((value) => value !== null)),
      turn: summarize(samples.map((sample) => sample.sendToTurnMs).filter((value) => value !== null)),
    };
    process.stdout.write(renderSummary(result));
    if (options.json !== null) writeFileSync(options.json, `${JSON.stringify(result, null, 2)}\n`);
    if (options.limitMs !== null && samples.some((sample) => sample.sendToStatusMs > options.limitMs)) {
      process.stderr.write(`team-status: a run took longer than ${String(options.limitMs)} ms to show its first status\n`);
      process.exitCode = 1;
    }
  } finally {
    client?.socket.close();
    if (serve !== undefined) await stopServe(serve);
    await model.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(credentials, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`bench:team-status: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  });
}
