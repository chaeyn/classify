import { VOICE_SAMPLE_RATE } from '@chaeyn/classify-protocol'
import workletUrl from './pcmWorklet?worker&url'

export type VoiceRecording = { stop(): Promise<void> }

export type VoiceCaptureOptions = { readonly chunkSamples?: number }

export type VoiceCapture = {
  start(
    onAudio: (chunk: Uint8Array) => void,
    options?: VoiceCaptureOptions,
  ): Promise<VoiceRecording>
}

export class MicrophoneUnavailableError extends Error {}

const DRAIN_LIMIT_MS = 1_000

export const microphoneCapture: VoiceCapture = {
  async start(onAudio, options) {
    const stream = await navigator.mediaDevices
      .getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      .catch((error: unknown) => {
        throw new MicrophoneUnavailableError(String(error))
      })
    const context = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE })
    const release = () => {
      for (const track of stream.getTracks()) track.stop()
      void context.close()
    }
    try {
      await context.audioWorklet.addModule(workletUrl)
      await context.resume()
      const node = new AudioWorkletNode(context, 'classify-pcm', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: 'explicit',
        ...(options?.chunkSamples
          ? { processorOptions: { chunkSamples: options.chunkSamples } }
          : {}),
      })
      const listening = new AbortController()
      const drained = new Promise<void>((resolve) => {
        node.port.addEventListener(
          'message',
          (event: MessageEvent<Uint8Array | null>) => {
            if (event.data) onAudio(event.data)
            else resolve()
          },
          { signal: listening.signal },
        )
      })
      node.port.start()
      context.createMediaStreamSource(stream).connect(node).connect(context.destination)
      let stopped: Promise<void> | null = null
      const stop = async () => {
        node.port.postMessage('stop', [])
        await Promise.race([
          drained,
          new Promise((resolve) => window.setTimeout(resolve, DRAIN_LIMIT_MS)),
        ])
        listening.abort()
        release()
      }
      return { stop: () => (stopped ??= stop()) }
    } catch (error) {
      release()
      throw error
    }
  },
}
