import { FeatureMissingError } from '@chaeyn/classify-protocol'
import type { ShellExec } from '@chaeyn/classify-runner'
import { describe, expect, it } from 'vitest'
import type { ClassifyServerReach } from '../../shared/connection'
import type { RunResult } from './install'
import { connectThisMac, joinReachText, joinThisMac, type RoleDeps } from './role'

const DIR = '/Users/test/.local/share/maru-server'

type Fake = {
  reach?: ClassifyServerReach | null
  connected?: boolean
  addJoined?: (name: string) => Promise<string>
  pairCode?: string | null
  pairError?: string
  join?: RunResult
}

function fake(options: Fake = {}) {
  const calls: unknown[][] = []
  const exec: ShellExec = async (command) => {
    calls.push(['exec', command])
    return options.pairCode === null
      ? { ok: false, stdout: '', problem: 'maru: daemon is not running' }
      : { ok: true, stdout: `code: ${options.pairCode ?? 'PAIR-123'}\n` }
  }
  const deps: RoleDeps = {
    dir: DIR,
    port: 8790,
    deviceName: 'Maru (desktop)',
    exec,
    signal: new AbortController().signal,
    sleep: async () => undefined,
    server: {
      connected: () => options.connected ?? true,
      reach: () =>
        options.reach === undefined ? { kind: 'ssh', host: 'test-box', port: 8787 } : options.reach,
      addJoined: async (name) => {
        calls.push(['device.add', name])
        return options.addJoined ? options.addJoined(name) : 'JOIN-456'
      },
      revoke: async (device) => {
        calls.push(['device.revoke', device])
      },
      pairAt: async (reach, code) => {
        calls.push(['pairAt', reach, code])
        return options.pairError
          ? { ok: false, error: options.pairError }
          : { ok: true, view: { reach, status: { kind: 'connected' } } }
      },
    },
    run: async (command, args) => {
      calls.push(['run', command, ...args])
      return options.join ?? { code: 0, stdout: '', stderr: '' }
    },
    installService: async () => {
      calls.push(['service install'])
      return { ok: true }
    },
    stopService: async () => {
      calls.push(['service stop'])
    },
    computerName: async () => 'Test Mac',
  }
  return { deps, calls }
}

describe('connectThisMac', () => {
  it('pairs the app with the local server at its loopback port', async () => {
    const { deps, calls } = fake()
    expect(await connectThisMac(deps)).toEqual({ ok: true, role: 'main' })
    expect(calls.at(-1)).toEqual([
      'pairAt',
      { kind: 'address', url: 'ws://127.0.0.1:8790' },
      'PAIR-123',
    ])
  })

  it('fails when the local server gives no code', async () => {
    const { deps } = fake({ pairCode: null })
    expect(await connectThisMac(deps)).toEqual({
      ok: false,
      step: 'connect',
      reason: 'Classify Server on this Mac did not give a pairing code.',
    })
  })

  it('fails with the pairing error', async () => {
    const { deps } = fake({ pairError: 'Pairing failed with HTTP 500.' })
    expect(await connectThisMac(deps)).toEqual({
      ok: false,
      step: 'connect',
      reason: 'Pairing failed with HTTP 500.',
    })
  })
})

describe('joinThisMac', () => {
  it('asks the primary for a joined code, runs maru join, then reinstalls the service so it serves as joined', async () => {
    const { deps, calls } = fake()
    expect(await joinThisMac(deps)).toEqual({ ok: true, role: 'joined' })
    expect(calls).toEqual([
      ['device.add', 'Test Mac'],
      ['service stop'],
      ['run', `${DIR}/bin/maru`, 'join', 'ssh:test-box:8787', '--code', 'JOIN-456'],
      ['service install'],
    ])
  })

  it('passes an address reach as its origin', async () => {
    const { deps, calls } = fake({ reach: { kind: 'address', url: 'wss://classify.example.com/' } })
    await joinThisMac(deps)
    expect(calls[2]).toEqual([
      'run',
      `${DIR}/bin/maru`,
      'join',
      'wss://classify.example.com',
      '--code',
      'JOIN-456',
    ])
  })

  it('stays alone while the app is not connected to its primary', async () => {
    const { deps, calls } = fake({ connected: false })
    expect(await joinThisMac(deps)).toEqual({ ok: true, role: 'alone' })
    expect(calls).toEqual([])
  })

  it('stays alone when the primary cannot add a joined device', async () => {
    const { deps, calls } = fake({
      addJoined: () =>
        Promise.reject(new FeatureMissingError({ side: 'server', feature: 'device.add' })),
    })
    expect(await joinThisMac(deps)).toEqual({ ok: true, role: 'alone' })
    expect(calls.some((call) => call[0] === 'run')).toBe(false)
  })

  it('fails with the refusal of maru join and does not reinstall the service', async () => {
    const { deps, calls } = fake({
      join: {
        code: 1,
        stdout: '',
        stderr:
          'maru: This Mac holds conversations. Move the main device in Settings → Devices instead.\n',
      },
    })
    expect(await joinThisMac(deps)).toEqual({
      ok: false,
      step: 'join',
      reason: 'This Mac holds conversations. Move the main device in Settings → Devices instead.',
    })
    expect(calls.some((call) => call[0] === 'service install')).toBe(false)
  })
})

describe('joinReachText', () => {
  it.each<[ClassifyServerReach, string]>([
    [{ kind: 'ssh', host: 'test-box', port: 8787 }, 'ssh:test-box:8787'],
    [{ kind: 'address', url: 'ws://192.0.2.10:8787' }, 'ws://192.0.2.10:8787'],
    [{ kind: 'address', url: 'wss://classify.example.com/socket' }, 'wss://classify.example.com'],
  ])('%j is %s', (reach, text) => {
    expect(joinReachText(reach)).toBe(text)
  })
})
