import { supportsAppOnlyTerminal, TERMINAL_APP_ONLY_FEATURE } from '@chaeyn/classify-protocol'
import { describe, expect, it } from 'vitest'
import { serverAllowsTerminalApp } from './terminal-app'

describe('terminal-app-only server gate', () => {
  it('allows a connected server whose feature list includes terminal-app-only', () => {
    expect(
      serverAllowsTerminalApp({
        kind: 'connected',
        features: ['hello', 'terminal.new', TERMINAL_APP_ONLY_FEATURE],
      }),
    ).toBe(true)
  })

  it('does not allow an old server, an absent feature list, or a disconnected server', () => {
    expect(serverAllowsTerminalApp({ kind: 'connected', features: ['terminal.new'] })).toBe(false)
    expect(serverAllowsTerminalApp({ kind: 'connected' })).toBe(false)
    expect(serverAllowsTerminalApp({ kind: 'off' })).toBe(false)
    expect(serverAllowsTerminalApp({ kind: 'connecting' })).toBe(false)
    expect(
      serverAllowsTerminalApp({ kind: 'reconnecting', retryInMs: 1000, reason: 'dropped' }),
    ).toBe(false)
    expect(serverAllowsTerminalApp({ kind: 'refused', code: 'revoked', reason: 'revoked' })).toBe(
      false,
    )
  })

  it('treats null, undefined, and terminal.new-only feature lists as unsupported', () => {
    expect(supportsAppOnlyTerminal(null)).toBe(false)
    expect(supportsAppOnlyTerminal(undefined)).toBe(false)
    expect(supportsAppOnlyTerminal(['terminal.new'])).toBe(false)
    expect(supportsAppOnlyTerminal(['terminal.new', TERMINAL_APP_ONLY_FEATURE])).toBe(true)
  })
})
