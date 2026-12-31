import { describe, expect, it } from 'vitest'
import { sendLatencyFromEnv } from '../shared/send-latency'

describe('send latency flag', () => {
  it('is off by default and on only with CLASSIFY_SEND_LATENCY=1', () => {
    expect(sendLatencyFromEnv({})).toBe(false)
    expect(sendLatencyFromEnv({ CLASSIFY_SEND_LATENCY: '0' })).toBe(false)
    expect(sendLatencyFromEnv({ CLASSIFY_SEND_LATENCY: 'true' })).toBe(false)
    expect(sendLatencyFromEnv({ CLASSIFY_SEND_LATENCY: '1' })).toBe(true)
  })
})
