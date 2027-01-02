import { describe, expect, it } from 'vitest'
import { CALL_IDLE, type CallState } from '../callMachine'
import { callAgentId, callElapsedMs, callView, formatCallElapsed } from './callView'

function active(overrides: Partial<CallState> = {}): CallState {
  return { ...CALL_IDLE, run: 1, phase: 'listening', startedAt: 1_000, ...overrides }
}

describe('call timer', () => {
  it('formats the elapsed time as m:ss with total minutes', () => {
    expect(formatCallElapsed(0)).toBe('0:00')
    expect(formatCallElapsed(18_000)).toBe('0:18')
    expect(formatCallElapsed(65_400)).toBe('1:05')
    expect(formatCallElapsed(3_600_000)).toBe('60:00')
  })

  it('measures elapsed time from the call start only while the call is live', () => {
    expect(callElapsedMs(active({ startedAt: 1_000 }), 19_000)).toBe(18_000)
    expect(callElapsedMs(active({ startedAt: 5_000 }), 4_000)).toBe(0)
    expect(callElapsedMs(active({ startedAt: undefined }), 19_000)).toBe(0)
    expect(callElapsedMs(CALL_IDLE, 19_000)).toBe(0)
    expect(callElapsedMs({ ...CALL_IDLE, failure: { kind: 'outdated' } }, 19_000)).toBe(0)
  })
})

describe('call phase mapping', () => {
  it('maps idle and failed calls to no active waveform or timer', () => {
    expect(callView(CALL_IDLE)).toEqual({
      kind: 'idle',
      botActive: false,
      userActive: false,
      timerVisible: false,
      messaged: false,
    })
    expect(callView({ ...CALL_IDLE, failure: { kind: 'outdated' } })).toEqual({
      kind: 'failed',
      botActive: false,
      userActive: false,
      timerVisible: false,
      messaged: false,
    })
  })

  it('maps each active phase to its waveform, timer, and messaged step', () => {
    expect(callView(active({ phase: 'starting' }))).toEqual({
      kind: 'starting',
      botActive: false,
      userActive: false,
      timerVisible: true,
      messaged: false,
    })
    expect(callView(active({ phase: 'listening' }))).toEqual({
      kind: 'listening',
      botActive: false,
      userActive: true,
      timerVisible: true,
      messaged: false,
    })
    expect(callView(active({ phase: 'thinking' }))).toEqual({
      kind: 'thinking',
      botActive: true,
      userActive: false,
      timerVisible: true,
      messaged: false,
    })
    expect(callView(active({ phase: 'speaking' }))).toEqual({
      kind: 'speaking',
      botActive: true,
      userActive: false,
      timerVisible: true,
      messaged: false,
    })
    expect(callView(active({ phase: 'working' }))).toEqual({
      kind: 'working',
      botActive: true,
      userActive: false,
      timerVisible: true,
      messaged: true,
    })
  })

  it('maps muting while listening to the muted phase and stills both waveforms', () => {
    expect(callView(active({ phase: 'listening', muted: true }))).toEqual({
      kind: 'muted',
      botActive: false,
      userActive: false,
      timerVisible: true,
      messaged: false,
    })
    expect(callView(active({ phase: 'speaking', muted: true }))).toEqual({
      kind: 'speaking',
      botActive: true,
      userActive: false,
      timerVisible: true,
      messaged: false,
    })
  })

  it('reads the bot id from a main or team session key', () => {
    expect(callAgentId('agent:chief:main')).toBe('chief')
    expect(callAgentId('agent:team-bot:main')).toBe('team-bot')
    expect(callAgentId('agent:chief:group-conv-launch-desk')).toBe('chief')
    expect(callAgentId('agent:lead:group-desk')).toBe('lead')
    expect(callAgentId('agent:trends:seat-conv-release-desk')).toBeNull()
    expect(callAgentId('team:ops')).toBeNull()
    expect(callAgentId(null)).toBeNull()
  })
})
