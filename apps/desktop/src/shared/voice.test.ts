import { describe, expect, it } from 'vitest'
import {
  parseVoiceCallOpenInput,
  supportsVoiceCallTeam,
  VOICE_CALL_TEAM_FEATURE,
} from './voice'

describe('voice call open input', () => {
  it('keeps the default input unchanged when mode is omitted', () => {
    expect(parseVoiceCallOpenInput({ session: 'session-1', sessionKey: 'agent:bot:main' })).toEqual(
      { session: 'session-1', sessionKey: 'agent:bot:main' },
    )
  })

  it('accepts the default and duplex modes', () => {
    expect(
      parseVoiceCallOpenInput({
        session: 'session-1',
        sessionKey: 'agent:bot:main',
        mode: 'default',
      }),
    ).toEqual({ session: 'session-1', sessionKey: 'agent:bot:main', mode: 'default' })
    expect(
      parseVoiceCallOpenInput({
        session: 'session-1',
        sessionKey: 'agent:bot:main',
        mode: 'duplex',
      }),
    ).toEqual({ session: 'session-1', sessionKey: 'agent:bot:main', mode: 'duplex' })
  })

  it('rejects an unknown mode', () => {
    expect(
      parseVoiceCallOpenInput({
        session: 'session-1',
        sessionKey: 'agent:bot:main',
        mode: 'fast',
      }),
    ).toBeNull()
  })
})

describe('voice call team feature', () => {
  it('requires the server feature list to include the team call feature', () => {
    expect(VOICE_CALL_TEAM_FEATURE).toBe('voice-call-team')
    expect(supportsVoiceCallTeam([VOICE_CALL_TEAM_FEATURE])).toBe(true)
    expect(supportsVoiceCallTeam(['voice-call'])).toBe(false)
    expect(supportsVoiceCallTeam([])).toBe(false)
    expect(supportsVoiceCallTeam(undefined)).toBe(false)
    expect(supportsVoiceCallTeam(null)).toBe(false)
  })
})
