import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VoiceTtsVoice } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { canora, CANORA_MAX_PHONEMES, phonemeIds, type CanoraEngine } from "./canora.js";
import { CANORA_VOCAB } from "./canora/g2p.js";
import { replay, type TtsChunk } from "./registry.js";
import { writeCanoraStub } from "./voice-stubs.test-util.js";

const folders: string[] = [];
const engines: CanoraEngine[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) engine.stop();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

interface World {
  readonly engine: CanoraEngine;
  readonly folder: string;
  voice: VoiceTtsVoice;
  asked(): { ids: number[]; voice: string }[];
  started(): { model: string; runtime: string }[];
}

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

function world(installed = true): World {
  const folder = mkdtempSync(join(tmpdir(), "classify-canora-test-"));
  folders.push(folder);
  const at: World = {
    voice: "seoyeon",
    folder,
    engine: canora({
      dataDir: join(folder, "data"),
      installed: () => Promise.resolve(installed),
      voice: () => at.voice,
      worker: writeCanoraStub(folder),
    }),
    asked: () => lines(join(folder, "canora-asked")),
    started: () => lines(join(folder, "canora-started")),
  };
  engines.push(at.engine);
  return at;
}

async function spoken(engine: CanoraEngine, sentences: string[]): Promise<TtsChunk[]> {
  const chunks: TtsChunk[] = [];
  for await (const chunk of engine.stream(replay(sentences), { signal: new AbortController().signal })) chunks.push(chunk);
  return chunks;
}

describe("built-in text-to-speech engine", () => {
  it("is not ready until the install finished", async () => {
    await expect(world(false).engine.check()).resolves.toEqual({ ready: false, reason: "not_installed" });
    await expect(world().engine.check()).resolves.toEqual({ ready: true });
  });

  it("speaks each sentence as 24 kHz audio in the chosen voice from one resident process", async () => {
    const at = world();
    const first = await spoken(at.engine, ["안녕하세요.", "좋은 아침입니다."]);
    at.voice = "minjun";
    await spoken(at.engine, ["회의는 3시입니다."]);
    expect(first.map((chunk) => chunk.rate)).toEqual([24_000, 24_000]);
    const asked = at.asked();
    expect(asked.map((request) => request.voice)).toEqual(["seoyeon", "seoyeon", "minjun"]);
    expect(first.map((chunk) => chunk.audio.byteLength)).toEqual(asked.slice(0, 2).map((request) => request.ids.length * 2));
    expect(at.started()).toEqual([{ pid: expect.any(Number) as number, model: join(at.folder, "data", "voice", "canora-korean"), runtime: join(at.folder, "data", "voice", "runtime") }]);
  });

  it("sends phoneme ids from the model's vocabulary", async () => {
    const at = world();
    await spoken(at.engine, ["네."]);
    expect(at.asked()[0]?.ids).toEqual([CANORA_VOCAB.n, CANORA_VOCAB.e, CANORA_VOCAB["."]]);
  });

  it("splits a long sentence at a space so no piece passes the model's limit, and joins the audio", async () => {
    const at = world();
    const sentence = Array.from({ length: 120 }, () => "가나다라").join(" ");
    const [chunk] = await spoken(at.engine, [sentence]);
    const asked = at.asked();
    expect(asked.length).toBeGreaterThan(1);
    for (const request of asked) expect(request.ids.length).toBeLessThanOrEqual(CANORA_MAX_PHONEMES);
    expect(chunk?.audio.byteLength).toBe(asked.reduce((sum, request) => sum + request.ids.length * 2, 0));
  });

  it("yields an empty piece for a sentence with nothing to say in Korean", async () => {
    const at = world();
    const chunks = await spoken(at.engine, ["🙂"]);
    expect(chunks.map((chunk) => [chunk.audio.byteLength, chunk.rate])).toEqual([[0, 24_000]]);
    expect(at.asked()).toEqual([]);
  });

  it("passes an engine error on", async () => {
    const at = world();
    await expect(spoken(at.engine, ["아"])).rejects.toThrow("the built-in engine failed: bad phonemes");
  });
});

describe("phoneme pieces", () => {
  it("cuts at the last space before the limit, or hard at the limit when there is none", () => {
    const a = CANORA_VOCAB.a ?? 0;
    expect(phonemeIds("aaa aa", 4)).toEqual([[a, a, a], [a, a]]);
    expect(phonemeIds("aaaaaa", 4)).toEqual([[a, a, a, a], [a, a]]);
    expect(phonemeIds("  ", 4)).toEqual([]);
  });
});
