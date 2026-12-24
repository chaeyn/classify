import { describe, expect, it } from 'vitest'
import { diagnosticsReport, type DiagnosticsInput } from './diagnostics'

const CF_SECRET = 'synthetic-access-secret-abcdef'

const input = (extra: Partial<DiagnosticsInput> = {}): DiagnosticsInput => ({
  app: {
    version: '0.1.0',
    build: 'abc1234def56',
    platform: 'darwin',
    arch: 'arm64',
    electron: '45.3.2',
  },
  userData: '/Users/test-person/Library/Application Support/Maru',
  home: '/Users/test-person',
  migration: { from: null, copied: [] },
  hasCfAccess: true,
  device: { id: 'a1b2c3d4e5f6', persistent: true, unsavedReason: null },
  server: {
    reach: { kind: 'address', url: 'wss://classify.example.com' },
    status: { kind: 'reconnecting', retryInMs: 1000, reason: 'getaddrinfo ENOTFOUND' },
  },
  logTail: [`2026-11-15T12:00:00.000Z INFO  [connection] secret ${CF_SECRET}`],
  secrets: [CF_SECRET],
  ...extra,
})

describe('diagnosticsReport', () => {
  it('states the build, the paired server, its status, and the device', () => {
    const text = diagnosticsReport(input())
    expect(text).toContain('Classify 0.1.0 (build abc1234def56) on darwin-arm64, Electron 45.3.2')
    expect(text).toContain('data folder: ~/Library/Application Support/Maru')
    expect(text).toContain('classify server: wss://classify.example.com')
    expect(text).toContain('status: reconnecting: getaddrinfo ENOTFOUND')
    expect(text).toContain('cloudflare access set: yes')
    expect(text).toContain('device: a1b2c3d4, saved: yes')
  })

  it('never contains a secret or the home folder', () => {
    const text = diagnosticsReport(input())
    expect(text).not.toContain(CF_SECRET)
    expect(text).not.toContain('/Users/test-person')
  })

  it('reports an unpaired device and why its identity is unsaved', () => {
    const text = diagnosticsReport(
      input({
        server: { reach: null, status: { kind: 'off' } },
        device: {
          id: 'a1b2c3d4e5f6',
          persistent: false,
          unsavedReason: 'secure storage did not answer within 10 s',
        },
      }),
    )
    expect(text).toContain('classify server: none')
    expect(text).toContain('status: not paired')
    expect(text).toContain('saved: no (secure storage did not answer within 10 s)')
  })
})
