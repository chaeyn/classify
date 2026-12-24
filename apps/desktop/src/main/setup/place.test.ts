import type { ShellExec } from '@chaeyn/classify-runner'
import { describe, expect, it, vi } from 'vitest'
import type { ClassifyServerReach } from '../../shared/connection'
import type { PlaceEvent } from '../../shared/setup'
import {
  parsePlaceProbe,
  PLACE_PROBE_SCRIPT,
  placeBlockers,
  runPlace,
  sshConfigHosts,
  type PlaceDeps,
} from './place'
import { SERVER_INSTALL_ARGS, type InstallRun } from './server-install'

const READY = [
  'os Linux',
  'node 24.1.0',
  'npm yes',
  'tmux tmux 3.4',
  'free 52428800',
  'config {"port":8790}',
  'linger yes',
].join('\n')

type FakeHost = {
  installed: boolean
  probe: string
  pairCodes: (string | null)[]
}

function fakeHost(overrides: Partial<FakeHost> = {}) {
  const state: FakeHost = { installed: false, probe: READY, pairCodes: ['code-1'], ...overrides }
  const exec = vi.fn<ShellExec>(async (command) => {
    if (command === PLACE_PROBE_SCRIPT) {
      const server = state.installed ? '\nserver release v0.9.0' : ''
      return { ok: true, stdout: `${state.probe}${server}\n` }
    }
    if (command.includes('device pair')) {
      const code = state.pairCodes.length > 1 ? state.pairCodes.shift() : state.pairCodes[0]
      return code
        ? { ok: true, stdout: `code: ${code}\n` }
        : { ok: false, problem: 'no socket', stdout: '' }
    }
    return { ok: false, problem: `unexpected ${command}`, stdout: '' }
  })
  const run = vi.fn<InstallRun>(async (_script, _args, onLine) => {
    onLine('classify install: done (server)')
    state.installed = true
    return { exitCode: 0, stderr: '' }
  })
  return { state, exec, run }
}

function deps(host: ReturnType<typeof fakeHost> | null, pairOk = true) {
  const events: PlaceEvent[] = []
  const pairAt = vi.fn(async (reach: ClassifyServerReach, _code: string) =>
    pairOk
      ? { ok: true as const, view: { reach, status: { kind: 'connected' as const } } }
      : { ok: false as const, error: 'The pairing code is unknown, used, or expired.' },
  )
  const value: PlaceDeps = {
    host: host
      ? {
          label: 'test-box',
          exec: host.exec,
          run: host.run,
          reach: (port) => ({ kind: 'ssh', host: 'test-box', port }),
        }
      : null,
    script: async () => '#!/bin/sh\n',
    pairAt,
    deviceName: 'Maru (desktop)',
    emit: (event) => events.push(event),
    signal: new AbortController().signal,
    sleep: async () => undefined,
  }
  return { value, events, pairAt }
}

const stagesRun = (events: PlaceEvent[]) =>
  events.flatMap((event) => (event.kind === 'stage' ? [event.stage] : []))
const notes = (events: PlaceEvent[]) =>
  events.flatMap((event) => (event.kind === 'note' ? [event.text] : []))

describe('parsePlaceProbe and placeBlockers', () => {
  it('reads a ready host with its configured port', () => {
    const probe = parsePlaceProbe(READY)
    expect(probe).toMatchObject({ os: 'Linux', node: '24.1.0', tmux: '3.4', port: 8790 })
    expect(placeBlockers(probe)).toEqual([])
  })

  it('names every missing or old tool, an unknown OS, and a full disk', () => {
    const probe = parsePlaceProbe('os FreeBSD\nnode 20.11.1\ntmux tmux 3.1c\nfree 1000\n')
    expect(probe.port).toBe(8787)
    expect(placeBlockers(probe)).toEqual([
      'Classify Server runs on Linux or macOS, not FreeBSD.',
      'Node is 20.11.1; Classify Server needs 24 or newer.',
      'npm is not installed.',
      'tmux is 3.1c; Classify Server needs 3.2 or newer.',
      'Less than 1 GB is free in the home folder.',
    ])
  })

  it('does not check the disk when Classify Server is already there', () => {
    const probe = parsePlaceProbe(`${READY}\nfree 1000\nserver release v0.9.0`)
    expect(probe.server).toBe('release v0.9.0')
    expect(placeBlockers(probe)).toEqual([])
  })
})

describe('runPlace', () => {
  it('installs, starts, and pairs an ssh host through its configured port', async () => {
    const host = fakeHost()
    const t = deps(host)
    expect(await runPlace({ kind: 'ssh', host: 'test-box' }, 'check', t.value)).toEqual({
      kind: 'connected',
    })
    expect(stagesRun(t.events)).toEqual(['check', 'install', 'start', 'connect'])
    expect(host.run).toHaveBeenCalledWith(
      '#!/bin/sh\n',
      SERVER_INSTALL_ARGS,
      expect.any(Function),
      t.value.signal,
    )
    expect(t.pairAt).toHaveBeenCalledWith({ kind: 'ssh', host: 'test-box', port: 8790 }, 'code-1')
  })

  it('pairs a host that already runs Classify Server with no install and no typed code', async () => {
    const host = fakeHost({ installed: true })
    const t = deps(host)
    expect(await runPlace({ kind: 'ssh', host: 'test-box' }, 'check', t.value)).toEqual({
      kind: 'connected',
    })
    expect(host.run).not.toHaveBeenCalled()
    expect(notes(t.events)).toEqual(['test-box already runs Classify. This app will pair with it.'])
    expect(t.pairAt).toHaveBeenCalledWith({ kind: 'ssh', host: 'test-box', port: 8790 }, 'code-1')
  })

  it('warns, without stopping, when the Linux service stops at sign-out', async () => {
    const host = fakeHost({ probe: READY.replace('linger yes', 'linger no') })
    const t = deps(host)
    expect((await runPlace({ kind: 'ssh', host: 'test-box' }, 'check', t.value)).kind).toBe(
      'connected',
    )
    expect(notes(t.events)[0]).toMatch(/sudo loginctl enable-linger \$USER$/)
  })

  it('sends a Mac without Classify Server to the Maru app instead of installing', async () => {
    const host = fakeHost({ probe: 'os Darwin\nfree 52428800\n' })
    const t = deps(host)
    expect(await runPlace({ kind: 'ssh', host: 'test-box' }, 'check', t.value)).toEqual({
      kind: 'failed',
      stage: 'check',
      reason: 'test-box is a Mac. Install the Classify app there; it runs Classify Server.',
    })
    expect(host.run).not.toHaveBeenCalled()
  })

  it('pairs a Mac that already runs Classify Server as before', async () => {
    const host = fakeHost({ probe: READY.replace('os Linux', 'os Darwin'), installed: true })
    const t = deps(host)
    expect(await runPlace({ kind: 'ssh', host: 'test-box' }, 'check', t.value)).toEqual({
      kind: 'connected',
    })
    expect(host.run).not.toHaveBeenCalled()
  })

  it('stops at Check with the blockers', async () => {
    const t = deps(fakeHost({ probe: 'os Linux\nnpm yes\ntmux tmux 3.4\n' }))
    expect(await runPlace({ kind: 'ssh', host: 'test-box' }, 'check', t.value)).toEqual({
      kind: 'failed',
      stage: 'check',
      reason: 'Node 24 or newer is not installed.',
    })
    expect(stagesRun(t.events)).toEqual(['check'])
  })

  it('shows the installer reason, and a retry from Install skips Check', async () => {
    const host = fakeHost()
    host.run.mockResolvedValueOnce({
      exitCode: 1,
      stderr: 'classify install: npm install failed; see the lines above\n',
    })
    const t = deps(host)
    expect(await runPlace({ kind: 'ssh', host: 'test-box' }, 'check', t.value)).toEqual({
      kind: 'failed',
      stage: 'install',
      reason: 'npm install failed; see the lines above',
    })
    const retry = deps(host)
    expect((await runPlace({ kind: 'ssh', host: 'test-box' }, 'install', retry.value)).kind).toBe(
      'connected',
    )
    expect(stagesRun(retry.events)).toEqual(['install', 'start', 'connect'])
  })

  it('fails Start when the server does not answer', async () => {
    const t = deps(fakeHost({ installed: true, pairCodes: [null] }))
    expect(await runPlace({ kind: 'ssh', host: 'test-box' }, 'check', t.value)).toMatchObject({
      kind: 'failed',
      stage: 'start',
    })
  })

  it('gets a new pairing code when Connect is tried again', async () => {
    const host = fakeHost({ installed: true, pairCodes: ['code-1', 'code-2'] })
    const failing = deps(host, false)
    expect(await runPlace({ kind: 'ssh', host: 'test-box' }, 'check', failing.value)).toEqual({
      kind: 'failed',
      stage: 'connect',
      reason: 'The pairing code is unknown, used, or expired.',
    })
    const retry = deps(host)
    expect(await runPlace({ kind: 'ssh', host: 'test-box' }, 'connect', retry.value)).toEqual({
      kind: 'connected',
    })
    expect(retry.pairAt).toHaveBeenCalledWith(expect.anything(), 'code-2')
  })

  it('pairs with an address and a code in two stages', async () => {
    const t = deps(null)
    const place = { kind: 'address', url: 'wss://classify.example.com', code: 'test-code' } as const
    expect(await runPlace(place, 'check', t.value)).toEqual({ kind: 'connected' })
    expect(stagesRun(t.events)).toEqual(['check', 'connect'])
    expect(t.pairAt).toHaveBeenCalledWith(
      { kind: 'address', url: 'wss://classify.example.com' },
      'test-code',
    )
    expect(
      await runPlace({ ...place, url: 'https://classify.example.com' }, 'check', deps(null).value),
    ).toEqual({
      kind: 'failed',
      stage: 'check',
      reason: 'The Classify Server address must start with ws:// or wss://.',
    })
  })

  it('stops when cancelled', async () => {
    const controller = new AbortController()
    const host = fakeHost()
    host.run.mockImplementationOnce(async () => {
      controller.abort()
      return { exitCode: null, stderr: '' }
    })
    const t = deps(host)
    const outcome = await runPlace({ kind: 'ssh', host: 'test-box' }, 'check', {
      ...t.value,
      signal: controller.signal,
    })
    expect(outcome).toEqual({ kind: 'cancelled' })
    expect(t.pairAt).not.toHaveBeenCalled()
  })
})

describe('sshConfigHosts', () => {
  it('lists Host aliases and skips patterns', () => {
    expect(
      sshConfigHosts(
        'Host test-box other-box\n  HostName example.com\nhost *.example.com !skip\nHost *\n',
      ),
    ).toEqual(['test-box', 'other-box'])
  })
})
