import type { ShellExec } from '@chaeyn/classify-runner'
import { describe, expect, it, vi } from 'vitest'
import {
  installFailureReason,
  installClassifyServer,
  localInstallRun,
  CLASSIFY_SERVER_LOCAL_URL,
  parsePairCode,
  parseServerProbe,
  SERVER_INSTALL_ARGS,
  SERVER_PROBE_SCRIPT,
  type InstallRun,
  type ServerInstallDeps,
} from './server-install'

const SCRIPT = '#!/bin/sh\necho test-installer\n'

function exec(installed: { value: boolean }, pairOutput = 'code: test-code\nexpires: soon\n') {
  return vi.fn<ShellExec>(async (command) => {
    if (command === SERVER_PROBE_SCRIPT) {
      return { ok: true, stdout: installed.value ? 'installed\nrelease v0.9.0\n' : '' }
    }
    if (command.includes('device pair')) return { ok: true, stdout: pairOutput }
    return { ok: false, problem: `unexpected ${command}`, stdout: '' }
  })
}

function deps(overrides: Partial<ServerInstallDeps> & { installed?: boolean } = {}) {
  const installed = { value: overrides.installed ?? false }
  const lines: string[] = []
  const run = vi.fn<InstallRun>(async (_script, _args, onLine) => {
    onLine('classify install: target=server os=Darwin arch=arm64 source=release v0.9.0')
    onLine('classify install: done (server)')
    installed.value = true
    return { exitCode: 0, stderr: '' }
  })
  const pair = vi.fn<ServerInstallDeps['pair']>(async (input) => ({
    ok: true,
    view: { reach: { kind: 'address', url: input.url }, status: { kind: 'off' } },
  }))
  const base: ServerInstallDeps = {
    target: { label: 'This Mac', local: true, exec: exec(installed), run },
    script: async () => SCRIPT,
    paired: () => null,
    pair,
    deviceName: 'Maru (desktop)',
    onLine: (line) => lines.push(line),
    signal: new AbortController().signal,
    sleep: async () => undefined,
  }
  return { deps: { ...base, ...overrides }, run, pair, lines }
}

describe('installClassifyServer', () => {
  it('runs the shipped script with --server, streams its lines, and pairs over loopback', async () => {
    const t = deps()
    const outcome = await installClassifyServer(t.deps)
    expect(outcome).toEqual({ kind: 'paired', url: CLASSIFY_SERVER_LOCAL_URL, installed: true })
    expect(t.run).toHaveBeenCalledWith(
      SCRIPT,
      SERVER_INSTALL_ARGS,
      expect.any(Function),
      t.deps.signal,
    )
    expect(SERVER_INSTALL_ARGS).toContain('--server')
    expect(t.lines).toContain('classify install: done (server)')
    expect(t.pair).toHaveBeenCalledWith({ url: CLASSIFY_SERVER_LOCAL_URL, code: 'test-code' })
  })

  it('shows the script error when the install fails', async () => {
    const run = vi.fn<InstallRun>(async () => ({
      exitCode: 1,
      stderr:
        'classify install: target=server\nclassify install: Classify Server needs Node 24 or newer; /usr/bin/node is 20.1.0. Upgrade Node and re-run.\n',
    }))
    const t = deps()
    const outcome = await installClassifyServer({ ...t.deps, target: { ...t.deps.target, run } })
    expect(outcome).toEqual({
      kind: 'failed',
      reason:
        'Classify Server needs Node 24 or newer; /usr/bin/node is 20.1.0. Upgrade Node and re-run.',
    })
    expect(t.pair).not.toHaveBeenCalled()
  })

  it('skips the script when Classify Server is already installed and still pairs', async () => {
    const t = deps({ installed: true })
    const outcome = await installClassifyServer(t.deps)
    expect(outcome).toEqual({ kind: 'paired', url: CLASSIFY_SERVER_LOCAL_URL, installed: false })
    expect(t.run).not.toHaveBeenCalled()
    expect(t.lines[0]).toBe('Classify Server is already installed on This Mac (release v0.9.0).')
  })

  it('does not pair again when this computer is already paired', async () => {
    const t = deps({ installed: true, paired: () => 'wss://classify.example.com' })
    const outcome = await installClassifyServer(t.deps)
    expect(outcome).toEqual({
      kind: 'already-paired',
      url: 'wss://classify.example.com',
      installed: false,
    })
    expect(t.pair).not.toHaveBeenCalled()
  })

  it('reports cancelled when the install is stopped', async () => {
    const controller = new AbortController()
    const run = vi.fn<InstallRun>(async () => {
      controller.abort()
      return { exitCode: 143, stderr: 'Terminated\n' }
    })
    const t = deps()
    const outcome = await installClassifyServer({
      ...t.deps,
      signal: controller.signal,
      target: { ...t.deps.target, run },
    })
    expect(outcome).toEqual({ kind: 'cancelled' })
    expect(t.pair).not.toHaveBeenCalled()
  })

  it('installs on an ssh host without pairing over its loopback', async () => {
    const t = deps()
    const outcome = await installClassifyServer({
      ...t.deps,
      target: { ...t.deps.target, label: 'test-box', local: false },
    })
    expect(outcome).toEqual({ kind: 'installed-remote', label: 'test-box', installed: true })
    expect(t.pair).not.toHaveBeenCalled()
  })

  it('fails without running anything when the build has no installer script', async () => {
    const t = deps({ script: async () => null })
    const outcome = await installClassifyServer(t.deps)
    expect(outcome).toEqual({
      kind: 'failed',
      reason: 'This build of Classify does not include the installer script.',
    })
    expect(t.run).not.toHaveBeenCalled()
  })

  it('names pairing as the failed step when the server does not give a code', async () => {
    const installed = { value: true }
    const t = deps({ installed: true })
    const outcome = await installClassifyServer({
      ...t.deps,
      target: { ...t.deps.target, exec: exec(installed, 'error: daemon not running\n') },
    })
    expect(outcome.kind).toBe('failed')
    expect(outcome.kind === 'failed' && outcome.reason).toContain('did not give a pairing code')
    expect(t.pair).not.toHaveBeenCalled()
  })
})

describe('server install parsing', () => {
  it('reads the probe and the pairing code', () => {
    expect(parseServerProbe('')).toEqual({ installed: false, version: null })
    expect(parseServerProbe('installed\nrelease v0.9.0\n')).toEqual({
      installed: true,
      version: 'release v0.9.0',
    })
    expect(parsePairCode('code: abc-123\nexpires: 2026-01-01\n')).toBe('abc-123')
    expect(parsePairCode('nothing')).toBeNull()
  })

  it('falls back to the last stderr line, then the exit code', () => {
    expect(installFailureReason('npm ERR! boom\n', 1, 'This Mac')).toBe('npm ERR! boom')
    expect(installFailureReason('', 2, 'test-box')).toBe(
      'The installer stopped on test-box (exit 2).',
    )
  })
})

describe('localInstallRun', () => {
  it('passes the flags to the script on stdin and streams stdout and stderr lines', async () => {
    const lines: string[] = []
    const result = await localInstallRun(process.env)(
      'echo "args: $*"\necho "classify install: stand-in failure" >&2\nexit 3\n',
      SERVER_INSTALL_ARGS,
      (line) => lines.push(line),
      new AbortController().signal,
    )
    expect(result.exitCode).toBe(3)
    expect(lines).toEqual(['args: --server --service', 'classify install: stand-in failure'])
    expect(installFailureReason(result.stderr, result.exitCode, 'This Mac')).toBe(
      'stand-in failure',
    )
  })

  it('stops the script when the signal aborts', async () => {
    const controller = new AbortController()
    const started = Date.now()
    const result = await localInstallRun(process.env)(
      'echo started\nsleep 30\n',
      [],
      () => controller.abort(),
      controller.signal,
    )
    expect(result.exitCode).not.toBe(0)
    expect(Date.now() - started).toBeLessThan(10_000)
  })
})
