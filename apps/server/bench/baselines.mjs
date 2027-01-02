#!/usr/bin/env node
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { clearTimeout, clearInterval, setInterval, setTimeout } from "node:timers";
import { fileURLToPath, pathToFileURL } from "node:url";
import { helloSignedText, PROTOCOL_VERSION } from "@chaeyn/classify-protocol";
import { WebSocket } from "ws";
import { startFakeModel } from "./fake-model.mjs";
import { HUGE_BOT, MID_BOT, seedDatabase } from "./seed.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, "..");
const bin = path.join(serverDir, "dist/cli/bin.js");
const SUBSCRIBERS = 8;
const STREAM_DELTAS = 300;
const MARKS_SENDS = 20;

export function parseArgs(argv) {
  const options = { samples: 10, scale: 1, json: null, marks: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--samples") options.samples = Number(argv[(index += 1)]);
    else if (arg === "--scale") options.scale = Number(argv[(index += 1)]);
    else if (arg === "--json") options.json = argv[(index += 1)] ?? "";
    else if (arg === "--marks") options.marks = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  if (!Number.isInteger(options.samples) || options.samples < 2) throw new Error("--samples needs a whole number of at least 2");
  if (!Number.isFinite(options.scale) || options.scale <= 0) throw new Error("--scale needs a positive number");
  return options;
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

export function parseMarkLines(text) {
  const marks = [];
  for (const line of text.split("\n")) {
    if (!line.includes('"bench-mark"')) continue;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (value.event === "bench-mark" && typeof value.label === "string" && typeof value.at === "number") {
      marks.push({ label: value.label, at: value.at });
    }
  }
  return marks;
}

export function markGroups(marks) {
  const groups = [];
  let current = null;
  for (const mark of marks) {
    if (mark.label === "send") {
      current = [];
      groups.push(current);
    }
    if (current !== null) current.push(mark);
  }
  return groups;
}

function span(group, label) {
  return group.find((mark) => mark.label === label)?.at ?? null;
}

export function markSteps(group, arrivalAt = null, startedAt = null) {
  const arrival = arrivalAt ?? span(group, "arrival");
  if (arrival === null) throw new Error("mark group has no arrival mark");
  const send = span(group, "send");
  if (send === null) throw new Error("mark group has no send mark");
  const request = span(group, "request");
  if (request === null) throw new Error("mark group has no request mark");
  const rosterStart = span(group, "roster.start");
  const rosterEnd = span(group, "roster.end");
  const routeStart = span(group, "route.start");
  const routeLoad = span(group, "route.load");
  const routeDone = span(group, "route.done") ?? span(group, "route.end");
  const routeEnd = span(group, "route.end");
  const compactStart = span(group, "compact.start");
  const compactEnd = span(group, "compact.end");
  const historySpans = [];
  for (let index = 0; index < group.length; index += 1) {
    if (group[index].label !== "history.start") continue;
    const end = group.slice(index + 1).find((mark) => mark.label === "history.end");
    if (end !== undefined) historySpans.push({ start: group[index].at, end: end.at });
  }
  const historyTotal = historySpans.reduce((sum, item) => sum + (item.end - item.start), 0);
  const historyCollect = historySpans
    .filter((item) => compactStart === null || compactEnd === null || item.start < compactStart || item.start >= compactEnd)
    .reduce((sum, item) => sum + (item.end - item.start), 0);
  const total = arrival - (startedAt ?? send);
  const roster = rosterStart === null || rosterEnd === null ? 0 : rosterEnd - rosterStart;
  const compact = compactStart === null || compactEnd === null ? 0 : compactEnd - compactStart;
  const routeLoadMs = routeStart === null || routeLoad === null ? 0 : routeLoad - routeStart;
  const routeModel = routeLoad === null || routeDone === null ? 0 : routeDone - routeLoad;
  const routeRoutable = routeDone === null || routeEnd === null ? 0 : routeEnd - routeDone;
  const routeTotal = routeStart === null || routeEnd === null ? 0 : routeEnd - routeStart;
  const requestMs = arrival - request;
  const rest = total - roster - compact - historyCollect - routeTotal - requestMs;
  return {
    total,
    roster,
    compact,
    history: historyCollect,
    historyTotal,
    routeLoad: routeLoadMs,
    routeModel,
    routeRoutable,
    routeTotal,
    request: requestMs,
    rest,
  };
}

const MARK_ROWS = [
  ["roster", "hand-off roster"],
  ["compact", "compactTurn near-window check"],
  ["history", "collect history read"],
  ["routeLoad", "routing provider load"],
  ["routeModel", "routing model call"],
  ["routeRoutable", "routing parse and routable"],
  ["request", "request serialized and sent to arrival"],
  ["rest", "send RPC, runTurn, recall, system prompt, rest"],
  ["historyTotal", "history steps total"],
  ["total", "total: send to model request"],
];

export function summarizeMarkSamples(samples) {
  return MARK_ROWS.map(([key, label]) => {
    const values = samples.map((sample) => sample[key]);
    return { key, label, median: median(values), min: Math.min(...values), max: Math.max(...values) };
  });
}

export function renderMarkTable(rows, title) {
  const widths = [42, 12, 20];
  const line = (cells) => `| ${cells.map((cell, column) => String(cell).padEnd(widths[column])).join(" | ")} |`;
  return `\n${title}\n\n${line(["step", "median ms", "range ms"])}\n${line(widths.map((width) => "-".repeat(width)))}\n${rows
    .map((row) => line([row.label, row.median.toFixed(2), `${row.min.toFixed(2)} to ${row.max.toFixed(2)}`]))
    .join("\n")}\n`;
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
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

function procMemory(pid) {
  const status = readFileSync(`/proc/${String(pid)}/status`, "utf8");
  const rss = /^VmRSS:\s+(\d+) kB$/m.exec(status);
  const hwm = /^VmHWM:\s+(\d+) kB$/m.exec(status);
  return {
    rssBytes: rss === null ? 0 : Number(rss[1]) * 1024,
    hwmBytes: hwm === null ? 0 : Number(hwm[1]) * 1024,
  };
}

function newKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { publicKey: publicKey.export({ format: "jwk" }).x, privateKey };
}

function addClientDevices(databasePath, count) {
  const db = new DatabaseSync(databasePath);
  const devices = [];
  try {
    const insert = db.prepare(
      "INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES (?, ?, 'client', ?, '2026-01-01T00:00:00.000Z')",
    );
    for (let index = 0; index < count; index += 1) {
      const key = newKey();
      const id = `bench-client-${String(index)}`;
      insert.run(id, `Bench client ${String(index)}`, key.publicKey);
      devices.push({ id, key });
    }
  } finally {
    db.close();
  }
  return devices;
}

function connectSubscriber(port, device) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${String(port)}`);
    const client = { socket };
    socket.on("error", reject);
    socket.on("message", (data) => {
      const frame = JSON.parse(data.toString("utf8"));
      if (frame.event !== "challenge") return;
      const signature = sign(null, Buffer.from(helloSignedText(frame.data.nonce), "utf8"), device.key.privateKey).toString("base64url");
      socket.send(JSON.stringify({ id: 1, method: "hello", params: { protocol: PROTOCOL_VERSION, device: device.id, signature, lastSeq: null } }));
    });
    socket.on("message", (data) => {
      const frame = JSON.parse(data.toString("utf8"));
      if (frame.id !== 1) return;
      if (frame.ok === true) resolve(client);
      else reject(new Error(`hello failed: ${JSON.stringify(frame.error)}`));
    });
  });
}

async function waitTurnDone(socketPath, conversation, turn, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const page = await rpc(socketPath, "conversation.read", { conversation });
    const row = page.turns.find((item) => item.id === turn);
    if (row !== undefined && row.state !== "running" && row.state !== "queued") return row;
    await sleep(5);
  }
  throw new Error(`turn ${turn} did not finish`);
}

function mainConversation(listed, bot) {
  const found = listed.conversations.find((item) => item.bot === bot && item.kind === "main");
  if (found === undefined) throw new Error(`no main conversation for ${bot}`);
  return found;
}

async function measureSend(socketPath, model, conversation, samples) {
  const times = [];
  let bytes = 0;
  for (let sample = 0; sample <= samples; sample += 1) {
    const before = model.requestCount();
    const started = performance.now();
    const sent = await rpc(socketPath, "conversation.send", {
      conversation: conversation.id,
      id: `baseline-send-${String(sample)}-${String(Date.now())}`,
      text: "A short question with no attachments.",
    });
    const done = await waitTurnDone(socketPath, conversation.id, sent.turn);
    if (done.state !== "done") throw new Error(`the turn ended ${String(done.state)}`);
    const turnRequest = model.requestsSince(before).reduce((largest, item) => (largest === null || item.bytes > largest.bytes ? item : largest), null);
    if (turnRequest === null) throw new Error("the turn made no model request");
    bytes = turnRequest.bytes;
    if (sample > 0) times.push(turnRequest.at - started);
  }
  return { ms: median(times), bytes };
}

async function measureBusy(socketPath, model, pid, conversation) {
  model.setDeltas(STREAM_DELTAS);
  let peak = 0;
  const timer = setInterval(() => {
    try {
      const now = procMemory(pid).rssBytes;
      if (now > peak) peak = now;
    } catch {
      return;
    }
  }, 5);
  timer.unref();
  try {
    const sent = await rpc(socketPath, "conversation.send", {
      conversation: conversation.id,
      id: `baseline-stream-${String(Date.now())}`,
      text: "Please stream a long answer.",
    });
    const done = await waitTurnDone(socketPath, conversation.id, sent.turn);
    if (done.state !== "done") throw new Error(`the streamed turn ended ${String(done.state)}`);
  } finally {
    clearInterval(timer);
    model.setDeltas(1);
  }
  const end = procMemory(pid);
  return { peakBytes: Math.max(peak, end.rssBytes), hwmBytes: end.hwmBytes, rssBytes: end.rssBytes };
}

async function measureMarks(serve, socketPath, model, conversation, sends) {
  const samples = [];
  let bytes = 0;
  for (let sample = 0; sample <= sends; sample += 1) {
    const before = model.requestCount();
    const offset = serve.stderr.length;
    const startedAt = performance.timeOrigin + performance.now();
    const sent = await rpc(socketPath, "conversation.send", {
      conversation: conversation.id,
      id: `marks-send-${String(sample)}-${String(Date.now())}`,
      text: "A short question with no attachments.",
    });
    const done = await waitTurnDone(socketPath, conversation.id, sent.turn);
    if (done.state !== "done") throw new Error(`the turn ended ${String(done.state)}`);
    const turnRequest = model
      .requestsSince(before)
      .reduce((largest, item) => (largest === null || item.bytes > largest.bytes ? item : largest), null);
    if (turnRequest === null) throw new Error("the turn made no model request");
    bytes = turnRequest.bytes;
    const deadline = Date.now() + 1000;
    let groups = markGroups(parseMarkLines(serve.stderr.slice(offset)));
    while ((groups.length === 0 || !groups[groups.length - 1].some((mark) => mark.label === "request")) && Date.now() < deadline) {
      await sleep(2);
      groups = markGroups(parseMarkLines(serve.stderr.slice(offset)));
    }
    const group = groups[groups.length - 1];
    if (group === undefined) throw new Error("the turn wrote no bench marks");
    const arrivalAt = performance.timeOrigin + turnRequest.at;
    if (sample > 0) samples.push(markSteps([...group, { label: "arrival", at: arrivalAt }], null, startedAt));
  }
  return { samples, bytes };
}

function printTable(title, rows) {
  const widths = [24, 12, 24];
  const line = (cells) => `| ${cells.map((cell, column) => String(cell).padEnd(widths[column])).join(" | ")} |`;
  process.stdout.write(
    `\n${title}\n\n${line(["measure", "value", "detail"])}\n${line(widths.map((width) => "-".repeat(width)))}\n${rows.map((row) => line([row.label, row.value, row.detail])).join("\n")}\n`,
  );
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(bin)) throw new Error(`missing ${bin}. Run: npm run build -w @chaeyn/classify-server`);
  const home = mkdtempSync(path.join(tmpdir(), "classify-bench-baselines-"));
  const dataDir = path.join(home, "maru");
  const credentials = mkdtempSync(path.join(tmpdir(), "classify-bench-baselines-cred-"));
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(credentials, "maru-sealing-key"), Buffer.alloc(32, 7));
  const databasePath = path.join(dataDir, "maru.db");
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    MARU_HOME: dataDir,
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    TMUX_TMPDIR: home,
    LANG: process.env.LANG ?? "C.UTF-8",
    CREDENTIALS_DIRECTORY: credentials,
    ...(options.marks ? { CLASSIFY_BENCH_MARKS: "1" } : {}),
  };
  const results = { node: process.version, platform: process.platform, rows: [] };
  const add = (id, label, value, unit, detail = "") => {
    results.rows.push({ id, label, value, unit, detail });
  };
  const model = await startFakeModel();
  let serve;
  try {
    await seedDatabase({ out: databasePath, scale: options.scale, force: true });
    const devices = options.marks ? [] : addClientDevices(databasePath, SUBSCRIBERS);
    serve = await startServe(env);
    const port = await waitForListening(serve);
    const pid = serve.child.pid;
    const socketPath = path.join(dataDir, "server.sock");
    if (!options.marks) {
      await sleep(2000);
      const idle = procMemory(pid);
      add("idleRssMb", "daemon idle RSS", idle.rssBytes / 1048576, "MB");
      add("idleHwmMb", "daemon idle peak RSS", idle.hwmBytes / 1048576, "MB");
    }

    const listed = await rpc(socketPath, "bot.list", {});
    const huge = mainConversation(listed, HUGE_BOT);
    const mid = mainConversation(listed, MID_BOT);
    await rpc(socketPath, "account.add", {
      kind: "api-key",
      id: "bench-account",
      label: "Bench",
      provider: "openai-compatible",
      apiKey: "bench-not-a-key",
      baseUrl: model.baseUrl,
    });
    for (const bot of [HUGE_BOT, MID_BOT]) {
      await rpc(socketPath, "bot.update", { id: bot, key: `bench-chain-${bot}`, chain: [{ account: "bench-account", model: "fake-model" }] });
    }

    if (options.marks) {
      const measured = await measureMarks(serve, socketPath, model, huge, MARKS_SENDS);
      const rows = summarizeMarkSamples(measured.samples);
      process.stdout.write(
        renderMarkTable(
          rows,
          `turn start marks (${results.platform}, node ${results.node}, seed scale ${String(options.scale)}, ${String(measured.samples.length)} sends, request ${String(Math.round(measured.bytes / 1024))} KB)`,
        ),
      );
      if (options.json !== null) {
        writeFileSync(
          options.json,
          `${JSON.stringify({ node: results.node, platform: results.platform, sends: measured.samples.length, rows }, null, 2)}\n`,
        );
      }
      return;
    }

    const send = await measureSend(socketPath, model, huge, options.samples);
    add("turnStartMs", "turn start to model request", send.ms, "ms", `${String(options.samples)} sends, request ${String(Math.round(send.bytes / 1024))} KB`);

    const subscribers = [];
    for (const device of devices) subscribers.push(await connectSubscriber(port, device));
    const busy = await measureBusy(socketPath, model, pid, mid);
    for (const client of subscribers) client.socket.close();
    add("busyRssMb", "daemon busy RSS", busy.peakBytes / 1048576, "MB", `${String(STREAM_DELTAS)} deltas, ${String(SUBSCRIBERS)} subscribers`);
    add("busyHwmMb", "daemon busy peak RSS", busy.hwmBytes / 1048576, "MB");
    add("afterRssMb", "daemon RSS after load", busy.rssBytes / 1048576, "MB");

    printTable(
      `server baselines (${results.platform}, node ${results.node}, seed scale ${String(options.scale)})`,
      results.rows.map((row) => ({
        label: row.label,
        value: `${row.value.toFixed(row.value < 10 ? 2 : 1)} ${row.unit}`,
        detail: row.detail,
      })),
    );
    if (options.json !== null) writeFileSync(options.json, `${JSON.stringify(results, null, 2)}\n`);
  } finally {
    if (serve !== undefined) await stopServe(serve);
    await model.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    rmSync(credentials, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`bench:baselines: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  });
}
