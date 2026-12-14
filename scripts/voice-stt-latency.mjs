#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    data: { type: "string" },
    audio: { type: "string" },
    language: { type: "string", default: "" },
    out: { type: "string" },
    fast: { type: "boolean", default: false },
  },
});
if (values.data === undefined || values.audio === undefined) {
  process.stderr.write(
    "usage: node scripts/voice-stt-latency.mjs --data <data folder with voice/> --audio <16 kHz mono wav> [--language ko] [--fast] [--out result.json]\n",
  );
  process.exit(2);
}

const dist = new URL("../apps/server/dist/voice/", import.meta.url);
const { cohereNano } = await import(new URL("nano.js", dist).href);
const { transcribe } = await import(new URL("registry.js", dist).href);
const { createVoice } = await import(new URL("sessions.js", dist).href);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function pcm16(path) {
  const wav = await readFile(path);
  let format = null;
  let data = null;
  for (let at = 12; at + 8 <= wav.length; ) {
    const id = wav.toString("ascii", at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    if (id === "fmt ") format = { tag: wav.readUInt16LE(at + 8), channels: wav.readUInt16LE(at + 10), rate: wav.readUInt32LE(at + 12), bits: wav.readUInt16LE(at + 22) };
    if (id === "data") data = wav.subarray(at + 8, at + 8 + size);
    at += 8 + size + (size % 2);
  }
  if (format === null || data === null) throw new Error(`${path} has no fmt or data chunk`);
  const { tag, channels, rate, bits } = format;
  if (channels < 1 || (tag !== 1 && tag !== 3) || (bits !== 16 && bits !== 32)) throw new Error(`${path} must be PCM16 or float32`);
  const frames = Math.floor(data.length / (channels * (bits / 8)));
  const mono = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame++) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel++) {
      const at = (frame * channels + channel) * (bits / 8);
      sum += tag === 3 ? data.readFloatLE(at) : data.readInt16LE(at) / 32768;
    }
    mono[frame] = sum / channels;
  }
  const outRate = 16_000;
  const out = new Int16Array(Math.floor((mono.length * outRate) / rate));
  for (let i = 0; i < out.length; i++) {
    const at = (i * rate) / outRate;
    const left = Math.floor(at);
    const right = Math.min(left + 1, mono.length - 1);
    const sample = (mono[left] ?? 0) * (1 - (at - left)) + (mono[right] ?? 0) * (at - left);
    out[i] = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
  }
  return new Uint8Array(out.buffer);
}

const audio = await pcm16(values.audio);
const language = values.language === "" ? null : values.language;
const engine = cohereNano({ dataDir: values.data, installed: () => Promise.resolve(true) });
const signal = new AbortController().signal;
const round = (ms) => Math.round(ms);
const words = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

async function waitGone() {
  for (let i = 0; i < 250 && engine.pid() !== null; i++) await delay(20);
}
async function cold() {
  engine.stop();
  await waitGone();
}
async function batch() {
  const started = performance.now();
  const result = await transcribe([engine], [audio], { language, signal });
  return { ms: round(performance.now() - started), text: result.text };
}
async function session() {
  const voice = createVoice({ stt: [engine] });
  const app = {};
  const opened = performance.now();
  const { session: id } = await voice.open(app, language);
  const openMs = round(performance.now() - opened);
  const slice = 16_384;
  for (let at = 0; at < audio.byteLength; at += slice) {
    voice.push(app, id, audio.subarray(at, Math.min(at + slice, audio.byteLength)));
    if (!values.fast) await delay(500);
  }
  const released = performance.now();
  const result = await voice.close(app, id);
  return { openMs, releaseMs: round(performance.now() - released), text: result.text };
}

let warmReadyMs = null;
if (typeof engine.warm === "function") {
  await cold();
  const started = performance.now();
  const lease = engine.warm();
  await lease.ready;
  warmReadyMs = round(performance.now() - started);
  lease.release();
}

await cold();
const coldBatch = await batch();
const warmBatch = await batch();
await cold();
const coldSession = await session();
const warmSession = await session();
await cold();

const result = {
  audioSeconds: Number((audio.byteLength / 32_000).toFixed(1)),
  warmReadyMs,
  coldBatchMs: coldBatch.ms,
  warmBatchMs: warmBatch.ms,
  coldSessionOpenMs: coldSession.openMs,
  coldSessionReleaseMs: coldSession.releaseMs,
  warmSessionOpenMs: warmSession.openMs,
  warmSessionReleaseMs: warmSession.releaseMs,
  transcriptChars: warmSession.text.length,
  transcriptWordsEqual: words(warmBatch.text) === words(warmSession.text),
};
process.stdout.write(`${JSON.stringify(result, null, 1)}\n`);
if (values.out !== undefined) await writeFile(values.out, `${JSON.stringify(result, null, 1)}\n`);
engine.stop();