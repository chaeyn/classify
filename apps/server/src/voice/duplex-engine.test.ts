import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { duplexCommand, duplexEngine, Upsampler } from "./duplex-engine.js";
import { writeDuplexStub, type DuplexSchedule } from "./duplex-stubs.test-util.js";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "classify-duplex-engine-"));
  folders.push(path);
  return path;
}

function pcm16k(samples: number, value = 1000): Uint8Array {
  const bytes = new Uint8Array(samples * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples; index += 1) view.setInt16(index * 2, value, true);
  return bytes;
}

function pcm16kRamp(samples: number): Uint8Array {
  const bytes = new Uint8Array(samples * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples; index += 1) view.setInt16(index * 2, ((index * 97) % 20_000) - 10_000, true);
  return bytes;
}

function pushedFrames(pcm: Uint8Array, chunkBytes: number): Float32Array[] {
  const upsampler = new Upsampler();
  const frames: Float32Array[] = [];
  for (let at = 0; at < pcm.byteLength; at += chunkBytes) {
    frames.push(...upsampler.push(pcm.subarray(at, Math.min(at + chunkBytes, pcm.byteLength))));
  }
  return frames;
}

function joined(frames: readonly Float32Array[]): number[] {
  return frames.flatMap((frame) => [...frame]);
}

function engineOf(dir: string, schedule: DuplexSchedule, extra: { frameTimeoutMs?: number; memoryCapBytes?: number; rss?: (pid: number) => Promise<number | null> } = {}) {
  const stub = writeDuplexStub(dir, schedule);
  return {
    stub,
    engine: duplexEngine({
      dataDir: dir,
      command: { command: stub.command, args: stub.args },
      ...extra,
    }),
  };
}

describe("duplex upsampler", () => {
  it("resamples 16 kHz int16 into 24 kHz float frames of 3200 samples", () => {
    const upsampler = new Upsampler();
    expect(upsampler.push(pcm16k(1000))).toHaveLength(0);
    const frames = upsampler.push(pcm16k(32000));
    expect(frames).toHaveLength(15);
    expect(frames[0]?.length).toBe(3200);
    expect(frames[0]?.[10]).toBeCloseTo(1000 / 32768, 4);
    expect(upsampler.push(pcm16k(32000))).toHaveLength(15);
  });

  it("emits one model frame for each 4268-byte microphone frame", () => {
    const upsampler = new Upsampler();
    let frames = 0;
    for (let index = 0; index < 30; index += 1) frames += upsampler.push(pcm16k(2134)).length;
    expect(frames).toBe(30);
  });

  it("produces the same model audio for 4256, 4268 and 6400 byte microphone frames as one push", () => {
    const pcm = pcm16kRamp(64_000);
    const whole = pushedFrames(pcm, pcm.byteLength);
    expect(whole.length).toBe(29);
    for (const chunk of [4_256, 4_268, 6_400]) {
      expect(joined(pushedFrames(pcm, chunk))).toEqual(joined(whole));
    }
    const many = new Upsampler();
    let count = 0;
    for (let index = 0; index < 50; index += 1) count += many.push(pcm16k(2128)).length;
    expect(count).toBe(49);
  });
});

describe("duplex speech engine", () => {
  it("starts the worker, sends the card, and streams model text and audio", async () => {
    const dir = folder();
    const { stub, engine } = engineOf(dir, {
      start: {},
      frames: [{ text: "Hello", loud: true }, {}, {}, {}],
    });
    const speech = await engine.start("Bot name: Test", new AbortController().signal);
    const out = await speech.push(pcm16k(32000));
    expect(out).toHaveLength(15);
    expect(out[0]?.text).toBe("");
    expect(out[1]).toMatchObject({ text: "Hello" });
    expect(out[1]?.audio.byteLength).toBe(6400);
    expect(out[2]?.text).toBe("");
    const log = readFileSync(stub.logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(log[0]).toEqual({ type: "start", card: "Bot name: Test" });
    expect(log[1]).toMatchObject({ type: "frame", bytes: 3200 * 4 });
    expect(log[1]?.["first"]).toBeCloseTo(1000 / 32768, 4);
    await speech.stop();
  });

  it("resolves stop only after the process has closed and exposes its pid", async () => {
    const { engine } = engineOf(folder(), {});
    const speech = await engine.start("card", new AbortController().signal);
    const pid = speech.pid?.() ?? null;
    expect(pid).not.toBeNull();
    await speech.stop();
    expect(() => {
      process.kill(pid as number, 0);
    }).toThrow();
    await expect(speech.stop()).resolves.toBeUndefined();
  });

  it("reports the session frame limit as a stopped model", async () => {
    const { engine } = engineOf(folder(), { frames: [{ text: "Last", loud: true, done: true }] });
    const speech = await engine.start("card", new AbortController().signal);
    await expect(speech.push(pcm16k(32000))).rejects.toThrow("frame limit");
  });

  it("fails start when the model does not load or the prompt fails", async () => {
    const loadFail = engineOf(folder(), { loads: "fail" });
    await expect(loadFail.engine.start("card", new AbortController().signal)).rejects.toThrow();
    const startFail = engineOf(folder(), { startFail: "error" });
    await expect(startFail.engine.start("card", new AbortController().signal)).rejects.toThrow("prompt failed");
    const startExit = engineOf(folder(), { startFail: "exit" });
    await expect(startExit.engine.start("card", new AbortController().signal)).rejects.toThrow();
  });

  it("rejects a frame when the worker crashes or times out", async () => {
    const crashed = engineOf(folder(), { frames: [{ crash: true }] });
    const speech = await crashed.engine.start("card", new AbortController().signal);
    await expect(speech.push(pcm16k(32000))).rejects.toThrow();
    const hung = engineOf(folder(), { frames: [{ hang: true }, {}, {}] }, { frameTimeoutMs: 50 });
    const stuck = await hung.engine.start("card", new AbortController().signal);
    await expect(stuck.push(pcm16k(32000))).rejects.toThrow("too long");
  });

  it("stops the worker when it passes the memory cap", async () => {
    const dir = folder();
    const stub = writeDuplexStub(dir, {});
    const engine = duplexEngine({
      dataDir: dir,
      command: { command: stub.command, args: stub.args },
      memoryCapBytes: 1000,
      rss: () => Promise.resolve(2000),
      pollMs: 10,
    });
    const speech = await engine.start("card", new AbortController().signal);
    await expect
      .poll(async () => {
        try {
          await speech.push(pcm16k(32000));
          return false;
        } catch {
          return true;
        }
      })
      .toBe(true);
  });

  it("builds the default command with the existing Python worker file and data paths", async () => {
    const dir = folder();
    const command = await duplexCommand({ dataDir: dir });
    const workerPath = command.args[1] ?? "";
    expect(workerPath.endsWith("duplex-worker.py")).toBe(true);
    expect(existsSync(workerPath)).toBe(true);
    expect(command.command).toBe(join(dir, "voice", "duplex-runtime", "venv", "bin", "python"));
    expect(command.args[0]).toBe("-B");
    expect(command.args.slice(2)).toEqual([join(dir, "voice", "duplex", "weights"), join(dir, "voice", "duplex", "src")]);
    expect(command.env?.["CUDA_VISIBLE_DEVICES"]).toBe("0");
  });

  it("reports the spawned worker pid before the model is ready", async () => {
    const { engine } = engineOf(folder(), {});
    let spawned: number | null = null;
    const speech = await engine.start("card", new AbortController().signal, (pid) => {
      spawned = pid;
      return Promise.resolve();
    });
    expect(spawned).not.toBeNull();
    expect(spawned).toBe(speech.pid?.());
    await speech.stop();
  });

  it("does not leave unhandled rejections when a worker does not close after a stop request", async () => {
    const dir = folder();
    const stub = writeDuplexStub(dir, { frames: [{ hang: true }, {}, {}] });
    const rejections: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    let workerPid: number | null = null;
    const kills: unknown[] = [];
    try {
      const engine = duplexEngine({
        dataDir: dir,
        command: { command: stub.command, args: stub.args },
        frameTimeoutMs: 20,
        stopTimeoutMs: 20,
        stopKill: (child) => {
          kills.push(child.pid);
        },
      });
      const speech = await engine.start("card", new AbortController().signal);
      workerPid = speech.pid?.() ?? null;
      await expect(speech.push(pcm16k(32000))).rejects.toThrow("too long");
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(kills.length).toBeGreaterThan(0);
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      if (workerPid !== null) {
        try {
          process.kill(workerPid, "SIGKILL");
        } catch {} // oxlint-disable-line no-empty
      }
    }
  });
});
