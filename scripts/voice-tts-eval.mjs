#!/usr/bin/env node
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = new URL("../apps/server/dist/voice/", import.meta.url);
const { gpuLanguage, gpuTts } = await import(new URL("gpu-tts.js", dist).href);
const { canora } = await import(new URL("canora.js", dist).href);
const { replay } = await import(new URL("registry.js", dist).href);
const { gpuProbe } = await import(new URL("gpu.js", dist).href);
const { wavHeader } = await import(new URL("wav.js", dist).href);
const { normalize } = await import(new URL("canora/g2p.js", dist).href);

const { values } = parseArgs({
  options: {
    data: { type: "string" },
    runs: { type: "string", default: "5" },
    voice: { type: "string", default: "seoyeon" },
    engines: { type: "string", default: "gpu-tts,canora-korean" },
    out: { type: "string" },
    "wav-dir": { type: "string" },
  },
});
if (values.data === undefined) {
  process.stderr.write(
    "usage: node scripts/voice-tts-eval.mjs --data <data folder with voice/> [--runs 5] [--voice seoyeon|minjun] [--engines gpu-tts,canora-korean] [--out result.json] [--wav-dir dir]\n",
  );
  process.exit(2);
}

const runCount = Number(values.runs);
if (!Number.isInteger(runCount) || runCount < 1) {
  process.stderr.write("--runs must be a positive integer\n");
  process.exit(2);
}
const engineIds = values.engines.split(",").filter((id) => id.length > 0);
const known = new Set(["gpu-tts", "canora-korean"]);
for (const id of engineIds) {
  if (!known.has(id)) {
    process.stderr.write(`unknown engine: ${id}\n`);
    process.exit(2);
  }
}

function loadSentences() {
  const source = readFileSync(join(root, "scripts", "voice-gpu-tts-benchmark.py"), "utf8");
  const body = /^SENTENCES = \[([\s\S]*?)^\]/m.exec(source)?.[1];
  if (body === undefined) throw new Error("cannot find SENTENCES in scripts/voice-gpu-tts-benchmark.py");
  const list = [];
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("(")) continue;
    const match = /^\("([^"]+)",\s*"(ko|en|mix)",\s*"([^"]+)"\),?$/.exec(trimmed);
    if (match === null) throw new Error(`cannot read sentence line: ${trimmed}`);
    list.push({ id: match[1], kind: match[2], text: match[3] });
  }
  if (list.length !== 30) throw new Error(`expected 30 sentences, found ${String(list.length)}`);
  return list;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round1 = (value) => (value === null ? null : Math.round(value * 10) / 10);
const round3 = (value) => (value === null ? null : Math.round(value * 1000) / 1000);

function percentile(values, fraction) {
  if (values.length === 0) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const position = (ordered.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.min(lower + 1, ordered.length - 1);
  return ordered[lower] + (ordered[upper] - ordered[lower]) * (position - lower);
}

function spread(values) {
  if (values.length === 0) return null;
  return { median: round1(percentile(values, 0.5)), min: round1(Math.min(...values)), max: round1(Math.max(...values)) };
}

function spread3(values) {
  if (values.length === 0) return null;
  return { median: round3(percentile(values, 0.5)), min: round3(Math.min(...values)), max: round3(Math.max(...values)) };
}

function smi(args) {
  return new Promise((resolve, reject) => {
    execFile("nvidia-smi", args, { timeout: 5_000 }, (error, stdout) => {
      if (error !== null) reject(error);
      else resolve(stdout);
    });
  });
}

function parseCsvLine(line) {
  return line.split(",").map((part) => part.trim());
}

async function gpuInventory() {
  const output = await smi(["--query-gpu=index,name,uuid,memory.total,memory.free,driver_version", "--format=csv,noheader,nounits"]).catch(() => "");
  return output
    .split("\n")
    .map((line) => parseCsvLine(line.trim()))
    .filter((parts) => parts.length === 6)
    .map(([index, name, uuid, total, free, driver]) => ({
      index: Number(index),
      name,
      uuid,
      total_mb: Number(total),
      free_mb: Number(free),
      driver,
    }));
}

async function gpuApps(uuid) {
  const output = await smi(["--query-compute-apps=pid,used_memory,gpu_uuid", "--format=csv,noheader,nounits"]).catch(() => "");
  const rows = [];
  for (const line of output.split("\n")) {
    const parts = parseCsvLine(line.trim());
    if (parts.length !== 3) continue;
    const pid = Number(parts[0]);
    const mb = Number(parts[1]);
    if (!Number.isFinite(pid) || !Number.isFinite(mb)) continue;
    if (uuid !== undefined && parts[2] !== uuid) continue;
    rows.push({ pid, used_mb: mb, uuid: parts[2] });
  }
  return rows;
}

async function gpuUsageByPid(pid) {
  for (const app of await gpuApps()) {
    if (app.pid === pid) return app;
  }
  return null;
}

async function workerPeakRssMb(pid) {
  if (pid === null) return null;
  try {
    const status = await readFile(`/proc/${String(pid)}/status`, "utf8");
    const line = status.split("\n").find((entry) => entry.startsWith("VmHWM:"));
    if (line === undefined) return null;
    return Math.round(Number.parseInt(line.split(/\s+/)[1] ?? "", 10) / 1024);
  } catch {
    return null;
  }
}

function rmsPeak(audio) {
  const samples = Math.floor(audio.byteLength / 2);
  if (samples === 0) return { rms: 0, peak: 0 };
  const view = new Int16Array(audio.buffer, audio.byteOffset, samples);
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < samples; i++) {
    const sample = view[i] ?? 0;
    sum += sample * sample;
    const magnitude = Math.abs(sample);
    if (magnitude > peak) peak = magnitude;
  }
  return { rms: Math.round(Math.sqrt(sum / samples) / 32768 * 10_000) / 10_000, peak: Math.round((peak / 32768) * 1000) / 1000 };
}

async function installedCheck(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function makeEngine(id, config) {
  if (id === "gpu-tts") {
    return gpuTts({
      dataDir: config.data,
      gpu: config.probe,
      installed: () => installedCheck(join(config.data, "voice", "gpu-tts.ready")),
    });
  }
  return canora({
    dataDir: config.data,
    installed: () => installedCheck(join(config.data, "voice", "canora-korean", "model_quantized.onnx")),
    voice: () => config.voice,
  });
}

async function stopEngine(engine) {
  engine.stop();
  for (let i = 0; i < 500 && engine.pid() !== null; i++) await delay(10);
}

async function measureSentence(engine, sentence, config, writeWav) {
  const signal = new AbortController().signal;
  const started = performance.now();
  let firstChunkMs = null;
  let rate = null;
  const parts = [];
  for await (const chunk of engine.stream(replay([sentence.text]), { signal })) {
    if (firstChunkMs === null) firstChunkMs = performance.now() - started;
    if (rate === null) rate = chunk.rate;
    else if (rate !== chunk.rate) throw new Error(`${sentence.id}: engine changed sample rate inside a sentence`);
    parts.push(Buffer.from(chunk.audio));
  }
  const totalMs = performance.now() - started;
  if (firstChunkMs === null || rate === null) throw new Error(`${sentence.id}: engine returned no audio`);
  const audio = Buffer.concat(parts);
  const durationS = audio.byteLength / 2 / rate;
  const { rms, peak } = rmsPeak(audio);
  if (writeWav) {
    await mkdir(join(writeWav, engine.id), { recursive: true });
    await writeFile(join(writeWav, engine.id, `${sentence.id}.wav`), Buffer.concat([wavHeader(audio.byteLength, rate), audio]));
  }
  return {
    id: sentence.id,
    kind: sentence.kind,
    chars: [...sentence.text].length,
    language: engine.id === "gpu-tts" ? gpuLanguage(sentence.text) : "korean",
    chunks: parts.length,
    rate,
    first_chunk_ms: round1(firstChunkMs),
    total_ms: round1(totalMs),
    audio_s: round3(durationS),
    rtf: durationS > 0 ? round3(totalMs / 1000 / durationS) : null,
    rms,
    peak,
  };
}

async function measureRun(engineId, runIndex, sentences, config) {
  const engine = makeEngine(engineId, config);
  const check = await engine.check();
  if (check.ready !== true) {
    await stopEngine(engine);
    throw new Error(`${engineId} is not ready: ${check.reason}`);
  }
  const rows = [];
  const vram = [];
  try {
    for (const [index, sentence] of sentences.entries()) {
      try {
        const writeWav = runIndex === 0 && config.wavDir !== undefined ? config.wavDir : undefined;
        const row = await measureSentence(engine, sentence, config, writeWav);
        rows.push({ run: runIndex + 1, ...row });
      } catch (error) {
        rows.push({ run: runIndex + 1, id: sentence.id, kind: sentence.kind, error: error instanceof Error ? error.message : String(error) });
      }
      if (engineId === "gpu-tts") {
        const pid = engine.pid();
        if (pid !== null) {
          const usage = await gpuUsageByPid(pid);
          if (usage !== null) vram.push({ sentence: index, mb: usage.used_mb, uuid: usage.uuid });
        }
      }
    }
    const rssMb = await workerPeakRssMb(engine.pid());
    const ok = rows.filter((row) => row.error === undefined);
    const firstChunks = ok.map((row) => row.first_chunk_ms);
    const warmChunks = ok.slice(1).map((row) => row.first_chunk_ms);
    const rtfs = ok.map((row) => row.rtf).filter((value) => value !== null);
    const audioS = ok.reduce((sum, row) => sum + row.audio_s, 0);
    const synthS = ok.reduce((sum, row) => sum + row.total_ms, 0) / 1000;
    const steady = vram.filter((sample) => sample.sentence >= 1).map((sample) => sample.mb);
    const allVram = vram.map((sample) => sample.mb);
    const summary = {
      engine: engineId,
      run: runIndex + 1,
      sentences: rows.length,
      ok: ok.length,
      errors: rows.length - ok.length,
      cold_first_ms: ok[0]?.first_chunk_ms ?? null,
      first_chunk_p50_ms: round1(percentile(firstChunks, 0.5)),
      first_chunk_p95_ms: round1(percentile(firstChunks, 0.95)),
      warm_p50_ms: round1(percentile(warmChunks, 0.5)),
      warm_p95_ms: round1(percentile(warmChunks, 0.95)),
      rtf_median: round3(percentile(rtfs, 0.5)),
      rtf_p95: round3(percentile(rtfs, 0.95)),
      rtf_max: rtfs.length === 0 ? null : round3(Math.max(...rtfs)),
      rtf_overall: audioS > 0 ? round3(synthS / audioS) : null,
      audio_s: round1(audioS),
      worker_peak_rss_mb: rssMb,
      vram_steady_mb: steady.length === 0 ? null : Math.max(...steady),
      vram_peak_mb: allVram.length === 0 ? null : Math.max(...allVram),
      vram_samples: vram.length,
    };
    return { summary, rows, vram };
  } finally {
    await stopEngine(engine);
  }
}

function aggregate(engineId, runs, devices) {
  const mine = runs.filter((run) => run.summary.engine === engineId);
  const summaries = mine.map((run) => run.summary);
  const allRows = mine.flatMap((run) => run.rows);
  const uuid = mine.flatMap((run) => run.vram).at(0)?.uuid;
  const device = devices.find((entry) => entry.uuid === uuid) ?? null;
  return {
    engine: engineId,
    runs: summaries.length,
    ok: summaries.reduce((sum, run) => sum + run.ok, 0),
    errors: summaries.reduce((sum, run) => sum + run.errors, 0),
    gpu: device,
    cold_first_ms: spread(summaries.map((run) => run.cold_first_ms).filter((value) => value !== null)),
    first_chunk_p50_ms: spread(summaries.map((run) => run.first_chunk_p50_ms).filter((value) => value !== null)),
    first_chunk_p95_ms: spread(summaries.map((run) => run.first_chunk_p95_ms).filter((value) => value !== null)),
    warm_p50_ms: spread(summaries.map((run) => run.warm_p50_ms).filter((value) => value !== null)),
    warm_p95_ms: spread(summaries.map((run) => run.warm_p95_ms).filter((value) => value !== null)),
    rtf_median: spread3(summaries.map((run) => run.rtf_median).filter((value) => value !== null)),
    rtf_p95: spread3(summaries.map((run) => run.rtf_p95).filter((value) => value !== null)),
    rtf_max: spread3(summaries.map((run) => run.rtf_max).filter((value) => value !== null)),
    rtf_overall: spread3(summaries.map((run) => run.rtf_overall).filter((value) => value !== null)),
    audio_s: spread(summaries.map((run) => run.audio_s)),
    worker_peak_rss_mb: spread(summaries.map((run) => run.worker_peak_rss_mb).filter((value) => value !== null)),
    vram_steady_mb: spread(summaries.map((run) => run.vram_steady_mb).filter((value) => value !== null)),
    vram_peak_mb: spread(summaries.map((run) => run.vram_peak_mb).filter((value) => value !== null)),
    per_sentence: allRows,
  };
}

const sentences = loadSentences();
const config = { data: values.data, voice: values.voice, wavDir: values["wav-dir"], probe: gpuProbe() };
const probeInfo = await config.probe();
const devices = await gpuInventory();
const selectedGpu = probeInfo.available ? devices.find((device) => device.index === probeInfo.index) ?? null : null;
const appsAtStart = selectedGpu === null ? [] : await gpuApps(selectedGpu.uuid);
const diagnostics = {
  sentences: sentences.length,
  gpu_language_counts: Object.fromEntries(
    ["korean", "english"].map((language) => [language, sentences.filter((sentence) => gpuLanguage(sentence.text) === language).length]),
  ),
  gpu_korean_route: sentences.filter((sentence) => gpuLanguage(sentence.text) === "korean").map((sentence) => sentence.id),
  canora_latin_sentences: sentences.filter((sentence) => /[A-Za-z]/.test(sentence.text)).map((sentence) => sentence.id),
  canora_normalized_example: {
    id: "en-1",
    normalized: normalize(sentences.find((sentence) => sentence.id === "en-1")?.text ?? ""),
  },
};
process.stderr.write(`${JSON.stringify({ event: "setup", device: selectedGpu, probe: probeInfo, other_apps_on_gpu: appsAtStart, runs: runCount, engines: engineIds })}\n`);

if (values["wav-dir"] !== undefined) await mkdir(values["wav-dir"], { recursive: true });

const runs = [];
for (let runIndex = 0; runIndex < runCount; runIndex++) {
  for (const engineId of engineIds) {
    const result = await measureRun(engineId, runIndex, sentences, config);
    runs.push(result);
    process.stderr.write(`${JSON.stringify({ event: "run", ...result.summary })}\n`);
  }
}

const report = {
  event: "summary",
  device: selectedGpu,
  probe: probeInfo,
  other_apps_on_gpu: appsAtStart,
  runs: runCount,
  diagnostics,
  engines: engineIds.map((engineId) => aggregate(engineId, runs, devices)),
  raw_runs: runs,
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
if (values.out !== undefined) {
  await writeFile(values.out, `${JSON.stringify(report, null, 2)}\n`);
}
const failed = report.engines.some((engine) => engine.errors > 0);
process.exit(failed ? 1 : 0);
