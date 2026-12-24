#!/usr/bin/env node
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startFakeModel } from "./fake-model.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, "..");
const bin = path.join(serverDir, "dist/cli/bin.js");
const MODEL = "claude-sonnet-5-5";
const ACCOUNT = "bench-subscription";
const CATEGORIES = ["daemon", "adapter", "claude-code", "mcp-stdio", "other"];

export function parseArgs(argv) {
  const options = { conversations: 3, json: null, home: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--conversations") options.conversations = Number(argv[(index += 1)]);
    else if (arg === "--json") options.json = argv[(index += 1)] ?? "";
    else if (arg === "--home") options.home = argv[(index += 1)] ?? "";
    else throw new Error(`unknown argument ${arg}`);
  }
  if (!Number.isInteger(options.conversations) || options.conversations < 1) {
    throw new Error("--conversations needs a whole number of at least 1");
  }
  if (options.home !== null && options.home.length === 0) throw new Error("--home needs a path");
  return options;
}

export function categorizeProcess(row, rootPid) {
  if (row.pid === rootPid) return "daemon";
  const command = row.argv.join(" ");
  if (command.includes("mcp-stdio")) return "mcp-stdio";
  if (path.basename(row.argv[0] ?? "") === "claude") return "claude-code";
  if (command.includes("claude-agent-acp")) return "adapter";
  return "other";
}

export function sumByCategory(rows, rootPid) {
  const totals = new Map(CATEGORIES.map((category) => [category, { category, count: 0, rssBytes: 0, pssBytes: 0 }]));
  for (const row of rows) {
    const entry = totals.get(categorizeProcess(row, rootPid));
    entry.count += 1;
    entry.rssBytes += row.rssBytes;
    entry.pssBytes += row.pssBytes;
  }
  return [...totals.values()];
}

function parseStatus(text) {
  const ppid = /^PPid:\s+(\d+)$/m.exec(text);
  const rss = /^VmRSS:\s+(\d+) kB$/m.exec(text);
  return {
    ppid: ppid === null ? null : Number(ppid[1]),
    rssBytes: rss === null ? 0 : Number(rss[1]) * 1024,
  };
}

export function readProcessRows(entries, procRoot = "/proc") {
  const rows = [];
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    let status;
    try {
      status = readFileSync(path.join(procRoot, name, "status"), "utf8");
    } catch {
      continue;
    }
    const parsed = parseStatus(status);
    let argv = [];
    try {
      argv = readFileSync(path.join(procRoot, name, "cmdline"), "utf8").split("\0").filter((part) => part.length > 0);
    } catch {
      argv = [];
    }
    rows.push({ pid, ppid: parsed.ppid, argv, rssBytes: parsed.rssBytes, pssBytes: readPssBytesFrom(procRoot, name) });
  }
  return rows;
}

function readPssBytesFrom(procRoot, name) {
  let text;
  try {
    text = readFileSync(path.join(procRoot, name, "smaps_rollup"), "utf8");
  } catch {
    try {
      text = readFileSync(path.join(procRoot, name, "smaps"), "utf8");
    } catch {
      return 0;
    }
  }
  let total = 0;
  for (const match of text.matchAll(/^Pss:\s+(\d+) kB$/gm)) total += Number(match[1]) * 1024;
  return total;
}

export function treeRows(allRows, rootPid) {
  const byPid = new Map(allRows.map((row) => [row.pid, row]));
  const keep = new Set([rootPid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of allRows) {
      if (row.ppid !== null && keep.has(row.ppid) && !keep.has(row.pid)) {
        keep.add(row.pid);
        changed = true;
      }
    }
  }
  return [...keep].map((pid) => byPid.get(pid)).filter((row) => row !== undefined);
}

export function measureTree(procRoot = "/proc") {
  return readProcessRows(readdirSync(procRoot), procRoot);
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

async function turnDone(socketPath, conversation, turn, timeoutMs = 10 * 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const page = await rpc(socketPath, "conversation.read", { conversation });
    const row = page.turns.find((item) => item.id === turn);
    if (row !== undefined && row.state !== "running" && row.state !== "queued") return row;
    await sleep(10);
  }
  throw new Error(`turn ${turn} did not finish`);
}

function prepareHome(home) {
  const dataDir = path.join(home, "maru");
  mkdirSync(dataDir, { recursive: true });
  for (const name of readdirSync(dataDir)) {
    if (name === "engines") continue;
    rmSync(path.join(dataDir, name), { recursive: true, force: true });
  }
  return dataDir;
}

function renderTable(rows, totalRssBytes, totalPssBytes) {
  const cell = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;
  const lines = [
    "| process | n | RSS | PSS |",
    "| --- | ---: | ---: | ---: |",
  ];
  for (const row of rows) {
    if (row.count === 0) continue;
    lines.push(`| ${row.category} | ${String(row.count)} | ${cell(row.rssBytes)} | ${cell(row.pssBytes)} |`);
  }
  lines.push(`| **total** | | **${cell(totalRssBytes)}** | **${cell(totalPssBytes)}** |`);
  return lines.join("\n");
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(bin)) throw new Error(`missing ${bin}. Run: npm run build -w @chaeyn/classify-server`);
  const home = options.home === null ? mkdtempSync(path.join(tmpdir(), "classify-bench-procs-")) : path.resolve(options.home);
  mkdirSync(home, { recursive: true });
  const dataDir = prepareHome(home);
  const credentials = mkdtempSync(path.join(tmpdir(), "classify-bench-procs-cred-"));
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
    const socketPath = path.join(dataDir, "server.sock");
    const added = await rpc(socketPath, "account.add", {
      kind: "subscription",
      engine: "claude",
      id: ACCOUNT,
      label: "Bench subscription",
    });
    if (added.status !== "signed-in") throw new Error(`the subscription account is ${String(added.status)} after account.add`);
    const conversations = [];
    for (let index = 0; index < options.conversations; index += 1) {
      const bot = `bench-procs-${String(index)}`;
      await rpc(socketPath, "bot.create", { id: bot, name: `Procs ${String(index)}`, chain: [{ account: ACCOUNT, model: MODEL }] });
      const found = (await rpc(socketPath, "bot.list", {})).conversations.find((item) => item.bot === bot && item.kind === "main");
      if (found === undefined) throw new Error(`no main conversation for ${bot}`);
      conversations.push(found.id);
    }
    for (const [index, conversation] of conversations.entries()) {
      for (let turn = 0; turn < 2; turn += 1) {
        const sent = await rpc(socketPath, "conversation.send", {
          conversation,
          id: `procs-${String(index)}-${String(turn)}`,
          text: `Question ${String(turn + 1)}.`,
        });
        const done = await turnDone(socketPath, conversation, sent.turn);
        if (done.state !== "done") throw new Error(`turn ${String(turn + 1)} of conversation ${String(index)} ended ${String(done.state)}`);
      }
    }
    await sleep(3000);
    const rootPid = serve.child.pid;
    const rows = treeRows(measureTree(), rootPid);
    const categories = sumByCategory(rows, rootPid);
    const totalRssBytes = categories.reduce((sum, row) => sum + row.rssBytes, 0);
    const totalPssBytes = categories.reduce((sum, row) => sum + row.pssBytes, 0);
    const result = {
      node: process.version,
      platform: process.platform,
      conversations: options.conversations,
      categories: categories.map((row) => ({
        category: row.category,
        count: row.count,
        rssMb: row.rssBytes / 1048576,
        pssMb: row.pssBytes / 1048576,
      })),
      totalRssMb: totalRssBytes / 1048576,
      totalPssMb: totalPssBytes / 1048576,
      processes: rows
        .filter((row) => categorizeProcess(row, rootPid) === "other")
        .map((row) => ({ pid: row.pid, ppid: row.ppid, argv: row.argv })),
    };
    process.stdout.write(
      `\nprocess tree (${result.platform}, node ${result.node}, ${String(options.conversations)} Claude conversations)\n\n${renderTable(categories, totalRssBytes, totalPssBytes)}\n`,
    );
    if (options.json !== null) writeFileSync(options.json, `${JSON.stringify(result, null, 2)}\n`);
  } finally {
    if (serve !== undefined) await stopServe(serve);
    await model.close();
    rmSync(credentials, { recursive: true, force: true });
    if (options.home === null) rmSync(home, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`bench:procs: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  });
}
