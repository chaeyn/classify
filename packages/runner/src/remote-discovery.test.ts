import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { discoveryScript, parseDiscovery, remotePath } from './remote-discovery.js'
import { writeRun } from './test-support.js'
import { screenLastLine } from './tty-log.js'

let home: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'classify-remote-'))
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

const which = (tool: string) =>
  new Promise<string>((resolve, reject) => {
    execFile('sh', ['-c', `command -v ${tool}`], (error, stdout) => {
      if (error) reject(error instanceof Error ? error : new Error(error.message))
      else resolve(stdout.trim())
    })
  })


async function runScript(script: string, windows: string | null, screen = ''): Promise<string> {
  const bin = join(home, 'bin')
  await mkdir(bin, { recursive: true })
  for (const tool of ['base64', 'tr', 'head', 'tail', 'date', 'grep', 'cat']) {
    await symlink(await which(tool), join(bin, tool)).catch(() => {})
  }
  if (windows !== null) {
    await writeFile(
      join(bin, 'tmux'),
      [
        '#!/bin/sh',
        
        `if [ "$1" = -u ]; then shift; out() { cat; }; else out() { tr '\\t' _; }; fi`,
        "sock=''",
        'if [ "$1" = -L ]; then sock=$2; shift 2; fi',
        'case "$1" in',
        `list-windows) if [ -n "$sock" ]; then [ "$sock" = 'maru-w-wrk-1' ] && printf 'W\\tmaru-w-wrk-1\\tworker-run\\t0\\n'; else printf '%s' '${windows}' | out; fi ;;`,
        `capture-pane) if [ -n "$sock" ]; then [ "$sock" = 'maru-w-wrk-1' ] && [ "$5" = '=maru-w-wrk-1:=worker-run' ] && printf 'WORKER-SCREEN\\n'; else [ "$5" = '=maru:=gateway-settings' ] && printf '%s' '${screen}' | out; fi ;;`,
        'esac',
        '',
      ].join('\n'),
    )
    await chmod(join(bin, 'tmux'), 0o755)
  } else {
    await rm(join(bin, 'tmux'), { force: true })
  }
  const path = bin
  return new Promise((resolve, reject) => {
    const child = execFile(
      '/bin/sh',
      ['-s'],
      { env: { HOME: home, PATH: path } },
      (error, stdout) => {
        if (error) reject(error instanceof Error ? error : new Error(error.message))
        else resolve(stdout)
      },
    )
    child.stdin?.end(script)
  })
}

const config = { root: '~/dev/maru-runs', defaultSession: 'maru' }
const at = (iso: string) => new Date(iso)

describe('discovery over one shell script', () => {
  it('lists runs with engine, state, and last line in one round trip', async () => {
    const root = join(home, 'dev', 'maru-runs')
    await writeRun(root, 'gateway-settings', {
      started_at: '2026-11-15T20:08:22+09:00\n',
      'meta.txt': 'auth_mode=api\n',
      'prompt.txt': 'brief',
      'tty.log': '\x1b[32mrunning tests\x1b[0m\r\n✓ 12 passed\r\n',
    })
    const done = await writeRun(root, 'install-script', {
      started_at: '2026-11-15T19:25:08+09:00\n',
      'meta.txt': 'engine=cursor model=auto\n',
      'result.md': '\nShipped the installer.\nmore\n',
      'tty.log': 'bye\n',
    })
    await utimes(join(done, 'result.md'), at('2026-11-15T10:40:00Z'), at('2026-11-15T10:40:00Z'))
    await writeRun(root, 'approvals.failed-1711', {
      started_at: '2026-11-15T17:11:43+09:00',
      ended_at: '2026-11-15T17:11:44+09:00',
      exit_code: '1\n',
    })
    await writeRun(root, 'aborted', { started_at: '2026-11-15T16:19:56+09:00' })
    await writeRun(root, 'not-a-run', { 'prompt.txt': 'x' })
    await writeRun(root, '.hidden', { started_at: '2026-11-15T16:00:00+09:00' })
    const windows = [
      'W\tmaru\tgateway-settings\t0',
      'W\tmaru\tinstall-script\t0',
      'W\tmaru\taborted\t1',
      'W\tother\tapprovals.failed-1711\t0',
      '',
    ].join('\n')

    const screen = [
      '● Running the tests',
      '✢ Unraveling… (2m 15s · thinking)',
      '  ⎿  Tip: Use /btw to ask a side question',
      '──────────',
      '❯ ',
      '──────────',
      '  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt',
      '',
    ].join('\n')
    const output = await runScript(discoveryScript(config), windows, screen)
    const { records, problem } = parseDiscovery(output, config)

    expect(problem).toBeNull()
    expect(records.map((r) => [r.summary.id, r.summary.state, r.summary.live])).toEqual([
      ['gateway-settings', 'running', true],
      ['install-script', 'succeeded', true],
      ['approvals.failed-1711', 'failed', false],
      ['aborted', 'interrupted', false],
    ])
    const [running, finished] = records
    expect(running?.summary).toMatchObject({
      name: 'gateway-settings',
      engine: 'claude-code',
      lastLine: '✢ Unraveling… (2m 15s · thinking)',
      startedAt: Date.parse('2026-11-15T20:08:22+09:00'),
      endedAt: null,
    })
    expect(running?.dir).toBe('~/dev/maru-runs/gateway-settings')
    expect(running?.target).toEqual({ session: 'maru', window: 'gateway-settings' })
    expect(finished?.summary).toMatchObject({
      engine: 'cursor',
      resultFirstLine: 'Shipped the installer.',
      endedAt: Date.parse('2026-11-15T10:40:00Z'),
    })
  })

  it('lists Worker runs from their own tmux server in the same shell round trip', async () => {
    const root = join(home, 'dev', 'maru-runs')
    await writeRun(root, 'worker-run', {
      started_at: '2026-11-15T09:00:00Z',
      tmux_target: 'maru-w-wrk-1:worker-run\n',
    })

    const output = await runScript(discoveryScript(config), '')
    const { records, problem } = parseDiscovery(output, config)

    expect(problem).toBeNull()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      target: { session: 'maru-w-wrk-1', window: 'worker-run' },
      summary: { state: 'running', live: true, lastLine: 'WORKER-SCREEN' },
    })
  })

  it('starts the last line after the first newline when the tail window is full', async () => {
    const root = join(home, 'dev', 'maru-runs')
    await writeRun(root, 'chatty', {
      started_at: '2026-11-15T09:00:00Z',
      'tty.log': `${'한'.repeat(5000)}\nlast words\n`,
    })

    const output = await runScript(discoveryScript(config), '')

    expect(parseDiscovery(output, config).records[0]?.summary.lastLine).toBe('last words')
  })

  it('reports a missing runs folder and a missing tmux', async () => {
    const missing = parseDiscovery(await runScript(discoveryScript(config), ''), config)
    expect(missing).toEqual({
      records: [],
      problem: 'The runs folder ~/dev/maru-runs does not exist on the runs host.',
    })

    await writeRun(join(home, 'dev', 'maru-runs'), 'alpha', { started_at: '2026-11-15T09:00:00Z' })
    const noTmux = parseDiscovery(await runScript(discoveryScript(config), null), config)
    expect(noTmux.problem).toBe(
      'tmux is not installed on the runs host. Open Settings → Setup check to install it.',
    )
    expect(noTmux.records.map((r) => [r.summary.id, r.summary.live])).toEqual([['alpha', false]])
  })
})

describe('parseDiscovery', () => {
  it('rejects output without the version line', () => {
    expect(parseDiscovery('Welcome to the server!\n', config).problem).toMatch(/did not expect/)
  })

  it('ignores records whose key is not a valid run id', () => {
    const output = ['maru-runs 1', 'R\tbad;key', 'F\tstarted_at\tMjAyNg==', ''].join('\n')
    expect(parseDiscovery(output, config).records).toEqual([])
  })
})

describe('remotePath', () => {
  it('lets the remote shell expand only the home', () => {
    expect(remotePath('~/dev/maru runs')).toBe(`"$HOME"/'dev/maru runs'`)
    expect(remotePath('/srv/$(id)')).toBe(`'/srv/$(id)'`)
  })
})

describe('screenLastLine', () => {
  it.each([
    [
      'a Claude Code screen',
      ['⏺ Fixed the test', '──', '│ > │', '──', '  ? for shortcuts'],
      '⏺ Fixed the test',
    ],
    [
      'a Cursor screen',
      [
        '  Verify: tests pass',
        '  → Add a follow-up',
        '  Auto · 31.2% · 17 files edited',
        '  ~/src/app · main · #1',
      ],
      'Verify: tests pass',
    ],
    ['only chrome', ['────', '❯ '], null],
  ])('finds the last output line on %s', (_name, lines, expected) => {
    expect(screenLastLine(lines.join('\n'))).toBe(expected)
  })
})
