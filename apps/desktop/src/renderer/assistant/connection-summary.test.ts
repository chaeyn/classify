import { describe, expect, it } from 'vitest'
import { serverOfflineSummary } from './connection'

describe('serverOfflineSummary', () => {
  it('leads with the release sentence when the versions disagree', () => {
    const summary = serverOfflineSummary({
      kind: 'refused',
      code: 'version_mismatch',
      reason: 'Update Classify Server to 0.1.0 or newer. This server is 0.0.9.',
    })
    expect(summary).toEqual({
      tone: 'error',
      text: 'Update Classify Server to 0.1.0 or newer. This server is 0.0.9.',
    })
  })

  it('keeps the device refusal for every other refusal', () => {
    const summary = serverOfflineSummary({
      kind: 'refused',
      code: 'revoked',
      reason: 'This device was revoked on the server. Pair it again to reconnect.',
    })
    expect(summary?.text).toBe('Classify Server refused this device.')
  })
})
