#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey, randomUUID, sign, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { open as openFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { connect as netConnect, createServer as createNetServer } from "node:net";
import { platform, arch, cpus, loadavg, tmpdir } from "node:os";
import process from "node:process";
import path from "node:path";
import { setTimeout as sleepTimer } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocket } from "ws";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const classifyBin = path.join(root, "apps", "server", "dist", "cli", "bin.js");
const protocolDist = path.join(root, "packages", "protocol", "dist", "connect", "index.js");
const terminalStateDist = path.join(root, "packages", "protocol", "dist", "terminal-state", "index.js");
const screenDist = path.join(root, "apps", "server", "dist", "terminal", "screen.js");
const relayDir = path.join(root, "workers", "relay");
const PUBLIC_RELAY = "https://relay.maru.chaeyn.com";
const DEFAULT_TRANSFER_BYTES = 100 * 1024 * 1024;
const DEFAULT_ICE_SERVERS = ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"];
const DEVICE_CHUNK_BYTES = 524_288;
const MAX_BINARY_ASK_BYTES = 4 * 1024 * 1024;
const BENCH_VERSION = "0.1.0-beta.1";
export const TRANSFER_MARKER = "BENCH_TRANSFER_GO";
export const CLIENT_ERROR_MARKER = "BENCH_TRANSFER_ERROR";
const DIRECT_ATTACH_TIMEOUT_MS = 20_000;
const RELAY_ATTACH_TIMEOUT_MS = 5_000;
const require = createRequire(import.meta.url);

export function clientErrorMarker(message) {
  return `${CLIENT_ERROR_MARKER}: ${message}`;
}

function readClientMarker(messages) {
  if (!Array.isArray(messages)) return null;
  let error = null;
  for (const message of messages) {
    const text = message?.text;
    if (typeof text !== "string") continue;
    if (text === TRANSFER_MARKER) return { kind: "transfer", error: null };
    if (error === null && text.startsWith(CLIENT_ERROR_MARKER)) {
      error = text.slice(CLIENT_ERROR_MARKER.length).replace(/^:\s*/, "");
    }
  }
  return error === null ? null : { kind: "error", error };
}

function wranglerBinPath() {
  return path.join(path.dirname(require.resolve("wrangler/package.json")), "bin", "wrangler.js");
}

async function loadFakeModel() {
  const module = await import(pathToFileURL(path.join(root, "apps/server/bench/fake-model.mjs")).href);
  return module.startFakeModel;
}

let protocolPromise = null;
let connectPromise = null;
let terminalStatePromise = null;
let screenPromise = null;

export function parseArgs(argv) {
  const options = {
    path: "relay",
    relay: null,
    localRelay: false,
    runs: 5,
    transferRuns: null,
    tokenRuns: null,
    rpcCalls: 20,
    transferBytes: DEFAULT_TRANSFER_BYTES,
    json: null,
    proxyBind: null,
    addressUrl: null,
    ice: "stun",
    skipTransfer: false,
    skipToken: false,
    skipChat: false,
    delayMs: 0,
    lossPct: 0,
    retransmitMs: 200,
    relaySeconds: 0,
    networkRuns: 0,
    networkWatch: false,
    networkWatchSimulate: false,
    networkWatchFlap: 0,
    networkTimeoutMs: null,
    networkDirectTimeoutMs: 5_000,
    holePunchOnly: false,
    serveSession: null,
    serverOut: null,
    clientSession: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--path") options.path = pickPath(valueOf(argv, ++index, flag));
    else if (flag === "--relay") options.relay = valueOf(argv, ++index, flag);
    else if (flag === "--local-relay") options.localRelay = true;
    else if (flag === "--runs") options.runs = positive(valueOf(argv, ++index, flag), flag);
    else if (flag === "--transfer-runs") options.transferRuns = positive(valueOf(argv, ++index, flag), flag);
    else if (flag === "--token-runs") options.tokenRuns = positive(valueOf(argv, ++index, flag), flag);
    else if (flag === "--rpc-calls") options.rpcCalls = positive(valueOf(argv, ++index, flag), flag);
    else if (flag === "--transfer-bytes") options.transferBytes = positive(valueOf(argv, ++index, flag), flag);
    else if (flag === "--json") options.json = valueOf(argv, ++index, flag);
    else if (flag === "--proxy-bind") options.proxyBind = valueOf(argv, ++index, flag);
    else if (flag === "--address-url") options.addressUrl = valueOf(argv, ++index, flag);
    else if (flag === "--ice") options.ice = pickIce(valueOf(argv, ++index, flag));
    else if (flag === "--skip-transfer") options.skipTransfer = true;
    else if (flag === "--skip-token") options.skipToken = true;
    else if (flag === "--skip-chat") options.skipChat = true;
    else if (flag === "--delay-ms") options.delayMs = nonNegative(valueOf(argv, ++index, flag), flag);
    else if (flag === "--loss-pct") options.lossPct = percentage(valueOf(argv, ++index, flag), flag);
    else if (flag === "--retransmit-ms") options.retransmitMs = nonNegative(valueOf(argv, ++index, flag), flag);
    else if (flag === "--relay-seconds") options.relaySeconds = positive(valueOf(argv, ++index, flag), flag);
    else if (flag === "--network-runs") options.networkRuns = positive(valueOf(argv, ++index, flag), flag);
    else if (flag === "--network-watch") options.networkWatch = true;
    else if (flag === "--network-watch-simulate") options.networkWatchSimulate = true;
    else if (flag === "--network-watch-flap") options.networkWatchFlap = positive(valueOf(argv, ++index, flag), flag);
    else if (flag === "--network-timeout-ms") options.networkTimeoutMs = positive(valueOf(argv, ++index, flag), flag);
    else if (flag === "--network-direct-timeout-ms") options.networkDirectTimeoutMs = nonNegative(valueOf(argv, ++index, flag), flag);
    else if (flag === "--hole-punch-only") options.holePunchOnly = true;
    else if (flag === "--serve-session") options.serveSession = valueOf(argv, ++index, flag);
    else if (flag === "--server-out") options.serverOut = valueOf(argv, ++index, flag);
    else if (flag === "--client-session") options.clientSession = valueOf(argv, ++index, flag);
    else throw new Error(`unknown option ${String(flag)}`);
  }
  if (options.networkWatch && options.path !== "direct" && options.clientSession === null) {
    throw new Error("--network-watch needs --path direct");
  }
  if (options.networkRuns > 0 && options.path !== "direct" && options.clientSession === null) {
    throw new Error("--network-runs needs --path direct");
  }
  if (options.networkWatchSimulate) {
    if (options.clientSession !== null || options.path !== "direct") {
      throw new Error("--network-watch-simulate needs --path direct");
    }
    options.networkWatch = true;
    if (options.networkRuns === 0) options.networkRuns = options.runs;
  }
  if (options.networkWatchFlap > 0 && !options.networkWatchSimulate) {
    throw new Error("--network-watch-flap needs --network-watch-simulate");
  }
  if (options.networkWatch && options.networkRuns === 0 && options.clientSession === null) {
    options.networkRuns = options.runs;
  }
  return options;
}

function valueOf(argv, index, flag) {
  const value = argv[index];
  if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
  return value;
}

function pickPath(value) {
  if (value === "address" || value === "relay" || value === "direct") return value;
  throw new Error("--path takes address, relay, or direct");
}

function pickIce(value) {
  if (value === "host" || value === "stun") return value;
  throw new Error("--ice takes host or stun");
}

function positive(value, flag) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw new Error(`${flag} needs a positive whole number`);
  return number;
}

function nonNegative(value, flag) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new Error(`${flag} needs a number of 0 or more`);
  return number;
}

function percentage(value, flag) {
  const number = nonNegative(value, flag);
  if (number > 100) throw new Error(`${flag} needs a number from 0 to 100`);
  return number;
}

export class DelayLine {
  constructor(deliver, config) {
    this.#deliver = deliver;
    this.#config = config;
    this.#busyUntil = 0;
  }

  #deliver;
  #config;
  #busyUntil;
  #queue = [];
  #timer = null;
  #closed = false;

  push(item) {
    if (this.#closed) return;
    const now = performance.now();
    const lost = Math.random() * 100 < this.#config.lossPct;
    const due = Math.max(now + this.#config.delayMs, this.#busyUntil) + (lost ? this.#config.retransmitMs : 0);
    this.#busyUntil = due;
    this.#queue.push({ item, at: due });
    this.#schedule();
  }

  #schedule() {
    if (this.#closed || this.#timer !== null || this.#queue.length === 0) return;
    const wait = Math.max(0, this.#queue[0].at - performance.now());
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#drain();
    }, wait);
  }

  #drain() {
    if (this.#closed) return;
    const now = performance.now();
    while (this.#queue.length > 0 && this.#queue[0].at <= now) {
      const next = this.#queue.shift();
      this.#deliver(next.item);
    }
    this.#schedule();
  }

  get pending() {
    return this.#queue.length;
  }

  close() {
    this.#closed = true;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#queue = [];
  }
}

function hasNetem(options) {
  return options.delayMs > 0 || options.lossPct > 0;
}

function netemConfig(options) {
  return { delayMs: options.delayMs, lossPct: options.lossPct, retransmitMs: options.retransmitMs };
}

export function round(value, digits = 2) {
  if (value === null || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function quantile(sorted, q) {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0] ?? null;
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const low = sorted[lower] ?? 0;
  const high = sorted[upper] ?? low;
  return low + (high - low) * (position - lower);
}

export function summarize(samples, digits = 2) {
  const finite = samples.filter((value) => typeof value === "number" && Number.isFinite(value));
  const sorted = [...finite].sort((a, b) => a - b);
  if (sorted.length === 0) return { runs: 0, samples: 0, p50: null, p95: null, min: null, max: null, spread: null };
  return {
    runs: finite.length,
    samples: finite.length,
    p50: round(quantile(sorted, 0.5), digits),
    p95: round(quantile(sorted, 0.95), digits),
    min: round(sorted[0], digits),
    max: round(sorted[sorted.length - 1], digits),
    spread: round(sorted[sorted.length - 1] - sorted[0], digits),
  };
}

export function normalizeRelay(url) {
  const trimmed = url.replace(/\/+$/, "");
  return {
    stored: trimmed.replace(/^ws:/, "http:").replace(/^wss:/, "https:"),
    socket: trimmed.replace(/^http:/, "ws:").replace(/^https:/, "wss:"),
  };
}

function distUrl(relative) {
  return pathToFileURL(path.join(root, relative)).href;
}

async function loadCoreBuilt() {
  if (protocolPromise === null) protocolPromise = import(distUrl("packages/protocol/dist/index.js"));
  if (connectPromise === null) connectPromise = import(distUrl("packages/protocol/dist/connect/index.js"));
  const [protocol, connect] = await Promise.all([protocolPromise, connectPromise]);
  return { protocol, connect };
}

async function loadBuilt() {
  if (terminalStatePromise === null) terminalStatePromise = import(distUrl("packages/protocol/dist/terminal-state/index.js"));
  if (screenPromise === null) screenPromise = import(distUrl("apps/server/dist/terminal/screen.js"));
  const [core, terminalState, screen] = await Promise.all([loadCoreBuilt(), terminalStatePromise, screenPromise]);
  return { ...core, terminalState, screen };
}

function childEnv(home, dataDir, credentials) {
  const env = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    MARU_HOME: dataDir,
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    LANG: process.env.LANG ?? "C.UTF-8",
    CLASSIFY_ENGINE_GUARD: "1",
    CREDENTIALS_DIRECTORY: credentials,
    TMUX_TMPDIR: path.join(home, "tmux"),
    NO_COLOR: "1",
  };
  mkdirSync(env.TMUX_TMPDIR, { recursive: true });
  return env;
}

function killGroup(child) {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {}
  }
}

function startRelayProcess(port, home) {
  const inspector = freePortNumber();
  const child = spawn(
    process.execPath,
    [
      wranglerBinPath(),
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      String(inspector),
      "--persist-to",
      path.join(home, "relay-state"),
    ],
    {
      cwd: relayDir,
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, ".config"),
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_HIDE_BANNER: "true",
        CI: "1",
        NO_COLOR: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  const state = { child, output: "" };
  const append = (chunk) => {
    state.output += chunk.toString();
    if (state.output.length > 200_000) state.output = state.output.slice(-100_000);
  };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  return state;
}

function freePortNumber() {
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      "const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})",
    ],
    { encoding: "utf8" },
  );
  const port = Number.parseInt(result.stdout.trim(), 10);
  if (!Number.isInteger(port) || port <= 0) throw new Error("could not allocate a port");
  return port;
}

async function freePort() {
  const server = createNetServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const { port } = address;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function startServerProcess(dataDir, home, credentials, port) {
  const child = spawn(process.execPath, [classifyBin, "serve", "--port", String(port)], {
    cwd: root,
    env: childEnv(home, dataDir, credentials),
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  const state = { child, output: "", dataDir, eventCounts: {} };
  let pending = "";
  const append = (chunk) => {
    const text = pending + chunk.toString();
    const lines = text.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const match = /"event":"([^"]+)"/.exec(line);
      if (match === null) continue;
      const event = match[1];
      state.eventCounts[event] = (state.eventCounts[event] ?? 0) + 1;
    }
    state.output += text;
    if (state.output.length > 200_000) state.output = state.output.slice(-100_000);
  };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  return state;
}

async function stopProcess(state) {
  if (state?.child === undefined || state.child.exitCode !== null) return;
  const exited = new Promise((resolve) => {
    state.child.once("exit", resolve);
  });
  killGroup(state.child);
  const timer = setTimeout(() => {
    try {
      process.kill(-state.child.pid, "SIGKILL");
    } catch {}
  }, 5000);
  await exited;
  clearTimeout(timer);
}

function unixRequest(socketPath, method, pathname, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { socketPath, path: pathname, method, headers: { "content-type": "application/json" } },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch (error) {
            reject(new Error("non-JSON daemon response", { cause: error }));
          }
        });
      },
    );
    request.on("error", reject);
    request.setTimeout(timeoutMs ?? 60_000, () => {
      request.destroy(new Error(`daemon ${method} ${pathname} timed out`));
    });
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function waitFor(label, predicate, timeoutMs = 30_000) {
  const started = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out: ${label}`);
    await sleepTimer(25);
  }
}

export async function waitForClientMarker(read, timeoutMs = 180_000) {
  let marker = null;
  await waitFor(
    "the client transfer marker",
    async () => {
      let page;
      try {
        page = await read();
      } catch {
        return false;
      }
      marker = readClientMarker(page?.messages);
      return marker !== null;
    },
    timeoutMs,
  );
  return marker;
}

async function unixRpc(socketPath, method, params, timeoutMs = 60_000) {
  const response = await unixRequest(socketPath, "POST", "/rpc", { id: 1, method, params }, timeoutMs);
  if (response?.ok !== true) {
    const error = new Error(typeof response?.error?.message === "string" ? response.error.message : `${method} failed`);
    error.code = response?.error?.code;
    throw error;
  }
  return response.result;
}

async function waitServerReady(state) {
  await waitFor(
    "the server to listen",
    async () => {
      if (state.child.exitCode !== null) throw new Error(`the server exited early:\n${state.output}`);
      if (!state.output.includes('"event":"listening"')) return false;
      try {
        const status = await unixRequest(path.join(state.dataDir, "server.sock"), "GET", "/status", undefined, 1000);
        if (status?.ok !== true) return false;
        state.port = status.port;
        state.socketPath = status.socketPath;
        return true;
      } catch {
        return false;
      }
    },
    30_000,
  );
}

function makeIdentity(connect) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new Error("no public key");
  return {
    privateKey,
    publicKey: jwk.x,
    noise: connect.generateNoiseKeypair(),
    ed25519PublicKey: connect.fromBase64url(jwk.x),
  };
}

async function pairDevice(socketPath, port, identity) {
  const issued = await unixRpc(socketPath, "device.add", { name: "test-box", kind: "joined", key: randomUUID() });
  const response = await fetch(`http://127.0.0.1:${String(port)}/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: issued.code, publicKey: identity.publicKey, name: "test-box", kind: "joined" }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`POST /pair failed: ${JSON.stringify(body)}`);
  return { device: body.device, code: issued.code };
}

function createTransport(base) {
  let handler = null;
  let closeHandler = null;
  const queued = [];
  let queuedClose = null;
  const transport = {
    ...base,
    onmessage: null,
    onclose: null,
    push(data) {
      if (handler !== null) handler(data);
      else queued.push(data);
    },
    pushClose(code, reason) {
      if (closeHandler !== null) closeHandler(code, reason);
      else queuedClose = { code, reason };
    },
    setOnMessage(next) {
      handler = next;
      for (const data of queued.splice(0)) next(data);
    },
    setOnClose(next) {
      closeHandler = next;
      if (queuedClose !== null) {
        const { code, reason } = queuedClose;
        queuedClose = null;
        next(code, reason);
      }
    },
  };
  return transport;
}

function transportFromWebSocket(url, timeoutMs = 15_000, netem = null) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { perMessageDeflate: false, handshakeTimeout: timeoutMs });
    const outLine = netem === null ? null : new DelayLine((item) => ws.send(item), netem);
    const inLine = netem === null ? null : new DelayLine((bytes) => transport.push(bytes), netem);
    const transport = createTransport({
      kind: "address",
      websocket: ws,
      sent: 0,
      received: 0,
      send(data) {
        if (ws.readyState !== WebSocket.OPEN) throw new Error("the websocket is not open");
        transport.sent += 1;
        const bytes = Buffer.from(data);
        if (outLine === null) ws.send(bytes);
        else outLine.push(bytes);
      },
      sendText(text) {
        if (ws.readyState !== WebSocket.OPEN) throw new Error("the websocket is not open");
        transport.sent += 1;
        if (outLine === null) ws.send(text);
        else outLine.push(text);
      },
      close(code = 1000, reason = "") {
        outLine?.close();
        inLine?.close();
        ws.close(code, reason);
      },
    });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("the websocket did not open"));
    }, timeoutMs);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve(transport);
    });
    ws.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    ws.on("message", (data) => {
      transport.received += 1;
      const bytes = Buffer.isBuffer(data)
        ? new Uint8Array(data)
        : Array.isArray(data)
          ? new Uint8Array(Buffer.concat(data))
          : new Uint8Array(data);
      if (inLine === null) transport.push(bytes);
      else inLine.push(bytes);
    });
    ws.on("close", (code, reason) => {
      outLine?.close();
      inLine?.close();
      transport.pushClose(code, reason.toString("utf8"));
    });
  });
}

function relaySocketUrl(relay, server) {
  const { socket } = normalizeRelay(relay);
  return `${socket}/s/${server}`;
}

async function openRelayWebSocket(relay, server, timeoutMs = 15_000, onSocket = null, signal = null) {
  if (signal?.aborted) throw new Error("the relay dial was cancelled");
  const ws = new WebSocket(relaySocketUrl(relay, server), { perMessageDeflate: false, handshakeTimeout: timeoutMs });
  let cancelled = false;
  let cancelOpen = null;
  let finishOpen = null;
  const cancelSocket = () => {
    if (cancelled) return;
    cancelled = true;
    try {
      ws.terminate();
    } catch {}
    cancelOpen?.();
  };
  onSocket?.(cancelSocket);
  const onAbort = () => {
    finishOpen?.(new Error("the relay dial was cancelled"));
  };
  await new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("the relay dial was cancelled"));
      return;
    }
    if (cancelled) {
      reject(new Error("the relay socket was cancelled"));
      return;
    }
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (error === undefined) {
        resolve();
      } else {
        if (!cancelled) {
          try {
            ws.terminate();
          } catch {}
        }
        reject(error);
      }
    };
    finishOpen = finish;
    const timer = setTimeout(() => {
      finish(new Error("the relay did not answer"));
    }, timeoutMs);
    timer.unref?.();
    cancelOpen = () => {
      finish(new Error("the relay socket was cancelled"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    ws.once("open", () => {
      finish();
    });
    ws.once("error", (error) => {
      finish(error);
    });
    ws.on("close", () => {
      finish(new Error("the relay closed before it answered"));
    });
  });
  return ws;
}

const RELAY_REDIAL_OPEN_TIMEOUT_MS = 3_000;
const FULL_REDIAL_BASE_DELAY_MS = 200;
const FULL_REDIAL_WATCH_CAP_MS = 1_000;
const FULL_REDIAL_CAP_MS = 30_000;

function errorCodeOf(error) {
  if (error === null || typeof error !== "object") return null;
  return typeof error.code === "number" ? error.code : null;
}

function errorReasonOf(error) {
  if (error === null || typeof error !== "object") return "";
  return typeof error.reason === "string" ? error.reason : "";
}

async function hangRelayOpen(timeoutMs, signal) {
  return new Promise((_, reject) => {
    if (signal?.aborted) {
      reject(new Error("the relay dial was cancelled"));
      return;
    }
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    };
    const timer = setTimeout(() => {
      finish(new Error("the relay did not answer"));
    }, timeoutMs);
    timer.unref?.();
    const onAbort = () => {
      finish(new Error("the relay dial was cancelled"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function abortableSleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

async function attachRelayPath(keyReach, session, options, connect, tunnel, onSocket = null, isCancelled = () => false) {
  if (keyReach.relays.length === 0) throw new Error("the key reach has no relay");
  const signal = options?.signal ?? null;
  const openSocket = options?.openSocket ?? openRelayWebSocket;
  const openTimeoutMs = options?.relayOpenTimeoutMs ?? RELAY_REDIAL_OPEN_TIMEOUT_MS;
  const attachTimeoutMs = Math.min(options?.connectTimeoutMs ?? RELAY_ATTACH_TIMEOUT_MS, RELAY_ATTACH_TIMEOUT_MS);
  const controller = new AbortController();
  const onExternalAbort = () => {
    controller.abort();
  };
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", onExternalAbort, { once: true });
  const cancelled = (stage) => {
    const failure = new Error("the relay redial was cancelled");
    failure.stage = stage;
    return failure;
  };
  const attempts = keyReach.relays.map(async (relay) => {
    if (isCancelled() || controller.signal.aborted) throw cancelled("open");
    let ws;
    try {
      ws = await openSocket(relay, keyReach.server, openTimeoutMs, onSocket, controller.signal);
    } catch (error) {
      if (isCancelled() || controller.signal.aborted) throw cancelled("open");
      const failure = error instanceof Error ? error : new Error(String(error));
      if (failure.stage === undefined) failure.stage = "open";
      throw failure;
    }
    if (isCancelled() || controller.signal.aborted) {
      try {
        ws.terminate();
      } catch {}
      throw cancelled("open");
    }
    const counter = tunnel?.counters ?? { sent: 0, received: 0 };
    const stream = streamFromWebSocket(ws, counter, options?.netem ?? null);
    const attach = session.attach(stream, { rank: connect.PATH_RANK.relay, kind: "relay" });
    let abortListener = null;
    const aborted = new Promise((_, reject) => {
      abortListener = () => {
        try {
          ws.terminate();
        } catch {}
        reject(cancelled("attach"));
      };
      if (controller.signal.aborted) abortListener();
      else controller.signal.addEventListener("abort", abortListener, { once: true });
    });
    try {
      const id = await withTimeout(Promise.race([attach, aborted]), attachTimeoutMs);
      return { ws, stream, counter, relay, id };
    } catch (error) {
      if (isCancelled() || controller.signal.aborted) throw cancelled("attach");
      const failure = error instanceof Error ? error : new Error(String(error));
      failure.stage = "attach";
      throw failure;
    } finally {
      if (abortListener !== null) controller.signal.removeEventListener("abort", abortListener);
    }
  });
  try {
    const winner = await Promise.any(attempts);
    controller.abort();
    void Promise.allSettled(attempts).then((results) => {
      for (const result of results) {
        if (result.status !== "fulfilled" || result.value === winner) continue;
        try {
          session.dropPath(result.value.id, 1006, "duplicate relay attach");
        } catch {}
        try {
          result.value.ws.terminate();
        } catch {}
      }
    });
    return winner;
  } catch (error) {
    controller.abort();
    if (isCancelled() || signal?.aborted) {
      throw cancelled(error?.stage === "attach" ? "attach" : "open");
    }
    const errors = error instanceof AggregateError ? error.errors : [error];
    const preferred =
      errors.find((entry) => entry?.stage === "attach") ??
      errors.find((entry) => entry?.stage === "open") ??
      errors[errors.length - 1];
    if (preferred instanceof Error) throw preferred;
    throw new Error(String(preferred ?? "the key reach has no relay"));
  } finally {
    signal?.removeEventListener("abort", onExternalAbort);
  }
}

function streamFromWebSocket(ws, counters, netem = null) {
  const outLine = netem === null ? null : new DelayLine((data) => ws.send(Buffer.from(data)), netem);
  const inLine = netem === null ? null : new DelayLine((bytes) => stream.onmessage?.(bytes), netem);
  const stream = {
    onmessage: null,
    onclose: null,
    stallUntil: 0,
    send(data) {
      if (performance.now() < stream.stallUntil) return;
      if (counters !== undefined) counters.sent += 1;
      if (outLine === null) ws.send(Buffer.from(data));
      else outLine.push(data);
    },
    close(code, reason) {
      outLine?.close();
      inLine?.close();
      const safe = code !== undefined && (code === 1000 || (code >= 3000 && code <= 4999)) ? code : 1000;
      ws.close(safe, reason);
    },
  };
  ws.on("message", (data) => {
    if (performance.now() < stream.stallUntil) return;
    if (counters !== undefined) counters.received += 1;
    const bytes = Buffer.isBuffer(data)
      ? new Uint8Array(data)
      : Array.isArray(data)
        ? new Uint8Array(Buffer.concat(data))
        : new Uint8Array(data);
    if (inLine === null) stream.onmessage?.(bytes);
    else inLine.push(bytes);
  });
  ws.on("close", (code, reason) => {
    outLine?.close();
    inLine?.close();
    stream.onclose?.(code, reason.toString("utf8"));
  });
  ws.on("error", () => undefined);
  return stream;
}

class BenchChannel {
  constructor(channel, netem = null, peer = null) {
    this.channel = channel;
    this.netem = netem;
    this.peer = peer;
    this.listener = null;
    this.outLine =
      netem === null
        ? null
        : new DelayLine((data) => {
            if (!this.peer?.dead) this.channel.sendMessageBinary(Buffer.from(data));
          }, netem);
    this.inLine =
      netem === null
        ? null
        : new DelayLine((data) => {
            if (!this.peer?.dead) this.listener?.(data);
          }, netem);
    this.channel.onMessage((data) => {
      if (this.peer?.dead) return;
      const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
      if (this.inLine === null) this.listener?.(bytes);
      else this.inLine.push(bytes);
    });
  }

  send(data) {
    if (this.peer?.dead) return;
    if (this.outLine === null) this.channel.sendMessageBinary(Buffer.from(data));
    else this.outLine.push(data);
  }

  close() {
    if (this.peer?.dead) return;
    this.outLine?.close();
    this.inLine?.close();
    this.channel.close();
  }

  isOpen() {
    return this.channel.isOpen();
  }

  bufferedAmount() {
    return this.channel.bufferedAmount();
  }

  setBufferedAmountLowThreshold(bytes) {
    this.channel.setBufferedAmountLowThreshold(bytes);
  }

  onBufferedAmountLow(listener) {
    this.channel.onBufferedAmountLow(listener);
  }

  onOpen(listener) {
    this.channel.onOpen(listener);
  }

  onClosed(listener) {
    this.channel.onClosed(listener);
  }

  onError(listener) {
    this.channel.onError(listener);
  }

  onMessage(listener) {
    this.listener = listener;
  }
}

class BenchPeer {
  constructor(label, iceServers, netem = null) {
    const native = require("node-datachannel");
    this.netem = netem;
    this.dead = false;
    this.closed = false;
    this.nativeClosed = false;
    this.pc = new native.PeerConnection(label, {
      iceServers: [...iceServers],
      disableAutoNegotiation: true,
    });
    this.candidateListener = null;
    this.stateListener = null;
    this.pc.onLocalCandidate((candidate, mid) => {
      this.candidateListener?.(candidate, mid);
    });
    this.pc.onStateChange((state) => {
      this.stateListener?.(state);
    });
  }

  createDataChannel(id, label, init) {
    return new BenchChannel(
      this.pc.createDataChannel(label, {
        negotiated: init.negotiated,
        id,
        unordered: !init.ordered,
        ...(init.maxRetransmits === undefined ? {} : { maxRetransmits: init.maxRetransmits }),
      }),
      this.netem,
      this,
    );
  }

  createOffer() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the WebRTC offer timed out")), 15_000);
      timer.unref?.();
      this.pc.onLocalDescription((sdp, type) => {
        if (type !== "offer") return;
        clearTimeout(timer);
        resolve(sdp);
      });
      this.pc.setLocalDescription("offer");
    });
  }

  acceptOffer(sdp) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the WebRTC answer timed out")), 15_000);
      timer.unref?.();
      this.pc.onLocalDescription((localSdp, type) => {
        if (type !== "answer") return;
        clearTimeout(timer);
        resolve(localSdp);
      });
      this.pc.setRemoteDescription(sdp, "offer");
      this.pc.setLocalDescription("answer");
    });
  }

  acceptAnswer(sdp) {
    this.pc.setRemoteDescription(sdp, "answer");
  }

  addRemoteCandidate(candidate, mid) {
    this.pc.addRemoteCandidate(candidate, mid);
  }

  onLocalCandidate(listener) {
    this.candidateListener = listener;
  }

  onStateChange(listener) {
    this.stateListener = listener;
  }

  selectedPair() {
    try {
      const pair = this.pc.getSelectedCandidatePair();
      if (pair === null || pair === undefined) return null;
      return { local: pair.local.type, remote: pair.remote.type, transport: pair.local.transportType };
    } catch {
      return null;
    }
  }

  simulateLoss() {
    this.dead = true;
  }

  disposeNative() {
    if (this.nativeClosed) return;
    this.nativeClosed = true;
    try {
      this.pc.close();
    } catch {}
  }

  close() {
    this.closed = true;
    if (this.dead) return;
    this.disposeNative();
  }
}

function connectTransport(session, mux = null) {
  const transport = createTransport({
    kind: "connect",
    session,
    sent: 0,
    received: 0,
    send(data) {
      transport.sent += 1;
      if (mux !== null) mux.send(0, data);
      else session.send(0, data);
    },
    close(code = 1000, reason = "") {
      session.close(code, reason);
    },
  });
  session.subscribe(0, (data) => {
    transport.received += 1;
    transport.push(data);
  });
  session.addCloseListener((code, reason) => {
    transport.pushClose(code, reason);
  });
  return transport;
}

async function dialKeySession(keyReach, identity, options, connect, tunnel, netem = null) {
  if (keyReach.relays.length === 0) throw new Error("the key reach has no relay");
  const signal = options?.signal ?? null;
  if (signal?.aborted) throw new Error("the relay dial was cancelled");
  const openSocket = options?.openSocket ?? openRelayWebSocket;
  const openTimeoutMs = options?.relayOpenTimeoutMs ?? options?.connectTimeoutMs ?? 15_000;
  const controller = new AbortController();
  const onExternalAbort = () => {
    controller.abort();
  };
  signal?.addEventListener("abort", onExternalAbort, { once: true });
  const attempts = keyReach.relays.map(async (relay) => {
    const counter = { sent: 0, received: 0 };
    const ws = await openSocket(relay, keyReach.server, openTimeoutMs, null, controller.signal);
    const stream = streamFromWebSocket(ws, counter, netem);
    const onAbort = () => {
      try {
        ws.terminate();
      } catch {}
    };
    controller.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const session = await raceAbort(
        connect.ConnectSession.connect(stream, {
          identity: {
            ed25519PublicKey: identity.ed25519PublicKey,
            ed25519PrivateKey: identity.privateKey,
            noise: identity.noise,
          },
          serverId: keyReach.server,
          expectedPeerKey: connect.fromBase64url(keyReach.publicKey),
          pathRank: connect.PATH_RANK.relay,
          pathKind: "relay",
        }),
        controller.signal,
      );
      if (controller.signal.aborted) {
        session.close();
        throw new Error("the relay dial was cancelled");
      }
      return { session, ws, stream, counter, relay };
    } catch (error) {
      try {
        ws.close();
      } catch {}
      throw error;
    } finally {
      controller.signal.removeEventListener("abort", onAbort);
    }
  });
  let winner;
  try {
    winner = await Promise.any(attempts);
  } catch (error) {
    if (error instanceof AggregateError && error.errors.length > 0) throw error.errors[0];
    throw error;
  } finally {
    controller.abort();
    signal?.removeEventListener("abort", onExternalAbort);
  }
  void Promise.allSettled(attempts).then((results) => {
    for (const result of results) {
      if (result.status !== "fulfilled" || result.value === winner) continue;
      try {
        result.value.session.close();
      } catch {}
      try {
        result.value.ws.terminate();
      } catch {}
    }
  });
  if (tunnel !== undefined) {
    tunnel.websocket = winner.ws;
    tunnel.counters = winner.counter;
    tunnel.stream = winner.stream;
  }
  return winner;
}

export class ProtocolClient {
  constructor(transport, options, protocol, connect) {
    this.transport = transport;
    this.device = options.device;
    this.privateKey = options.privateKey;
    this.onAsk = options.onAsk;
    this.protocol = protocol;
    this.connect = connect;
    this.binary = options.binary ?? null;
    this.helloTimeoutMs = options.helloTimeoutMs ?? 15_000;
    this.inboxes = new Map();
    this.pending = new Map();
    this.nextId = 2;
    this.events = [];
    this.eventListeners = new Set();
    this.helloWaiter = null;
    this.challengeSent = false;
    this.isClosed = false;
    this.closeResolve = null;
    this.closed = new Promise((resolve) => {
      this.closeResolve = resolve;
    });
    if (this.binary !== null) this.binary.subscribe((data) => this.receiveBinary(data));
    this.transport.setOnMessage((data) => this.receive(data));
    this.transport.setOnClose((code, reason) => {
      this.isClosed = true;
      const error = new Error(`the link closed (${String(code)} ${reason})`);
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(error);
      }
      this.pending.clear();
      if (this.helloWaiter !== null) {
        const waiter = this.helloWaiter;
        this.helloWaiter = null;
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      this.closeResolve?.({ code, reason });
    });
  }

  send(frame) {
    if (this.isClosed) return;
    const text = JSON.stringify(frame);
    if (typeof this.transport.sendText === "function") this.transport.sendText(text);
    else this.transport.send(new TextEncoder().encode(text));
  }

  receive(data) {
    if (this.isClosed) return;
    let value;
    try {
      value = JSON.parse(new TextDecoder().decode(data));
    } catch {
      return;
    }
    if (typeof value !== "object" || value === null) return;
    if ("event" in value && typeof value.event === "string") {
      if (value.event === "challenge") {
        this.sendHello(value.data.nonce);
        return;
      }
      const entry = { frame: value, at: performance.now() };
      this.events.push(entry);
      if (this.events.length > 10_000) this.events.shift();
      for (const listener of this.eventListeners) listener(entry);
      return;
    }
    if ("ask" in value && typeof value.ask === "number") {
      void this.handleAsk(value);
      return;
    }
    if ("id" in value && typeof value.id === "number") {
      if (value.id === 1 && this.helloWaiter !== null) {
        const waiter = this.helloWaiter;
        this.helloWaiter = null;
        clearTimeout(waiter.timer);
        if (value.ok === true) waiter.resolve(value.result);
        else {
          const error = new Error(value.error?.message ?? "hello failed");
          error.code = value.error?.code;
          waiter.reject(error);
        }
        return;
      }
      const pending = this.pending.get(value.id);
      if (pending === undefined) return;
      this.pending.delete(value.id);
      clearTimeout(pending.timer);
      if (value.ok === true) pending.resolve(value.result);
      else {
        const error = new Error(typeof value.error?.message === "string" ? value.error.message : "rpc failed");
        error.code = value.error?.code;
        pending.reject(error);
      }
    }
  }

  sendHello(nonce) {
    if (this.challengeSent) return;
    this.challengeSent = true;
    const signature = sign(
      null,
      Buffer.from(this.protocol.helloSignedText(nonce), "utf8"),
      this.privateKey,
    ).toString("base64url");
    this.send({
      id: 1,
      method: "hello",
      params: { protocol: this.protocol.PROTOCOL_VERSION, device: this.device, signature, lastSeq: null },
    });
  }

  handleAsk(frame) {
    const reply = (out) => {
      try {
        this.send(out);
      } catch {}
    };
    const binary =
      frame.params?.binary === true && this.binary !== null
        ? {
            send: (piece) => {
              if (!(piece instanceof Uint8Array)) throw new Error("a file piece must be bytes");
              if (piece.length > this.connect.FILES_PIECE_BYTES) throw new Error("a file piece is over 64 KiB");
              this.binary.send(this.connect.encodeFileFrame(this.connect.FILES_FRAME_PULL, frame.ask, piece));
            },
            read: () => this.readBinary(frame.ask),
          }
        : undefined;
    let answer;
    try {
      answer = Promise.resolve(this.onAsk?.(frame.ask, frame.name, frame.params, reply, binary));
    } catch (error) {
      answer = Promise.reject(error);
    }
    answer.then(
      (result) => {
        if (binary !== undefined && frame.name === "device.pull") {
          this.binary.send(this.connect.encodeFileFrame(this.connect.FILES_FRAME_END, frame.ask));
        }
        if (result !== undefined) reply({ answer: frame.ask, ok: true, result });
      },
      (error) => {
        reply({
          answer: frame.ask,
          ok: false,
          error: {
            code: typeof error?.code === "string" ? error.code : "internal",
            message: error instanceof Error ? error.message.slice(0, 2000) : "internal error",
          },
        });
      },
    ).finally(() => {
      this.inboxes.delete(frame.ask);
    });
  }

  inboxFor(ask) {
    const known = this.inboxes.get(ask);
    if (known !== undefined) return known;
    const created = { chunks: [], total: 0, ended: false, error: null, waiters: [] };
    this.inboxes.set(ask, created);
    return created;
  }

  receiveBinary(data) {
    if (this.isClosed) return;
    const frame = this.connect.decodeFileFrame(data);
    if (frame === null || frame.kind === this.connect.FILES_FRAME_PULL) return;
    const entry = this.inboxFor(frame.ask);
    if (entry.error !== null) return;
    if (frame.kind === this.connect.FILES_FRAME_END) {
      entry.ended = true;
      for (const waiter of entry.waiters.splice(0)) waiter.resolve();
      return;
    }
    if (entry.ended) return;
    if (entry.total + frame.payload.length > MAX_BINARY_ASK_BYTES) {
      entry.error = "the file piece is too large";
      for (const waiter of entry.waiters.splice(0)) waiter.reject(new Error(entry.error));
      entry.chunks.length = 0;
      return;
    }
    entry.chunks.push(frame.payload);
    entry.total += frame.payload.length;
  }

  readBinary(ask) {
    const entry = this.inboxFor(ask);
    const collect = () => Buffer.concat(entry.chunks.map((chunk) => Buffer.from(chunk)));
    if (entry.error !== null) return Promise.reject(new Error(entry.error));
    if (entry.ended) return Promise.resolve(collect());
    return new Promise((resolve, reject) => {
      entry.waiters.push({
        resolve: () => {
          if (entry.error !== null) reject(new Error(entry.error));
          else resolve(collect());
        },
        reject,
      });
    });
  }

  call(method, params, timeoutMs = 30_000) {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer, method });
      this.send({ id, method, params });
    });
  }

  onEvent(listener) {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  hello(timeoutMs = 15_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("hello timed out"));
      }, timeoutMs);
      timer.unref?.();
      this.helloWaiter = { resolve, reject, timer };
    });
  }

  async start() {
    const hello = this.hello(this.helloTimeoutMs);
    const result = await hello;
    void this.call("features.report", {
      deviceRequests: [
        "device.ping",
        "device.pull",
        "device.push",
        "device.find",
        "device.read",
        ...(this.binary === null ? [] : [this.protocol.DEVICE_FILES_FEATURE]),
      ],
      version: BENCH_VERSION,
    }).catch(() => undefined);
    return result;
  }

  close() {
    this.isClosed = true;
    try {
      this.transport.close(1000, "bench done");
    } catch {}
  }

  async waitClosed(timeoutMs = 2000) {
    await Promise.race([this.closed, sleepTimer(timeoutMs)]);
  }
}

async function createAddressClient(addressUrl, identity, device, onAsk, protocol, connect, netem = null) {
  const transport = await transportFromWebSocket(addressUrl, 15_000, netem);
  const client = new ProtocolClient(transport, { device, privateKey: identity.privateKey, onAsk }, protocol, connect);
  const started = performance.now();
  try {
    const hello = await client.start();
    return { client, transport, hello, connectMs: performance.now() - started };
  } catch (error) {
    try {
      client.close();
    } catch {}
    try {
      if (typeof transport.websocket?.terminate === "function") transport.websocket.terminate();
      else transport.close();
    } catch {}
    throw error;
  }
}

function closeDialed(dialed, directLink, client) {
  try {
    client?.close();
  } catch {}
  try {
    directLink?.close();
  } catch {}
  try {
    dialed.session.close();
  } catch {}
  try {
    if (typeof dialed.ws?.terminate === "function") dialed.ws.terminate();
    else dialed.ws?.close();
  } catch {}
}

export function watchRelayPath(session, onLost) {
  let hadRelay = session.pathIdFor("relay") !== null;
  const check = () => {
    if (!hadRelay || session.pathIdFor("relay") !== null) return;
    hadRelay = false;
    onLost();
  };
  const stopPath = session.addPathListener(check);
  const stopClose = session.addCloseListener(() => {
    if (!hadRelay) return;
    hadRelay = false;
    onLost();
  });
  return () => {
    stopPath();
    stopClose();
  };
}

function newClientStats() {
  return {
    relayOpenMs: 0,
    attachCode: null,
    sessionRecreated: false,
    fullRedials: 0,
    lastStage: "idle",
  };
}

export async function createKeyClient(keyReach, identity, device, options, onAsk, protocol, connect, deps = {}) {
  const started = performance.now();
  let closing = false;
  let currentState = null;
  let reconnectPromise = null;
  let redialPromise = null;
  let redialState = null;
  let relayGeneration = 0;
  let relayAbort = null;
  let fullRedialGeneration = 0;
  let fullRedialAbort = null;
  let hangNextOpen = false;
  let stateCounter = 0;
  let stats = newClientStats();
  const baseOpen = deps.openRelayWebSocket ?? openRelayWebSocket;

  const timedOpenSocket = async (relay, server, timeoutMs = 15_000, onSocket = null, signal = null) => {
    const startedOpen = performance.now();
    stats.lastStage = "relay-open";
    if (hangNextOpen) {
      hangNextOpen = false;
      try {
        await hangRelayOpen(timeoutMs, signal);
      } catch (error) {
        stats.relayOpenMs += performance.now() - startedOpen;
        stats.lastStage = "relay-open-failed";
        throw error;
      }
    }
    try {
      const ws = await baseOpen(relay, server, timeoutMs, onSocket, signal);
      stats.relayOpenMs += performance.now() - startedOpen;
      stats.lastStage = "relay-attach";
      return ws;
    } catch (error) {
      stats.relayOpenMs += performance.now() - startedOpen;
      stats.lastStage = "relay-open-failed";
      throw error;
    }
  };

  const cancelAttachDial = () => {
    relayGeneration += 1;
    const abort = relayAbort;
    relayAbort = null;
    if (abort !== null) {
      try {
        abort.abort();
      } catch {}
    }
  };

  const cancelFullRedial = () => {
    fullRedialGeneration += 1;
    const abort = fullRedialAbort;
    fullRedialAbort = null;
    if (abort !== null) {
      try {
        abort.abort();
      } catch {}
    }
  };

  const closeState = (state) => {
    if (state === null || state.closed) return;
    state.closed = true;
    cancelAttachDial();
    state.stopDirectListening?.();
    state.stopDirectListening = null;
    state.stopRelayWatch?.();
    state.stopRelayWatch = null;
    try {
      state.client?.close();
    } catch {}
    try {
      state.directLink?.close();
    } catch {}
    for (const created of state.createdPeers) created.disposeNative();
    try {
      state.session.close();
    } catch {}
    const ws = state.tunnel?.websocket;
    try {
      if (typeof ws?.terminate === "function") ws.terminate();
      else ws?.close?.();
    } catch {}
  };

  const createState = async (initial, connectTimeoutMs, signal = null) => {
    if (signal?.aborted) throw new Error("the relay dial was cancelled");
    const tunnel = { websocket: null, counters: null, stream: null };
    const baseOptions = {
      ...options,
      openSocket: timedOpenSocket,
      ...(signal === null ? {} : { signal }),
      ...(!initial && options.relayOpenTimeoutMs === undefined
        ? { relayOpenTimeoutMs: RELAY_REDIAL_OPEN_TIMEOUT_MS }
        : {}),
    };
    const dialOptions =
      connectTimeoutMs === undefined
        ? baseOptions
        : {
            ...baseOptions,
            connectTimeoutMs: Math.min(options.connectTimeoutMs ?? connectTimeoutMs, connectTimeoutMs),
          };
    const dialed = await (deps.dialKeySession ?? dialKeySession)(
      keyReach,
      identity,
      dialOptions,
      connect,
      tunnel,
      options.netem ?? null,
    );
    if (signal?.aborted) {
      closeDialed(dialed, null, null);
      throw new Error("the relay dial was cancelled");
    }
    const session = dialed.session;
    let directLink = null;
    let peer = null;
    const createdPeers = [];
    let directMs = null;
    let client = null;
    let stopDirectListening = null;
    try {
      if (options.path === "direct") {
        const iceServers = options.ice === "host" ? [] : DEFAULT_ICE_SERVERS;
        let resolveDirect = null;
        let rejectDirect = null;
        const directPromise = new Promise((resolve, reject) => {
          resolveDirect = resolve;
          rejectDirect = reject;
        });
        stopDirectListening = session.addPathListener((path) => {
          if (path?.kind === "direct") resolveDirect?.();
        });
        const attachWebRtc = deps.attachWebRtc ?? connect.attachWebRtc;
        directLink = attachWebRtc({
          session,
          role: "offerer",
          createPeer: () => {
            peer = new BenchPeer(`classify-bench-${randomUUID().slice(0, 8)}`, iceServers, options.netem ?? null);
            createdPeers.push(peer);
            return peer;
          },
          onStream: async (stream) => {
            const id = await connect.attachPath(session, stream, {
              rank: connect.PATH_RANK.direct,
              kind: "direct",
            });
            if (id === null) {
              stream.close(1006, "direct path refused");
              return;
            }
            resolveDirect?.();
          },
        });
        if (initial) {
          let timer = null;
          try {
            await directLink.start();
            timer = setTimeout(
              () => rejectDirect?.(new Error("the direct path did not attach")),
              options.directTimeoutMs ?? DIRECT_ATTACH_TIMEOUT_MS,
            );
            if (session.path?.kind === "direct") resolveDirect?.();
            await directPromise;
            directMs = performance.now() - started;
          } finally {
            if (timer !== null) clearTimeout(timer);
            stopDirectListening();
            stopDirectListening = null;
          }
        } else {
          directPromise.catch(() => undefined);
        }
      }
      const mux = new connect.ConnectMux(session);
      const transport = connectTransport(session, mux);
      const binary = {
        send: (data) => mux.send(3, data),
        subscribe: (listener) => session.subscribe(3, listener),
      };
      const clientOptions = {
        device,
        privateKey: identity.privateKey,
        onAsk,
        binary,
        ...(connectTimeoutMs === undefined
          ? {}
          : { helloTimeoutMs: Math.min(15_000, Math.max(1, connectTimeoutMs)) }),
      };
      client = deps.createProtocolClient
        ? deps.createProtocolClient(transport, clientOptions, protocol, connect)
        : new ProtocolClient(transport, clientOptions, protocol, connect);
      const hello = await raceAbort(client.start(), signal ?? null);
      let transportCounters = null;
      if (tunnel.counters !== null) {
        transportCounters = {
          sent: () => tunnel.counters.sent,
          received: () => tunnel.counters.received,
        };
      }
      stateCounter += 1;
      return {
        id: stateCounter,
        closed: false,
        session,
        directLink,
        peer,
        mux,
        transport,
        client,
        hello,
        directMs,
        tunnel,
        transportCounters,
        stopDirectListening,
        stopRelayWatch: null,
        createdPeers,
        simulateDirectLoss: () => {
          for (const created of createdPeers) created.simulateLoss();
        },
        simulateRelayLoss: () => {
          const stream = tunnel.stream;
          if (stream !== null) stream.send = () => undefined;
          const ws = tunnel.websocket;
          if (typeof ws?.removeAllListeners === "function") ws.removeAllListeners("message");
        },
        simulateRelayStall: (ms = 3_000) => {
          const stream = tunnel.stream;
          if (stream !== null) stream.stallUntil = performance.now() + ms;
        },
        disposeDeadPeers: () => {
          for (const created of createdPeers) {
            if (created.dead && created.closed) created.disposeNative();
          }
        },
      };
    } catch (error) {
      stopDirectListening?.();
      closeDialed(dialed, directLink, client);
      throw error;
    }
  };

  const attachRelayWatch = (state) => {
    state.stopRelayWatch = watchRelayPath(state.session, () => {
      if (closing || state.closed || currentState !== state) return;
      void ensureRelay().catch(() => undefined);
    });
  };

  const recreateRelaySession = (timeoutMs, force = false) => {
    if (closing) return Promise.reject(new Error("the connection is closed"));
    if (reconnectPromise !== null && !force) return reconnectPromise;
    if (force && reconnectPromise !== null) cancelFullRedial();
    const generation = ++fullRedialGeneration;
    const controller = new AbortController();
    fullRedialAbort = controller;
    let attempt = 0;
    let promise;
    promise = (async () => {
      for (;;) {
        if (closing) throw new Error("the connection is closed");
        if (generation !== fullRedialGeneration) return false;
        stats.fullRedials += 1;
        stats.lastStage = "full-redial";
        try {
          const next = await createState(false, timeoutMs, controller.signal);
          if (closing) {
            closeState(next);
            throw new Error("the connection is closed");
          }
          if (generation !== fullRedialGeneration) {
            closeState(next);
            return false;
          }
          const previous = currentState;
          currentState = next;
          stats.sessionRecreated = true;
          stats.lastStage = "session-recreated";
          attachRelayWatch(next);
          if (previous !== null && previous !== next) closeState(previous);
          return true;
        } catch (error) {
          if (closing) throw error instanceof Error ? error : new Error(String(error));
          if (generation !== fullRedialGeneration) return false;
          if (controller.signal.aborted) return false;
          const code = errorCodeOf(error);
          if (code !== null) stats.attachCode = code;
          stats.lastStage = "full-redial-failed";
          const cap = options.networkWatch ? FULL_REDIAL_WATCH_CAP_MS : FULL_REDIAL_CAP_MS;
          const delay = Math.min(cap, FULL_REDIAL_BASE_DELAY_MS * 2 ** Math.min(attempt, 6));
          attempt += 1;
          await abortableSleep(delay, controller.signal);
        }
      }
    })().finally(() => {
      if (reconnectPromise === promise) reconnectPromise = null;
      if (fullRedialAbort === controller) fullRedialAbort = null;
    });
    reconnectPromise = promise;
    return promise;
  };

  const redialRelay = (force = false) => {
    if (closing) return Promise.reject(new Error("the connection is closed"));
    const state = currentState;
    if (state === null || state.closed || state.session.closed) {
      return recreateRelaySession(undefined, force);
    }
    if (!force && redialPromise !== null && redialState === state) return redialPromise;
    if (force) cancelAttachDial();
    const generation = ++relayGeneration;
    const controller = new AbortController();
    relayAbort = controller;
    const relayOptions = {
      ...options,
      signal: controller.signal,
      openSocket: timedOpenSocket,
      relayOpenTimeoutMs: options.relayOpenTimeoutMs ?? RELAY_REDIAL_OPEN_TIMEOUT_MS,
    };
    const cancelled = () =>
      generation !== relayGeneration || state.closed || currentState !== state || closing || controller.signal.aborted;
    const attachRelay = deps.attachRelayPath ?? attachRelayPath;
    const promise = (async () => {
      let attempt = 0;
      let attached;
      for (;;) {
        if (cancelled()) return false;
        try {
          attached = await attachRelay(
            keyReach,
            state.session,
            relayOptions,
            connect,
            state.tunnel,
            null,
            cancelled,
          );
          break;
        } catch (error) {
          if (cancelled()) return false;
          const code = errorCodeOf(error);
          if (code !== null) stats.attachCode = code;
          if (error !== null && typeof error === "object" && error.stage === "attach") {
            stats.lastStage = "full-redial";
            return await recreateRelaySession();
          }
          stats.lastStage = "relay-open-failed";
          const cap = options.networkWatch ? FULL_REDIAL_WATCH_CAP_MS : FULL_REDIAL_CAP_MS;
          const delay = Math.min(cap, FULL_REDIAL_BASE_DELAY_MS * 2 ** Math.min(attempt, 6));
          attempt += 1;
          await abortableSleep(delay, controller.signal);
        }
      }
      if (cancelled()) {
        try {
          state.session.dropPath(attached.id, 1006, "cancelled relay redial");
        } catch {}
        try {
          attached.ws.close();
        } catch {}
        return false;
      }
      state.tunnel.websocket = attached.ws;
      state.tunnel.stream = attached.stream;
      state.tunnel.counters = attached.counter;
      for (const path of state.session.paths) {
        if (path.kind !== "relay" || path.id === attached.id) continue;
        try {
          state.session.dropPath(path.id, 1006, "replaced relay");
        } catch {}
      }
      stats.lastStage = "relay-attached";
      return true;
    })().finally(() => {
      if (relayAbort === controller) relayAbort = null;
    });
    let tracked;
    tracked = promise.finally(() => {
      if (redialPromise === tracked) {
        redialPromise = null;
        redialState = null;
      }
    });
    redialPromise = tracked;
    redialState = state;
    return tracked;
  };

  const ensureRelay = (timeoutMs) => {
    if (closing) return Promise.reject(new Error("the connection is closed"));
    const state = currentState;
    if (state !== null && !state.closed && !state.session.closed && state.session.pathIdFor("relay") !== null) {
      return Promise.resolve(false);
    }
    if (reconnectPromise !== null) return reconnectPromise;
    if (redialPromise !== null) return redialPromise;
    if (state !== null && !state.closed && !state.session.closed) return redialRelay(false);
    return recreateRelaySession(timeoutMs);
  };

  let initial;
  try {
    initial = await createState(true);
  } catch (error) {
    closing = true;
    throw error;
  }
  currentState = initial;
  attachRelayWatch(initial);
  return {
    get client() {
      return currentState?.client ?? null;
    },
    transport: initial.transport,
    hello: initial.hello,
    connectMs: performance.now() - started,
    directMs: initial.directMs,
    peer: initial.peer,
    tunnel: initial.tunnel,
    relayCounters: initial.transportCounters,
    path: () => currentState?.session.path ?? null,
    dropPath: (id) => currentState?.session.dropPath(id, 1006, "bench network change"),
    restartDirect: () => {
      if (currentState === null || currentState.directLink === null) {
        throw new Error("this link has no direct path");
      }
      return currentState.directLink.restart();
    },
    relayReady: () =>
      currentState !== null &&
      !currentState.closed &&
      !currentState.session.closed &&
      currentState.session.pathIdFor("relay") !== null,
    ensureRelay,
    networkChanged: () => {
      if (closing) return Promise.reject(new Error("the connection is closed"));
      if (reconnectPromise !== null) return recreateRelaySession(undefined, true);
      return redialRelay(true);
    },
    stateId: () => currentState?.id ?? 0,
    relaySettled: async () => {
      for (;;) {
        const pending = [redialPromise, reconnectPromise].filter((entry) => entry !== null);
        if (pending.length === 0) return;
        await Promise.allSettled(pending);
      }
    },
    stats: () => ({
      ...stats,
      relayOpenMs: Math.round(stats.relayOpenMs * 100) / 100,
    }),
    resetStats: () => {
      stats = newClientStats();
    },
    simulateDirectLoss: () => currentState?.simulateDirectLoss?.(),
    simulateRelayLoss: () => currentState?.simulateRelayLoss?.(),
    simulateRelayStall: (ms) => currentState?.simulateRelayStall?.(ms),
    simulateRelayOpenHang: () => {
      hangNextOpen = true;
    },
    disposeDeadPeers: () => currentState?.disposeDeadPeers?.(),
    close() {
      closing = true;
      cancelAttachDial();
      cancelFullRedial();
      const state = currentState;
      currentState = null;
      closeState(state);
    },
  };
}

async function openClient(options, keyReach, identity, device, addressUrl, onAsk, protocol, connect, deps = {}) {
  if (options.path === "address") {
    const connection = await createAddressClient(addressUrl, identity, device, onAsk, protocol, connect, options.netem ?? null);
    return {
      ...connection,
      peer: null,
      tunnel: null,
      relayCounters: null,
      close() {
        connection.client.close();
      },
    };
  }
  return createKeyClient(keyReach, identity, device, options, onAsk, protocol, connect, deps);
}

export function fileAskHandler(state, connect) {
  const size = state.transferBytes;
  return async (_askId, name, params, _reply, binary) => {
    if (name === "device.pull") {
      const offset = typeof params?.offset === "number" ? params.offset : 0;
      if (offset < 0 || offset > size) {
        const error = new Error("the file changed during the copy");
        error.code = "conflict";
        throw error;
      }
      const wanted = Math.min(DEVICE_CHUNK_BYTES, size - offset);
      const buffer = Buffer.alloc(wanted);
      const { bytesRead } = await state.fileHandle.read(buffer, 0, wanted, offset);
      if (params?.binary === true) {
        if (binary === undefined) {
          const error = new Error("this link cannot carry file pieces");
          error.code = "unavailable";
          throw error;
        }
        for (let start = 0; start < bytesRead; start += connect.FILES_PIECE_BYTES) {
          binary.send(buffer.subarray(start, start + connect.FILES_PIECE_BYTES));
        }
        return { data: "", size };
      }
      return { data: buffer.subarray(0, bytesRead).toString("base64"), size };
    }
    if (name === "device.push") {
      if (params?.binary === true) {
        if (params?.end === "abort") return { bytes: 0 };
        if (binary === undefined) {
          const error = new Error("this link cannot carry file pieces");
          error.code = "unavailable";
          throw error;
        }
        const data = await binary.read();
        return { bytes: (params?.offset ?? 0) + data.length };
      }
      const bytes = Buffer.from(typeof params?.data === "string" ? params.data : "", "base64").length;
      return { bytes: (params?.offset ?? 0) + bytes };
    }
    if (name === "device.find") return { paths: [], truncated: false };
    if (name === "device.read") {
      const error = new Error("no such file");
      error.code = "not_found";
      throw error;
    }
    const error = new Error(`this device does not answer ${String(name)}`);
    error.code = "unknown_method";
    throw error;
  };
}

async function measureConnect(options, connectionFactory) {
  const samples = [];
  const detail = [];
  let failures = 0;
  for (let index = 0; index < options.runs; index += 1) {
    let opened = null;
    try {
      opened = await connectionFactory();
      samples.push(opened.connectMs);
      const pair = opened.peer?.selectedPair?.() ?? null;
      detail.push({
        totalMs: round(opened.connectMs),
        ...(opened.directMs !== null && opened.directMs !== undefined ? { directMs: round(opened.directMs) } : {}),
        ...(pair === null ? {} : { pair }),
      });
    } catch (error) {
      if (options.path !== "direct") throw error;
      failures += 1;
      detail.push({ failed: error instanceof Error ? error.message : String(error) });
    } finally {
      if (opened !== null) {
        const client = opened.client;
        opened.close();
        await client?.waitClosed(1000);
      }
      await sleepTimer(20);
    }
  }
  return { ...summarize(samples), attempts: options.runs, failures, detail };
}

function summarizeDirect(connect) {
  const attached = connect.samples;
  const pairs = {};
  for (const entry of connect.detail) {
    if (entry.pair === undefined) continue;
    const key = `${entry.pair.local}->${entry.pair.remote}/${entry.pair.transport}`;
    pairs[key] = (pairs[key] ?? 0) + 1;
  }
  return {
    attempts: connect.attempts,
    attached,
    failed: connect.failures,
    successRate: connect.attempts === 0 ? null : round(attached / connect.attempts, 3),
    pairs,
  };
}

async function measureTuiRedraw(terminalState, screen) {
  const recording = JSON.parse(
    readFileSync(path.join(root, "packages", "protocol", "fixtures", "terminal-state", "redraw.json"), "utf8"),
  );
  const emulator = new screen.ScreenEmulator(recording.cols, recording.rows);
  let previous = null;
  let client = terminalState.createScreen(recording.cols, recording.rows);
  let rawBytes = 0;
  let frameBytes = 0;
  try {
    for (let index = 0; index < recording.chunks.length; index += 1) {
      const chunk = Buffer.from(recording.chunks[index], "base64");
      await emulator.write(chunk);
      const next = emulator.state();
      const ops = terminalState.diffScreens(previous, next);
      const bytes = terminalState.encodeFrame({
        kind: "screen",
        stream: 1,
        state: index + 1,
        base: previous === null ? 0 : index,
        echoAck: 0,
        ops,
      });
      const decoded = terminalState.decodeFrame(bytes);
      if (decoded.kind !== "screen") throw new Error("the redraw fixture encoded a non-screen frame");
      client = terminalState.applyFrame(client, decoded);
      previous = next;
      rawBytes += chunk.length;
      frameBytes += bytes.length;
    }
  } finally {
    emulator.dispose();
  }
  return {
    fixture: "redraw",
    states: recording.chunks.length,
    rawBytes,
    frameBytes,
    percentOfRaw: round((frameBytes / rawBytes) * 100, 1),
    bytesPerState: round(frameBytes / recording.chunks.length, 1),
  };
}

async function measureRelayWindow(options, connection, socketPath, conversations, model) {
  if (connection.relayCounters === null) return { skipped: "this path has no relay socket" };
  const conversation = conversations.at(-1)?.conversation;
  if (conversation === undefined) return { skipped: "no conversation" };
  const before = {
    sent: connection.relayCounters.sent(),
    received: connection.relayCounters.received(),
  };
  const started = performance.now();
  model.setDeltaIntervalMs(50);
  model.setDeltas(Math.max(1, Math.floor(options.relaySeconds * 20)));
  const collector = startDeltaCollector(connection.client, conversation);
  const sent = connection.client
    .call(
      "conversation.send",
      { conversation, id: `relay-window-${randomUUID().slice(0, 8)}`, text: "Streamed relay window." },
      30_000,
    )
    .catch(() => undefined);
  const pinger = setInterval(() => {
    void connection.client
      .call("app.version", { version: BENCH_VERSION, minServer: BENCH_VERSION }, 10_000)
      .catch(() => undefined);
  }, 1_000);
  try {
    await sleepTimer(options.relaySeconds * 1_000);
  } finally {
    clearInterval(pinger);
  }
  await sent;
  await waitTurnDone(socketPath, conversation, Math.max(10_000, options.relaySeconds * 2_000)).catch(() => undefined);
  collector.stop();
  const elapsed = performance.now() - started;
  model.setDeltaIntervalMs(0);
  model.setDeltas(1);
  const sentMessages = connection.relayCounters.sent() - before.sent;
  const receivedMessages = connection.relayCounters.received() - before.received;
  const messages = sentMessages + receivedMessages;
  return {
    seconds: round(elapsed / 1_000, 2),
    messages,
    sent: sentMessages,
    received: receivedMessages,
    deltaEvents: collector.times.length,
    deltaIntervalMs: 50,
    messagesPerMinute: round((messages * 60_000) / elapsed, 1),
    messagesPerHour: round((messages * 3_600_000) / elapsed, 1),
    awakeSeconds: round(elapsed / 1_000, 2),
    awakeFraction: 1,
  };
}

async function measureReconnect(options, connectionFactory) {
  const samples = [];
  for (let index = 0; index < options.runs; index += 1) {
    const opened = await connectionFactory();
    const started = performance.now();
    const openedClient = opened.client;
    opened.close();
    await openedClient?.waitClosed(1000);
    const again = await connectionFactory();
    samples.push(performance.now() - started);
    const againClient = again.client;
    again.close();
    await againClient?.waitClosed(1000);
    await sleepTimer(20);
  }
  return summarize(samples);
}

async function measureRpcCalls(options, client, method, params) {
  const samples = [];
  for (let index = 0; index < options.rpcCalls; index += 1) {
    const started = performance.now();
    await client.call(method, params);
    samples.push(performance.now() - started);
  }
  return summarize(samples);
}

export function measureRpc(options, client) {
  return measureRpcCalls(options, client, "features.report", {});
}

export function measureAppVersionRpc(options, client) {
  return measureRpcCalls(options, client, "app.version", {
    version: BENCH_VERSION,
    minServer: BENCH_VERSION,
  });
}

const NETWORK_CHANGE_TIMEOUT_MS = 30_000;
const NETWORK_WATCH_TIMEOUT_MS = 60_000;
const NETWORK_WATCH_POLL_MS = 1_000;
const NETWORK_WATCH_SIMULATE_POLL_MS = 10;
const NETWORK_WATCH_RETRY_MS = 100;
const NETWORK_WATCH_RPC_TIMEOUT_MS = 1_000;
const NETWORK_WATCH_FLAP_INTERVAL_MS = 300;
const NETWORK_WATCH_FLAP_STALL_MS = 3_000;

export async function measureNetworkChange(options, connection) {
  const reattachSamples = [];
  const recoverySamples = [];
  const rpcSamples = [];
  const detail = [];
  for (let index = 0; index < options.networkRuns; index += 1) {
    const before = connection.path();
    if (before?.kind !== "direct") throw new Error("a network change needs an active direct path");
    const started = performance.now();
    connection.dropPath(before.id);
    await connection.restartDirect();
    const deadline = started + (options.networkTimeoutMs ?? NETWORK_CHANGE_TIMEOUT_MS);
    let reattachedAt = null;
    for (;;) {
      const current = connection.path();
      if (current?.kind === "direct" && current.id !== before.id) {
        reattachedAt = performance.now();
        break;
      }
      if (performance.now() > deadline) {
        throw new Error("the direct path did not return after the network change");
      }
      await sleepTimer(5);
    }
    await connection.client.call(
      "app.version",
      { version: BENCH_VERSION, minServer: BENCH_VERSION },
      10_000,
    );
    const recoveredAt = performance.now();
    const after = connection.path();
    reattachSamples.push(reattachedAt - started);
    recoverySamples.push(recoveredAt - started);
    rpcSamples.push(recoveredAt - reattachedAt);
    detail.push({
      pathIdBefore: before.id,
      pathIdAfter: after?.id ?? null,
      reattachMs: round(reattachedAt - started),
      recoveryMs: round(recoveredAt - started),
      rpcMs: round(recoveredAt - reattachedAt),
    });
    await sleepTimer(50);
  }
  return {
    runs: reattachSamples.length,
    reattachMs: summarize(reattachSamples),
    recoveryMs: summarize(recoverySamples),
    rpcMs: summarize(rpcSamples),
    detail,
  };
}

function raceAbort(value, signal) {
  if (signal === null || signal === undefined) return Promise.resolve(value);
  if (signal.aborted) return Promise.reject(new Error("the relay dial was cancelled"));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(new Error("the relay dial was cancelled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(value).then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function withTimeout(value, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`timed out after ${String(Math.max(1, Math.round(timeoutMs)))} ms`));
    }, Math.max(1, timeoutMs));
    timer.unref?.();
    Promise.resolve(value).then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export async function measureNetworkWatch(options, connection, deps = {}) {
  const attempts = options.networkRuns;
  const timeoutMs = options.networkTimeoutMs ?? NETWORK_WATCH_TIMEOUT_MS;
  const directTimeoutMs = options.networkDirectTimeoutMs ?? 5_000;
  const flap = options.networkWatchFlap ?? 0;
  const simulate = options.networkWatchSimulate === true;
  const pollMs = deps.pollMs ?? (simulate ? NETWORK_WATCH_SIMULATE_POLL_MS : NETWORK_WATCH_POLL_MS);
  const retryMs = deps.retryMs ?? NETWORK_WATCH_RETRY_MS;
  const eventCount = deps.eventCount ?? (() => null);
  const { connect } = await loadCoreBuilt();
  const watch = deps.watchNetwork ?? connect.watchNetwork;
  const basePrompt = deps.prompt ?? ((line) => process.stderr.write(`${line}\n`));
  let simulatedSignature = "sim-a";
  let simulatedCounter = 1;
  let activeFlapTimers = [];
  const read = deps.readNetworkSignature ?? (simulate ? () => simulatedSignature : () => connect.networkSignature());
  const prompt = (line) => {
    basePrompt(line);
    if (!simulate) return;
    if (!/run \d+ of/.test(line)) return;
    connection.simulateDirectLoss?.();
    if (flap > 0) {
      if (typeof connection.simulateRelayStall === "function") {
        connection.simulateRelayStall(NETWORK_WATCH_FLAP_STALL_MS);
      } else {
        connection.simulateRelayLoss?.();
      }
      connection.simulateRelayOpenHang?.();
      for (let step = 1; step <= flap; step += 1) {
        const flip = () => {
          simulatedSignature = `sim-${String(simulatedCounter)}`;
          simulatedCounter += 1;
        };
        if (step === 1) {
          flip();
        } else {
          const timer = setTimeout(flip, (step - 1) * NETWORK_WATCH_FLAP_INTERVAL_MS);
          timer.unref?.();
          activeFlapTimers.push(timer);
        }
      }
      return;
    }
    connection.simulateRelayLoss?.();
    simulatedSignature = simulatedSignature === "sim-a" ? "sim-b" : "sim-a";
  };
  const recoverySamples = [];
  const directReattachSamples = [];
  const detail = [];
  let failures = 0;
  let connectPeerTotal = 0;
  let connectPeerKnown = true;
  const recordPeers = (delta) => {
    if (delta === null) {
      connectPeerKnown = false;
      return null;
    }
    connectPeerTotal += delta;
    return delta;
  };
  const snapshot = (error) => {
    const recoveryMs = summarize(recoverySamples);
    const passed =
      error === undefined &&
      failures === 0 &&
      recoveryMs.p95 !== null &&
      recoveryMs.p95 <= 2_000 &&
      connectPeerKnown &&
      connectPeerTotal === 0;
    return {
      attempts,
      runs: recoverySamples.length,
      failures,
      timeoutMs,
      directTimeoutMs,
      pollMs,
      flap,
      recoveryMs,
      directReattachMs: summarize(directReattachSamples),
      newConnectPeers: connectPeerKnown ? connectPeerTotal : null,
      sessionKept: connectPeerKnown ? connectPeerTotal === 0 : null,
      ...(flap > 0 ? { passed } : {}),
      detail,
      ...(error === undefined ? {} : { error }),
    };
  };
  const clearFlapTimers = () => {
    for (const timer of activeFlapTimers) clearTimeout(timer);
    activeFlapTimers = [];
  };
  const runStats = () => {
    const stats = typeof connection.stats === "function" ? connection.stats() : {};
    return {
      relayOpenMs: typeof stats.relayOpenMs === "number" ? round(stats.relayOpenMs) : null,
      attachCode: typeof stats.attachCode === "number" ? stats.attachCode : null,
      sessionRecreated: stats.sessionRecreated === true,
      fullRedials: typeof stats.fullRedials === "number" ? stats.fullRedials : 0,
      lastStage: typeof stats.lastStage === "string" ? stats.lastStage : null,
    };
  };
  for (let index = 0; index < attempts; index += 1) {
    const run = index + 1;
    activeFlapTimers = [];
    connection.resetStats?.();
    const peerCountBefore = eventCount("connect-peer");
    const newConnectPeersForRun = () => {
      const after = eventCount("connect-peer");
      return peerCountBefore === null || after === null ? null : after - peerCountBefore;
    };
    const promptAt = performance.now();
    const deadline = promptAt + timeoutMs;
    const pathBefore = connection.path();
    let change = null;
    let changedAt = null;
    let changeCount = 0;
    let iceRestarts = 0;
    let relayReconnects = 0;
    let relayReconnectNoted = false;
    let rpcAttempts = 0;
    let restartedState = null;
    let stopWatch = () => {};
    let watchStopped = false;
    let firstTimer = null;
    let lastError = null;
    const stopWatching = () => {
      if (watchStopped) return;
      watchStopped = true;
      stopWatch();
    };
    const relayReady = () =>
      typeof connection.relayReady === "function" ? connection.relayReady() : true;
    const stateId = () => (typeof connection.stateId === "function" ? connection.stateId() : 0);
    const noteRelayReconnected = () => {
      if (relayReconnectNoted) return;
      relayReconnectNoted = true;
      relayReconnects += 1;
      prompt(`network watch: run ${String(run)} relay reconnected`);
    };
    let resolveFirstChange = () => {};
    let rejectFirstChange = () => {};
    const firstChange = new Promise((resolve, reject) => {
      resolveFirstChange = resolve;
      rejectFirstChange = reject;
    });
    const triggerRestart = () => {
      iceRestarts += 1;
      try {
        Promise.resolve(connection.restartDirect()).catch(() => undefined);
      } catch {}
      if (flap > 0) connection.simulateDirectLoss?.();
    };
    const requestRestart = () => {
      const id = stateId();
      if (restartedState === id) return;
      restartedState = id;
      triggerRestart();
    };
    stopWatch = watch(
      () => {
        if (change === null) {
          change = { detected: true };
          changedAt = performance.now();
          resolveFirstChange();
        }
        changeCount += 1;
        const redial = connection.networkChanged ?? connection.redialRelay;
        if (typeof redial === "function") {
          Promise.resolve()
            .then(() => redial.call(connection))
            .then((reconnected) => {
              if (reconnected !== false) noteRelayReconnected();
            })
            .catch((error) => {
              lastError = error;
            });
        }
        if (relayReady()) {
          restartedState = stateId();
          triggerRestart();
        }
      },
      { intervalMs: pollMs, read, ...(deps.debounceMs === undefined ? {} : { debounceMs: deps.debounceMs }) },
    );
    firstTimer = setTimeout(() => {
      rejectFirstChange(new Error(`no network interface change within ${String(timeoutMs)} ms`));
    }, Math.max(1, deadline - performance.now()));
    prompt(
      `network watch: run ${String(run)} of ${String(attempts)} switch network now (timeout ${String(round(timeoutMs / 1000, 1))} s)`,
    );
    try {
      await firstChange;
      clearTimeout(firstTimer);
    } catch (error) {
      clearTimeout(firstTimer);
      stopWatching();
      clearFlapTimers();
      failures += 1;
      const message = `network watch run ${String(run)}: ${error instanceof Error ? error.message : String(error)}`;
      const newConnectPeers = recordPeers(newConnectPeersForRun());
      detail.push({
        run,
        error: message,
        changeWaitMs: round(performance.now() - promptAt),
        ...runStats(),
        newConnectPeers,
      });
      prompt(`network watch: run ${String(run)} failed: ${message}`);
      const failure = new Error(message);
      failure.networkWatch = snapshot(message);
      throw failure;
    }
    const changeWaitMs = changedAt - promptAt;
    prompt(`network watch: run ${String(run)} interface changed; restarting ICE and waiting for an RPC`);
    let recoveredAt = null;
    try {
      while (performance.now() < deadline) {
        if (!relayReady()) {
          try {
            const remaining = deadline - performance.now();
            if (remaining <= 0) break;
            const reconnected = await withTimeout(
              Promise.resolve().then(() => connection.ensureRelay(remaining)),
              remaining,
            );
            if (reconnected !== false) noteRelayReconnected();
          } catch (error) {
            lastError = error;
            if (performance.now() >= deadline) break;
            await sleepTimer(Math.min(retryMs, Math.max(1, deadline - performance.now())));
            continue;
          }
        }
        requestRestart();
        const client = connection.client;
        if (client === null || client === undefined) {
          if (performance.now() >= deadline) break;
          await sleepTimer(Math.min(retryMs, Math.max(1, deadline - performance.now())));
          continue;
        }
        const remaining = deadline - performance.now();
        if (remaining <= 0) break;
        rpcAttempts += 1;
        try {
          await client.call(
            "app.version",
            { version: BENCH_VERSION, minServer: BENCH_VERSION },
            Math.min(NETWORK_WATCH_RPC_TIMEOUT_MS, remaining),
          );
          recoveredAt = performance.now();
          break;
        } catch (error) {
          lastError = error;
        }
        if (performance.now() >= deadline) break;
        await sleepTimer(Math.min(retryMs, Math.max(1, deadline - performance.now())));
      }
    } finally {
      clearTimeout(firstTimer);
      if (flap === 0) stopWatching();
    }
    if (recoveredAt === null) {
      stopWatching();
      clearFlapTimers();
      failures += 1;
      const detailText = lastError instanceof Error ? `. Last error: ${lastError.message}` : "";
      const message = `network watch run ${String(run)}: no RPC answer within ${String(timeoutMs)} ms${detailText}`;
      const newConnectPeers = recordPeers(newConnectPeersForRun());
      detail.push({
        run,
        error: message,
        changeWaitMs: round(changeWaitMs),
        iceRestarts,
        relayReconnects,
        interfaceChanges: changeCount,
        rpcAttempts,
        ...runStats(),
        newConnectPeers,
      });
      prompt(`network watch: run ${String(run)} failed: ${message}`);
      const failure = new Error(message);
      failure.networkWatch = snapshot(message);
      throw failure;
    }
    const recoveryMs = recoveredAt - changedAt;
    const pathAfter = connection.path();
    let directReattachMs = pathAfter?.kind === "direct" ? recoveredAt - changedAt : null;
    if (flap > 0) {
      const flapDeadline = promptAt + Math.max(0, flap - 1) * NETWORK_WATCH_FLAP_INTERVAL_MS + 1_500;
      while (changeCount < flap && performance.now() < flapDeadline) {
        await sleepTimer(5);
      }
      stopWatching();
      clearFlapTimers();
      if (typeof connection.relaySettled === "function") {
        await Promise.race([connection.relaySettled(), sleepTimer(5_000)]);
      }
    }
    if (directReattachMs === null && directTimeoutMs > 0 && flap === 0) {
      const directDeadline = Math.min(performance.now() + directTimeoutMs, deadline);
      for (;;) {
        const current = connection.path();
        if (current?.kind === "direct") {
          directReattachMs = performance.now() - changedAt;
          break;
        }
        if (performance.now() >= directDeadline) break;
        await sleepTimer(Math.min(5, Math.max(1, directDeadline - performance.now())));
      }
    }
    const pathAfterDirect = connection.path()?.kind ?? null;
    const newConnectPeers = recordPeers(newConnectPeersForRun());
    recoverySamples.push(recoveryMs);
    if (directReattachMs !== null) directReattachSamples.push(directReattachMs);
    const entry = {
      run,
      change,
      changeWaitMs: round(changeWaitMs),
      recoveryMs: round(recoveryMs),
      pathBefore: pathBefore?.kind ?? null,
      pathAfter: pathAfter?.kind ?? null,
      pathAfterDirect,
      directReattachMs: directReattachMs === null ? null : round(directReattachMs),
      iceRestarts,
      relayReconnects,
      interfaceChanges: changeCount,
      rpcAttempts,
      ...runStats(),
      newConnectPeers,
    };
    detail.push(entry);
    connection.disposeDeadPeers?.();
    prompt(
      `network watch: run ${String(run)} recovered in ${String(entry.recoveryMs)} ms (${entry.pathAfter ?? "no path"})`,
    );
  }
  return snapshot();
}

async function setupModel(socketPath, model, runs) {
  await unixRpc(socketPath, "account.add", {
    kind: "api-key",
    id: "bench-chat",
    label: "Bench chat",
    provider: "openai-compatible",
    apiKey: "bench-not-a-key",
    baseUrl: model.baseUrl,
  });
  const bots = [];
  for (let index = 0; index < runs; index += 1) {
    const id = `bench-token-${String(index)}`;
    await unixRpc(socketPath, "bot.create", {
      id,
      name: `Bench token ${String(index)}`,
      chain: [{ account: "bench-chat", model: "fake-model" }],
    });
    const listed = await unixRpc(socketPath, "bot.list", {});
    const conversation = listed.conversations.find((item) => item.bot === id)?.id;
    if (conversation === undefined) throw new Error(`no conversation for ${id}`);
    bots.push({ id, conversation });
  }
  return bots;
}

async function measureFirstToken(client, socketPath, conversations, model) {
  model.setDeltas(1);
  const measured = [];
  for (const item of conversations) {
    const delta = waitDelta(client, item.conversation, 30_000);
    const started = performance.now();
    try {
      await client.call("conversation.send", {
        conversation: item.conversation,
        id: `msg-${String(item.id)}-${randomUUID().slice(0, 8)}`,
        text: `Question ${String(item.id)}.`,
      });
      await delta;
    } catch (error) {
      delta.catch(() => undefined);
      throw error;
    }
    measured.push(performance.now() - started);
    await waitTurnDone(socketPath, item.conversation, 30_000);
  }
  return summarize(measured);
}

function waitDelta(client, conversation, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error("no message.delta arrived"));
    }, timeoutMs);
    timer.unref?.();
    const stop = client.onEvent((entry) => {
      if (entry.frame.event !== "message.delta") return;
      if (entry.frame.data?.conversation !== conversation) return;
      clearTimeout(timer);
      stop();
      resolve(entry.at);
    });
  });
}

async function waitTurnDone(socketPath, conversation, timeoutMs = 30_000) {
  const started = Date.now();
  for (;;) {
    const page = await unixRpc(socketPath, "conversation.read", { conversation });
    const running = page.turns?.some((turn) => turn.state === "running" || turn.state === "queued");
    if (!running) return;
    if (Date.now() - started > timeoutMs) throw new Error("the turn did not finish");
    await sleepTimer(20);
  }
}

function gapsOf(times) {
  const gaps = [];
  for (let index = 1; index < times.length; index += 1) {
    const previous = times[index - 1];
    const next = times[index];
    if (previous !== undefined && next !== undefined) gaps.push(next - previous);
  }
  return gaps;
}

function startDeltaCollector(client, conversation) {
  const times = [];
  const stop = client.onEvent((entry) => {
    if (entry.frame.event !== "message.delta") return;
    if (entry.frame.data?.conversation !== conversation) return;
    times.push(entry.at);
  });
  return { times, stop };
}

async function runChatTurn(client, socketPath, conversation, text, waitMs) {
  const collector = startDeltaCollector(client, conversation);
  try {
    await client.call("conversation.send", { conversation, id: `chat-${randomUUID().slice(0, 8)}`, text }, 30_000);
    await waitTurnDone(socketPath, conversation, waitMs);
  } finally {
    collector.stop();
  }
  return collector.times;
}

async function measureTransfer(options, client, socketPath, device, model, chatConversation) {
  const runs = options.transferRuns ?? options.runs;
  const samples = [];
  const chatGaps = [];
  const baselineGaps = [];
  const sendMs = [];
  const duringSamples = [];
  model.setDeltas(400);
  model.setDeltaIntervalMs(10);
  if (!options.skipChat && chatConversation !== undefined) {
    baselineGaps.push(...gapsOf(await runChatTurn(client, socketPath, chatConversation, "Baseline chat.", 60_000)));
    model.setDeltas(20_000);
  }
  for (let index = 0; index < runs; index += 1) {
    let collector = null;
    if (!options.skipChat && chatConversation !== undefined) {
      collector = startDeltaCollector(client, chatConversation);
      const sendStarted = performance.now();
      await client.call(
        "conversation.send",
        { conversation: chatConversation, id: `chat-transfer-${String(index)}-${randomUUID().slice(0, 8)}`, text: `Chat during transfer ${String(index)}.` },
        30_000,
      );
      sendMs.push(performance.now() - sendStarted);
      await sleepTimer(50);
    }
    const started = performance.now();
    let offset = 0;
    let size = null;
    while (size === null || offset < size) {
      const chunk = await unixRpc(socketPath, "device.pull", { device, path: "~/bench-transfer.bin", offset }, 120_000);
      const bytes = Buffer.from(chunk.data, "base64");
      if (size === null) size = chunk.size;
      if (bytes.length === 0 && offset < chunk.size) throw new Error("empty pull chunk before the end");
      offset += bytes.length;
    }
    const elapsed = performance.now() - started;
    samples.push(elapsed);
    if (collector !== null) {
      const endedAt = performance.now();
      await client.call("conversation.stop", { conversation: chatConversation, key: randomUUID() }, 10_000).catch(() => undefined);
      await waitTurnDone(socketPath, chatConversation, 120_000);
      collector.stop();
      const during = collector.times.filter((at) => at >= started && at <= endedAt);
      duringSamples.push(during.length);
      chatGaps.push(...gapsOf(during));
    }
    if (offset !== options.transferBytes) throw new Error(`transferred ${String(offset)} of ${String(options.transferBytes)} bytes`);
    await sleepTimer(100);
  }
  model.setDeltaIntervalMs(0);
  model.setDeltas(1);
  return {
    runs: samples.length,
    elapsedMs: summarize(samples),
    mibPerSecond: summarize(samples.map((ms) => options.transferBytes / 1024 / 1024 / (ms / 1000))),
    bytes: options.transferBytes,
    chatGapMs: summarize(chatGaps),
    chatBaselineGapMs: summarize(baselineGaps),
    chatSendMs: summarize(sendMs),
    chatDuringSamples: duringSamples,
  };
}

async function startProxy(bindHost, targetPort) {
  const sockets = new Set();
  const server = createNetServer((inbound) => {
    const outbound = netConnect(targetPort, "127.0.0.1");
    sockets.add(inbound);
    sockets.add(outbound);
    inbound.pipe(outbound);
    outbound.pipe(inbound);
    const close = () => {
      inbound.destroy();
      outbound.destroy();
      sockets.delete(inbound);
      sockets.delete(outbound);
    };
    inbound.on("error", close);
    outbound.on("error", close);
    inbound.on("close", close);
    outbound.on("close", close);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, bindHost, resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the proxy did not bind");
  return {
    url: `ws://${bindHost}:${String(address.port)}/`,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

function existsBuilt() {
  return existsSync(classifyBin) && existsSync(protocolDist) && existsSync(terminalStateDist) && existsSync(screenDist);
}

function emitResult(result, options) {
  if (options.json !== null) writeFileSync(options.json, `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  options.netem = hasNetem(options) ? netemConfig(options) : null;
  if (options.clientSession !== null) {
    await runClientPeer(options);
    return;
  }
  if (options.serveSession !== null) {
    await runServerPeer(options);
    return;
  }
  if (!existsBuilt()) throw new Error(`missing a built server or protocol dist (${classifyBin}). Run: npm run build:deps && npm run build -w @chaeyn/classify-server`);
  const { protocol, connect, terminalState, screen } = await loadBuilt();
  const tuiRedraw = await measureTuiRedraw(terminalState, screen);
  const tempRoot = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "classify-connect-bench-"));
  const home = path.join(tempRoot, "home");
  const serverDir = path.join(tempRoot, "server");
  const credentials = path.join(tempRoot, "credentials");
  mkdirSync(home, { recursive: true });
  mkdirSync(serverDir, { recursive: true });
  mkdirSync(credentials, { recursive: true });
  writeFileSync(path.join(credentials, "maru-sealing-key"), Buffer.alloc(32, 7));
  const children = [];
  let relayProcess = null;
  let serverState = null;
  let proxy = null;
  let model = null;
  let fileHandle = null;
  try {
    let relayUrl = options.relay ?? PUBLIC_RELAY;
    if (options.localRelay) {
      const port = await freePort();
      relayProcess = startRelayProcess(port, home);
      children.push(relayProcess);
      await waitFor(
        "the local relay",
        async () => {
          try {
            const response = await fetch(`http://127.0.0.1:${String(port)}/`);
            return response.status === 200;
          } catch {
            return false;
          }
        },
        60_000,
      );
      relayUrl = `http://127.0.0.1:${String(port)}`;
    }
    if (options.path !== "address") {
      writeFileSync(
        path.join(serverDir, "relays.json"),
        `${JSON.stringify({ relays: [normalizeRelay(relayUrl).stored] }, null, 2)}\n`,
      );
    }
    serverState = startServerProcess(serverDir, home, credentials, await freePort());
    children.push(serverState);
    await waitServerReady(serverState);
    const socketPath = serverState.socketPath;
    const serverPort = serverState.port;
    const info = await unixRpc(socketPath, "connect.info", {});
    const identity = makeIdentity(connect);
    const paired = await pairDevice(socketPath, serverPort, identity);
    const device = paired.device;
    let addressUrl = options.addressUrl;
    if (options.path === "address" && addressUrl === null) {
      if (options.proxyBind !== null) {
        proxy = await startProxy(options.proxyBind, serverPort);
        addressUrl = proxy.url;
      } else {
        addressUrl = `ws://127.0.0.1:${String(serverPort)}/`;
      }
    }
    if (options.path !== "address") {
      await waitFor("the server to register with the relay", () => serverState.output.includes('"event":"relay-registered"'), 30_000);
    }
    const transferPath = path.join(tempRoot, "bench-transfer.bin");
    writeFileSync(transferPath, "");
    truncateSync(transferPath, options.transferBytes);
    fileHandle = await openFile(transferPath, "r");
    const state = { transferBytes: options.transferBytes, fileHandle };
    const onAsk = fileAskHandler(state, connect);
    const keyReach = {
      server: info.server,
      publicKey: info.publicKey,
      relays: [normalizeRelay(relayUrl).stored],
    };
    const connectionFactory = () =>
      openClient(options, keyReach, identity, device, addressUrl, onAsk, protocol, connect);
    const startFakeModel = await loadFakeModel();
    model = await startFakeModel();
    const tokenRuns = Math.max(1, options.tokenRuns ?? options.runs);
    const conversations = await setupModel(socketPath, model, options.skipToken ? 1 : tokenRuns + 1);
    const result = {
      version: 1,
      generatedAt: new Date().toISOString(),
      environment: {
        platform: platform(),
        arch: arch(),
        node: process.version,
        cores: cpus().length,
        loadAverage: loadavg().map((value) => round(value, 2)),
      },
      config: {
        path: options.path,
        relay: options.path === "address" ? null : normalizeRelay(relayUrl).stored,
        localRelay: options.localRelay,
        runs: options.runs,
        rpcCalls: options.rpcCalls,
        transferRuns: options.transferRuns ?? options.runs,
        transferBytes: options.transferBytes,
        ice: options.ice,
        netem: options.netem,
        relaySeconds: options.relaySeconds,
        networkRuns: options.networkRuns,
        networkWatch: options.networkWatch,
        networkWatchSimulate: options.networkWatchSimulate,
        networkWatchFlap: options.networkWatchFlap,
        networkTimeoutMs: options.networkTimeoutMs,
        networkDirectTimeoutMs: options.networkDirectTimeoutMs,
        rpcProbe: "features.report",
      },
      results: { tuiRedraw },
    };
    result.results.connect = await measureConnect(options, connectionFactory);
    if (options.path === "direct") result.results.direct = summarizeDirect(result.results.connect);
    if (options.holePunchOnly) {
      emitResult(result, options);
      return;
    }
    result.results.reconnect = await measureReconnect(options, connectionFactory);
    const mainConnection = await connectionFactory();
    try {
      result.results.rpc = await measureRpc(options, mainConnection.client);
      result.results.appVersionRpc = await measureAppVersionRpc(options, mainConnection.client);
      if (!options.skipToken) {
        result.results.firstToken = await measureFirstToken(
          mainConnection.client,
          socketPath,
          conversations.slice(0, tokenRuns),
          model,
        );
      }
      if (options.networkRuns > 0) {
        if (options.networkWatch) {
          try {
            result.results.networkWatch = await measureNetworkWatch(options, mainConnection, {
              connect,
              eventCount: (name) =>
                serverState === null ? null : (serverState.eventCounts[name] ?? 0),
            });
            if (options.networkWatchFlap > 0) {
              const watch = result.results.networkWatch;
              const problems = [];
              if (watch.failures > 0) problems.push(`failures ${String(watch.failures)}`);
              if (watch.recoveryMs.p95 === null || watch.recoveryMs.p95 > 2_000) {
                problems.push(`recovery p95 ${String(watch.recoveryMs.p95)} ms is over 2000 ms`);
              }
              if (watch.sessionKept === false) {
                problems.push(
                  `server started a new session (${String(watch.newConnectPeers)} new connect-peer events)`,
                );
              }
              if (watch.sessionKept === null) problems.push("the server session count was not measured");
              if (problems.length > 0) {
                const message = `network watch flap did not pass: ${problems.join("; ")}`;
                result.error = message;
                if (options.json !== null) writeFileSync(options.json, `${JSON.stringify(result, null, 2)}\n`);
                throw new Error(message);
              }
            }
          } catch (error) {
            if (error !== null && typeof error === "object" && error.networkWatch !== undefined) {
              result.results.networkWatch = error.networkWatch;
            }
            result.error = error instanceof Error ? error.message : String(error);
            if (options.json !== null) writeFileSync(options.json, `${JSON.stringify(result, null, 2)}\n`);
            throw error;
          }
        } else {
          result.results.networkChange = await measureNetworkChange(options, mainConnection);
        }
      }
      if (!options.skipTransfer) {
        await waitFor(
          "the device to be online",
          async () => {
            try {
              await unixRpc(socketPath, "device.find", { device, glob: "~/bench-transfer.bin" }, 5000);
              return true;
            } catch {
              return false;
            }
          },
          5000,
        );
        try {
          result.results.transfer = await measureTransfer(
            options,
            mainConnection.client,
            socketPath,
            device,
            model,
            conversations[conversations.length - 1]?.conversation,
          );
        } catch (error) {
          const chatConversation = conversations[conversations.length - 1]?.conversation;
          if (chatConversation !== undefined) {
            await mainConnection.client
              .call("conversation.stop", { conversation: chatConversation, key: randomUUID() }, 5_000)
              .catch(() => undefined);
          }
          model.setDeltaIntervalMs(0);
          model.setDeltas(1);
          result.results.transfer = { error: error instanceof Error ? error.message : String(error) };
        }
      }
      if (options.relaySeconds > 0) {
        result.results.relayWindow = await measureRelayWindow(
          options,
          mainConnection,
          socketPath,
          conversations,
          model,
        );
      }
      if (mainConnection.relayCounters !== null) {
        result.relayMessages = {
          sent: mainConnection.relayCounters.sent(),
          received: mainConnection.relayCounters.received(),
        };
      }
    } finally {
      mainConnection.close();
      await mainConnection.client?.waitClosed(1000);
    }
    emitResult(result, options);
  } finally {
    if (fileHandle !== null) await fileHandle.close().catch(() => undefined);
    if (model !== null) await model.close().catch(() => undefined);
    if (proxy !== null) await proxy.close().catch(() => undefined);
    for (const child of children.reverse()) await stopProcess(child);
    if (process.env.CLASSIFY_CONNECT_BENCH_KEEP === "1") process.stderr.write(`bench:connect: kept ${tempRoot}\n`);
    else rmSync(tempRoot, { recursive: true, force: true });
  }
}


async function measureFirstTokenClient(client, conversations) {
  const measured = [];
  for (const item of conversations) {
    const delta = waitDelta(client, item.conversation, 30_000);
    const started = performance.now();
    try {
      await client.call(
        "conversation.send",
        { conversation: item.conversation, id: `msg-${String(item.id)}-${randomUUID().slice(0, 8)}`, text: `Question ${String(item.id)}.` },
        30_000,
      );
      await delta;
    } catch (error) {
      delta.catch(() => undefined);
      throw error;
    }
    measured.push(performance.now() - started);
    await client.call("conversation.stop", { conversation: item.conversation, key: randomUUID() }, 10_000).catch(() => undefined);
    await sleepTimer(20);
  }
  return summarize(measured);
}

async function baselineClientChat(client, conversation) {
  const collector = startDeltaCollector(client, conversation);
  try {
    await client.call(
      "conversation.send",
      { conversation, id: `baseline-${randomUUID().slice(0, 8)}`, text: "Baseline chat." },
      30_000,
    );
    const started = performance.now();
    while (collector.times.length < 400 && performance.now() - started < 6_000) await sleepTimer(20);
    await client.call("conversation.stop", { conversation, key: randomUUID() }, 10_000).catch(() => undefined);
  } finally {
    collector.stop();
  }
  return collector.times.slice(0, 400);
}

export async function postClientErrorMarker(text, context, open = openClient) {
  const { options, session, identity, onAsk, protocol, connect, deps = {} } = context;
  const markerPath = session.path === "direct" ? "relay" : session.path;
  if (markerPath !== "address" && (session.keyReach === null || session.keyReach === undefined)) return;
  const timeoutMs = deps.markerTimeoutMs ?? 4_000;
  const markerOptions = {
    ...options,
    path: markerPath,
    runs: 1,
    rpcCalls: 1,
    networkRuns: 0,
    skipTransfer: true,
    skipToken: true,
    skipChat: true,
    connectTimeoutMs: timeoutMs,
  };
  let connection = null;
  try {
    connection = await open(
      markerOptions,
      session.keyReach,
      identity,
      session.device,
      session.addressUrl,
      onAsk,
      protocol,
      connect,
      deps,
    );
    await connection.client.call(
      "conversation.send",
      { conversation: session.transferConversation, id: `client-error-${randomUUID().slice(0, 8)}`, text },
      timeoutMs,
    );
  } finally {
    if (connection !== null) {
      try {
        connection.close();
      } finally {
        await connection.client.waitClosed(1_000);
      }
    }
  }
}

export async function runClientPeer(options, deps = {}) {
  let session = null;
  let result = null;
  let context = null;
  let tempRoot = null;
  let fileHandle = null;
  try {
    session = JSON.parse(readFileSync(options.clientSession, "utf8"));
    if (session.baselineConversation === undefined || session.transferConversation === undefined) {
      throw new Error("the session file has no chat conversations");
    }
    const { protocol, connect } = await (deps.loadCore ?? loadCoreBuilt)();
    const privateKey = createPrivateKey(session.devicePrivateKey);
    const publicJwk = createPublicKey(privateKey).export({ format: "jwk" });
    if (typeof publicJwk.x !== "string") throw new Error("the device key has no public part");
    const noise = connect.noiseKeypairFromPrivate(connect.fromBase64url(session.noisePrivateKey));
    const identity = {
      privateKey,
      publicKey: publicJwk.x,
      noise,
      ed25519PublicKey: connect.fromBase64url(publicJwk.x),
    };
    const networkWatch = options.networkWatch || session.networkWatch === true;
    let networkRuns = options.networkRuns > 0 ? options.networkRuns : (session.networkRuns ?? 0);
    if (networkWatch && networkRuns === 0) networkRuns = session.runs ?? options.runs;
    const clientOptions = {
      ...options,
      path: session.path,
      ice: session.ice,
      netem: options.netem,
      runs: session.runs,
      rpcCalls: session.rpcCalls,
      networkRuns,
      networkWatch,
      networkWatchFlap: options.networkWatchFlap > 0 ? options.networkWatchFlap : (session.networkWatchFlap ?? 0),
      networkTimeoutMs: options.networkTimeoutMs ?? session.networkTimeoutMs ?? null,
      networkDirectTimeoutMs: options.networkDirectTimeoutMs ?? session.networkDirectTimeoutMs ?? 5_000,
    };
    tempRoot = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "classify-connect-peer-client-"));
    const transferPath = path.join(tempRoot, "bench-transfer.bin");
    writeFileSync(transferPath, "");
    truncateSync(transferPath, session.transferBytes);
    fileHandle = await openFile(transferPath, "r");
    const baseAsk = fileAskHandler({ transferBytes: session.transferBytes, fileHandle }, connect);
    const asks = { firstAt: null, lastDoneAt: null, count: 0 };
    const onAsk = async (askId, name, params, reply, binary) => {
      if (name !== "device.pull") return baseAsk(askId, name, params, reply, binary);
      const at = performance.now();
      if (asks.firstAt === null) asks.firstAt = at;
      asks.count += 1;
      try {
        return await baseAsk(askId, name, params, reply, binary);
      } finally {
        asks.lastDoneAt = performance.now();
      }
    };
    context = { options: clientOptions, session, identity, onAsk, protocol, connect, deps };
    const open = deps.openClient ?? openClient;
    const connectionFactory = () =>
      open(clientOptions, session.keyReach, identity, session.device, session.addressUrl, onAsk, protocol, connect, deps);
    result = {
      version: 1,
      role: "client",
      generatedAt: new Date().toISOString(),
      environment: {
        platform: platform(),
        arch: arch(),
        node: process.version,
        cores: cpus().length,
        loadAverage: loadavg().map((value) => round(value, 2)),
      },
      config: {
        path: session.path,
        relay: session.keyReach === null ? null : (session.keyReach.relays[0] ?? null),
        addressUrl: session.addressUrl,
        runs: session.runs,
        rpcCalls: session.rpcCalls,
        tokenRuns: session.tokenRuns,
        transferBytes: session.transferBytes,
        ice: session.ice,
        netem: clientOptions.netem ?? null,
        networkRuns: clientOptions.networkRuns,
        networkWatch: clientOptions.networkWatch,
        networkWatchFlap: clientOptions.networkWatchFlap,
        networkTimeoutMs: clientOptions.networkTimeoutMs,
        networkDirectTimeoutMs: clientOptions.networkDirectTimeoutMs,
        rpcProbe: "features.report",
      },
      results: {},
    };
    result.results.connect = await measureConnect(clientOptions, connectionFactory);
    if (session.path === "direct") result.results.direct = summarizeDirect(result.results.connect);
    result.results.reconnect = await measureReconnect(clientOptions, connectionFactory);
    const mainConnection = await connectionFactory();
    try {
      result.results.rpc = await measureRpc(clientOptions, mainConnection.client);
      result.results.appVersionRpc = await measureAppVersionRpc(clientOptions, mainConnection.client);
      if (!session.skipToken) result.results.firstToken = await measureFirstTokenClient(mainConnection.client, session.conversations);
      if (clientOptions.networkRuns > 0) {
        if (clientOptions.networkWatch) {
          try {
            result.results.networkWatch = await measureNetworkWatch(clientOptions, mainConnection, {
              ...deps,
              connect,
            });
          } catch (error) {
            if (error !== null && typeof error === "object" && error.networkWatch !== undefined) {
              result.results.networkWatch = error.networkWatch;
            }
            throw error;
          }
        } else {
          result.results.networkChange = await measureNetworkChange(clientOptions, mainConnection);
        }
      }
      if (!session.skipTransfer) {
        let baselineTimes = [];
        if (!session.skipChat && session.baselineConversation !== undefined) {
          baselineTimes = await baselineClientChat(mainConnection.client, session.baselineConversation);
        }
        const collector = session.skipChat ? null : startDeltaCollector(mainConnection.client, session.transferConversation);
        await mainConnection.client.call(
          "conversation.send",
          { conversation: session.transferConversation, id: `marker-${randomUUID().slice(0, 8)}`, text: TRANSFER_MARKER },
          30_000,
        );
        await waitFor("the transfer to start", () => asks.firstAt !== null, 120_000);
        await waitFor(
          "the transfer to end",
          () => asks.lastDoneAt !== null && performance.now() - asks.lastDoneAt > 5_000,
          Math.max(300_000, session.transferBytes * 20),
        );
        await mainConnection.client
          .call("conversation.stop", { conversation: session.transferConversation, key: randomUUID() }, 10_000)
          .catch(() => undefined);
        collector?.stop();
        const during =
          collector === null || asks.firstAt === null || asks.lastDoneAt === null
            ? []
            : collector.times.filter((at) => at >= asks.firstAt && at <= asks.lastDoneAt);
        result.results.transferChat = {
          runs: gapsOf(during).length,
          gapMs: summarize(gapsOf(during)),
          baselineGapMs: summarize(gapsOf(baselineTimes)),
          duringSamples: during.length,
          pullAsks: asks.count,
        };
      } else {
        await mainConnection.client
          .call(
            "conversation.send",
            { conversation: session.transferConversation, id: `marker-${randomUUID().slice(0, 8)}`, text: TRANSFER_MARKER },
            30_000,
          )
          .catch(() => undefined);
        await sleepTimer(1_500);
      }
    } finally {
      mainConnection.close();
      await mainConnection.client?.waitClosed(1_000);
    }
    emitResult(result, options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (result === null) {
      result = {
        version: 1,
        role: "client",
        generatedAt: new Date().toISOString(),
        results: {},
      };
    }
    result.error = message;
    if (session?.path === "direct" && result.results.connect !== undefined && result.results.direct === undefined) {
      result.results.direct = summarizeDirect(result.results.connect);
    }
    if (options.json !== null) writeFileSync(options.json, `${JSON.stringify(result, null, 2)}\n`);
    if (context !== null) {
      try {
        const report = deps.postErrorMarker ?? ((text) => postClientErrorMarker(text, context, deps.openClient ?? openClient));
        await report(clientErrorMarker(message));
      } catch {}
    }
    throw error;
  } finally {
    if (fileHandle !== null) await fileHandle.close().catch(() => undefined);
    if (tempRoot !== null) rmSync(tempRoot, { recursive: true, force: true });
  }
}

async function runServerPeer(options) {
  if (options.serveSession === null || options.serverOut === null) {
    throw new Error("--serve-session needs --server-out <file>");
  }
  if (!existsBuilt()) throw new Error(`missing a built server or protocol dist (${classifyBin}). Run: npm run build:deps && npm run build -w @chaeyn/classify-server`);
  const { connect } = await loadCoreBuilt();
  const startFakeModel = await loadFakeModel();
  const tempRoot = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "classify-connect-peer-"));
  const home = path.join(tempRoot, "home");
  const serverDir = path.join(tempRoot, "server");
  const credentials = path.join(tempRoot, "credentials");
  mkdirSync(home, { recursive: true });
  mkdirSync(serverDir, { recursive: true });
  mkdirSync(credentials, { recursive: true });
  writeFileSync(path.join(credentials, "maru-sealing-key"), Buffer.alloc(32, 7));
  const children = [];
  let relayProcess = null;
  let serverState = null;
  let proxy = null;
  let model = null;
  try {
    let relayUrl = options.relay ?? PUBLIC_RELAY;
    if (options.localRelay) {
      const port = await freePort();
      relayProcess = startRelayProcess(port, home);
      children.push(relayProcess);
      await waitFor(
        "the local relay",
        async () => {
          try {
            const response = await fetch(`http://127.0.0.1:${String(port)}/`);
            return response.status === 200;
          } catch {
            return false;
          }
        },
        60_000,
      );
      relayUrl = `http://127.0.0.1:${String(port)}`;
    }
    if (options.path !== "address") {
      writeFileSync(
        path.join(serverDir, "relays.json"),
        `${JSON.stringify({ relays: [normalizeRelay(relayUrl).stored] }, null, 2)}\n`,
      );
    }
    serverState = startServerProcess(serverDir, home, credentials, await freePort());
    children.push(serverState);
    await waitServerReady(serverState);
    const socketPath = serverState.socketPath;
    const serverPort = serverState.port;
    const info = await unixRpc(socketPath, "connect.info", {});
    const identity = makeIdentity(connect);
    const paired = await pairDevice(socketPath, serverPort, identity);
    let addressUrl = options.addressUrl;
    if (options.path === "address" && addressUrl === null) {
      if (options.proxyBind !== null) {
        proxy = await startProxy(options.proxyBind, serverPort);
        addressUrl = proxy.url;
      } else {
        addressUrl = `ws://127.0.0.1:${String(serverPort)}/`;
      }
    }
    if (options.path !== "address") {
      await waitFor("the server to register with the relay", () => serverState.output.includes('"event":"relay-registered"'), 30_000);
    }
    model = await startFakeModel();
    const tokenRuns = Math.max(1, options.tokenRuns ?? options.runs);
    const conversations = await setupModel(socketPath, model, tokenRuns + 2);
    model.setDeltas(30_000);
    model.setDeltaIntervalMs(10);
    const noiseJwk = identity.noise.privateKey.export({ format: "jwk" });
    const session = {
      version: 1,
      path: options.path,
      ice: options.ice,
      keyReach: options.path === "address" ? null : { server: info.server, publicKey: info.publicKey, relays: [normalizeRelay(relayUrl).stored] },
      addressUrl: options.path === "address" ? addressUrl : null,
      device: paired.device,
      devicePrivateKey: identity.privateKey.export({ format: "pem", type: "pkcs8" }),
      noisePrivateKey: typeof noiseJwk.d === "string" ? noiseJwk.d : "",
      conversations: conversations.slice(0, tokenRuns),
      baselineConversation: conversations.at(-2)?.conversation,
      transferConversation: conversations.at(-1)?.conversation,
      transferBytes: options.transferBytes,
      runs: options.runs,
      rpcCalls: options.rpcCalls,
      tokenRuns,
      networkRuns: options.networkRuns,
      networkWatch: options.networkWatch,
      networkWatchFlap: options.networkWatchFlap,
      networkTimeoutMs: options.networkTimeoutMs,
      networkDirectTimeoutMs: options.networkDirectTimeoutMs,
      skipTransfer: options.skipTransfer,
      skipChat: options.skipChat,
    };
    writeFileSync(options.serveSession, `${JSON.stringify(session, null, 2)}\n`);
    const markerTimeoutMs = Math.max(
      180_000,
      options.networkRuns > 0
        ? options.networkRuns * (options.networkTimeoutMs ?? NETWORK_WATCH_TIMEOUT_MS) + 120_000
        : 0,
    );
    const marker = await waitForClientMarker(
      () => unixRpc(socketPath, "conversation.read", { conversation: session.transferConversation }, 5_000),
      markerTimeoutMs,
    );
    const clientError = marker.kind === "error" ? marker.error : null;
    const transferRuns = options.transferRuns ?? options.runs;
    const samples = [];
    let transferError = clientError;
    if (clientError === null && !options.skipTransfer) {
      try {
        await waitFor(
          "the device to be online",
          async () => {
            try {
              await unixRpc(socketPath, "device.find", { device: paired.device, glob: "~/bench-transfer.bin" }, 5_000);
              return true;
            } catch {
              return false;
            }
          },
          15_000,
        );
        for (let index = 0; index < transferRuns; index += 1) {
          const started = performance.now();
          let offset = 0;
          let size = null;
          while (size === null || offset < size) {
            const chunk = await unixRpc(socketPath, "device.pull", { device: paired.device, path: "~/bench-transfer.bin", offset }, 180_000);
            const bytes = Buffer.from(chunk.data, "base64");
            if (size === null) size = chunk.size;
            if (bytes.length === 0 && offset < chunk.size) throw new Error("empty pull chunk before the end");
            offset += bytes.length;
          }
          if (offset !== options.transferBytes) {
            throw new Error(`transferred ${String(offset)} of ${String(options.transferBytes)} bytes`);
          }
          samples.push(performance.now() - started);
          await sleepTimer(100);
        }
      } catch (error) {
        transferError = error instanceof Error ? error.message : String(error);
      }
    }
    const serverResult = {
      role: "server",
      generatedAt: new Date().toISOString(),
      ...(clientError === null ? {} : { clientError }),
      transfer:
        options.skipTransfer && clientError === null
          ? { skipped: true }
          : transferError !== null
            ? { error: transferError, runs: samples.length }
            : {
                runs: samples.length,
                elapsedMs: summarize(samples),
                mibPerSecond: summarize(samples.map((ms) => options.transferBytes / 1024 / 1024 / (ms / 1000))),
                bytes: options.transferBytes,
              },
    };
    writeFileSync(options.serverOut, `${JSON.stringify(serverResult, null, 2)}\n`);
    if (clientError === null) await sleepTimer(8_000);
  } finally {
    if (model !== null) await model.close().catch(() => undefined);
    if (proxy !== null) await proxy.close().catch(() => undefined);
    for (const child of children.reverse()) await stopProcess(child);
    void relayProcess;
    void serverState;
    if (process.env.CLASSIFY_CONNECT_BENCH_KEEP === "1") process.stderr.write(`bench:connect: kept ${tempRoot}\n`);
    else rmSync(tempRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`bench:connect: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  });
}
