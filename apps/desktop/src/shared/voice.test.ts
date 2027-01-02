import { describe, expect, it } from 'vitest'
import { parseVoiceCallOpenInput } from './voice'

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
