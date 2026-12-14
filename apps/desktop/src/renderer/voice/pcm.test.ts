import { describe, expect, it } from 'vitest'
import { createPcmChunker, pcmToSamples } from './pcm'

function samples(bytes: Uint8Array): number[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return Array.from({ length: bytes.byteLength / 2 }, (_, index) => view.getInt16(index * 2, true))
}

describe('PCM chunker', () => {
  it('turns float samples into signed 16-bit little-endian, clipping out-of-range values', () => {
    const chunker = createPcmChunker(6)
    const [chunk] = chunker.push(Float32Array.of(0, 1, -1, 0.5, 2, -3))
    expect(chunk && Array.from(chunk.subarray(0, 4))).toEqual([0, 0, 0xff, 0x7f])
    expect(chunk && samples(chunk)).toEqual([0, 32_767, -32_768, 16_384, 32_767, -32_768])
  })

  it('captures 512 ms chunks by default', () => {
    const chunker = createPcmChunker()
    const chunks = chunker.push(new Float32Array(8_192))
    expect(chunks.map((chunk) => chunk.byteLength)).toEqual([16_384])
  })

  it('hands out full chunks as they fill and the rest on flush', () => {
    const chunker = createPcmChunker(4)
    expect(chunker.push(Float32Array.of(0.1, 0.1, 0.1))).toEqual([])
    const full = chunker.push(Float32Array.of(0.1, 0.2, 0.2, 0.2, 0.2, 0.3))
    expect(full.map((chunk) => chunk.byteLength)).toEqual([8, 8])
    const rest = chunker.flush()
    expect(rest && samples(rest)).toEqual([Math.round(0.3 * 0x7fff)])
    expect(chunker.flush()).toBeNull()
  })
})

describe('PCM decoding', () => {
  it('turns signed 16-bit little-endian bytes into float samples from -1 up to 1', () => {
    expect(
      Array.from(pcmToSamples(Uint8Array.of(0, 0, 0x00, 0x80, 0xff, 0x7f, 0x00, 0x40))),
    ).toEqual([0, -1, 32_767 / 32_768, 0.5])
  })

  it('reads a view into a larger buffer from its own offset and drops a trailing odd byte', () => {
    const bytes = Uint8Array.of(9, 9, 0x00, 0xc0, 0x00, 0x20, 7).subarray(2)
    expect(Array.from(pcmToSamples(bytes))).toEqual([-0.5, 0.25])
  })

  it('gives back what the chunker encoded, within two steps of 16-bit audio', () => {
    const spoken = Float32Array.of(0, 0.25, -0.75, 0.999, -1)
    const [chunk] = createPcmChunker(spoken.length).push(spoken)
    const heard = chunk ? Array.from(pcmToSamples(chunk)) : []
    expect(heard).toHaveLength(spoken.length)
    heard.forEach((sample, index) => {
      expect(Math.abs(sample - (spoken[index] ?? 0))).toBeLessThanOrEqual(2 / 32_768)
    })
  })
})
