import { describe, expect, it } from 'vitest'
import { isExternalWebUrl } from './external-link'

describe('isExternalWebUrl', () => {
  it('opens https and plain http links, such as a Tailscale address', () => {
    expect(isExternalWebUrl('https://example.com/a')).toBe(true)
    expect(isExternalWebUrl('http://100.103.43.50:6006')).toBe(true)
  })

  it('refuses other schemes and text that is not a URL', () => {
    expect(isExternalWebUrl('file:///etc/passwd')).toBe(false)
    expect(isExternalWebUrl('javascript:alert(1)')).toBe(false)
    expect(isExternalWebUrl('classify://connect/google')).toBe(false)
    expect(isExternalWebUrl('maru://connect/google')).toBe(false)
    expect(isExternalWebUrl('not a url')).toBe(false)
  })
})
