import { VOICE_TTS_READ_MAX_BYTES, type TtsPiece } from "@chaeyn/classify-protocol";
import { describe, expect, it } from "vitest";
import type { EngineCheck, TtsEngine } from "./registry.js";
import { createVoice, VOICE_IDLE_MS, type After } from "./sessions.js";

interface FakeTts extends TtsEngine {
  readonly spoken: string[];
  readonly signals: AbortSignal[];
  release(): void;
}

interface FakeOptions {
  readonly id?: string;
  readonly check?: EngineCheck;
  readonly bytesPerChar?: number;
  readonly fails?: (sentence: string) => boolean;
  readonly hold?: boolean;
}

function fakeTts(options: FakeOptions = {}): FakeTts {
  const spoken: string[] = [];
  const signals: AbortSignal[] = [];
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    id: options.id ?? "canora-korean",
    backend: "builtin",
    remote: false,
    spoken,
    signals,
    release: () => {
      release();
    },
    check: () => Promise.resolve(options.check ?? { ready: true }),
    async *stream(text, { signal }) {
      for await (const sentence of text) {
        signals.push(signal);
        if (options.hold === true) {
          await Promise.race([
            held,
            new Promise((resolve) => {
              signal.addEventListener("abort", resolve);
            }),
          ]);
        }
        if (signal.aborted) throw new Error("aborted");
        if (options.fails?.(sentence) === true) throw new Error("engine broke");
        spoken.push(sentence);
        yield { audio: new Uint8Array(sentence.length * (options.bytesPerChar ?? 2)).fill(sentence.length % 251), rate: 44_100 };
      }
    },
  };
}

function clock(): { readonly after: After; advance(ms: number): void } {
  let now = 0;
  const timers = new Set<{ readonly at: number; readonly run: () => void }>();
  return {
    after: (ms, run) => {
      const timer = { at: now + ms, run };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    advance(ms) {
      now += ms;
      for (const timer of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(timer);
        timer.run();
      }
    },
  };
}

function setup(...tts: TtsEngine[]) {
  const time = clock();
  return { time, voice: createVoice({ stt: [], tts: tts.length === 0 ? [fakeTts()] : tts, after: time.after }) };
}

const bytes = (piece: TtsPiece): number => Buffer.from(piece.audio, "base64").byteLength;

describe("speech sessions", () => {
  it("makes one sentence per read, in order, and says done with the last piece", async () => {
    const engine = fakeTts();
    const { voice } = setup(engine);
    const app = {};
    const { session } = await voice.speakOpen(app, "Hello there. 안녕하세요.\n```\ncode\n```");
    expect(engine.spoken).toEqual([]);
    const first = await voice.speakRead(app, session);
    expect(first).toMatchObject({ rate: 44_100, done: false });
    expect(bytes(first)).toBe("Hello there.".length * 2);
    expect(engine.spoken).toEqual(["Hello there."]);
    const last = await voice.speakRead(app, session);
    expect(last.done).toBe(true);
    expect(bytes(last)).toBe("안녕하세요.".length * 2);
    expect(engine.spoken).toEqual(["Hello there.", "안녕하세요."]);
    await expect(voice.speakRead(app, session)).rejects.toMatchObject({ code: "not_found" });
  });

  it("splits a long sentence's audio into pieces of at most 262,144 bytes without making the next sentence", async () => {
    const engine = fakeTts({ bytesPerChar: 4000 });
    const { voice } = setup(engine);
    const app = {};
    const sentence = "a".repeat(100);
    const { session } = await voice.speakOpen(app, `${sentence}. Next.`);
    const sizes: number[] = [];
    let piece = await voice.speakRead(app, session);
    sizes.push(bytes(piece));
    expect(engine.spoken).toHaveLength(1);
    while (engine.spoken.length === 1) {
      piece = await voice.speakRead(app, session);
      sizes.push(bytes(piece));
    }
    for (const size of sizes) expect(size).toBeLessThanOrEqual(VOICE_TTS_READ_MAX_BYTES);
    expect(sizes.slice(0, -1).reduce((sum, size) => sum + size, 0)).toBe(101 * 4000);
    expect(piece.done).toBe(true);
  });

  it("refuses text with nothing to read aloud and a server with no ready engine", async () => {
    const { voice } = setup();
    await expect(voice.speakOpen({}, "```\nnpm test\n```")).rejects.toMatchObject({ code: "invalid_params" });
    const missing = setup(fakeTts({ check: { ready: false, reason: "no_model" } })).voice;
    await expect(missing.speakOpen({}, "Hello.")).rejects.toMatchObject({
      code: "unavailable",
      message: "No text-to-speech engine is ready on Classify Server (canora-korean: no model).",
    });
  });

  it("gives a sentence to the next engine when the first fails", async () => {
    const broken = fakeTts({ id: "first", fails: (sentence) => sentence.startsWith("Second") });
    const backup = fakeTts({ id: "backup" });
    const { voice } = setup(broken, backup);
    const app = {};
    const { session } = await voice.speakOpen(app, "First. Second.");
    await voice.speakRead(app, session);
    const last = await voice.speakRead(app, session);
    expect(last.done).toBe(true);
    expect(broken.spoken).toEqual(["First."]);
    expect(backup.spoken).toEqual(["Second."]);
  });

  it("ends the session with one error when every engine fails", async () => {
    const { voice } = setup(fakeTts({ fails: () => true }));
    const app = {};
    const { session } = await voice.speakOpen(app, "Hello.");
    await expect(voice.speakRead(app, session)).rejects.toMatchObject({
      code: "unavailable",
      message: "Text-to-speech failed (canora-korean: engine broke).",
    });
    await expect(voice.speakRead(app, session)).rejects.toMatchObject({ code: "not_found" });
  });

  it("keeps one session per connection and a session to its own connection", async () => {
    const { voice } = setup();
    const app = {};
    const other = {};
    const first = await voice.speakOpen(app, "One.");
    const second = await voice.speakOpen(app, "Two.");
    await expect(voice.speakRead(app, first.session)).rejects.toMatchObject({ code: "not_found" });
    await expect(voice.speakRead(other, second.session)).rejects.toMatchObject({ code: "not_found" });
    expect((await voice.speakRead(app, second.session)).done).toBe(true);
  });

  it("stops the engine when the session is cancelled or its connection ends during a sentence", async () => {
    const engine = fakeTts({ hold: true });
    const { voice } = setup(engine);
    const app = {};
    const { session } = await voice.speakOpen(app, "Hello.");
    const reading = voice.speakRead(app, session);
    await expect.poll(() => engine.signals.length).toBe(1);
    voice.speakCancel(app, session);
    await expect(reading).rejects.toMatchObject({ code: "conflict" });
    expect(engine.signals[0]?.aborted).toBe(true);

    const again = await voice.speakOpen(app, "Hello again.");
    const pending = voice.speakRead(app, again.session);
    await expect.poll(() => engine.signals.length).toBe(2);
    voice.drop(app);
    await expect(pending).rejects.toMatchObject({ code: "conflict" });
    expect(engine.signals[1]?.aborted).toBe(true);
  });

  it("drops a session after 30 seconds with no read", async () => {
    const { voice, time } = setup();
    const app = {};
    const { session } = await voice.speakOpen(app, "One. Two. Three.");
    await voice.speakRead(app, session);
    time.advance(VOICE_IDLE_MS - 1);
    expect((await voice.speakRead(app, session)).done).toBe(false);
    time.advance(VOICE_IDLE_MS);
    await expect(voice.speakRead(app, session)).rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses a second read while one is making a sentence", async () => {
    const engine = fakeTts({ hold: true });
    const { voice } = setup(engine);
    const app = {};
    const { session } = await voice.speakOpen(app, "Hello.");
    const reading = voice.speakRead(app, session);
    await expect(voice.speakRead(app, session)).rejects.toMatchObject({ code: "conflict" });
    engine.release();
    expect((await reading).done).toBe(true);
  });

  it("lists text-to-speech engines and the saved settings in the status", async () => {
    const time = clock();
    const settings = { gpuServer: "http://gpu-box:8000", builtin: { phase: "missing" }, external: { url: "http://gpu-box:8000", keySaved: false } };
    const voice = createVoice({ stt: [], tts: [fakeTts()], settings: () => Promise.resolve(settings), after: time.after });
    await expect(voice.status()).resolves.toEqual({
      stt: [],
      tts: [{ engine: "canora-korean", backend: "builtin", remote: false, ready: true, reason: null }],
      ...settings,
    });
  });
});
