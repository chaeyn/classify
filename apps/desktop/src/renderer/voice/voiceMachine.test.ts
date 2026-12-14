import { describe, expect, it } from 'vitest'
import {
  VOICE_HOLD_MS,
  VOICE_IDLE,
  voiceInputReducer,
  type VoiceInputEvent,
  type VoiceInputState,
} from './voiceMachine'

function run(...events: VoiceInputEvent[]): VoiceInputState {
  return events.reduce(voiceInputReducer, VOICE_IDLE)
}

describe('voice input state machine', () => {
  it('starts, records, transcribes, and returns to idle on a transcript', () => {
    expect(run({ type: 'start', held: null })).toEqual({ phase: 'starting', run: 1, held: null })
    const recording = run({ type: 'start', held: null }, { type: 'started', run: 1, at: 40 })
    expect(recording).toEqual({ phase: 'recording', run: 1, since: 40, held: null })
    const transcribing = voiceInputReducer(recording, { type: 'stop' })
    expect(transcribing).toEqual({ phase: 'transcribing', run: 1 })
    expect(voiceInputReducer(transcribing, { type: 'transcript', run: 1 })).toEqual({
      phase: 'idle',
      run: 1,
    })
  })

  it('treats a short press as a click and a long press as push-to-talk', () => {
    const pressed = [
      { type: 'start', held: 1_000 },
      { type: 'started', run: 1, at: 1_100 },
    ] as const
    expect(run(...pressed, { type: 'release', at: 1_000 + VOICE_HOLD_MS - 1 })).toMatchObject({
      phase: 'recording',
      held: null,
    })
    expect(run(...pressed, { type: 'release', at: 1_000 + VOICE_HOLD_MS })).toEqual({
      phase: 'transcribing',
      run: 1,
    })
  })

  it('drops a push-to-talk that ends before recording began', () => {
    expect(run({ type: 'start', held: 0 }, { type: 'release', at: VOICE_HOLD_MS + 200 })).toEqual({
      phase: 'idle',
      run: 1,
    })
    expect(
      run(
        { type: 'start', held: 0 },
        { type: 'release', at: 100 },
        { type: 'started', run: 1, at: 900 },
      ),
    ).toMatchObject({ phase: 'recording', held: null })
  })

  it('stops by itself at the limit and keeps what it has', () => {
    expect(
      run(
        { type: 'start', held: null },
        { type: 'started', run: 1, at: 0 },
        { type: 'limit', run: 1 },
      ),
    ).toEqual({ phase: 'transcribing', run: 1 })
  })

  it('cancels from starting, recording, or transcribing', () => {
    const start = { type: 'start', held: null } as const
    const started = { type: 'started', run: 1, at: 0 } as const
    for (const events of [[start], [start, started], [start, started, { type: 'stop' } as const]]) {
      expect(run(...events, { type: 'cancel' })).toEqual({ phase: 'idle', run: 1 })
    }
  })

  it('ignores answers that belong to an earlier attempt', () => {
    const second = run(
      { type: 'start', held: null },
      { type: 'cancel' },
      { type: 'start', held: null },
    )
    expect(second).toEqual({ phase: 'starting', run: 2, held: null })
    expect(voiceInputReducer(second, { type: 'started', run: 1, at: 0 })).toBe(second)
    expect(voiceInputReducer(second, { type: 'failure', run: 1 })).toBe(second)
    const recording = voiceInputReducer(second, { type: 'started', run: 2, at: 0 })
    expect(voiceInputReducer(recording, { type: 'limit', run: 1 })).toBe(recording)
    const transcribing = voiceInputReducer(recording, { type: 'stop' })
    expect(voiceInputReducer(transcribing, { type: 'transcript', run: 1 })).toBe(transcribing)
  })

  it('returns to idle on a failure at any step', () => {
    const start = { type: 'start', held: null } as const
    const started = { type: 'started', run: 1, at: 0 } as const
    for (const events of [[start], [start, started], [start, started, { type: 'stop' } as const]]) {
      expect(run(...events, { type: 'failure', run: 1 })).toEqual({ phase: 'idle', run: 1 })
    }
  })

  it('does not start a second attempt while one is running', () => {
    const recording = run({ type: 'start', held: null }, { type: 'started', run: 1, at: 0 })
    expect(voiceInputReducer(recording, { type: 'start', held: null })).toBe(recording)
    expect(voiceInputReducer(VOICE_IDLE, { type: 'stop' })).toBe(VOICE_IDLE)
  })

  it('shows a live partial while recording and keeps it into transcription', () => {
    const recording = run(
      { type: 'start', held: null },
      { type: 'started', run: 1, at: 0 },
      { type: 'partial', run: 1, text: '안녕' },
    )
    expect(recording).toEqual({ phase: 'recording', run: 1, since: 0, held: null, partial: '안녕' })
    const transcribing = voiceInputReducer(recording, { type: 'stop' })
    expect(transcribing).toEqual({ phase: 'transcribing', run: 1, partial: '안녕' })
    expect(
      voiceInputReducer(transcribing, { type: 'partial', run: 1, text: '안녕하세요' }),
    ).toEqual({
      phase: 'transcribing',
      run: 1,
      partial: '안녕하세요',
    })
  })
})
