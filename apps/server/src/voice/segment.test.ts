import { describe, expect, it } from "vitest";
import { PcmSegmenter } from "./segment.js";

const RATE = 16_000;

function tone(seconds: number, amplitude = 0.2): Uint8Array {
  const samples = Math.round(seconds * RATE);
  const bytes = new Uint8Array(samples * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples; i++) {
    view.setInt16(i * 2, Math.round(Math.sin(i / 10) * amplitude * 32767), true);
  }
  return bytes;
}

function silence(seconds: number): Uint8Array {
  return new Uint8Array(Math.round(seconds * RATE) * 2);
}

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
}

const seconds = (bytes: Uint8Array): number => bytes.byteLength / 2 / RATE;

describe("PCM segmenter", () => {
  it("cuts at the first quiet window after the minimum segment", () => {
    const segmenter = new PcmSegmenter({ minSeconds: 4 });
    const segments = segmenter.push(concat(tone(4.2), silence(0.2), tone(1)));
    expect(segments).toHaveLength(1);
    expect(seconds(segments[0] ?? new Uint8Array())).toBeCloseTo(4.3, 2);
    const tail = segmenter.finish();
    expect(tail).toHaveLength(1);
    expect(seconds(tail[0] ?? new Uint8Array())).toBeCloseTo(1.1, 2);
  });

  it("keeps quiet speech and still cuts at its pauses", () => {
    const segmenter = new PcmSegmenter({ minSeconds: 4 });
    const segments = segmenter.push(concat(tone(4.2, 0.005), silence(0.2), tone(1, 0.005)));
    expect(segments).toHaveLength(1);
    expect(seconds(segments[0] ?? new Uint8Array())).toBeCloseTo(4.3, 2);
    const tail = segmenter.finish();
    expect(tail).toHaveLength(1);
    expect(seconds(tail[0] ?? new Uint8Array())).toBeCloseTo(1.1, 2);
  });

  it("holds a short clip until the close", () => {
    const segmenter = new PcmSegmenter();
    expect(segmenter.push(concat(tone(4.2), silence(0.2), tone(1)))).toEqual([]);
    expect(segmenter.finish().map(seconds)).toEqual([5.4]);
  });

  it("holds a continuous clip until the maximum, then cuts at the quietest window", () => {
    const segmenter = new PcmSegmenter();
    const segments = segmenter.push(tone(36));
    expect(segments).toHaveLength(1);
    const first = segments[0] ?? new Uint8Array();
    expect(seconds(first)).toBeGreaterThan(20);
    expect(seconds(first)).toBeLessThan(35);
    const tail = segmenter.finish();
    expect(tail).toHaveLength(1);
    expect(seconds(tail[0] ?? new Uint8Array())).toBeCloseTo(36 - seconds(first), 6);
  });

  it("gives the final tail on finish and nothing after it", () => {
    const segmenter = new PcmSegmenter();
    expect(segmenter.push(tone(5))).toEqual([]);
    expect(segmenter.finish().map(seconds)).toEqual([5]);
    expect(segmenter.finish()).toEqual([]);
  });

  it("drops silence-only audio", () => {
    const segmenter = new PcmSegmenter();
    expect(segmenter.push(silence(10))).toEqual([]);
    expect(segmenter.finish()).toEqual([]);
  });

  it("trims leading silence but keeps padding before the speech", () => {
    const segmenter = new PcmSegmenter();
    expect(segmenter.push(concat(silence(1), tone(5)))).toEqual([]);
    const [tail] = segmenter.finish();
    expect(tail).toBeDefined();
    expect(seconds(tail ?? new Uint8Array())).toBeCloseTo(5.2, 1);
  });

  it("keeps 16-bit samples aligned across odd byte pushes", () => {
    const segmenter = new PcmSegmenter();
    const audio = tone(5);
    const parts: Uint8Array[] = [];
    for (let at = 0; at < audio.byteLength; at += 3) {
      parts.push(...segmenter.push(audio.subarray(at, Math.min(at + 3, audio.byteLength))));
    }
    const [tail] = segmenter.finish();
    const all = concat(...parts, tail ?? new Uint8Array(0));
    expect(all.byteLength % 2).toBe(0);
    expect(seconds(all)).toBeCloseTo(5, 1);
  });
});