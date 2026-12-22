import { describe, expect, it } from "vitest";
import { MethodError } from "../protocol/errors.js";
import { engineStates, readyEngines, speak, survey, transcribe, type EngineCheck, type SttEngine, type TtsEngine, type VoiceBackend } from "./registry.js";

interface Fake extends SttEngine {
  readonly checked: number[];
  readonly heard: Uint8Array[][];
}

function fake(
  id: string,
  backend: VoiceBackend,
  answer: { readonly remote?: boolean; readonly check?: EngineCheck; readonly text?: string; readonly fails?: string } = {},
): Fake {
  const checked: number[] = [];
  const heard: Uint8Array[][] = [];
  return {
    id,
    backend,
    remote: answer.remote ?? false,
    checked,
    heard,
    check() {
      checked.push(1);
      return Promise.resolve(answer.check ?? { ready: true });
    },
    async *stream(audio) {
      const chunks: Uint8Array[] = [];
      for await (const chunk of audio) chunks.push(chunk);
      heard.push(chunks);
      if (answer.fails !== undefined) throw new Error(answer.fails);
      yield { text: " partial", final: false };
      yield { text: ` ${answer.text ?? id} `, final: true };
    },
  };
}

const AUDIO = [Uint8Array.of(1, 2), Uint8Array.of(3, 4)];

function options(): { language: null; signal: AbortSignal } {
  return { language: null, signal: new AbortController().signal };
}

describe("voice registry", () => {
  it("picks the external engine, then the built-in one", async () => {
    const builtin = fake("cohere-nano", "builtin");
    const external = fake("external", "external", { remote: true });
    const surveyed = await survey([builtin, external], new Set(["external"]));
    expect(readyEngines(surveyed).map((engine) => engine.id)).toEqual(["external", "cohere-nano"]);
  });

  it("skips a remote engine the person has not chosen without asking it anything", async () => {
    const external = fake("external", "external", { remote: true });
    const local = fake("cohere-nano", "builtin");
    const surveyed = await survey([external, local], new Set());
    expect(engineStates(surveyed)).toEqual([
      { engine: "external", backend: "external", remote: true, ready: false, reason: "not_chosen" },
      { engine: "cohere-nano", backend: "builtin", remote: false, ready: true, reason: null },
    ]);
    await transcribe(readyEngines(surveyed), AUDIO, options());
    expect(external.checked).toEqual([]);
    expect(external.heard).toEqual([]);
  });

  it("reports why an engine is not ready", async () => {
    const surveyed = await survey([fake("cohere-nano", "builtin", { check: { ready: false, reason: "no_model" } })], new Set());
    expect(readyEngines(surveyed)).toEqual([]);
    expect(engineStates(surveyed)).toEqual([
      { engine: "cohere-nano", backend: "builtin", remote: false, ready: false, reason: "no_model" },
    ]);
  });

  it("joins the final text of the first engine that answers", async () => {
    const result = await transcribe([fake("cohere-nano", "builtin", { text: "Hello there." })], AUDIO, options());
    expect(result).toEqual({ text: "Hello there.", engine: "cohere-nano" });
  });

  it("gives the same audio to the next engine when one fails", async () => {
    const broken = fake("external", "external", { fails: "connection refused" });
    const local = fake("cohere-nano", "builtin", { text: "Hello there." });
    const result = await transcribe([broken, local], AUDIO, options());
    expect(result).toEqual({ text: "Hello there.", engine: "cohere-nano" });
    expect(broken.heard).toEqual([AUDIO]);
    expect(local.heard).toEqual([AUDIO]);
  });

  it("answers one error naming every engine when all of them fail", async () => {
    const engines = [fake("external", "external", { fails: "connection refused" }), fake("cohere-nano", "builtin", { fails: "exit 1" })];
    const failed = await transcribe(engines, AUDIO, options()).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(MethodError);
    expect(failed).toMatchObject({ code: "unavailable" });
    expect((failed as Error).message).toContain("external: connection refused");
    expect((failed as Error).message).toContain("cohere-nano: exit 1");
  });

  it("stops at the first failure once the session is cancelled", async () => {
    const abort = new AbortController();
    const first = fake("external", "external", { fails: "aborted" });
    const second = fake("cohere-nano", "builtin");
    abort.abort();
    const failed = await transcribe([first, second], AUDIO, { language: null, signal: abort.signal }).catch((error: unknown) => error);
    expect(failed).toMatchObject({ code: "conflict" });
    expect(second.heard).toEqual([]);
  });

  it("logs the engine and the outcome, never the words", async () => {
    const lines: Readonly<Record<string, string>>[] = [];
    await transcribe([fake("cohere-nano", "builtin", { text: "secret words" })], AUDIO, options(), (_level, _event, fields) => {
      lines.push(fields);
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ engine: "cohere-nano", outcome: "ok" });
    expect(JSON.stringify(lines)).not.toContain("secret");
  });

  it("forwards partial chunks from a streaming engine and falls back from external to built-in", async () => {
    const partials: { text: string; engine: string }[] = [];
    const external = fake("external", "external", { remote: true, fails: "offline" });
    const builtin = fake("cohere-nano", "builtin", { text: "from built-in" });
    const result = await transcribe([external, builtin], AUDIO, options(), undefined, (partial) => partials.push(partial));
    expect(result).toEqual({ text: "from built-in", engine: "cohere-nano" });
    expect(partials).toEqual([{ text: "partial", engine: "cohere-nano" }]);
  });
});

interface FakeTts extends TtsEngine {
  readonly spoken: string[];
  readonly rates: number[];
}

function fakeTts(id: string, backend: VoiceBackend, answer: { readonly remote?: boolean; readonly fails?: readonly string[]; readonly rate?: number; readonly chunks?: number } = {}): FakeTts {
  const spoken: string[] = [];
  const rates: number[] = [];
  return {
    id,
    backend,
    remote: answer.remote ?? false,
    spoken,
    rates,
    check: () => Promise.resolve({ ready: true }),
    async *stream(text) {
      for await (const sentence of text) {
        spoken.push(sentence);
        if (answer.fails?.includes(sentence) === true) throw new Error(`${id} broke`);
        const count = answer.chunks ?? 1;
        const rate = answer.rate ?? 24_000;
        rates.push(rate);
        for (let index = 0; index < count; index += 1) {
          yield { audio: new Uint8Array([sentence.length, index]), rate };
        }
      }
    },
  };
}

describe("text-to-speech engine pick order", () => {
  it("picks external when chosen, then gpu-tts, then canora-korean", async () => {
    const external = fakeTts("external", "external", { remote: true, rate: 22_050 });
    const gpu = fakeTts("gpu-tts", "builtin", { chunks: 2 });
    const canora = fakeTts("canora-korean", "builtin", { rate: 24_000 });
    const surveyed = await survey([external, gpu, canora], new Set(["external"]));
    expect(engineStates(surveyed).map((state) => state.engine)).toEqual(["external", "gpu-tts", "canora-korean"]);
    expect(readyEngines(surveyed).map((engine) => engine.id)).toEqual(["external", "gpu-tts", "canora-korean"]);
    const chunks = await speak(readyEngines(surveyed), "Hello.", { signal: new AbortController().signal });
    expect(chunks.map((chunk) => chunk.rate)).toEqual([22_050]);
    expect(external.spoken).toEqual(["Hello."]);
    expect(gpu.spoken).toEqual([]);
  });

  it("leaves external out when it is not chosen and starts with gpu-tts", async () => {
    const external = fakeTts("external", "external", { remote: true });
    const gpu = fakeTts("gpu-tts", "builtin", { chunks: 2 });
    const surveyed = await survey([gpu, external], new Set());
    expect(engineStates(surveyed)).toEqual([
      { engine: "external", backend: "external", remote: true, ready: false, reason: "not_chosen" },
      { engine: "gpu-tts", backend: "builtin", remote: false, ready: true, reason: null },
    ]);
    const chunks = await speak(readyEngines(surveyed), "안녕하세요.", { signal: new AbortController().signal });
    expect(chunks).toHaveLength(2);
    expect(gpu.spoken).toEqual(["안녕하세요."]);
  });

  it("gives the same sentence to canora-korean when gpu-tts fails and keeps the chunk rates", async () => {
    const gpu = fakeTts("gpu-tts", "builtin", { fails: ["Second."] });
    const canora = fakeTts("canora-korean", "builtin", { rate: 24_000, chunks: 2 });
    const chunks = await speak([gpu, canora], "Second.", { signal: new AbortController().signal });
    expect(chunks.map((chunk) => chunk.rate)).toEqual([24_000, 24_000]);
    expect(gpu.spoken).toEqual(["Second."]);
    expect(canora.spoken).toEqual(["Second."]);
  });
});
