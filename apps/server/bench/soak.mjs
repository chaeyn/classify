#!/usr/bin/env node
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { createPublicKey, generateKeyPairSync, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { ConnectSession, PATH_RANK, fromBase64url, generateNoiseKeypair } from "@chaeyn/classify-protocol/connect";
import * as Y from "yjs";
import { startFakeModel } from "./fake-model.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, "..");
const bin = path.join(serverDir, "dist/cli/bin.js");

function parseArgs(argv) {
  const options = { turns: 2000, bots: 40, memoryMs: 2000 };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--turns") options.turns = Number(argv[(index += 1)]);
    else if (arg === "--bots") options.bots = Number(argv[(index += 1)]);
    else if (arg === "--memory-ms") options.memoryMs = Number(argv[(index += 1)]);
    else throw new Error(`unknown argument ${arg}`);
  }
  if (!Number.isInteger(options.turns) || options.turns < 1) throw new Error("--turns needs a positive whole number");
  if (!Number.isInteger(options.bots) || options.bots < 1) throw new Error("--bots needs a positive whole number");
  return options;
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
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

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => {
        resolve(port);
      });
    });
  });
}

function startRelay() {
  const http = createServer();
  const wss = new WebSocketServer({ server: http, maxPayload: 4 * 1024 * 1024, perMessageDeflate: false });
  const servers = new Map();
  const clients = new Map();
  let nextClient = 1;
  wss.on("connection", (socket, req) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const match = /^\/s\/([^/]+)$/.exec(url.pathname);
    const serverId = match?.[1] ?? "";
    if (url.searchParams.get("role") === "server") {
      const entry = { socket, clients: new Map() };
      servers.set(serverId, entry);
      socket.send(JSON.stringify({ nonce: "soak-nonce" }));
      socket.on("message", (data, isBinary) => {
        if (!isBinary) {
          try {
            const parsed = JSON.parse(Buffer.from(data).toString("utf8"));
            if (parsed.ok === true) return;
          } catch {
            socket.close();
            return;
          }
          socket.send(JSON.stringify({ ok: true }));
          return;
        }
        const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (bytes.length < 4) return;
        const id = bytes.readUInt32BE(0);
        const payload = bytes.subarray(4);
        const client = entry.clients.get(id);
        if (client === undefined) return;
        if (payload.length === 0) client.close();
        else client.send(payload);
      });
      socket.on("close", () => {
        if (servers.get(serverId) === entry) servers.delete(serverId);
      });
      return;
    }
    const id = nextClient;
    nextClient += 1;
    clients.set(socket, id);
    socket.on("message", (data, isBinary) => {
      if (!isBinary) return;
      const entry = servers.get(serverId);
      if (entry === undefined) return;
      entry.clients.set(id, socket);
      const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
      const frame = Buffer.alloc(4 + payload.length);
      frame.writeUInt32BE(id, 0);
      payload.copy(frame, 4);
      entry.socket.send(frame);
    });
    socket.on("close", () => {
      clients.delete(socket);
      const entry = servers.get(serverId);
      if (entry === undefined) return;
      entry.clients.delete(id);
      const frame = Buffer.alloc(4);
      frame.writeUInt32BE(id, 0);
      if (entry.socket.readyState === WebSocket.OPEN) entry.socket.send(frame);
    });
  });
  return new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", () => {
      const address = http.address();
      if (address === null || typeof address === "string") {
        reject(new Error("no relay port"));
        return;
      }
      resolve({
        port: address.port,
        close: () =>
          new Promise((done) => {
            for (const client of wss.clients) client.terminate();
            wss.close(() => {
              http.close(() => {
                done();
              });
            });
          }),
      });
    });
  });
}

function startServe(env) {
  return freePort().then((port) => {
    const child = spawn(process.execPath, [bin, "serve", "--port", String(port)], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const state = { port, child, output: "", listening: false };
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      state.output += chunk;
      if (state.output.includes('"event":"listening"')) state.listening = true;
    });
    return state;
  });
}

async function waitForListening(state, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (!state.listening) {
    if (state.child.exitCode !== null) throw new Error(`the daemon exited early\n${state.output}`);
    if (Date.now() > deadline) throw new Error(`the daemon did not listen\n${state.output}`);
    await sleep(10);
  }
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

async function waitForRelay(state, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (!state.output.includes('"event":"relay-registered"')) {
    if (state.child.exitCode !== null) throw new Error(`the daemon exited early\n${state.output}`);
    if (Date.now() > deadline) throw new Error("the daemon did not register with the relay");
    await sleep(20);
  }
}

async function waitTurnDone(socketPath, conversation, turn, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const page = await rpc(socketPath, "conversation.read", { conversation });
    const row = page.turns.find((item) => item.id === turn);
    if (row !== undefined && row.state !== "running" && row.state !== "queued") return row;
    await sleep(2);
  }
  throw new Error(`turn ${turn} did not finish`);
}

function insertSoakWorker(dataDir, botId, conversationId) {
  const db = new DatabaseSync(path.join(dataDir, "maru.db"));
  try {
    db.exec("PRAGMA busy_timeout=5000");
    const now = new Date().toISOString();
    db.prepare("INSERT OR IGNORE INTO devices (id, name, kind, public_key, paired_at) VALUES (?, ?, 'joined', NULL, ?)").run(
      "soak-device",
      "Soak Device",
      now,
    );
    db.prepare(
      `INSERT OR IGNORE INTO workers (
        id, bot_id, conversation_id, kind, prompt, status, title, device_id, tmux_target, capabilities, started_at, updated_at
      ) VALUES (?, ?, ?, 'local-agent', 'soak', 'running', 'Soak Worker', 'soak-device', 'soak:0', ?, ?, ?)`,
    ).run("soak-worker", botId, conversationId, JSON.stringify(["terminal"]), now, now);
  } finally {
    db.close();
  }
}

function clientIdentity() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new Error("no public key");
  return {
    ed25519PublicKey: fromBase64url(jwk.x),
    ed25519PrivateKey: privateKey,
    noise: generateNoiseKeypair(),
  };
}

function relayStream(ws) {
  const stream = {
    onmessage: null,
    onclose: null,
    send(data) {
      if (ws.readyState === WebSocket.OPEN) ws.send(Buffer.from(data));
    },
    close(code = 1000, reason = "") {
      ws.close(code, reason);
    },
  };
  ws.on("message", (data, isBinary) => {
    if (!isBinary) return;
    const bytes = Buffer.isBuffer(data) ? new Uint8Array(data) : new Uint8Array(Buffer.from(data));
    stream.onmessage?.(bytes);
  });
  ws.on("close", (code, reason) => {
    stream.onclose?.(code, reason.toString());
  });
  return stream;
}

async function openConnect(relayUrl, info) {
  const url = `${relayUrl.replace(/^http/, "ws")}/s/${info.server}`;
  const ws = new WebSocket(url, { perMessageDeflate: false });
  await new Promise((resolve, reject) => {
    ws.once("open", () => {
      resolve();
    });
    ws.once("error", reject);
  });
  const stream = relayStream(ws);
  const session = await ConnectSession.connect(stream, {
    identity: clientIdentity(),
    serverId: info.server,
    expectedPeerKey: fromBase64url(info.publicKey),
    pathRank: PATH_RANK.relay,
    pathKind: "relay",
  });
  return { session, ws };
}

async function terminalCycle(port, socketPath) {
  const opened = await rpc(socketPath, "terminal.openState", { target: { kind: "worker", id: "soak-worker" }, mode: "watch" });
  const ws = new WebSocket(`ws://127.0.0.1:${String(port)}${opened.path}`);
  await new Promise((resolve, reject) => {
    ws.once("open", () => {
      resolve();
    });
    ws.once("error", reject);
  });
  await sleep(40);
  ws.terminate();
  await sleep(80);
}

function base64url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

async function editDocument(socketPath, docs, botId, text) {
  const id = `soak-doc-${botId}`;
  let doc = docs.get(id);
  if (doc === undefined) {
    doc = new Y.Doc();
    docs.set(id, doc);
    await rpc(socketPath, "document.create", {
      id,
      kind: "page",
      parent: null,
      position: "a0",
      title: `Soak ${botId}`,
      body: "",
      key: randomUUID(),
    });
  }
  const synced = await rpc(socketPath, "document.sync", {
    documents: [{ id, stateVector: base64url(Y.encodeStateVector(doc)) }],
  });
  const entry = synced.documents?.[0];
  if (entry !== undefined) Y.applyUpdate(doc, Buffer.from(entry.update, "base64url"));
  const before = Y.encodeStateVector(doc);
  const body = doc.getText("body");
  body.insert(body.length, `${text}\n`);
  const update = Y.encodeStateAsUpdate(doc, before);
  if (update.byteLength > 0) {
    await rpc(socketPath, "document.push", { id, update: base64url(update), key: randomUUID() });
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(bin)) throw new Error(`missing ${bin}. Run: npm run build -w @chaeyn/classify-server`);
  const home = mkdtempSync(path.join(tmpdir(), "classify-bench-soak-"));
  const dataDir = path.join(home, "maru");
  const credentials = mkdtempSync(path.join(tmpdir(), "classify-bench-soak-cred-"));
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(credentials, "maru-sealing-key"), Buffer.alloc(32, 7));
  const relay = await startRelay();
  writeFileSync(path.join(dataDir, "relays.json"), `${JSON.stringify({ relays: [`http://127.0.0.1:${String(relay.port)}`] }, null, 2)}\n`);
  const model = await startFakeModel();
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    MARU_HOME: dataDir,
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    TMUX_TMPDIR: path.join(home, "tmux"),
    LANG: process.env.LANG ?? "C.UTF-8",
    CREDENTIALS_DIRECTORY: credentials,
    CLASSIFY_MEMORY_LOG_MS: String(options.memoryMs),
    ANTHROPIC_BASE_URL: model.baseUrl.replace(/\/v1\/?$/, ""),
    CLAUDE_CODE_OAUTH_TOKEN: "bench-not-a-token",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1",
  };
  mkdirSync(env.TMUX_TMPDIR, { recursive: true });
  let serve;
  try {
    serve = await startServe(env);
    await waitForListening(serve);
    const socketPath = path.join(dataDir, "server.sock");
    const logFile = path.join(dataDir, "logs", "daemon.log");
    await waitForRelay(serve);
    let logOffset = 0;
    const drainLog = () => {
      if (!existsSync(logFile)) return;
      const size = statSync(logFile).size;
      if (size <= logOffset) return;
      const bytes = readFileSync(logFile);
      const chunk = bytes.subarray(logOffset, size).toString("utf8");
      logOffset = size;
      for (const line of chunk.split("\n")) {
        if (line.length > 0 && line.includes('"event":"memory"')) process.stdout.write(`${line}\n`);
      }
    };
    const memoryPoll = setInterval(drainLog, 250);
    memoryPoll.unref();

    await rpc(socketPath, "account.add", {
      kind: "api-key",
      id: "soak-account",
      label: "Soak",
      provider: "openai-compatible",
      apiKey: "bench-not-a-key",
      baseUrl: model.baseUrl,
    });
    const conversations = new Map();
    for (let index = 0; index < options.bots; index += 1) {
      const id = `soak-bot-${String(index).padStart(3, "0")}`;
      await rpc(socketPath, "bot.create", {
        id,
        name: `Soak ${String(index)}`,
        chain: [{ account: "soak-account", model: "fake-model" }],
      });
      const listed = await rpc(socketPath, "bot.list", {});
      const main = listed.conversations.find((item) => item.bot === id && item.kind === "main");
      if (main === undefined) throw new Error(`no main conversation for ${id}`);
      conversations.set(id, main.id);
    }
    const firstBot = `soak-bot-${String(0).padStart(3, "0")}`;
    const firstConversation = conversations.get(firstBot);
    if (firstConversation === undefined) throw new Error("no first conversation");
    insertSoakWorker(dataDir, firstBot, firstConversation);
    const info = await rpc(socketPath, "connect.info", {});

    const docs = new Map();
    const botIds = [...conversations.keys()];
    for (let turn = 0; turn < options.turns; turn += 1) {
      const bot = botIds[turn % botIds.length];
      const conversation = conversations.get(bot);
      if (conversation === undefined) throw new Error(`no conversation for ${bot}`);
      const sent = await rpc(socketPath, "conversation.send", {
        conversation,
        id: `soak-${String(turn)}-${randomUUID()}`,
        text: `Soak turn ${String(turn)}.`,
      });
      const done = await waitTurnDone(socketPath, conversation, sent.turn);
      if (done.state !== "done") throw new Error(`turn ${String(turn)} ended ${String(done.state)}`);
      if (turn % 10 === 0) {
        const docBot = botIds[Math.floor(turn / 10) % botIds.length];
        if (docBot === undefined) throw new Error("no document bot");
        await editDocument(socketPath, docs, docBot, `${docBot}-${String(turn)}-${"x".repeat(200)}`);
      }
      if (turn % 100 === 0) await terminalCycle(serve.port, socketPath);
      if (turn % 100 === 50) {
        const session = await openConnect(`http://127.0.0.1:${String(relay.port)}`, info);
        await sleep(40);
        session.session.close();
        session.ws.close();
        await sleep(20);
      }
      if (turn % 100 === 0) drainLog();
    }
    drainLog();
    clearInterval(memoryPoll);
    for (const doc of docs.values()) doc.destroy();
  } finally {
    if (serve !== undefined) await stopServe(serve);
    await model.close();
    await relay.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(credentials, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`bench:soak: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  });
}
