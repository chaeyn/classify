#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { WebSocket } from "ws";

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
const server = (relative) => import(pathToFileURL(path.join(root, "apps", "server", "src", relative)).href);
const protocol = await import("@chaeyn/classify-protocol");
const { callMethod } = await server("cli/client.ts");
const { startDaemon } = await server("daemon/serve.ts");
const { newKey, pairOver, TestClient } = await server("protocol/test-client.test-util.ts");

const RATE = 16_000;
const MIC_FRAME_BYTES = 4_268;
const MIC_FRAME_MS = (MIC_FRAME_BYTES / 2 / RATE) * 1_000;
const DEFAULTS = {
  dataDir: null,
  home: process.env.HOME ?? "/home/test",
  audio: null,
  speechMs: 1_200,
  listenMs: 4_000,
  gpuIndex: 0,
};

function usage() {
  process.stdout.write(`usage: node scripts/voice-duplex-live-check.mjs --data-dir <folder> [--home <folder>] [--audio <16k s16le PCM file>] [--speech-ms <ms>] [--listen-ms <ms>] [--gpu-index <n>]

Runs one real duplex call against a local Classify Server started with the data folder's settings and hooks.
It prints the five measurements from issue #2854 and leaves the data folder as it found it (nothing is stored in it by this script except the temporary device it pairs).
`);
}

function parseArgs(argv) {
  const options = { ...DEFAULTS };
  for (let at = 0; at < argv.length; at += 1) {
    const flag = argv[at];
    const value = argv[at + 1];
    if (flag === "--help" || flag === "-h") {
      usage();
      process.exit(0);
    }
    if (flag === "--data-dir") options.dataDir = value;
    else if (flag === "--home") options.home = value;
    else if (flag === "--audio") options.audio = value;
    else if (flag === "--speech-ms") options.speechMs = Number(value);
    else if (flag === "--listen-ms") options.listenMs = Number(value);
    else if (flag === "--gpu-index") options.gpuIndex = Number(value);
    else throw new Error(`unknown option ${flag}`);
    at += 1;
  }
  if (!options.dataDir) throw new Error("--data-dir is required");
  for (const key of ["speechMs", "listenMs", "gpuIndex"]) {
    if (!Number.isFinite(options[key]) || options[key] < 0) throw new Error(`${key} must be a non-negative number`);
  }
  return options;
}

function pcmOf(options) {
  if (options.audio) return new Uint8Array(readFileSync(options.audio));
  const samples = Math.round((options.speechMs / 1000) * RATE);
  const bytes = new Uint8Array(samples * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples; index += 1) view.setInt16(index * 2, Math.round(Math.sin(index / 12) * 0.2 * 32_767), true);
  return bytes;
}

function micFrames(pcm) {
  const frames = [];
  for (let at = 0; at < pcm.byteLength; at += MIC_FRAME_BYTES) {
    const frame = new Uint8Array(MIC_FRAME_BYTES);
    frame.set(pcm.subarray(at, Math.min(at + MIC_FRAME_BYTES, pcm.byteLength)));
    frames.push(frame);
  }
  return frames;
}

function gpuUsedMiB(index) {
  try {
    const output = execFileSync(
      "nvidia-smi",
      ["--query-gpu=memory.used", "--format=csv,noheader,nounits", "-i", String(index)],
      { encoding: "utf8", timeout: 5_000 },
    ).trim();
    const value = Number.parseInt(output.split("\n")[0] ?? "", 10);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function poll(check, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(10);
  }
  throw new Error(`${label} timed out after ${String(timeoutMs)} ms`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const speech = pcmOf(options);
  const daemon = await startDaemon({
    dataDir: options.dataDir,
    home: options.home,
    port: 0,
    platform: process.platform,
    keychain: { get: () => Promise.resolve(null), set: () => Promise.resolve() },
    env: {},
    runEnv: { HOME: options.home, PATH: process.env.PATH ?? "/usr/bin:/bin" },
    stderr: () => undefined,
  });
  let client = null;
  let poller = null;
  try {
    const issued = await callMethod(daemon.socketPath, "device.add", { name: "test-box", kind: "client", key: randomUUID() });
    if (issued.kind === "ssh") throw new Error("expected a pairing code");
    const key = newKey();
    const paired = await pairOver(daemon.port, issued.code, key);
    const { device } = await paired.json();
    client = await TestClient.connect(daemon.port);
    if (!(await client.hello(device, key, null)).ok) throw new Error("hello failed");
    const listed = await client.call("bot.list", {});
    if (!listed.ok) throw new Error("bot.list failed");
    const conversation = listed.result.conversations.find((item) => item.kind === "main")?.id;
    if (conversation === undefined) throw new Error("no main conversation; create a bot first");

    const status = await client.call("voice.call.duplex.status", {});
    process.stdout.write(`duplex status: ${JSON.stringify(status.ok ? status.result : status.error)}\n`);

    const baselineGpu = gpuUsedMiB(options.gpuIndex);
    let peakGpu = baselineGpu;
    poller = setInterval(() => {
      const used = gpuUsedMiB(options.gpuIndex);
      if (used !== null && (peakGpu === null || used > peakGpu)) peakGpu = used;
    }, 250);

    const openStart = performance.now();
    const opened = await client.call("voice.call.open", { conversation, language: "ko", mode: "duplex" });
    if (!opened.ok) throw new Error(`voice.call.open failed: ${opened.error.message}`);
    const controls = [];
    const audioFrames = [];
    const socket = new WebSocket(`ws://127.0.0.1:${String(daemon.port)}${opened.result.path}`);
    await new Promise((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        const decoded = protocol.decodeVoiceCallAudioFrame(new Uint8Array(data));
        if (decoded.ok) audioFrames.push({ at: performance.now(), turn: decoded.value.turn, seq: decoded.value.seq, bytes: decoded.value.audio });
        return;
      }
      controls.push({ at: performance.now(), frame: JSON.parse(data.toString("utf8")) });
    });
    await poll(() => controls.some((entry) => entry.frame.type === "mode"), 300_000, "mode frame");
    const modeFrame = controls.find((entry) => entry.frame.type === "mode");
    const readyMs = Math.round((modeFrame?.at ?? performance.now()) - openStart);
    if (modeFrame?.frame.mode !== "duplex") {
      process.stdout.write(`fallback: ${JSON.stringify(controls.find((entry) => entry.frame.type === "fallback")?.frame ?? null)}\n`);
      return;
    }

    const turn = 1;
    const frames = micFrames(speech);
    const silence = new Uint8Array(MIC_FRAME_BYTES);
    let seq = 0;
    const sendMic = (audio, tag) => {
      socket.send(
        protocol.encodeVoiceCallAudioFrame({
          kind: protocol.VOICE_CALL_AUDIO_KIND_MICROPHONE,
          turn: tag,
          seq,
          audio,
        }),
        { binary: true },
      );
      seq += 1;
    };
    const streamStart = performance.now();
    let tick = 0;
    const pace = async () => {
      tick += 1;
      const wait = streamStart + tick * MIC_FRAME_MS - performance.now();
      if (wait > 0) await sleep(wait);
    };
    socket.send(JSON.stringify({ type: "turn.start", turn, lookbackMs: 1_000 }));
    for (const frame of frames) {
      sendMic(frame, turn);
      await pace();
    }
    const speechEnd = performance.now();
    socket.send(JSON.stringify({ type: "turn.end", turn }));
    const silenceFrames = Math.ceil(options.listenMs / MIC_FRAME_MS);
    for (let index = 0; index < silenceFrames; index += 1) {
      sendMic(silence, turn);
      await pace();
    }
    let pumping = true;
    const pump = (async () => {
      while (pumping) {
        sendMic(silence, turn);
        await pace();
      }
    })();
    const interruptStart = performance.now();
    await client.call("voice.call.interrupt", { call: opened.result.call, turn });
    let quietSince = null;
    let interruptionToSilenceMs = null;
    while (performance.now() - interruptStart < 10_000) {
      const now = performance.now();
      const recent = audioFrames.find((entry) => entry.at <= now && entry.at >= now - 120);
      if (recent === undefined) {
        quietSince ??= now;
        if (now - quietSince >= 300) {
          interruptionToSilenceMs = Math.round(quietSince - interruptStart);
          break;
        }
      } else {
        quietSince = null;
      }
      await sleep(20);
    }
    pumping = false;
    await pump;

    const firstAudioAfterEnd = audioFrames.find((entry) => entry.at >= speechEnd && entry.at <= interruptStart && entry.turn === turn);
    const endOfSpeechToFirstAudioMs = firstAudioAfterEnd === undefined ? null : Math.round(firstAudioAfterEnd.at - speechEnd);

    clearInterval(poller);
    poller = null;
    const closeStart = performance.now();
    await client.call("voice.call.close", { call: opened.result.call });
    socket.close();
    await poll(
      async () => {
        const next = await client.call("voice.call.duplex.status", {});
        return next.ok && next.result.available === true;
      },
      120_000,
      "restore",
    );
    const restoreMs = Math.round(performance.now() - closeStart);
    const result = {
      timeToReadyCallMs: readyMs,
      endOfSpeechToFirstAudioMs,
      interruptionToSilenceMs,
      peakGpuMemoryMiBWithStt: peakGpu,
      baselineGpuMemoryMiB: baselineGpu,
      restoreMs,
      audioFrames: audioFrames.length,
      speechFramesSent: frames.length,
    };
    writeFileSync(path.join(options.dataDir, "voice-duplex-live-check.json"), JSON.stringify(result, null, 2));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    if (poller !== null) clearInterval(poller);
    client?.close();
    await daemon.close();
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
