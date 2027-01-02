import { describe, expect, it } from 'vitest'
import { createVad, VAD_DEFAULTS, type VadEvent } from './vad'

const FRAME_BYTES = (VAD_DEFAULTS.sampleRate * VAD_DEFAULTS.frameMs * 2) / 1_000

function tone(amplitude: number, frequency = 440): Uint8Array {
  const samples = FRAME_BYTES / 2
  const bytes = new Uint8Array(FRAME_BYTES)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < samples; index += 1) {
    const value = Math.sin((2 * Math.PI * frequency * index) / VAD_DEFAULTS.sampleRate)
    view.setInt16(index * 2, Math.round(value * amplitude * 0x7fff), true)
  }
  return bytes
}

const SILENCE = new Uint8Array(FRAME_BYTES)
const SPEECH = tone(0.5)
const QUIET = tone(0.004)
const NOISE = tone(0.01, 180)
const BLEED = tone(0.04, 300)

function repeat(frame: Uint8Array, count: number): Uint8Array {
  const out = new Uint8Array(frame.byteLength * count)
  for (let index = 0; index < count; index += 1) out.set(frame, index * frame.byteLength)
  return out
}

function feed(vad: ReturnType<typeof createVad>, pcm: Uint8Array): VadEvent[] {
  return vad.push(pcm)
}

function audioBytes(events: readonly VadEvent[]): Uint8Array {
  const starts = events.filter((event) => event.type === 'start' || event.type === 'audio')
  const size = starts.reduce(
    (sum, event) =>
      sum + (event.type === 'start' ? event.audio.byteLength : event.audio.byteLength),
    0,
  )
  const out = new Uint8Array(size)
  let at = 0
  for (const event of starts) {
    if (event.type === 'start' || event.type === 'audio') {
      out.set(event.audio, at)
      at += event.audio.byteLength
    }
  }
  return out
}

describe('voice activity detection', () => {
  it('ignores silence', () => {
    const vad = createVad()
    expect(feed(vad, repeat(SILENCE, 100))).toEqual([])
  })

  it('ignores steady low-level noise but still hears speech above the adapted floor', () => {
    const vad = createVad()
    expect(feed(vad, repeat(NOISE, 120))).toEqual([])
    const events = feed(vad, repeat(SPEECH, 20))
    expect(events[0]).toMatchObject({ type: 'start', mode: 'listen' })
  })

  it('ignores a short click and starts only on sustained speech', () => {
    const vad = createVad()
    const click = feed(vad, repeat(SPEECH, 1))
    expect(click).toEqual([])
    expect(feed(vad, repeat(SILENCE, 20))).toEqual([])
    const events = feed(vad, repeat(SPEECH, 20))
    expect(events.filter((event) => event.type === 'start')).toHaveLength(1)
  })

  it('trims trailing silence and reports speech and duration timing', () => {
    const vad = createVad()
    const events = [...feed(vad, repeat(SPEECH, 20)), ...feed(vad, repeat(SILENCE, 40))]
    expect(events.filter((event) => event.type === 'start')).toHaveLength(1)
    expect(events.filter((event) => event.type === 'end')).toHaveLength(1)
    const end = events.find((event) => event.type === 'end')
    expect(end).toEqual({ type: 'end', durationMs: 1_100, speechMs: 400 })
    expect(audioBytes(events).byteLength).toBe(55 * FRAME_BYTES)
  })

  it('keeps a pause inside one utterance and ends after the silence threshold', () => {
    const vad = createVad()
    const events = [
      ...feed(vad, repeat(SPEECH, 15)),
      ...feed(vad, repeat(SILENCE, 15)),
      ...feed(vad, repeat(SPEECH, 15)),
      ...feed(vad, repeat(SILENCE, 40)),
    ]
    expect(events.filter((event) => event.type === 'start')).toHaveLength(1)
    const ends = events.filter((event) => event.type === 'end')
    expect(ends).toHaveLength(1)
    expect(ends[0]).toMatchObject({ speechMs: 600 })
  })

  it('keeps pre-roll audio before the first syllable', () => {
    const vad = createVad()
    feed(vad, repeat(QUIET, 20))
    const events = feed(vad, repeat(SPEECH, 20))
    const start = events.find((event) => event.type === 'start')
    if (!start || start.type !== 'start') throw new Error('expected speech start')
    expect(start.audio.byteLength).toBe((15 + 12) * FRAME_BYTES)
    expect(Array.from(start.audio.subarray(0, FRAME_BYTES))).toEqual(Array.from(QUIET))
    expect(Array.from(start.audio.subarray(FRAME_BYTES, FRAME_BYTES * 2))).toEqual(
      Array.from(QUIET),
    )
  })

  it('uses a stricter threshold and longer minimum speech while the bot is speaking', () => {
    const listening = createVad()
    expect(feed(listening, repeat(BLEED, 30)).some((event) => event.type === 'start')).toBe(true)

    const speaking = createVad()
    speaking.setMode('barge-in')
    expect(feed(speaking, repeat(BLEED, 30))).toEqual([])
    expect(
      feed(speaking, repeat(SPEECH, 30)).filter((event) => event.type === 'start'),
    ).toHaveLength(1)

    const shorter = createVad()
    shorter.setMode('barge-in')
    expect(feed(shorter, repeat(SPEECH, 15))).toEqual([])
  })

  it('handles arbitrary chunk boundaries without losing or repeating audio', () => {
    const whole = createVad()
    const split = createVad()
    const speech = repeat(SPEECH, 20)
    const silence = repeat(SILENCE, 40)
    const wholeEvents = [...feed(whole, speech), ...feed(whole, silence)]
    const splitEvents: VadEvent[] = []
    let pending = new Uint8Array([...speech, ...silence])
    let size = 333
    while (pending.byteLength > 0) {
      splitEvents.push(...feed(split, pending.subarray(0, size)))
      pending = pending.subarray(size)
      size = size === 333 ? 517 : 333
    }
    expect(splitEvents).toEqual(wholeEvents)
  })

  it('clears a half-heard utterance and noise floor on reset', () => {
    const vad = createVad()
    expect(feed(vad, repeat(SPEECH, 40)).some((event) => event.type === 'start')).toBe(true)
    vad.reset()
    expect(feed(vad, repeat(SILENCE, 40))).toEqual([])
    expect(feed(vad, repeat(SPEECH, 20)).some((event) => event.type === 'start')).toBe(true)
  })

  it('ends an unbroken utterance at the maximum length', () => {
    const vad = createVad({ maxUtteranceMs: 400 })
    const events = feed(vad, repeat(SPEECH, 30))
    const ends = events.filter((event) => event.type === 'end')
    expect(ends).toHaveLength(1)
    expect(ends[0]).toMatchObject({ durationMs: 400 })
  })
})
