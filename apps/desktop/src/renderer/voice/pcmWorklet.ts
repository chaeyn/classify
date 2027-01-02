import { createPcmChunker } from './pcm'

type ProcessorOptions = { processorOptions?: { chunkSamples?: number } }

declare class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor(options?: ProcessorOptions)
}

declare function registerProcessor(
  name: string,
  processor: new (options?: ProcessorOptions) => AudioWorkletProcessor & {
    process(inputs: Float32Array[][]): boolean
  },
): void

class PcmProcessor extends AudioWorkletProcessor {
  readonly #chunker
  #stopped = false

  constructor(options?: ProcessorOptions) {
    super()
    const size = options?.processorOptions?.chunkSamples
    this.#chunker = createPcmChunker(typeof size === 'number' && size > 0 ? size : undefined)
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
