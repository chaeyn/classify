import { VOICE_SAMPLE_RATE } from '@chaeyn/classify-protocol'
import type { VoiceCallMode } from '../../shared/voice'
import type { CallTurnId } from './callTransport'

export const DUPLEX_FRAME_SAMPLES = 2_133
const DUPLEX_MAX_LOOKBACK_MS = 2_000

const SAMPLE_BYTES = 2
const DUPLEX_FRAME_BYTES = DUPLEX_FRAME_SAMPLES * SAMPLE_BYTES
const EMPTY = new Uint8Array(0)

export type MicrophoneTransport = {
  startTurn(turn: CallTurnId, lookbackMs?: number): void
  pushAudio(turn: CallTurnId, audio: Uint8Array): void
}

export type CallMicrophone = {
  readonly mode: VoiceCallMode
  capture(chunk: Uint8Array): void
  setMode(
    mode: VoiceCallMode,
    options: {
      readonly turn: CallTurnId
      readonly turnOpen: boolean
      readonly carrySamples?: number
    },
  ): void
  setMuted(muted: boolean): void
  setSentAfterStart(bytes: number): void
  sendStart(turn: CallTurnId, audio: Uint8Array): void
  sendAudio(turn: CallTurnId, audio: Uint8Array): void
}

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  const out = new Uint8Array(left.byteLength + right.byteLength)
  out.set(left, 0)
  out.set(right, left.byteLength)
  return out
}

function lookbackMs(audioBytes: number, availableSamples: number): number {
  const duration = Math.ceil((audioBytes / SAMPLE_BYTES / VOICE_SAMPLE_RATE) * 1_000)
  const available = Math.floor((availableSamples / VOICE_SAMPLE_RATE) * 1_000)
  return Math.max(0, Math.min(DUPLEX_MAX_LOOKBACK_MS, duration, available))
}

export function createCallMicrophone(transport: MicrophoneTransport): CallMicrophone {
  let mode: VoiceCallMode = 'default'
  let muted = false
  let tag: CallTurnId = 0
  let pending: Uint8Array = EMPTY
  let availableSamples = 0
  let skipDefaultBytes = 0
  let sentAfterStart = 0

  return {
    get mode() {
      return mode
    },
    capture(chunk) {
      if (mode !== 'duplex' || chunk.byteLength === 0) return
      const source = muted ? new Uint8Array(chunk.byteLength) : chunk
      const data = pending.byteLength === 0 ? source : concatBytes(pending, source)
      let offset = 0
      while (data.byteLength - offset >= DUPLEX_FRAME_BYTES) {
        const frame = data.slice(offset, offset + DUPLEX_FRAME_BYTES)
        transport.pushAudio(tag, frame)
        availableSamples += DUPLEX_FRAME_SAMPLES
        offset += DUPLEX_FRAME_BYTES
      }
      pending = offset === 0 ? data.slice() : data.slice(offset)
    },
    setMode(next, options) {
      if (next === mode) return
      if (mode === 'duplex') {
        if (options.turnOpen && pending.byteLength > 0) {
          transport.pushAudio(options.turn, pending)
        }
        pending = EMPTY
        availableSamples = 0
        skipDefaultBytes = options.turnOpen ? (options.carrySamples ?? 0) * SAMPLE_BYTES : 0
      } else {
        pending = EMPTY
        availableSamples = 0
        skipDefaultBytes = 0
        tag = options.turn
      }
      mode = next
    },
    setMuted(next) {
      if (next === muted) return
      muted = next
      if (muted && mode === 'duplex') {
        pending = EMPTY
        availableSamples = 0
      }
    },
    setSentAfterStart(bytes) {
      sentAfterStart = bytes
    },
    sendStart(turn, audio) {
      if (mode === 'duplex') {
        if (pending.byteLength > 0) {
          transport.pushAudio(tag, pending)
          availableSamples += pending.byteLength / SAMPLE_BYTES
          pending = EMPTY
        }
        transport.startTurn(turn, lookbackMs(audio.byteLength + sentAfterStart, availableSamples))
        tag = turn
        return
      }
      transport.startTurn(turn)
      transport.pushAudio(turn, audio)
    },
    sendAudio(turn, audio) {
      if (mode === 'duplex' || audio.byteLength === 0) return
      if (skipDefaultBytes > 0) {
        const drop = Math.min(skipDefaultBytes, audio.byteLength)
        skipDefaultBytes -= drop
        if (drop >= audio.byteLength) return
        transport.pushAudio(turn, audio.subarray(drop))
        return
      }
      transport.pushAudio(turn, audio)
    },
  }
}
