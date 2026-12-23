import { ATTACHMENT_MAX_BYTES } from '@chaeyn/classify-protocol'
import { describe, expect, it } from 'vitest'
import { formatBytes } from './format'

describe('formatBytes', () => {
  it('shows bytes, kilobytes, megabytes, and gigabytes', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2 KB')
    expect(formatBytes(900 * 1024 * 1024)).toBe('900.0 MB')
    expect(formatBytes(ATTACHMENT_MAX_BYTES)).toBe('1.0 GB')
  })
})
