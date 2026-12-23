import { VOICE_PUSH_MAX_BYTES, VOICE_SESSION_MAX_BYTES, type SttPartial } from "@chaeyn/classify-protocol";
import { describe, expect, it } from "vitest";
import type { EngineCheck, SttEngine } from "./registry.js";
import { createVoice, VOICE_IDLE_MS, type After } from "./sessions.js";

interface Engine extends SttEngine {
  readonly heardBytes: number[];
  readonly signals: AbortSignal[];
  release(): void;
}

function engine(check: EngineCheck = { ready: true }, hold = false): Engine {
  const heardBytes: number[] = [];
  const signals: AbortSignal[] = [];
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    id: "cohere-nano",
    backend: "builtin",
    remote: false,
    heardBytes,
    signals,
    release: () => {
      release();
    },
    check: () => Promise.resolve(check),
    async *stream(audio, { signal }) {
      let bytes = 0;
      for await (const chunk of audio) bytes += chunk.byteLength;
      heardBytes.push(bytes);
      signals.push(signal);
      if (hold) await Promise.race([held, new Promise((resolve) => {
          signal.addEventListener("abort", resolve);
        })]);
      if (signal.aborted) throw new Error("aborted");
      yield { text: `${String(bytes)} bytes`, final: true };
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

function setup(stt: Engine = engine()) {
  const time = clock();
  return { stt, time, voice: createVoice({ stt: [stt], after: time.after }) };
}

const chunk = (bytes: number): Uint8Array => new Uint8Array(bytes);

const RATE = 16_000;

function tone(seconds: number): Uint8Array {
  const samples = Math.round(seconds * RATE);
  const bytes = new Uint8Array(samples * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples; i++) view.setInt16(i * 2, Math.round(Math.sin(i / 10) * 0.2 * 32767), true);
  return bytes;
}

function silence(seconds: number): Uint8Array {
  return new Uint8Array(Math.round(seconds * RATE) * 2);
}

function joined(...parts: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
}

interface LiveEngine extends SttEngine {
  readonly heardBytes: number[];
  readonly signals: AbortSignal[];
  warmCalls(): number;
  releases(): number;
}

function liveEngine(hold = false): LiveEngine {
  const heardBytes: number[] = [];
  const signals: AbortSignal[] = [];
  let warmCalls = 0;
  let releases = 0;
  return {
    id: "cohere-nano",
    backend: "builtin",
    remote: false,
    live: true,
    heardBytes,
    signals,
    warmCalls: () => warmCalls,
    releases: () => releases,
    check: () => Promise.resolve({ ready: true }),
    warm: () => {
      warmCalls += 1;
      return {
        ready: Promise.resolve(),
        release: () => {
          releases += 1;
        },
      };
    },
    async *stream(audio, { signal }) {
      let bytes = 0;
      for await (const item of audio) bytes += item.byteLength;
      heardBytes.push(bytes);
      signals.push(signal);
      if (hold) {
        await new Promise((resolve) => {
          signal.addEventListener("abort", resolve, { once: true });
        });
      }
      if (signal.aborted) throw new Error("aborted");
      yield { text: `heard ${String(bytes)}`, final: true };
    },
  };
}

function setupLive(stt: SttEngine, partials: SttPartial[] = []) {
  const time = clock();
  const voice = createVoice({
    stt: [stt],
    after: time.after,
    onPartial: (_connection, partial) => partials.push(partial),
  });
  return { stt, time, voice, partials };
}

describe("voice sessions", () => {
  it("transcribes the audio pushed to a session", async () => {
    const { voice, stt } = setup();
    const app = {};
    const { session } = await voice.open(app, null);
    voice.push(app, session, chunk(4));
    voice.push(app, session, chunk(6));
    await expect(voice.close(app, session)).resolves.toEqual({ text: "10 bytes", engine: "cohere-nano" });
    expect(stt.heardBytes).toEqual([10]);
  });

  it("answers an empty transcript for a session with no audio, without running the engine", async () => {
    const { voice, stt } = setup();
    const app = {};
    const { session } = await voice.open(app, "ko");
    await expect(voice.close(app, session)).resolves.toEqual({ text: "", engine: "cohere-nano" });
    expect(stt.heardBytes).toEqual([]);
  });

  it("holds at most 5 minutes of audio and keeps the session after a refused push", async () => {
    const { voice } = setup();
    const app = {};
    const { session } = await voice.open(app, null);
    let held = 0;
    while (held < VOICE_SESSION_MAX_BYTES) {
      const size = Math.min(VOICE_PUSH_MAX_BYTES, VOICE_SESSION_MAX_BYTES - held);
      voice.push(app, session, chunk(size));
      held += size;
    }
    expect(() => {
      voice.push(app, session, chunk(2));
    }).toThrow(expect.objectContaining({ code: "conflict" }));
    await expect(voice.close(app, session)).resolves.toEqual({ text: `${String(VOICE_SESSION_MAX_BYTES)} bytes`, engine: "cohere-nano" });
  });

  it("keeps one session per connection and cancels the first when a second opens", async () => {
    const { voice } = setup();
    const app = {};
    const first = await voice.open(app, null);
    const second = await voice.open(app, null);
    expect(second.session).not.toBe(first.session);
    expect(() => {
      voice.push(app, first.session, chunk(2));
    }).toThrow(expect.objectContaining({ code: "not_found" }));
    voice.push(app, second.session, chunk(2));
  });

  it("refuses a session from another connection", async () => {
    const { voice } = setup();
    const app = {};
    const other = {};
    const { session } = await voice.open(app, null);
    expect(() => {
      voice.push(other, session, chunk(2));
    }).toThrow(expect.objectContaining({ code: "not_found" }));
    await expect(voice.close(other, session)).rejects.toMatchObject({ code: "not_found" });
    voice.cancel(other, session);
    voice.push(app, session, chunk(2));
  });

  it("drops a session after 30 seconds with no push", async () => {
    const { voice, time } = setup();
    const app = {};
    const { session } = await voice.open(app, null);
    time.advance(VOICE_IDLE_MS - 1);
    voice.push(app, session, chunk(2));
    time.advance(VOICE_IDLE_MS - 1);
    voice.push(app, session, chunk(2));
    time.advance(VOICE_IDLE_MS);
    expect(() => {
      voice.push(app, session, chunk(2));
    }).toThrow(expect.objectContaining({ code: "not_found" }));
  });

  it("drops the session when its connection ends", async () => {
    const { voice } = setup();
    const app = {};
    const { session } = await voice.open(app, null);
    voice.push(app, session, chunk(2));
    voice.drop(app);
    await expect(voice.close(app, session)).rejects.toMatchObject({ code: "not_found" });
  });

  it("stops a running transcription when the connection ends", async () => {
    const stt = engine({ ready: true }, true);
    const { voice } = setup(stt);
    const app = {};
    const { session } = await voice.open(app, null);
    voice.push(app, session, chunk(2));
    const closing = voice.close(app, session);
    await expect.poll(() => stt.signals.length).toBe(1);
    expect(() => {
      voice.push(app, session, chunk(2));
    }).toThrow(expect.objectContaining({ code: "conflict" }));
    voice.drop(app);
    await expect(closing).rejects.toMatchObject({ code: "conflict" });
    expect(stt.signals[0]?.aborted).toBe(true);
  });

  it("discards the audio on cancel and ignores a cancel for a session that is gone", async () => {
    const { voice, stt } = setup();
    const app = {};
    const { session } = await voice.open(app, null);
    voice.push(app, session, chunk(2));
    voice.cancel(app, session);
    voice.cancel(app, session);
    await expect(voice.close(app, session)).rejects.toMatchObject({ code: "not_found" });
    expect(stt.heardBytes).toEqual([]);
  });

  it("keeps no session after close", async () => {
    const { voice } = setup();
    const app = {};
    const { session } = await voice.open(app, null);
    voice.push(app, session, chunk(2));
    await voice.close(app, session);
    expect(() => {
      voice.push(app, session, chunk(2));
    }).toThrow(expect.objectContaining({ code: "not_found" }));
    await expect(voice.close(app, session)).rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses to open when no engine is ready and says what is missing", async () => {
    const { voice } = setup(engine({ ready: false, reason: "not_installed" }));
    await expect(voice.open({}, null)).rejects.toMatchObject({
      code: "unavailable",
      message: "No speech-to-text engine is ready on Classify Server (cohere-nano: not installed).",
    });
    await expect(voice.status()).resolves.toEqual({
      stt: [{ engine: "cohere-nano", backend: "builtin", remote: false, ready: false, reason: "not_installed" }],
      tts: [],
      gpuServer: null,
    });
  });

  it("warms a live engine on open and holds it until the session closes", async () => {
    const stt = liveEngine();
    const { voice } = setupLive(stt);
    const app = {};
    const { session } = await voice.open(app, null);
    expect(stt.warmCalls()).toBe(1);
    expect(stt.releases()).toBe(0);
    voice.push(app, session, tone(1));
    await expect(voice.close(app, session)).resolves.toEqual({ text: "heard 32000", engine: "cohere-nano" });
    expect(stt.releases()).toBe(1);
  });

  it("decodes segments while recording and emits their text as partials", async () => {
    const stt = liveEngine();
    const { voice, partials } = setupLive(stt);
    const app = {};
    const { session } = await voice.open(app, "ko");
    voice.push(app, session, joined(tone(15.2), silence(0.2), tone(1)));
    await expect.poll(() => stt.heardBytes.length).toBe(1);
    const first = stt.heardBytes[0] ?? 0;
    expect(first).toBeGreaterThan(489_000);
    expect(first).toBeLessThanOrEqual(490_000);
    expect(partials).toEqual([{ session, text: `heard ${String(first)}`, engine: "cohere-nano" }]);
    const closed = await voice.close(app, session);
    expect(stt.heardBytes).toHaveLength(2);
    expect(stt.heardBytes[1]).toBeGreaterThan(35_000);
    expect(closed).toEqual({
      text: `heard ${String(first)} heard ${String(stt.heardBytes[1])}`,
      engine: "cohere-nano",
    });
  });

  it("aborts a segment decode when the session is cancelled", async () => {
    const stt = liveEngine(true);
    const { voice } = setupLive(stt);
    const app = {};
    const { session } = await voice.open(app, null);
    voice.push(app, session, joined(tone(15.2), silence(0.2), tone(1)));
    await expect.poll(() => stt.signals.length).toBe(1);
    voice.cancel(app, session);
    expect(stt.signals[0]?.aborted).toBe(true);
    expect(stt.releases()).toBe(1);
    await expect(voice.close(app, session)).rejects.toMatchObject({ code: "not_found" });
  });

  it("does not warm an engine that has no live path", async () => {
    let warmCalls = 0;
    const stt: Engine = {
      ...engine(),
      warm: () => {
        warmCalls += 1;
        return { ready: Promise.resolve(), release: () => undefined };
      },
    };
    const { voice } = setup(stt);
    const app = {};
    await voice.open(app, null);
    expect(warmCalls).toBe(0);
  });
});
