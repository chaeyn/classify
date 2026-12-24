import { describe, expect, it } from 'vitest'
import {
  planMacServer,
  versionOfLine,
  type AppPairing,
  type InstalledServer,
  type JoinState,
  type MacServerFacts,
} from './plan'

const B = '0.4.0'

function on(patch: Partial<Extract<MacServerFacts, { kind: 'on' }>> = {}): MacServerFacts {
  return {
    kind: 'on',
    bundled: B,
    installed: { kind: 'none' },
    leftover: false,
    pairing: 'this-mac',
    join: 'none',
    ...patch,
  }
}

const byApp = (version: string | null, agent = true): InstalledServer => ({
  kind: 'present',
  by: 'app',
  version,
  agent,
})

const byScript = (version: string | null, agent = true): InstalledServer => ({
  kind: 'present',
  by: 'script',
  version,
  agent,
})

describe('planMacServer install step', () => {
  it.each([
    ['nothing installed', { kind: 'none' } as const, [{ step: 'copy' }, { step: 'start' }], null],
    ['the app install at B with its LaunchAgent', byApp(B), [], null],
    ['the app install at B without its LaunchAgent', byApp(B, false), [{ step: 'start' }], null],
    ['an older app install', byApp('0.3.9'), [{ step: 'swap', restart: 'kickstart' }], null],
    [
      'an older app install without its LaunchAgent',
      byApp('0.3.9', false),
      [{ step: 'swap', restart: 'start' }],
      null,
    ],
    ['an older install.sh server', byScript('0.3.9'), [{ step: 'swap', restart: 'start' }], null],
    ['an install.sh server at B', byScript(B), [{ step: 'swap', restart: 'start' }], null],
    ['a Beta app install newer than the app', byApp('0.4.1-beta.2'), [], '0.4.1-beta.2'],
    ['a Beta install.sh server newer than the app', byScript('0.5.0-beta.1'), [], '0.5.0-beta.1'],
    [
      'an app install with an unreadable version',
      byApp(null),
      [{ step: 'swap', restart: 'kickstart' }],
      null,
    ],
    [
      'an install.sh server with an unreadable version',
      byScript(null),
      [{ step: 'swap', restart: 'start' }],
      null,
    ],
  ])('plans %s', (_name, installed, steps, newer) => {
    expect(planMacServer(on({ installed }))).toEqual({
      kind: 'run',
      bundled: B,
      steps,
      newer,
      role: 'main',
    })
  })

  it('treats a stable release above a Beta of the same version as newer than the Beta', () => {
    const plan = planMacServer(on({ bundled: '0.4.0-beta.3', installed: byApp('0.4.0') }))
    expect(plan).toMatchObject({ steps: [], newer: '0.4.0' })
  })
})

describe('planMacServer role step', () => {
  it.each<[AppPairing, JoinState, string]>([
    ['none', 'none', 'connect'],
    ['this-mac', 'none', 'main'],
    ['this-mac', 'other-primary', 'main'],
    ['other', 'this-primary', 'joined'],
    ['other', 'none', 'join'],
    ['other', 'other-primary', 'join'],
    ['none', 'other-primary', 'joined'],
  ])('pairing %s with join %s is %s', (pairing, join, role) => {
    expect(planMacServer(on({ installed: byApp(B), pairing, join }))).toMatchObject({ role })
  })
})

describe('planMacServer guards', () => {
  it('stops before any install step when device.key does not match join.json', () => {
    expect(
      planMacServer(on({ installed: byApp('0.3.0'), pairing: 'other', join: 'mismatch' })),
    ).toEqual({
      kind: 'mismatch',
      bundled: B,
    })
  })

  it('does nothing when the switch is off', () => {
    expect(planMacServer({ kind: 'off' })).toEqual({ kind: 'off' })
  })

  it('does nothing on an unsupported build', () => {
    expect(planMacServer({ kind: 'unsupported' })).toEqual({ kind: 'unsupported' })
  })

  it('recovers a leftover app.next or app.previous before anything else', () => {
    expect(planMacServer(on({ leftover: true, installed: byApp('0.3.9') }))).toEqual({
      kind: 'recover',
    })
  })
})

describe('versionOfLine', () => {
  it.each([
    ['release v0.4.0', '0.4.0'],
    ['release v20261204.1.0\n', '20261204.1.0'],
    ['beta 0.4.1-beta.2 (commit 0123abc)', '0.4.1-beta.2'],
    ['local source /tmp/classify', null],
    ['release vnext', null],
    ['', null],
  ])('reads %j as %j', (line, version) => {
    expect(versionOfLine(line)).toBe(version)
  })
})
