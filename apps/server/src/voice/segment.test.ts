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

  it("peeks pending audio without changing the next cut or finish", () => {
    const first = new PcmSegmenter({ minSeconds: 4 });
    const second = new PcmSegmenter({ minSeconds: 4 });
    const before = tone(3.8);
    expect(first.push(before)).toEqual([]);
    expect(second.push(before)).toEqual([]);
    const peeked = second.peek();
    expect(seconds(peeked)).toBeGreaterThan(3.5);
    expect(second.peek()).toEqual(peeked);
    const rest = concat(silence(0.3), tone(1));
    const firstCut = first.push(rest);
    const secondCut = second.push(rest);
    expect(firstCut).toHaveLength(1);
    expect(secondCut).toEqual(firstCut);
    expect(second.finish()).toEqual(first.finish());
  });

  it("caps a peek to the most recent maxSeconds and keeps the default window", () => {
    const segmenter = new PcmSegmenter();
    const audio = tone(20);
    expect(segmenter.push(audio)).toEqual([]);
    const latest = segmenter.peek({ maxSeconds: 3 });
    expect(latest).toEqual(audio.subarray(audio.byteLength - 3 * RATE * 2));
    const window = segmenter.peek();
    expect(window).toEqual(audio.subarray(audio.byteLength - 12 * RATE * 2));
  });

  it("trims silence from a peek and returns empty for silence-only audio", () => {
    const segmenter = new PcmSegmenter();
    expect(segmenter.peek()).toEqual(new Uint8Array(0));
    segmenter.push(silence(2));
    expect(segmenter.peek()).toEqual(new Uint8Array(0));
    const quiet = new PcmSegmenter();
    quiet.push(concat(silence(1), tone(2), silence(1)));
    const peeked = quiet.peek();
    expect(seconds(peeked)).toBeCloseTo(2.4, 1);
  });

  it("keeps peek aligned to complete 16-bit samples across odd byte pushes", () => {
    const segmenter = new PcmSegmenter();
    const audio = tone(2);
    segmenter.push(audio.subarray(0, 1));
    expect(segmenter.peek()).toEqual(new Uint8Array(0));
    segmenter.push(audio.subarray(1, 9));
    expect(segmenter.peek().byteLength).toBe(8);
    for (let at = 9; at < audio.byteLength; at += 3) {
      segmenter.push(audio.subarray(at, Math.min(at + 3, audio.byteLength)));
      expect(segmenter.peek().byteLength % 2).toBe(0);
    }
    expect(segmenter.peek()).toEqual(audio);
    expect(segmenter.finish()).toEqual([audio]);
  });
});