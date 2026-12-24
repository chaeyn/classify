import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NO_GPU, type GpuInfo } from "./gpu.js";
import { gpuLanguage, gpuTts, type GpuEngine } from "./gpu-tts.js";
import { replay, type TtsChunk } from "./registry.js";
import { writeGpuStub } from "./voice-stubs.test-util.js";

const folders: string[] = [];
const engines: GpuEngine[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) engine.stop();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const GPU: GpuInfo = { available: true, name: "Test GPU", index: 0 };

function lines<T>(file: string): T[] {
  try {
    return readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as T);
  } catch {
    return [];
  }
}

interface World {
  readonly engine: GpuEngine;
  readonly folder: string;
  started(): { pid: number }[];
  asked(): { id: number; text: string; language: string }[];
}

function world(options: { readonly gpu?: GpuInfo; readonly installed?: boolean; readonly timeoutMs?: number; readonly idleMs?: number; readonly memoryCapBytes?: number; readonly rss?: (pid: number) => Promise<number | null> } = {}): World {
  const folder = mkdtempSync(join(tmpdir(), "classify-gpu-tts-test-"));
  folders.push(folder);
  const engine = gpuTts({
    dataDir: join(folder, "data"),
    gpu: () => Promise.resolve(options.gpu ?? GPU),
    installed: () => Promise.resolve(options.installed ?? true),
    worker: writeGpuStub(folder),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
    ...(options.memoryCapBytes === undefined ? {} : { memoryCapBytes: options.memoryCapBytes }),
    ...(options.rss === undefined ? {} : { rss: options.rss }),
  });
  engines.push(engine);
  return {
    engine,
    folder,
    started: () => lines(join(folder, "gpu-started")),
    asked: () => lines(join(folder, "gpu-asked")),
  };
}

async function spoken(engine: GpuEngine, sentences: string[], signal = new AbortController().signal): Promise<TtsChunk[]> {
  const chunks: TtsChunk[] = [];
  for await (const chunk of engine.stream(replay(sentences), { signal })) chunks.push(chunk);
  return chunks;
}

describe("GPU text-to-speech engine", () => {
  it("is not ready without a GPU or before the install finished", async () => {
    await expect(world({ gpu: NO_GPU }).engine.check()).resolves.toEqual({ ready: false, reason: "no_gpu" });
    await expect(world({ installed: false }).engine.check()).resolves.toEqual({ ready: false, reason: "not_installed" });
    await expect(world().engine.check()).resolves.toEqual({ ready: true });
  });

  it("speaks Korean and English sentences with the language of each sentence from one resident process", async () => {
    const at = world();
    const chunks = await spoken(at.engine, ["안녕하세요.", "Hello there.", "오늘 PR을 merge해요."]);
    expect(chunks.map((chunk) => chunk.rate)).toEqual([24_000, 24_000, 24_000, 24_000, 24_000, 24_000]);
    expect(chunks.map((chunk) => chunk.audio.byteLength)).toEqual([7, 2, 13, 2, 16, 2]);
    expect(at.asked().map((request) => request.language)).toEqual(["korean", "english", "korean"]);
    expect(at.started()).toHaveLength(1);
    expect(gpuLanguage("mixed 한국어")).toBe("korean");
    expect(gpuLanguage("only English")).toBe("english");
  });

  it("passes an engine error on and keeps the worker for the next sentence", async () => {
    const at = world();
    await expect(spoken(at.engine, ["fail here"])).rejects.toThrow("the built-in engine failed: bad sentence");
    const chunks = await spoken(at.engine, ["ok"]);
    expect(chunks).toHaveLength(2);
    expect(at.started()).toHaveLength(1);
  });

  it("fails only the sentence when the worker crashes and starts a new one for the next", async () => {
    const at = world();
    await expect(spoken(at.engine, ["crash now"])).rejects.toThrow("the built-in engine stopped");
    const chunks = await spoken(at.engine, ["still ok"]);
    expect(chunks.length).toBeGreaterThan(0);
    expect(at.started()).toHaveLength(2);
  });

  it("stops a sentence that takes longer than the timeout and starts a new worker for the next", async () => {
    const at = world({ timeoutMs: 150 });
    await expect(spoken(at.engine, ["hang forever"])).rejects.toThrow("the built-in engine took longer than 1 seconds");
    const chunks = await spoken(at.engine, ["ok"]);
    expect(chunks.length).toBeGreaterThan(0);
    expect(at.started()).toHaveLength(2);
  });

  it("stops a worker that uses more memory than the cap", async () => {
    let peak = 0;
    const at = world({
      timeoutMs: 2_000,
      memoryCapBytes: 1024,
      rss: (pid) => {
        peak += 1;
        if (peak > 1 && pid > 0) return Promise.resolve(2048);
        return Promise.resolve(512);
      },
    });
    const spy = at.engine.pid;
    const reading = spoken(at.engine, ["hang memory"]);
    await expect(reading).rejects.toThrow("the built-in engine used more than");
    expect(spy()).toBeNull();
  });

  it("cancels a sentence on abort and drops the worker so the next sentence can run", async () => {
    const at = world();
    const abort = new AbortController();
    const reading = spoken(at.engine, ["hang"], abort.signal);
    await expect.poll(() => at.asked().length).toBe(1);
    abort.abort();
    await expect(reading).rejects.toThrow("cancelled");
    const chunks = await spoken(at.engine, ["ok"]);
    expect(chunks.length).toBeGreaterThan(0);
    expect(at.started()).toHaveLength(2);
  });

  it("unloads the worker after the idle time", async () => {
    const at = world({ idleMs: 30 });
    await spoken(at.engine, ["ok"]);
    const pid = at.engine.pid();
    expect(pid).not.toBeNull();
    await expect.poll(() => at.engine.pid(), { timeout: 2_000 }).toBeNull();
    await spoken(at.engine, ["ok again"]);
    expect(at.started()).toHaveLength(2);
  });
});
