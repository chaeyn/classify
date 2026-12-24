#!/usr/bin/env node
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";
import { helloSignedText, PROTOCOL_VERSION } from "@chaeyn/classify-protocol";
import { WebSocket } from "ws";
import { startFakeModel } from "./fake-model.mjs";
import { assertOutsideUserData, defaultSeedPath, HUGE_BOT, MID_BOT, seedDatabase, TEAM_ID } from "./seed.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, "..");
const bin = path.join(serverDir, "dist/cli/bin.js");
const tracer = path.join(here, "trace-sql.mjs");

const STREAM_DELTAS = 300;
const SUBSCRIBERS = 8;
const BIG_TABLES = ["messages", "turns", "events", "workers", "audit", "routine_runs", "skill_evidence", "approvals", "wakes", "media"];

function parseArgs(argv) {
  const options = { seed: defaultSeedPath(), scale: 1, runs: 5, calls: 30, idleSeconds: 20, trace: false, json: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--seed") options.seed = argv[(index += 1)] ?? "";
    else if (arg === "--scale") options.scale = Number(argv[(index += 1)]);
    else if (arg === "--runs") options.runs = Number(argv[(index += 1)]);
    else if (arg === "--calls") options.calls = Number(argv[(index += 1)]);
    else if (arg === "--idle") options.idleSeconds = Number(argv[(index += 1)]);
    else if (arg === "--trace") options.trace = true;
    else if (arg === "--json") options.json = argv[(index += 1)] ?? "";
    else throw new Error(`unknown argument ${arg}`);
  }
  return options;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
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
          const raw = Buffer.concat(chunks);
          let frame;
          try {
            frame = JSON.parse(raw.toString("utf8"));
          } catch (error) {
            reject(new Error(`the daemon answered ${method} with non-JSON`, { cause: error }));
            return;
          }
          if (frame.ok !== true) {
            reject(new Error(`${method} failed: ${frame.error?.code} ${frame.error?.message}`));
            return;
          }
          resolve({ result: frame.result, bytes: raw.length });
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

async function startServe(env, tracePath) {
  const port = await freePort();
  const args = tracePath === null ? [] : ["--import", tracer];
  const child = spawn(process.execPath, [...args, bin, "serve", "--port", String(port)], {
    env: tracePath === null ? env : { ...env, CLASSIFY_BENCH_SQL_TRACE: tracePath },
    stdio: ["ignore", "ignore", "pipe"],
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

async function waitForListening(state, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (state.port === null) {
    if (state.child.exitCode !== null) throw new Error(`the daemon exited early\n${state.stderr}`);
    if (Date.now() > deadline) throw new Error(`the daemon did not listen\n${state.stderr}`);
    await sleep(2);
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

function procStat(pid) {
  const stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const cpuMs = (Number(fields[11]) + Number(fields[12])) * 10;
  const status = readFileSync(`/proc/${String(pid)}/status`, "utf8");
  const rss = /^VmRSS:\s+(\d+) kB$/m.exec(status);
  return { cpuMs, rssBytes: rss === null ? 0 : Number(rss[1]) * 1024 };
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
    const client = { socket, frames: 0, bytes: 0, listeners: new Set() };
    socket.on("error", reject);
    socket.on("message", (data) => {
      const text = data.toString("utf8");
      const frame = JSON.parse(text);
      if (frame.event === "challenge") {
        const signature = sign(null, Buffer.from(helloSignedText(frame.data.nonce), "utf8"), device.key.privateKey).toString("base64url");
        socket.send(JSON.stringify({ id: 1, method: "hello", params: { protocol: PROTOCOL_VERSION, device: device.id, signature, lastSeq: null } }));
        return;
      }
      if (frame.id === 1) {
        if (frame.ok === true) resolve(client);
        else reject(new Error(`hello failed: ${JSON.stringify(frame.error)}`));
        return;
      }
      client.frames += 1;
      client.bytes += text.length;
      for (const listener of client.listeners) listener(frame);
    });
  });
}

function turnEnded(client, turn) {
  return new Promise((resolve) => {
    const listener = (frame) => {
      if (frame.event !== "turn" || frame.data.id !== turn) return;
      if (frame.data.state === "running" || frame.data.state === "queued") return;
      client.listeners.delete(listener);
      resolve(frame.data);
    };
    client.listeners.add(listener);
  });
}

async function measureCalls(socketPath, calls, method, params) {
  for (let warm = 0; warm < 3; warm += 1) await rpc(socketPath, method, params);
  const samples = [];
  let bytes = 0;
  for (let run = 0; run < calls; run += 1) {
    const started = performance.now();
    const answer = await rpc(socketPath, method, params);
    samples.push(performance.now() - started);
    bytes = answer.bytes;
  }
  return { ms: median(samples), max: Math.max(...samples), bytes };
}

async function measureSend(socketPath, model, client, conversation, runs, label) {
  const samples = [];
  let requestBytes = 0;
  for (let run = 0; run < runs + 1; run += 1) {
    const before = model.requestCount();
    const started = performance.now();
    const sent = await rpc(socketPath, "conversation.send", { conversation, id: `${label}-${String(run)}-${String(Date.now())}`, text: "A short question with no attachments." });
    await turnEnded(client, sent.result.turn);
    const turnRequest = model.requestsSince(before).reduce((largest, item) => (largest === null || item.bytes > largest.bytes ? item : largest), null);
    if (turnRequest === null) throw new Error("the turn made no model request");
    if (run > 0) samples.push(turnRequest.at - started);
    requestBytes = turnRequest.bytes;
  }
  return { ms: median(samples), requestBytes };
}

async function measureStream(socketPath, model, client, conversation, runs, pid, label) {
  const samples = [];
  const cpu = [];
  for (let run = 0; run < runs + 1; run += 1) {
    const before = procStat(pid).cpuMs;
    const started = performance.now();
    const sent = await rpc(socketPath, "conversation.send", { conversation, id: `${label}-${String(run)}-${String(Date.now())}`, text: "Please stream a long answer." });
    await turnEnded(client, sent.result.turn);
    if (run > 0) {
      samples.push(performance.now() - started);
      cpu.push(procStat(pid).cpuMs - before);
    }
  }
  return { ms: median(samples), cpuMs: median(cpu) };
}

function queryPlans(databasePath, tracePath) {
  const traced = JSON.parse(readFileSync(tracePath, "utf8"));
  const db = new DatabaseSync(databasePath, { readOnly: true });
  const rows = [];
  try {
    for (const entry of traced) {
      let scans = [];
      if (/^\s*(SELECT|UPDATE|DELETE|INSERT|WITH)/i.test(entry.sql)) {
        try {
          const plan = db.prepare(`EXPLAIN QUERY PLAN ${entry.sql}`).all();
          scans = plan
            .map((row) => String(row.detail))
            .filter((detail) => BIG_TABLES.some((table) => new RegExp(`^SCAN ${table}\\b(?! USING)`).test(detail)));
        } catch {
          scans = [];
        }
      }
      rows.push({ ...entry, scans });
    }
  } finally {
    db.close();
  }
  return rows;
}

function printTable(title, header, rows) {
  const widths = header.map((cell, column) => Math.max(cell.length, ...rows.map((row) => String(row[column]).length)));
  const line = (cells) => `| ${cells.map((cell, column) => String(cell).padEnd(widths[column])).join(" | ")} |`;
  process.stdout.write(`\n${title}\n\n${line(header)}\n${line(widths.map((width) => "-".repeat(width)))}\n${rows.map(line).join("\n")}\n`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(bin)) throw new Error(`missing ${bin}. Run: npm run build -w @chaeyn/classify-server`);
  const seedPath = assertOutsideUserData(options.seed);
  if (!existsSync(seedPath)) {
    process.stderr.write(`seeding ${seedPath}\n`);
    await seedDatabase({ out: seedPath, scale: options.scale, force: false });
  }

  const home = mkdtempSync(path.join(tmpdir(), "classify-bench-large-"));
  const dataDir = path.join(home, "maru");
  const credentials = mkdtempSync(path.join(tmpdir(), "classify-bench-cred-"));
  writeFileSync(path.join(credentials, "maru-sealing-key"), Buffer.alloc(32, 7));
  mkdirSync(dataDir, { recursive: true });
  const databasePath = path.join(dataDir, "maru.db");
  copyFileSync(seedPath, databasePath);
  const devices = addClientDevices(databasePath, SUBSCRIBERS);
  const seeded = new DatabaseSync(databasePath);
  const benchAt = "2026-01-01T00:00:00.000Z";
  seeded
    .prepare(
      `INSERT INTO documents (id, kind, parent, position, title, body, props, "schema", views, ystate, update_seq, created, updated, updated_by, trashed_at, derived_at, conversation, name)
       VALUES (?, 'page', NULL, 'a0', 'Bench', '', '{}', NULL, NULL, ?, 0, ?, ?, 'local', NULL, ?, NULL, NULL)`,
    )
    .run("bench-document", Buffer.alloc(0), benchAt, benchAt, benchAt);
  seeded.close();
  const mcpScript = path.join(home, "bench-mcp.mjs");
  writeFileSync(
    mcpScript,
    `let buffer = "";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (;;) {
    const newline = buffer.indexOf("\\n");
    if (newline === -1) break;
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim().length === 0) continue;
    const message = JSON.parse(line);
    if (message.id === undefined) continue;
    if (message.method === "initialize") send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "bench", version: "0.0.0" } } });
    else if (message.method === "tools/list") send({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "ping", description: "ping", inputSchema: { type: "object" } }] } });
    else if (message.method === "ping") send({ jsonrpc: "2.0", id: message.id, result: {} });
    else send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "unknown" } });
  }
});
`,
  );
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    MARU_HOME: dataDir,
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    TMUX_TMPDIR: home,
    LANG: process.env.LANG ?? "C.UTF-8",
    CREDENTIALS_DIRECTORY: credentials,
  };
  const socketPath = path.join(dataDir, "server.sock");
  const results = { node: process.version, platform: process.platform, seedBytes: readFileSync(seedPath).length, rows: [] };
  const add = (id, label, value, unit, detail = "") => {
    results.rows.push({ id, label, value, unit, detail });
  };
  const model = await startFakeModel();

  try {
    const ready = [];
    for (let run = 0; run < options.runs + 1; run += 1) {
      const started = performance.now();
      const serve = await startServe(env, null);
      try {
        await waitForListening(serve);
        if (run > 0) ready.push(performance.now() - started);
      } finally {
        await stopServe(serve);
      }
    }
    add("ready", "daemon ready", median(ready), "ms");

    const tracePath = options.trace ? path.join(home, "sql-trace.json") : null;
    const serve = await startServe(env, tracePath);
    try {
      const port = await waitForListening(serve);
      const pid = serve.child.pid;
      await sleep(3000);
      add("rss-start", "memory after start", procStat(pid).rssBytes / 1048576, "MB");

      const listed = (await rpc(socketPath, "bot.list", {})).result;
      const mainOf = (bot) => {
        const found = listed.conversations.find((item) => item.bot === bot && item.kind === "main");
        if (found === undefined) throw new Error(`no main conversation for ${bot}`);
        return found;
      };
      const huge = mainOf(HUGE_BOT);
      const mid = mainOf(MID_BOT);

      const reads = [
        ["bot.list", "bot.list", {}],
        ["read-newest", "conversation.read, newest 50", { conversation: huge.id }, "conversation.read"],
        ["read-before", "conversation.read, before the middle", { conversation: huge.id, before: Math.floor(huge.lastSeq / 2) }, "conversation.read"],
        ["read-500", "conversation.read, limit 500", { conversation: huge.id, limit: 500 }, "conversation.read"],
        ["read-team", "conversation.read, team", { conversation: TEAM_ID }, "conversation.read"],
        ["worker.list", "worker.list", { bot: HUGE_BOT }],
        ["approval.list", "approval.list", {}],
        ["routine.list", "routine.list", {}],
        ["wake.list", "wake.list", {}],
        ["device.list", "device.list", {}],
        ["account.list", "account.list", {}],
        ["model.list", "model.list", {}],
        ["usage.list", "usage.list", {}],
        ["artifact.list", "artifact.list, largest conversation", { conversationId: huge.id }, "artifact.list"],
        ["artifact-all", "artifact.list, every bot", {}, "artifact.list"],
        ["queue.list", "conversation.queue.list", { conversation: huge.id }],
        ["evidence.list", "skill.evidence.list", {}],
      ];
      for (const [id, label, params, method] of reads) {
        try {
          const measured = await measureCalls(socketPath, options.calls, method ?? label, params);
          add(id, label, measured.ms, "ms", `max ${measured.max.toFixed(1)} ms, ${String(Math.round(measured.bytes / 1024))} KB`);
        } catch (error) {
          add(id, label, Number.NaN, "ms", error instanceof Error ? error.message.slice(0, 80) : "failed");
        }
      }

      const docStarted = performance.now();
      const synced = await rpc(socketPath, "document.sync", { documents: [{ id: "bench-document", stateVector: "" }] });
      add("document-first", "first document read", performance.now() - docStarted, "ms", `documents ${String(synced.result.documents?.length ?? 0)}`);

      await rpc(socketPath, "connector.add", {
        id: "bench-connector",
        title: "Bench",
        auth: "none",
        target: { transport: "stdio", command: process.execPath, args: [mcpScript], cwd: null },
        toolRules: [{ name: "ping", effect: "read" }],
      });
      await rpc(socketPath, "connection.add", { id: "bench-connection", connector: "bench-connector", label: "main" });
      const connectorStarted = performance.now();
      const tested = await rpc(socketPath, "connection.test", { id: "bench-connection" });
      add("connector-first", "first connector call", performance.now() - connectorStarted, "ms", `outcome ${tested.result.outcome}`);

      const marks = [];
      for (let run = 0; run < options.calls; run += 1) {
        const started = performance.now();
        await rpc(socketPath, "conversation.markRead", { conversation: mid.id, seq: mid.lastSeq - options.calls + run });
        marks.push(performance.now() - started);
      }
      add("markRead", "conversation.markRead", median(marks), "ms");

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

      const first = await connectSubscriber(port, devices[0]);
      const sendHuge = await measureSend(socketPath, model, first, huge.id, options.runs * 2, "send-huge");
      add("send-huge", "send to model request, largest conversation", sendHuge.ms, "ms", `request ${String(Math.round(sendHuge.requestBytes / 1024))} KB`);
      const sendMid = await measureSend(socketPath, model, first, mid.id, options.runs * 2, "send-mid");
      add("send-mid", "send to model request, mid conversation", sendMid.ms, "ms", `request ${String(Math.round(sendMid.requestBytes / 1024))} KB`);

      model.setDeltas(STREAM_DELTAS);
      const one = await measureStream(socketPath, model, first, mid.id, options.runs, pid, "stream-one");
      add("stream-1", `streamed turn, ${String(STREAM_DELTAS)} deltas, 1 subscriber`, one.ms, "ms", `daemon CPU ${one.cpuMs.toFixed(0)} ms`);
      const others = [];
      for (const device of devices.slice(1)) others.push(await connectSubscriber(port, device));
      const many = await measureStream(socketPath, model, first, mid.id, options.runs, pid, "stream-many");
      add("stream-n", `streamed turn, ${String(STREAM_DELTAS)} deltas, ${String(SUBSCRIBERS)} subscribers`, many.ms, "ms", `daemon CPU ${many.cpuMs.toFixed(0)} ms`);
      model.setDeltas(1);
      for (const client of [first, ...others]) client.socket.close();

      await sleep(2000);
      const idleStart = procStat(pid);
      await sleep(options.idleSeconds * 1000);
      const idleEnd = procStat(pid);
      add("idle-cpu", "idle CPU per minute", ((idleEnd.cpuMs - idleStart.cpuMs) * 60) / options.idleSeconds, "ms", `${String(options.idleSeconds)} s window, 24 running Workers on joined devices`);
      add("rss-end", "memory after the run", idleEnd.rssBytes / 1048576, "MB");
    } finally {
      await stopServe(serve);
    }

    printTable(
      `large database (${String(Math.round(results.seedBytes / 1048576))} MB), ${results.platform}, node ${results.node}`,
      ["measure", "median", "detail"],
      results.rows.map((row) => [row.label, Number.isNaN(row.value) ? "failed" : `${row.value.toFixed(row.value < 10 ? 2 : 1)} ${row.unit}`, row.detail]),
    );

    if (tracePath !== null) {
      const plans = queryPlans(databasePath, tracePath);
      results.sql = plans;
      const top = [...plans].sort((a, b) => b.ms + b.prepareMs - (a.ms + a.prepareMs)).slice(0, 25);
      printTable(
        "SQL by total time (traced run; timings above include trace cost)",
        ["total ms", "calls", "max ms", "prepares", "prepare ms", "scan", "sql"],
        top.map((row) => [row.ms.toFixed(1), row.calls, row.maxMs.toFixed(2), row.prepares, row.prepareMs.toFixed(1), row.scans.length > 0 ? "SCAN" : "", row.sql.slice(0, 110)]),
      );
      const scans = plans.filter((row) => row.scans.length > 0).sort((a, b) => b.ms - a.ms);
      printTable(
        "statements that scan a large table",
        ["total ms", "calls", "max ms", "plan", "sql"],
        scans.map((row) => [row.ms.toFixed(1), row.calls, row.maxMs.toFixed(2), row.scans.join("; "), row.sql.slice(0, 110)]),
      );
    }
    if (options.json !== null) writeFileSync(options.json, JSON.stringify(results, null, 2));
  } finally {
    await model.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(credentials, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`bench: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exitCode = 1;
});
