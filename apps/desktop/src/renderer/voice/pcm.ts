const PCM_CHUNK_SAMPLES = 8_192

type PcmChunker = {
  push(samples: Float32Array): Uint8Array[]
  flush(): Uint8Array | null
}

export function createPcmChunker(size = PCM_CHUNK_SAMPLES): PcmChunker {
  let chunk = new DataView(new ArrayBuffer(size * 2))
  let filled = 0
  const take = (length: number): Uint8Array => {
    const done = new Uint8Array(chunk.buffer, 0, length * 2)
    chunk = new DataView(new ArrayBuffer(size * 2))
    filled = 0
    return done
  }
  return {
    push(samples) {
      const full: Uint8Array[] = []
      for (const sample of samples) {
        const clamped = Math.max(-1, Math.min(1, sample))
        chunk.setInt16(
          filled * 2,
          Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff),
          true,
        )
        filled += 1
        if (filled === size) full.push(take(size))
      }
      return full
    },
    flush: () => (filled === 0 ? null : take(filled)),
  }
}

export function pcmToSamples(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const samples = new Float32Array(Math.floor(bytes.byteLength / 2))
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = view.getInt16(index * 2, true) / 0x8000
  }
  return samples
}
