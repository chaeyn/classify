import { describe, expect, it } from 'vitest'
import { CALL_IDLE, callReducer, type CallEvent, type CallState } from './callMachine'

function run(...events: CallEvent[]): CallState {
  return events.reduce(callReducer, CALL_IDLE)
}

const listening = (): CallState => run({ type: 'start' }, { type: 'started', run: 1 })

const thinking = (): CallState =>
  run(
    { type: 'start' },
    { type: 'started', run: 1 },
    { type: 'utterance', run: 1, turn: 1 },
    { type: 'end-of-speech', run: 1, turn: 1 },
  )

const speaking = (): CallState =>
  run(
    { type: 'start' },
    { type: 'started', run: 1 },
    { type: 'utterance', run: 1, turn: 1 },
    { type: 'end-of-speech', run: 1, turn: 1 },
    { type: 'transcript', run: 1, turn: 1, text: 'Hello' },
    { type: 'speaking', run: 1, turn: 1 },
  )

describe('call state machine', () => {
  it('starts once and listens only after the transport and mic are ready', () => {
    expect(CALL_IDLE).toEqual({
      phase: 'idle',
      run: 0,
      turn: 0,
      muted: false,
      partial: '',
      failure: null,
      turnError: null,
      waitingFor: null,
    })
    const starting = callReducer(CALL_IDLE, { type: 'start' })
    expect(starting).toEqual({ ...CALL_IDLE, phase: 'starting', run: 1 })
    expect(callReducer(starting, { type: 'start' })).toBe(starting)
    expect(callReducer(starting, { type: 'started', run: 0 })).toBe(starting)
    expect(callReducer(starting, { type: 'started', run: 1 })).toEqual({
      ...CALL_IDLE,
      phase: 'listening',
      run: 1,
    })
  })

  it('runs the full listening, thinking, speaking, listening loop', () => {
    const heard = run(
      { type: 'start' },
      { type: 'started', run: 1 },
      { type: 'utterance', run: 1, turn: 1 },
      { type: 'partial', run: 1, turn: 1, text: 'Hel' },
      { type: 'partial', run: 1, turn: 1, text: 'Hello' },
    )
    expect(heard).toMatchObject({ phase: 'listening', turn: 1, partial: 'Hello' })
    const ended = callReducer(heard, { type: 'end-of-speech', run: 1, turn: 1 })
    expect(ended).toMatchObject({ phase: 'thinking', partial: 'Hello' })
    const sent = callReducer(ended, { type: 'transcript', run: 1, turn: 1, text: 'Hello' })
    expect(sent).toMatchObject({ phase: 'thinking', partial: 'Hello' })
    const talking = callReducer(sent, { type: 'speaking', run: 1, turn: 1 })
    expect(talking).toMatchObject({ phase: 'speaking', partial: '' })
    const back = callReducer(talking, {
      type: 'reply-done',
      run: 1,
      turn: 1,
      waitingFor: null,
    })
    expect(back).toEqual({
      ...CALL_IDLE,
      phase: 'listening',
      run: 1,
      turn: 1,
    })
  })

  it('returns to listening from thinking when a reply has no speech', () => {
    const done = callReducer(thinking(), {
      type: 'reply-done',
      run: 1,
      turn: 1,
      waitingFor: null,
    })
    expect(done).toMatchObject({ phase: 'listening', turn: 1 })
  })

  it('records a waiting card on reply-done and clears it on the next utterance', () => {
    const waiting = callReducer(speaking(), {
      type: 'reply-done',
      run: 1,
      turn: 1,
      waitingFor: 'choice',
    })
    expect(waiting).toMatchObject({ phase: 'listening', waitingFor: 'choice' })
    expect(callReducer(waiting, { type: 'utterance', run: 1, turn: 2 })).toMatchObject({
      turn: 2,
      waitingFor: null,
    })
  })

  it('continues listening in the same turn when speech resumes before it was sent', () => {
    const state = thinking()
    expect(callReducer(state, { type: 'continuation', run: 1, turn: 1 })).toMatchObject({
      phase: 'listening',
      turn: 1,
      partial: state.partial,
    })
    expect(callReducer(listening(), { type: 'continuation', run: 1, turn: 1 })).toEqual(listening())
    expect(callReducer(state, { type: 'continuation', run: 1, turn: 2 })).toBe(state)
    expect(callReducer(state, { type: 'continuation', run: 2, turn: 1 })).toBe(state)
    const muted = callReducer(state, { type: 'mute', run: 1, muted: true })
    expect(callReducer(muted, { type: 'continuation', run: 1, turn: 1 })).toBe(muted)
  })

  it('barges in while thinking and while speaking with a new turn', () => {
    const fromThinking = callReducer(thinking(), { type: 'barge-in', run: 1, turn: 2 })
    expect(fromThinking).toMatchObject({ phase: 'listening', turn: 2, partial: '' })
    expect(callReducer(fromThinking, { type: 'utterance', run: 1, turn: 3 })).toMatchObject({
      turn: 3,
    })
    const fromSpeaking = callReducer(speaking(), { type: 'barge-in', run: 1, turn: 2 })
    expect(fromSpeaking).toMatchObject({ phase: 'listening', turn: 2, partial: '' })
    expect(callReducer(listening(), { type: 'barge-in', run: 1, turn: 1 })).toEqual(listening())
  })

  it('ignores a barge-in that is not the next turn or is muted', () => {
    const state = thinking()
    expect(callReducer(state, { type: 'barge-in', run: 1, turn: 1 })).toBe(state)
    expect(callReducer(state, { type: 'barge-in', run: 1, turn: 3 })).toBe(state)
    expect(callReducer(state, { type: 'barge-in', run: 2, turn: 2 })).toBe(state)
    const muted = callReducer(state, { type: 'mute', run: 1, muted: true })
    expect(callReducer(muted, { type: 'barge-in', run: 1, turn: 2 })).toBe(muted)
  })

  it('mutes and unmutes only while a call runs, clearing the live transcript', () => {
    expect(callReducer(CALL_IDLE, { type: 'mute', run: 1, muted: true })).toBe(CALL_IDLE)
    const partial = callReducer(listening(), { type: 'mute', run: 1, muted: true })
    expect(partial).toMatchObject({ phase: 'listening', muted: true, partial: '' })
    expect(callReducer(partial, { type: 'mute', run: 1, muted: true })).toBe(partial)
    expect(callReducer(listening(), { type: 'mute', run: 0, muted: true })).toEqual(listening())
    expect(callReducer(partial, { type: 'mute', run: 1, muted: false })).toMatchObject({
      phase: 'listening',
      muted: false,
    })
    expect(callReducer(partial, { type: 'utterance', run: 1, turn: 1 })).toBe(partial)
    expect(callReducer(partial, { type: 'partial', run: 1, turn: 1, text: 'x' })).toBe(partial)
  })

  it('cancels a half-heard utterance back to listening', () => {
    const hearing = run(
      { type: 'start' },
      { type: 'started', run: 1 },
      { type: 'utterance', run: 1, turn: 1 },
      { type: 'partial', run: 1, turn: 1, text: 'half' },
    )
    expect(callReducer(hearing, { type: 'utterance-cancelled', run: 1, turn: 1 })).toMatchObject({
      phase: 'listening',
      turn: 1,
      partial: '',
    })
    expect(callReducer(thinking(), { type: 'utterance-cancelled', run: 1, turn: 1 })).toMatchObject(
      { phase: 'listening', turn: 1, partial: '' },
    )
    expect(callReducer(hearing, { type: 'utterance-cancelled', run: 1, turn: 2 })).toBe(hearing)
  })

  it('ignores partials and transcripts from another turn or run or phase', () => {
    const hearing = run(
      { type: 'start' },
      { type: 'started', run: 1 },
      { type: 'utterance', run: 1, turn: 1 },
    )
    expect(callReducer(hearing, { type: 'partial', run: 1, turn: 2, text: 'x' })).toBe(hearing)
    expect(callReducer(hearing, { type: 'partial', run: 2, turn: 1, text: 'x' })).toBe(hearing)
    const withPartial = callReducer(hearing, { type: 'partial', run: 1, turn: 1, text: 'x' })
    expect(callReducer(withPartial, { type: 'partial', run: 1, turn: 1, text: 'x' })).toBe(
      withPartial,
    )
    const talking = speaking()
    expect(callReducer(talking, { type: 'partial', run: 1, turn: 1, text: 'x' })).toBe(talking)
    expect(callReducer(listening(), { type: 'transcript', run: 1, turn: 2, text: 'x' })).toEqual(
      listening(),
    )
  })

  it('ends the call from every active phase and dismisses an idle failure', () => {
    const states: CallState[] = [
      run({ type: 'start' }),
      listening(),
      thinking(),
      speaking(),
      callReducer(CALL_IDLE, { type: 'start' }),
    ]
    for (const state of states) {
      expect(callReducer(state, { type: 'end' })).toMatchObject({
        phase: 'idle',
        failure: null,
        partial: '',
        muted: false,
        waitingFor: null,
      })
    }
    const failed = run(
      { type: 'start' },
      { type: 'started', run: 1 },
      { type: 'failed', run: 1, failure: { kind: 'microphone' } },
    )
    expect(failed.phase).toBe('idle')
    expect(failed.failure).toEqual({ kind: 'microphone' })
    expect(callReducer(failed, { type: 'end' }).failure).toBeNull()
    expect(callReducer(CALL_IDLE, { type: 'end' })).toBe(CALL_IDLE)
  })

  it('fails from every active phase into idle with the failure kept visible', () => {
    const failure = { kind: 'stt-failed', error: 'engine stopped' } as const
    for (const state of [run({ type: 'start' }), listening(), thinking(), speaking()]) {
      const failed = callReducer(state, { type: 'failed', run: 1, failure })
      expect(failed).toMatchObject({
        phase: 'idle',
        run: 1,
        failure,
        partial: '',
        muted: false,
        waitingFor: null,
      })
    }
    expect(callReducer(CALL_IDLE, { type: 'failed', run: 1, failure })).toBe(CALL_IDLE)
  })

  it('starts a fresh run after a failure and ignores the old run', () => {
    const failed = run(
      { type: 'start' },
      { type: 'started', run: 1 },
      { type: 'failed', run: 1, failure: { kind: 'outdated' } },
    )
    const restarted = callReducer(failed, { type: 'start' })
    expect(restarted).toEqual({ ...CALL_IDLE, phase: 'starting', run: 2 })
    expect(callReducer(restarted, { type: 'started', run: 1 })).toBe(restarted)
    expect(
      callReducer(restarted, { type: 'failed', run: 1, failure: { kind: 'microphone' } }),
    ).toBe(restarted)
  })

  it('ignores every stale run or turn event', () => {
    const state = run(
      { type: 'start' },
      { type: 'started', run: 1 },
      { type: 'utterance', run: 1, turn: 1 },
    )
    const stale: CallEvent[] = [
      { type: 'started', run: 2 },
      { type: 'failed', run: 2, failure: { kind: 'failed', error: 'x' } },
      { type: 'mute', run: 2, muted: true },
      { type: 'utterance', run: 2, turn: 2 },
      { type: 'barge-in', run: 2, turn: 2 },
      { type: 'partial', run: 2, turn: 1, text: 'x' },
      { type: 'end-of-speech', run: 2, turn: 1 },
      { type: 'utterance-cancelled', run: 2, turn: 1 },
      { type: 'transcript', run: 2, turn: 1, text: 'x' },
      { type: 'speaking', run: 2, turn: 1 },
      { type: 'reply-done', run: 2, turn: 1, waitingFor: null },
      { type: 'partial', run: 1, turn: 9, text: 'x' },
      { type: 'end-of-speech', run: 1, turn: 9 },
      { type: 'transcript', run: 1, turn: 9, text: 'x' },
      { type: 'speaking', run: 1, turn: 9 },
      { type: 'reply-done', run: 1, turn: 9, waitingFor: null },
    ]
    for (const event of stale) expect(callReducer(state, event)).toBe(state)
  })

  describe('call working state and turn errors', () => {
    it('moves from thinking or speaking to working and back to listening', () => {
      const working = callReducer(thinking(), { type: 'working', run: 1, turn: 1 })
      expect(working).toMatchObject({ phase: 'working', turn: 1, partial: '' })
      expect(callReducer(working, { type: 'working', run: 1, turn: 1 })).toBe(working)
      expect(callReducer(working, { type: 'speaking', run: 1, turn: 1 })).toMatchObject({
        phase: 'speaking',
      })
      expect(callReducer(working, { type: 'barge-in', run: 1, turn: 2 })).toMatchObject({
        phase: 'listening',
        turn: 2,
      })
      expect(
        callReducer(working, { type: 'reply-done', run: 1, turn: 1, waitingFor: null }),
      ).toMatchObject({
        phase: 'listening',
        turn: 1,
      })
      const muted = callReducer(callReducer(thinking(), { type: 'mute', run: 1, muted: true }), {
        type: 'utterance-cancelled',
        run: 1,
        turn: 1,
      })
      expect(callReducer(muted, { type: 'working', run: 1, turn: 1 })).toMatchObject({
        phase: 'working',
      })
      const otherTurn = thinking()
      expect(callReducer(otherTurn, { type: 'working', run: 1, turn: 2 })).toBe(otherTurn)
    })

    it('records a non-fatal turn error only for the active current turn and clears it on the next utterance', () => {
      const failure = { kind: 'stt-failed', error: 'engine stalled' } as const
      const failed = callReducer(thinking(), {
        type: 'turn-error',
        run: 1,
        turn: 1,
        failure,
      })
      expect(failed).toMatchObject({ phase: 'thinking', turnError: failure })
      expect(
        callReducer(failed, {
          type: 'turn-error',
          run: 1,
          turn: 2,
          failure: { kind: 'failed', error: 'x' },
        }),
      ).toBe(failed)
      expect(callReducer(failed, { type: 'end', run: 1 })).toMatchObject({ turnError: null })
      const listed = callReducer(failed, { type: 'reply-done', run: 1, turn: 1, waitingFor: null })
      expect(listed).toMatchObject({ phase: 'listening', turnError: failure })
      expect(callReducer(listed, { type: 'utterance', run: 1, turn: 2 })).toMatchObject({
        turnError: null,
      })
    })

    it('applies an older turn done waiting state without returning to listening early', () => {
      const state = callReducer(
        run(
          { type: 'start' },
          { type: 'started', run: 1 },
          { type: 'utterance', run: 1, turn: 1 },
          { type: 'end-of-speech', run: 1, turn: 1 },
          { type: 'barge-in', run: 1, turn: 2 },
        ),
        { type: 'waiting', run: 1, turn: 1, waitingFor: 'choice' },
      )
      expect(state).toMatchObject({ phase: 'listening', turn: 2, waitingFor: 'choice' })
      expect(callReducer(state, { type: 'waiting', run: 1, turn: 1, waitingFor: null })).toBe(state)
      expect(callReducer(state, { type: 'waiting', run: 1, turn: 3, waitingFor: 'draft' })).toBe(
        state,
      )
    })
  })
})
