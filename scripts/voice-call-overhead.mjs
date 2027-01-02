#!/usr/bin/env node
import { existsSync } from "node:fs";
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

const { encodeVoiceCallAudioFrame, VOICE_CALL_AUDIO_KIND_MICROPHONE } = await import("@chaeyn/classify-protocol");
const { createBot, listBots } = await load("bots/bots.ts");
const { migrate, openDatabase } = await load("db/database.ts");
const { applyTaskUpdate } = await load("models/tasks.ts");
const { Hub } = await load("protocol/hub.ts");
const { createVoiceCalls } = await load("voice/call.ts");

export function parseArgs(argv) {
  let runs = 21;
  let json = null;
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at];
    if (arg === "--runs") {
      runs = Number(argv[++at]);
      if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs needs a positive whole number");
    } else if (arg === "--json") json = argv[++at] ?? null;
    else throw new Error(`unknown option ${arg}`);
  }
  return { runs, json };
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

function events(list) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const item of list) yield item;
    },
  };
}

class FakeStt {
  id = "fake-stt";
  backend = "builtin";
  remote = false;
  check() {
    return Promise.resolve({ ready: true });
  }
  async *stream(audio) {
    for await (const chunk of audio) void chunk.byteLength;
    yield { text: "What time is it?", final: true };
  }
}

class FakeTts {
  id = "fake-tts";
  backend = "builtin";
  remote = false;
  constructor() {
    this.spoken = [];
  }
  check() {
    return Promise.resolve({ ready: true });
  }
  async *stream(text) {
    for await (const sentence of text) {
      this.spoken.push(sentence);
      yield { audio: new Uint8Array(480), rate: 24_000 };
    }
  }
}

class FakePeer {
  constructor() {
    this.controls = [];
    this.audio = [];
    this.firstAudioAt = null;
    this.waitForTurn = 0;
  }
  isOpen() {
    return true;
  }
  sendControl(text) {
    this.controls.push(JSON.parse(text));
  }
  sendAudio(data) {
    this.audio.push(data);
    if (this.audio.length === 1 || this.firstAudioAt === null) {
      this.firstAudioAt = performance.now();
    }
    this.waitForTurn = Math.max(this.waitForTurn, 0);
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
}

const NOW = "2026-01-02T03:04:05.000Z";

export async function measure(runs) {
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
  const provider = {
    wire: "messages",
    models: () => Promise.resolve({ models: [], builtIn: false }),
    stream: () => events([{ type: "text", text: "It is noon." }, { type: "done", stop: "end", rawStop: "end", refusal: "", output: [], error: undefined }]),
    classify: () => ({ failure: "invalid_request", action: "stop", retryAfterSeconds: null, message: "failed" }),
  };
  const host = {
    db,
    hub,
    secrets,
    fetch: () => Promise.reject(new Error("no network in the fake-engine benchmark")),
    now: () => new Date(NOW),
    wait: () => Promise.resolve(),
    loadProvider: () =>
      Promise.resolve({
        provider,
        account: { id: "acct-1", provider: "anthropic", wire: "messages", baseUrl: "https://example.test/v1", apiKey: "test-not-a-key" },
      }),
  };
  const calls = createVoiceCalls({
    host: () => host,
    stt: [new FakeStt()],
    tts: [new FakeTts()],
    chosen: () => new Set(),
    now: () => new Date(NOW),
  });
  const opened = calls.open("bench-device", { conversation: conversation.id, language: null });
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
  const samples = [];
  for (let trial = 1; trial <= runs; trial += 1) {
    const doneCount = () => peer.controls.filter((frame) => frame.type === "turn.done" && frame.turn === trial).length;
    calls.receive(grant.call, peer, false, new TextEncoder().encode(JSON.stringify({ type: "turn.start", turn: trial })));
    calls.receive(grant.call, peer, true, encodeVoiceCallAudioFrame({ kind: VOICE_CALL_AUDIO_KIND_MICROPHONE, turn: trial, seq: 0, audio: new Uint8Array(64) }));
    peer.firstAudioAt = null;
    const started = performance.now();
    calls.receive(grant.call, peer, false, new TextEncoder().encode(JSON.stringify({ type: "turn.end", turn: trial })));
    await until(() => peer.firstAudioAt !== null, `no audio for turn ${trial}`);
    samples.push(peer.firstAudioAt - started);
    await until(() => doneCount() > 0, `no turn.done for turn ${trial}`);
  }
  await calls.shutdown();
  db.close();
  return samples;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const samples = await measure(options.runs);
  const summary = summarize(samples);
  const lines = [
    "Voice call end-of-speech to first audio benchmark",
    "Engines: fake speech-to-text, fake text-to-speech, fake model (in-process).",
    "Measurement scope: fake-engine server overhead only.",
    "This is NOT a real-engine measurement and does NOT show the 800 ms target.",
    `runs=${summary.runs} min=${summary.minMs.toFixed(2)}ms p50=${summary.p50Ms.toFixed(2)}ms p95=${summary.p95Ms.toFixed(2)}ms max=${summary.maxMs.toFixed(2)}ms`,
  ];
  for (const line of lines) process.stdout.write(`${line}\n`);
  if (options.json !== null) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      options.json,
      JSON.stringify(
        {
          label: "fake-engine server overhead only; not a real-engine measurement and not the 800 ms target",
          fakeEngines: true,
          ...summary,
          samplesMs: samples,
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
