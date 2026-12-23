import { createPcmChunker } from './pcm'

declare class AudioWorkletProcessor {
  readonly port: MessagePort
}

declare function registerProcessor(
  name: string,
  processor: new () => AudioWorkletProcessor & { process(inputs: Float32Array[][]): boolean },
): void

class PcmProcessor extends AudioWorkletProcessor {
  readonly #chunker = createPcmChunker()
  #stopped = false

  constructor() {
    super()
    this.port.addEventListener('message', () => {
      const rest = this.#chunker.flush()
      if (rest) this.port.postMessage(rest, [rest.buffer])
      this.port.postMessage(null, [])
      this.#stopped = true
    })
    this.port.start()
  }

  process(inputs: Float32Array[][]): boolean {
    if (this.#stopped) return false
    const samples = inputs[0]?.[0]
    if (samples) {
      for (const chunk of this.#chunker.push(samples)) this.port.postMessage(chunk, [chunk.buffer])
    }
    return true
  }
}

registerProcessor('classify-pcm', PcmProcessor)
