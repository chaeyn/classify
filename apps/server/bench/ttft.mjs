#!/usr/bin/env node
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startFakeModel } from "./fake-model.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(here, "..", "dist/cli/bin.js");

export const TARGET_MS = 100;

export const WIRES = [
  {
    id: "chat",
    label: "OpenAI-compatible API key (chat completions over HTTP)",
    model: "fake-model",
    account: { kind: "api-key", provider: "openai-compatible" },
  },
  {
    id: "sdk",
    label: "Anthropic API key (Claude Agent SDK, a Claude Code process per turn)",
    model: "fake-model",
    account: { kind: "api-key", provider: "anthropic" },
  },
  {
    id: "subscription",
    label: "Claude subscription (a live Claude Code session)",
    model: "claude-sonnet-5-5",
    account: { kind: "subscription", engine: "claude" },
  },
];

export function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function firstTokens(log, conversation) {
  return log
    .split("\n")
    .filter((line) => line.includes('"first token"'))
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.event === "first token" && entry.conversation === conversation)
    .map((entry) => ({ at: Date.parse(entry.ts), ms: entry.ms, engine: entry.engine }));
}

export function summarize(samples) {
  const [first, ...later] = samples;
  return {
    engine: first?.engine ?? "",
    firstSendMs: first?.sendMs ?? null,
    firstCallMs: first?.callMs ?? null,
    laterSendMs: median(later.map((sample) => sample.sendMs)),
    laterCallMs: median(later.map((sample) => sample.callMs)),
  };
}

export function renderTable(rows) {
  const cell = (value) => (value === null ? "n/a" : `${Math.round(value)} ms`);
  const lines = [
    "| Wire | Engine | First turn: send to first token | First turn: model call to first token | Later turns: send to first token | Later turns: model call to first token |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
  ];
  for (const row of rows) {
    lines.push(`| ${row.label} | \`${row.engine}\` | ${cell(row.firstSendMs)} | ${cell(row.firstCallMs)} | ${cell(row.laterSendMs)} | ${cell(row.laterCallMs)} |`);
  }
  return lines.join("\n");
}

function rpc(socketPath, method, params) {
  const body = JSON.stringify({ id: 1, method, params });
  return new Promise((resolve, reject) => {
    const call = request({ socketPath, path: "/rpc", method: "POST", headers: { "content-type": "application/json" } }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => {
        chunks.push(chunk);
      });
      response.on("end", () => {
        const frame = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (frame.ok !== true) reject(new Error(`${method} failed: ${frame.error?.code} ${frame.error?.message}`));
        else resolve(frame.result);
      });
    });
    call.on("error", reject);
    call.end(body);
  });
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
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
  const child = spawn(process.execPath, [bin, "serve", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
  const state = { stderr: "", listening: false, child };
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    state.stderr += chunk;
    if (state.stderr.includes('"event":"listening"')) state.listening = true;
  });
  const deadline = Date.now() + 15_000;
  while (!state.listening) {
    if (child.exitCode !== null) throw new Error(`the daemon exited early\n${state.stderr}`);
    if (Date.now() > deadline) throw new Error(`the daemon did not listen\n${state.stderr}`);
    await sleep(5);
  }
  return state;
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

async function turnDone(socketPath, conversation, turn, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const page = await rpc(socketPath, "conversation.read", { conversation });
    const row = page.turns.find((item) => item.id === turn);
    if (row !== undefined && row.state !== "running" && row.state !== "queued") return row;
    await sleep(10);
  }
  throw new Error(`turn ${turn} did not finish`);
}

async function addAccount(socketPath, wire, baseUrl) {
  const named = { ...wire.account, id: `bench-${wire.id}`, label: `Bench ${wire.id}` };
  if (wire.account.kind !== "subscription") {
    await rpc(socketPath, "account.add", { ...named, apiKey: "bench-not-a-key", baseUrl });
    return;
  }
  const added = await rpc(socketPath, "account.add", named);
  if (added.status !== "signed-in") throw new Error(`the ${wire.id} wire is ${String(added.status)} after account.add`);
}

async function conversationFor(socketPath, wire, bot) {
  await rpc(socketPath, "bot.create", { id: bot, name: "TTFT", chain: [{ account: `bench-${wire.id}`, model: wire.model }] });
  const conversation = (await rpc(socketPath, "bot.list", {})).conversations.find((item) => item.bot === bot)?.id;
  if (conversation === undefined) throw new Error(`no conversation for ${bot}`);
  return conversation;
}

async function measureWire(context, wire, turns) {
  const { socketPath, logFile, model } = context;
  await addAccount(socketPath, wire, model.baseUrl);
  const warm = await conversationFor(socketPath, wire, `bench-ttft-warm-${wire.id}`);
  const warmed = await rpc(socketPath, "conversation.send", { conversation: warm, id: `warm-${wire.id}`, text: "Warm up." });
  const warmRow = await turnDone(socketPath, warm, warmed.turn, 10 * 60_000);
  if (warmRow.state !== "done") throw new Error(`${wire.id} warm-up ended ${String(warmRow.state)}: ${JSON.stringify(warmRow.attempts)}`);
  const conversation = await conversationFor(socketPath, wire, `bench-ttft-${wire.id}`);
  const samples = [];
  for (let index = 0; index < turns; index += 1) {
    const seen = firstTokens(readFileSync(logFile, "utf8"), conversation).length;
    const sentAt = Date.now();
    const sent = await rpc(socketPath, "conversation.send", { conversation, id: `ttft-${wire.id}-${String(index)}`, text: `Question ${String(index + 1)}.` });
    const row = await turnDone(socketPath, conversation, sent.turn);
    if (row.state !== "done") throw new Error(`${wire.id} turn ${String(index + 1)} ended ${String(row.state)}`);
    const token = firstTokens(readFileSync(logFile, "utf8"), conversation)[seen];
    if (token === undefined) throw new Error(`${wire.id} turn ${String(index + 1)} logged no first token`);
    samples.push({ engine: token.engine, sendMs: token.at - sentAt, callMs: token.ms });
  }
  return { id: wire.id, label: wire.label, ...summarize(samples) };
}

function parseArgs(argv) {
  const options = { turns: 6, wire: null, json: null };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === "--turns" && value !== undefined) options.turns = Math.max(2, Number(value));
    else if (flag === "--wire" && value !== undefined) options.wire = value.split(",");
    else if (flag === "--json" && value !== undefined) options.json = value;
    else throw new Error("Use --turns <n>, --wire <chat,sdk,subscription>, --json <file>");
    index += 1;
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(bin)) throw new Error(`missing ${bin}. Run: npm run build -w @chaeyn/classify-server`);
  const wires = options.wire === null ? WIRES : WIRES.filter((wire) => options.wire.includes(wire.id));
  const home = mkdtempSync(path.join(tmpdir(), "classify-bench-ttft-home-"));
  const credentials = mkdtempSync(path.join(tmpdir(), "classify-bench-ttft-cred-"));
  const dataDir = path.join(home, "maru");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(credentials, "maru-sealing-key"), Buffer.alloc(32, 7));
  const model = await startFakeModel();
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    MARU_HOME: dataDir,
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    LANG: process.env.LANG ?? "C.UTF-8",
    CREDENTIALS_DIRECTORY: credentials,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1",
    ANTHROPIC_BASE_URL: model.baseUrl.replace(/\/v1\/?$/, ""),
    CLAUDE_CODE_OAUTH_TOKEN: "bench-not-a-token",
  };
  let serve;
  try {
    serve = await startServe(env);
    const context = { socketPath: path.join(dataDir, "server.sock"), logFile: path.join(dataDir, "logs", "daemon.log"), model };
    const rows = [];
    for (const wire of wires) rows.push(await measureWire(context, wire, options.turns));
    process.stdout.write(`${renderTable(rows)}\n\nTarget: under ${String(TARGET_MS)} ms. ${String(options.turns - 1)} later turns per wire; the fake model answers at once.\n`);
    if (options.json !== null) writeFileSync(options.json, `${JSON.stringify({ turns: options.turns, rows }, null, 2)}\n`);
  } finally {
    if (serve !== undefined) await stopServe(serve);
    await model.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(credentials, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`bench:ttft: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
