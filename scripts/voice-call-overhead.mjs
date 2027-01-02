#!/usr/bin/env node
import { existsSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!context.parentURL || !specifier.startsWith(".") || !specifier.endsWith(".js")) {
      return nextResolve(specifier, context);
    }
    const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), `${specifier.slice(0, -3)}.ts`);
    if (!existsSync(candidate)) return nextResolve(specifier, context);
    return nextResolve(pathToFileURL(candidate).href, context);
  },
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const load = (relative) => import(pathToFileURL(path.join(root, "apps", "server", "src", relative)).href);

const { encodeVoiceCallAudioFrame, VOICE_CALL_AUDIO_KIND_MICROPHONE, VOICE_CALL_AUDIO_MAX_BYTES } = await import("@chaeyn/classify-protocol");
const { createBot, listBots } = await load("bots/bots.ts");
const { migrate, openDatabase } = await load("db/database.ts");
const { applyTaskUpdate } = await load("models/tasks.ts");
const { Hub } = await load("protocol/hub.ts");
const { createVoiceCalls } = await load("voice/call.ts");

const RATE = 16_000;
const DEFAULT_OPTIONS = {
  runs: 21,
  audioSeconds: 16,
  speechMs: 600,
  sttMsPerSecond: 0,
  modelMs: 0,
  ttsMs: 0,
  language: null,
};

export function parseArgs(argv) {
  const options = { ...DEFAULT_OPTIONS, json: null, engines: null };
  const number = (flag, value, { integer = false, positive = false } = {}) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < (positive ? 1 : 0) || (integer && !Number.isInteger(parsed))) {
      throw new Error(`${flag} needs ${positive ? "a positive" : "a non-negative"} ${integer ? "whole number" : "number"}`);
    }
    return parsed;
  };
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at];
    if (arg === "--runs") options.runs = number(arg, argv[++at], { integer: true, positive: true });
    else if (arg === "--json") options.json = argv[++at] ?? null;
    else if (arg === "--audio-seconds") options.audioSeconds = number(arg, argv[++at], { positive: true });
    else if (arg === "--speech-ms") options.speechMs = number(arg, argv[++at]);
    else if (arg === "--stt-ms-per-second") options.sttMsPerSecond = number(arg, argv[++at]);
    else if (arg === "--model-ms") options.modelMs = number(arg, argv[++at]);
    else if (arg === "--tts-ms") options.ttsMs = number(arg, argv[++at]);
    else if (arg === "--engines") options.engines = argv[++at] ?? null;
    else if (arg === "--language") {
      const language = argv[++at] ?? null;
      if (language !== null && !/^[a-z]{2}$/.test(language)) throw new Error("--language needs a two-letter code or null");
      options.language = language;
    } else throw new Error(`unknown option ${arg}`);
  }
  return options;
}

export function summarize(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const at = (fraction) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? Number.NaN;
  return {
    runs: sorted.length,
    minMs: sorted[0] ?? Number.NaN,
    p50Ms: at(0.5),
    p95Ms: at(0.95),
    maxMs: sorted[sorted.length - 1] ?? Number.NaN,
  };
}

function sleep(ms) {
  return ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));
}

function sleepAbortable(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(finish, ms);
    function finish() {
      signal?.removeEventListener("abort", aborted);
      resolve();
    }
    function aborted() {
      clearTimeout(timer);
      finish();
      reject(new Error("aborted"));
    }
    if (signal?.aborted) aborted();
    else signal?.addEventListener("abort", aborted, { once: true });
  });
}

function events(list) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const item of list) yield item;
    },
  };
}

function done(stop) {
  return { type: "done", stop, rawStop: stop, refusal: "", output: [], error: undefined };
}

function tone(seconds) {
  const samples = Math.round(seconds * RATE);
  const bytes = new Uint8Array(samples * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples; index += 1) {
    view.setInt16(index * 2, Math.round(Math.sin(index / 10) * 0.2 * 32767), true);
  }
  return bytes;
}

function silence(seconds) {
  return new Uint8Array(Math.round(seconds * RATE) * 2);
}

function joinAudio(...parts) {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
}

export function syntheticAudio(seconds) {
  const tail = 0.8;
  if (seconds <= tail) return tone(seconds);
  return joinAudio(tone(seconds - tail), silence(0.5), tone(0.3));
}

class FakeStt {
  id = "fake-stt";
  backend = "builtin";
  remote = false;
  live = true;
  calls = 0;
  constructor({ msPerSecond = 0 } = {}) {
    this.msPerSecond = msPerSecond;
  }
  check() {
    return Promise.resolve({ ready: true });
  }
  warm() {
    return { ready: Promise.resolve(), release: () => undefined };
  }
  async *stream(audio, { signal } = {}) {
    let bytes = 0;
    for await (const chunk of audio) bytes += chunk.byteLength;
    const ms = (bytes / (RATE * 2)) * this.msPerSecond;
    if (ms > 0) await sleepAbortable(ms, signal);
    if (signal?.aborted) throw new Error("aborted");
    this.calls += 1;
    yield { text: "What time is it?", final: true };
  }
}

class FakeTts {
  id = "fake-tts";
  backend = "builtin";
  remote = false;
  constructor({ firstAudioMs = 0 } = {}) {
    this.spoken = [];
    this.firstAudioMs = firstAudioMs;
  }
  check() {
    return Promise.resolve({ ready: true });
  }
  async *stream(text, { signal } = {}) {
    let first = true;
    for await (const sentence of text) {
      this.spoken.push(sentence);
      if (first && this.firstAudioMs > 0) await sleepAbortable(this.firstAudioMs, signal);
      first = false;
      if (signal?.aborted) throw new Error("aborted");
      yield { audio: new Uint8Array(480), rate: 24_000 };
    }
  }
}

class FakeModel {
  constructor({ firstTokenMs = 0 } = {}) {
    this.firstTokenMs = firstTokenMs;
  }
  provider() {
    return {
      wire: "messages",
      models: () => Promise.resolve({ models: [], builtIn: false }),
      stream: (request) => this.stream(request),
      classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
    };
  }
  async *stream(request) {
    if (this.firstTokenMs > 0) await sleepAbortable(this.firstTokenMs, request.signal);
    if (request.signal?.aborted) throw new Error("aborted");
    yield { type: "text", text: "It is noon." };
    yield done("end");
  }
}

class FakePeer {
  constructor() {
    this.controls = [];
    this.audio = [];
    this.firstAudioAt = null;
    this.finalTranscriptAt = null;
    this.activeTurn = 0;
  }
  isOpen() {
    return true;
  }
  sendControl(text) {
    const frame = JSON.parse(text);
    this.controls.push(frame);
    if (
      frame.type === "transcript" &&
      frame.final === true &&
      frame.turn === this.activeTurn &&
      this.finalTranscriptAt === null
    ) {
      this.finalTranscriptAt = performance.now();
    }
  }
  sendAudio(data) {
    this.audio.push(data);
    if (this.firstAudioAt === null) this.firstAudioAt = performance.now();
  }
  bufferedBytes() {
    return 0;
  }
  waitForWritable() {
    return Promise.resolve();
  }
  close() {
    return undefined;
  }
  reset(turn) {
    this.controls.length = 0;
    this.audio.length = 0;
    this.firstAudioAt = null;
    this.finalTranscriptAt = null;
    this.activeTurn = turn;
  }
}

const NOW = "2026-01-02T03:04:09.000Z";

export async function measure(runs, options = {}) {
  const audioSeconds = options.audioSeconds ?? DEFAULT_OPTIONS.audioSeconds;
  const speechMs = options.speechMs ?? DEFAULT_OPTIONS.speechMs;
  const audio = options.audio ?? syntheticAudio(audioSeconds);
  const stt = options.stt ?? new FakeStt({ msPerSecond: options.sttMsPerSecond ?? DEFAULT_OPTIONS.sttMsPerSecond });
  const tts = options.tts ?? new FakeTts({ firstAudioMs: options.ttsMs ?? DEFAULT_OPTIONS.ttsMs });
  const model = options.model ?? new FakeModel({ firstTokenMs: options.modelMs ?? DEFAULT_OPTIONS.modelMs });
  const db = openDatabase(":memory:");
  migrate(db);
  db.prepare(
    `INSERT INTO accounts (
      id, provider, kind, label, base_url, status, skip_until, model_list_state, model_list_error, error
    ) VALUES ('acct-1', 'anthropic', 'api-key', 'Work', NULL, 'unknown', NULL, 'stale', NULL, NULL)`,
  ).run();
  db.prepare("INSERT INTO devices (id, name, kind, public_key, paired_at) VALUES ('bench-device', 'test-box', 'client', 'bench-key', ?)").run(NOW);
  createBot(db, { id: "bot-1", name: "Bot", chain: [{ account: "acct-1", model: "chat-model" }] }, NOW);
  const conversation = listBots(db).conversations.find((item) => item.kind === "main" && item.bot === "bot-1");
  if (conversation === undefined) throw new Error("no conversation");
  applyTaskUpdate(db, { tier: "fast", model: { account: "acct-1", model: "fast-model" } });
  const hub = new Hub(db);
  const secrets = {
    filePath: "memory",
    source: () => "unlock",
    locked: () => false,
    reason: () => "",
    put: () => Promise.resolve(),
    get: () => Promise.resolve(null),
    delete: () => Promise.resolve(),
    ids: () => Promise.resolve([]),
    unlock: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
  const timing = { firstTokenAt: null };
  const baseLoadProvider =
    options.loadProvider ??
    (() =>
      Promise.resolve({
        provider: model.provider(),
        account: { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" },
      }));
  const loadProvider = async (dbArg, secretsArg, accountArg) => {
    const loaded = await baseLoadProvider(dbArg, secretsArg, accountArg);
    const original = loaded.provider.stream.bind(loaded.provider);
    return {
      ...loaded,
      provider: {
        ...loaded.provider,
        stream: (request, account, streamOptions) => {
          const inner = original(request, account, streamOptions);
          return {
            [Symbol.asyncIterator]() {
              const iterator = inner[Symbol.asyncIterator]();
              return {
                async next() {
                  const result = await iterator.next();
                  if (
                    !result.done &&
                    result.value?.type === "text" &&
                    result.value.text.length > 0 &&
                    timing.firstTokenAt === null
                  ) {
                    timing.firstTokenAt = performance.now();
                  }
                  return result;
                },
                async return() {
                  if (iterator.return !== undefined) return iterator.return();
                  return { done: true, value: undefined };
                },
              };
            },
          };
        },
      },
    };
  };
  const host = {
    db,
    hub,
    secrets,
    fetch: () => Promise.reject(new Error("no network in the fake-engine benchmark")),
    now: () => new Date(NOW),
    wait: () => Promise.resolve(),
    loadProvider,
  };
  const calls = createVoiceCalls({
    host: () => host,
    stt: [stt],
    tts: [tts],
    chosen: () => new Set(),
    now: () => new Date(NOW),
  });
  const opened = calls.open("bench-device", { conversation: conversation.id, language: options.language ?? null });
  const grant = calls.redeemTicket(opened.ticket);
  if (grant === null) throw new Error("ticket did not redeem");
  const peer = new FakePeer();
  if (!calls.bind(grant, peer)) throw new Error("bind failed");
  const until = async (ready, label) => {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      if (ready()) return;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    throw new Error(label);
  };
  await until(() => peer.controls.some((frame) => frame.type === "ready"), "no ready frame");
  await until(() => peer.controls.some((frame) => frame.type === "state" && frame.turn === 0), "no initial state frame");
  const pieces = [];
  for (let at = 0; at < audio.byteLength; at += VOICE_CALL_AUDIO_MAX_BYTES) {
    pieces.push(audio.subarray(at, Math.min(at + VOICE_CALL_AUDIO_MAX_BYTES, audio.byteLength)));
  }
  if (pieces.length === 0) pieces.push(new Uint8Array(2));
  const samples = [];
  const encoder = new TextEncoder();
  for (let trial = 1; trial <= runs; trial += 1) {
    peer.reset(trial);
    timing.firstTokenAt = null;
    calls.receive(grant.call, peer, false, encoder.encode(JSON.stringify({ type: "turn.start", turn: trial })));
    const speechStart = performance.now();
    for (let index = 0; index < pieces.length; index += 1) {
      if (speechMs > 0) {
        const due = speechStart + (index * speechMs) / pieces.length;
        await sleep(Math.max(0, due - performance.now()));
      }
      calls.receive(
        grant.call,
        peer,
        true,
        encodeVoiceCallAudioFrame({
          kind: VOICE_CALL_AUDIO_KIND_MICROPHONE,
          turn: trial,
          seq: index,
          audio: pieces[index],
        }),
      );
    }
    if (speechMs > 0) await sleep(Math.max(0, speechStart + speechMs - performance.now()));
    const turnEndAt = performance.now();
    calls.receive(grant.call, peer, false, encoder.encode(JSON.stringify({ type: "turn.end", turn: trial })));
    await until(() => peer.controls.some((frame) => frame.type === "turn.done" && frame.turn === trial), `no turn.done for turn ${trial}`);
    await until(
      () => peer.finalTranscriptAt !== null && timing.firstTokenAt !== null && peer.firstAudioAt !== null,
      `missing stage timing for turn ${trial}`,
    );
    const endToFinalTranscriptMs = peer.finalTranscriptAt - turnEndAt;
    const endToFirstModelTokenMs = timing.firstTokenAt - turnEndAt;
    const endToFirstAudioMs = peer.firstAudioAt - turnEndAt;
    samples.push({
      turn: trial,
      endOfSpeechToFinalTranscriptMs: endToFinalTranscriptMs,
      endOfSpeechToFirstModelTokenMs: endToFirstModelTokenMs,
      endOfSpeechToFirstAudioMs: endToFirstAudioMs,
      finalTranscriptToFirstModelTokenMs: timing.firstTokenAt - peer.finalTranscriptAt,
      firstModelTokenToFirstAudioMs: peer.firstAudioAt - timing.firstTokenAt,
    });
  }
  await calls.shutdown();
  db.close();
  const pick = (key) => summarize(samples.map((sample) => sample[key]));
  return {
    stages: {
      endOfSpeechToFinalTranscript: pick("endOfSpeechToFinalTranscriptMs"),
      endOfSpeechToFirstModelToken: pick("endOfSpeechToFirstModelTokenMs"),
      endOfSpeechToFirstAudio: pick("endOfSpeechToFirstAudioMs"),
      finalTranscriptToFirstModelToken: pick("finalTranscriptToFirstModelTokenMs"),
      firstModelTokenToFirstAudio: pick("firstModelTokenToFirstAudioMs"),
    },
    samples,
  };
}

async function enginesFromModule(modulePath) {
  if (modulePath === null) return {};
  const imported = await import(pathToFileURL(path.resolve(modulePath)).href);
  const provided = typeof imported.default === "function" ? await imported.default() : imported.default;
  if (provided === null || typeof provided !== "object") throw new Error("--engines module must export an object or a function that returns one");
  return provided;
}

function stageLine(name, summary) {
  return `stage ${name} runs=${summary.runs} min=${summary.minMs.toFixed(2)}ms p50=${summary.p50Ms.toFixed(2)}ms p95=${summary.p95Ms.toFixed(2)}ms max=${summary.maxMs.toFixed(2)}ms`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const custom = await enginesFromModule(options.engines);
  const customEngines = options.engines !== null;
  const { stages, samples } = await measure(options.runs, {
    audioSeconds: options.audioSeconds,
    speechMs: options.speechMs,
    sttMsPerSecond: options.sttMsPerSecond,
    modelMs: options.modelMs,
    ttsMs: options.ttsMs,
    language: options.language,
    ...custom,
  });
  const label = customEngines
    ? "custom engine module; server overhead only, not a real-engine measurement unless the module uses real engines"
    : "fake-engine server overhead only; not a real-engine measurement and not the 800 ms target";
  const lines = [
    "Voice call stage overhead benchmark",
    customEngines
      ? `Engines: ${options.engines}`
      : "Engines: fake speech-to-text, fake text-to-speech, fake model (in-process).",
    `Measurement scope: ${label}.`,
    "Simulated delays are options, not real engines or real latency.",
    `options runs=${options.runs} audioSeconds=${options.audioSeconds} speechMs=${options.speechMs} sttMsPerSecond=${options.sttMsPerSecond} modelMs=${options.modelMs} ttsMs=${options.ttsMs}`,
    ...Object.entries(stages).map(([name, summary]) => stageLine(name, summary)),
  ];
  for (const line of lines) process.stdout.write(`${line}\n`);
  if (options.json !== null) {
    writeFileSync(
      options.json,
      JSON.stringify(
        {
          label,
          fakeEngines: !customEngines,
          options: {
            runs: options.runs,
            audioSeconds: options.audioSeconds,
            speechMs: options.speechMs,
            sttMsPerSecond: options.sttMsPerSecond,
            modelMs: options.modelMs,
            ttsMs: options.ttsMs,
          },
          stages,
          samples,
        },
        null,
        2,
      ),
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
