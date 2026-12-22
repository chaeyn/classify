/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pcmToSamples, wavBytes } from './audio.ts';

test('pcmToSamples reads little-endian signed 16-bit mono samples', () => {
  const bytes = Uint8Array.of(0, 0, 0x00, 0x80, 0xff, 0x7f, 0x00, 0x40);
  assert.deepEqual(Array.from(pcmToSamples(bytes)), [0, -1, 32_767 / 32_768, 0.5]);
});

test('pcmToSamples reads a view from its offset and drops a trailing odd byte', () => {
  const bytes = Uint8Array.of(9, 9, 0x00, 0xc0, 0x00, 0x20, 7).subarray(2);
  assert.deepEqual(Array.from(pcmToSamples(bytes)), [-0.5, 0.25]);
  assert.equal(pcmToSamples(Uint8Array.of(0x00)).length, 0);
});

test('wavBytes writes a PCM mono header and copies the audio after it', () => {
  const pcm = Uint8Array.of(1, 2, 3, 4);
  const wav = wavBytes(pcm, 24_000);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const ascii = (offset: number, length: number) =>
    String.fromCharCode(...wav.slice(offset, offset + length));
  assert.equal(wav.byteLength, 48);
  assert.equal(ascii(0, 4), 'RIFF');
  assert.equal(view.getUint32(4, true), 40);
  assert.equal(ascii(8, 4), 'WAVE');
  assert.equal(ascii(12, 4), 'fmt ');
  assert.equal(view.getUint32(16, true), 16);
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 24_000);
  assert.equal(view.getUint32(28, true), 48_000);
  assert.equal(view.getUint16(32, true), 2);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(ascii(36, 4), 'data');
  assert.equal(view.getUint32(40, true), 4);
  assert.deepEqual(Array.from(wav.slice(44)), [1, 2, 3, 4]);
});
