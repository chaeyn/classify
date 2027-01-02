// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { microphoneCapture } from './capture'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('microphone capture', () => {
  it('asks for echo cancellation when it opens the microphone', async () => {
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [] }) as unknown as MediaStream)
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    })
    let node: {
      connect(target: unknown): unknown
      port: {
        addEventListener(name: string, listener: (event: { data: unknown }) => void): void
        start(): void
        postMessage(data: unknown): void
      }
    }
    class FakeContext {
      readonly sampleRate: number
      readonly destination = {}
      readonly audioWorklet = { addModule: vi.fn(async () => undefined) }
      constructor(options: { sampleRate: number }) {
        this.sampleRate = options.sampleRate
      }
      async resume() {
        return undefined
      }
      createMediaStreamSource() {
        return { connect: () => node }
      }
      async close() {
        return undefined
      }
    }
    class FakeNode {
      readonly port
      constructor() {
        let listener: ((event: { data: unknown }) => void) | null = null
        this.port = {
          addEventListener: (_name: string, next: (event: { data: unknown }) => void) => {
            listener = next
          },
          start: () => undefined,
          postMessage: (data: unknown) => {
            if (data === 'stop') listener?.({ data: null })
          },
        }
        node = this
      }
      connect(target: unknown) {
        return target
      }
    }
    vi.stubGlobal('AudioContext', FakeContext)
    vi.stubGlobal('AudioWorkletNode', FakeNode)

    const recording = await microphoneCapture.start(() => undefined)
    expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
    await recording.stop()
  })
})
