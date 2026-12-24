import { describe, expect, it } from 'vitest'
import { pathLabel } from './connection'

describe('pathLabel', () => {
  it('labels direct and relay paths with their RTT', () => {
    expect(pathLabel({ kind: 'direct', rtt: 12 })).toBe('Direct, 12 ms')
    expect(pathLabel({ kind: 'relay', rtt: 48 })).toBe('Relay, 48 ms')
  })

  it('labels legacy reaches, including a Tailscale address', () => {
    expect(pathLabel({ kind: 'address', url: 'wss://100.101.102.103:8787', rtt: 20 })).toBe(
      'Tailscale address, 20 ms',
    )
    expect(pathLabel({ kind: 'address', url: 'wss://classify.example.com', rtt: 20 })).toBe(
      'Address, 20 ms',
    )
    expect(pathLabel({ kind: 'ssh', host: 'test-box', port: 8787, rtt: null })).toBe('SSH')
  })
})
