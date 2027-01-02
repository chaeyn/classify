import { describe, expect, it, vi } from 'vitest'
import { createCallMicrophone, DUPLEX_FRAME_SAMPLES } from './callMicrophone'

function setup() {
  const startTurn = vi.fn<(turn: number, lookbackMs?: number) => void>()
  const pushAudio = vi.fn<(turn: number, audio: Uint8Array) => void>()
  const mic = createCallMicrophone({ startTurn, pushAudio })
  return { mic, startTurn, pushAudio }
}

describe('call microphone', () => {
  it('rounds lookbackMs up and flushes the waiting frame before turn.start', () => {
    const { mic, startTurn, pushAudio } = setup()
    mic.setMode('duplex', { turn: 0, turnOpen: false })
    mic.capture(new Uint8Array(640))
    mic.sendStart(1, new Uint8Array(34))
    expect(pushAudio).toHaveBeenCalledExactlyOnceWith(0, new Uint8Array(640))
    expect(startTurn).toHaveBeenCalledExactlyOnceWith(1, 2)
  })

  it('clamps lookbackMs to 2000 ms', () => {
    const { mic, startTurn } = setup()
    mic.setMode('duplex', { turn: 0, turnOpen: false })
    mic.capture(new Uint8Array(64_000))
    mic.sendStart(1, new Uint8Array(128_000))
    expect(startTurn).toHaveBeenCalledExactlyOnceWith(1, 2_000)
  })

  it('discards a partial frame at mute and never looks back past it', () => {
    const { mic, startTurn, pushAudio } = setup()
    mic.setMode('duplex', { turn: 0, turnOpen: false })
    mic.capture(new Uint8Array(800).fill(1))
    mic.setMuted(true)
    mic.capture(new Uint8Array(640))
    mic.setMuted(false)
    mic.sendStart(1, new Uint8Array(17_280))
    expect(pushAudio).toHaveBeenCalledExactlyOnceWith(0, new Uint8Array(640))
    expect(startTurn).toHaveBeenCalledExactlyOnceWith(1, 20)
  })

  it('flushes a fallback utterance once and skips the carried samples in later VAD audio', () => {
    const { mic, pushAudio } = setup()
    mic.setMode('duplex', { turn: 1, turnOpen: false })
    mic.capture(new Uint8Array(400))
    mic.setMode('default', { turn: 1, turnOpen: true, carrySamples: 10 })
    expect(pushAudio).toHaveBeenCalledExactlyOnceWith(1, new Uint8Array(400))
    mic.sendAudio(1, new Uint8Array(40).fill(2))
    expect(pushAudio).toHaveBeenLastCalledWith(1, new Uint8Array(20).fill(2))
    expect(mic.mode).toBe('default')
    expect(DUPLEX_FRAME_SAMPLES).toBe(2_133)
  })
})
