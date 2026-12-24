import type * as NodePty from 'node-pty'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ConnectionStatus, RunId, SessionKey } from './model.js'
import { LOCAL_LOCATION, parseRunId, sessionKey, TERMINAL_SESSION } from './model.js'
import { createAttachments, VIEWER_PREFIX, type RunSink } from './attachments.js'
import { createLocalExec } from './shell.js'
import { createLocalSource } from './source.js'
import { createTmux } from './tmux.js'
import { liveWindows, windowKey, type TmuxTarget } from './tmux-target.js'
import {
  abandonLaunch,
  launch,
  listTerminals,
  newTerminalId,
  openTerminalScript,
  parseOpenTerminal,
} from './workspace.js'

const enabled = process.env['CLASSIFY_TMUX_IT'] === '1'

const { spawn } = enabled ? await import('node-pty') : ({} as typeof NodePty)
const session = `classify-test-it-${String(process.pid)}`
const one = parseRunId('20261115-1900-one') as RunId
const two = parseRunId('20261115-1901-two') as RunId
const tmux = createTmux()
const keyOf = (id: RunId) => sessionKey({ kind: 'run', location: LOCAL_LOCATION, id })
const k1 = keyOf(one)

async function run(...args: string[]): Promise<string> {
  const result = await tmux(args)
  if (!result.ok) throw new Error(`tmux ${args.join(' ')} failed`)
  return result.stdout.trim()
}

const windowSize = (id: RunId) =>
  run('display-message', '-p', '-t', `=${session}:=${id}`, '#{window_width}x#{window_height}')

async function viewers(): Promise<string[]> {
  const names = await run('list-sessions', '-F', '#{session_name}')
  return names.split('\n').filter((name) => name.startsWith(`${VIEWER_PREFIX}${String(process.pid)}-`))
}

async function settled(sink: { output: string }, quietMs = 300): Promise<void> {
  let seen = -1
  while (seen !== sink.output.length) {
    seen = sink.output.length
    await new Promise((resolve) => setTimeout(resolve, quietMs))
  }
}

function recordingSink(id: number) {
  const sink = {
    id,
    output: '',
    statuses: [] as ConnectionStatus[],
    data(_key: SessionKey, data: string) {
      sink.output += data
    },
    status(_key: SessionKey, status: ConnectionStatus) {
      sink.statuses.push(status)
    },
  } satisfies RunSink & Record<string, unknown>
  return sink
}

describe.skipIf(!enabled)('attachments against real tmux', () => {
  const target = (window: RunId): TmuxTarget => ({ session, window })
  const source = createLocalSource(
    { session, root: '/nonexistent' },
    { tmux, exec: createLocalExec(process.env) },
  )
  const attachments = createAttachments({
    spawnPty: spawn,
    audit: async () => {},
    env: process.env,
    pid: process.pid,
  })

  beforeAll(async () => {
    await run(
      'new-session',
      '-d',
      '-s',
      session,
      '-x',
      '100',
      '-y',
      '30',
      '-n',
      one,
      'sh',
      '-c',
      'stty -echo; echo ready; exec cat -v',
    )
    await run('new-window', '-d', '-t', `=${session}:`, '-n', two, 'sleep', '600')
  })

  afterAll(async () => {
    attachments.dispose()
    await tmux(['kill-session', '-t', `=${session}`])
  })

  it('streams output, takes input, and keeps a user client’s size', async () => {
    const user = spawn('tmux', ['attach-session', '-t', `=${session}`], {
      name: 'xterm-256color',
      cols: 100,
      rows: 30,
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'TMUX')),
    })
    await vi.waitFor(async () => {
      expect(await run('display-message', '-p', '-t', `=${session}:`, '#{session_attached}')).toBe(
        '1',
      )
    })
    const sink = recordingSink(1)

    await attachments.attach(sink, k1, target(one), { cols: 70, rows: 20 }, source)

    await vi.waitFor(() => {
      expect(sink.output).toContain('ready')
    })
    attachments.input(k1, 'ignored while watching\r')
    expect(await attachments.setControl(k1, 'control')).toBe('control')
    await vi.waitFor(async () => {
      expect(
        await run(
          'list-clients',
          '-t',
          `=${String((await viewers())[0])}`,
          '-F',
          '#{client_readonly}',
        ),
      ).toBe('0')
    })
    attachments.input(k1, 'hello 한글\r')
    await vi.waitFor(async () => {
      expect(await run('capture-pane', '-p', '-t', `=${session}:=${one}`)).toContain('hello')
    })
    expect(await run('capture-pane', '-p', '-t', `=${session}:=${one}`)).not.toContain('ignored')
    
    expect(await windowSize(one)).toBe('100x29')

    user.kill()
    await vi.waitFor(async () => {
      expect(await windowSize(one)).toBe('70x20')
    })
    attachments.detach(1, k1)
  })

  it('redraws the whole screen for a second subscriber', async () => {
    const first = recordingSink(1)
    await attachments.attach(first, k1, target(one), { cols: 70, rows: 20 }, source)
    await vi.waitFor(() => {
      expect(first.output).toContain('ready')
    })
    await settled(first)

    const second = recordingSink(2)
    await attachments.attach(second, k1, target(one), { cols: 70, rows: 20 }, source)

    await vi.waitFor(() => {
      expect(second.output).toContain('ready')
    })
    expect(await viewers()).toHaveLength(1)
    attachments.detach(2, k1)
    attachments.detach(1, k1)
  })

  it('ends the viewer with the run window instead of moving to another run', async () => {
    const sink = recordingSink(3)
    await attachments.attach(sink, k1, target(one), { cols: 70, rows: 20 }, source)

    await run('kill-window', '-t', `=${session}:=${one}`)

    await vi.waitFor(
      () => {
        expect(sink.statuses).toEqual(['disconnected'])
      },
      { timeout: 3000 },
    )
    await vi.waitFor(async () => {
      expect(await viewers()).toEqual([])
    })
    expect(await run('list-windows', '-t', `=${session}`, '-F', '#{window_name}')).toBe(two)
  })
})

describe.skipIf(!enabled)('launching and terminals against real tmux', () => {
  const runsSession = `classify-test-launch-${String(process.pid)}`
  let home: string
  let terminalId: RunId | null = null

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'classify-launch-it-'))
    await mkdir(join(home, 'bin'))
    await mkdir(join(home, 'work'))
    const agent = join(home, 'bin', 'claude')
    await writeFile(
      agent,
      `#!/bin/sh
[ "$1" = -- ] || exit 9
echo "agent says hello"
dir=$(printf '%s' "$2" | sed -n 's/^Classify run folder: //p')
printf '%s\\n' "$2" > "$dir/agent-arg.txt"
echo 'Said hello.' > "$dir/result.md"
`,
    )
    await chmod(agent, 0o755)
  })

  afterAll(async () => {
    await tmux(['kill-session', '-t', `=${runsSession}`])
    if (terminalId)
      await tmux(['-L', TERMINAL_SESSION, 'kill-window', '-t', `=${TERMINAL_SESSION}:=${terminalId}`])
    await rm(home, { recursive: true, force: true })
  })

  it('launches a run that writes the run directory, tty.log, and its end files', async () => {
    const env = { ...process.env, PATH: `${join(home, 'bin')}:${process.env['PATH'] ?? ''}` }
    const local = createLocalSource(
      { session: runsSession, root: join(home, 'runs') },
      { tmux, exec: createLocalExec(env) },
    )
    const outcome = await launch(
      local,
      { session: runsSession, root: join(home, 'runs') },
      { engine: 'claude-code', folder: join(home, 'work'), prompt: 'Say hello' },
    )
    expect(outcome.ok).toBe(true)
    const id = outcome.ok ? outcome.id : ('' as RunId)
    const dir = join(home, 'runs', id)

    await vi.waitFor(
      async () => {
        expect(await readFile(join(dir, 'exit_code'), 'utf8')).toBe('0\n')
      },
      {
        timeout: 5000,
      },
    )
    expect(await readFile(join(dir, 'tty.log'), 'utf8')).toContain('agent says hello')
    const { records } = await local.list()
    expect(records.map((r) => [r.summary.id, r.summary.state, r.summary.engine])).toEqual([
      [id, 'succeeded', 'claude-code'],
    ])
  })

  it('passes a leading-dash prompt through -- to the agent', async () => {
    const env = { ...process.env, PATH: `${join(home, 'bin')}:${process.env['PATH'] ?? ''}` }
    const local = createLocalSource(
      { session: runsSession, root: join(home, 'runs') },
      { tmux, exec: createLocalExec(env) },
    )
    const outcome = await launch(
      local,
      { session: runsSession, root: join(home, 'runs') },
      { engine: 'claude-code', folder: join(home, 'work'), prompt: '- say hi only' },
    )
    expect(outcome.ok).toBe(true)
    const id = outcome.ok ? outcome.id : ('' as RunId)
    const dir = join(home, 'runs', id)
    await vi.waitFor(
      async () => {
        expect(await readFile(join(dir, 'exit_code'), 'utf8')).toBe('0\n')
      },
      {
        timeout: 5000,
      },
    )
    expect(await readFile(join(dir, 'agent-arg.txt'), 'utf8')).toMatch(/^- say hi only\n/)
  })

  it('abandonLaunch unblocks a stuck wait-for window and removes it', async () => {
    const id = parseRunId('20261116-1200-stuck-it') as RunId
    const chan = `classify-start-${id}`
    
    if (!(await tmux(['has-session', '-t', `=${runsSession}`])).ok) {
      await run('new-session', '-d', '-s', runsSession, '-n', 'seed', 'sleep', '600')
    } else {
      await run('new-window', '-d', '-t', `=${runsSession}:`, '-n', 'seed', 'sleep', '600')
    }
    await run('new-window', '-d', '-t', `=${runsSession}:`, '-n', id, 'tmux', 'wait-for', chan)
    expect(await run('list-windows', '-t', `=${runsSession}`, '-F', '#{window_name}')).toContain(id)

    const local = createLocalSource(
      { session: runsSession, root: join(home, 'runs') },
      { tmux, exec: createLocalExec(process.env) },
    )
    await abandonLaunch(local, runsSession, id)

    const names = (
      await run('list-windows', '-t', `=${runsSession}`, '-F', '#{window_name}')
    ).split('\n')
    expect(names).not.toContain(id)
    expect(names).toContain('seed')
  })

  it('opens a terminal window that a control attachment can type into', async () => {
    const local = createLocalSource(
      { session: runsSession, root: join(home, 'runs') },
      { tmux, exec: createLocalExec(process.env) },
    )
    terminalId = newTerminalId()
    const opened = await local.exec(
      'sh -s',
      openTerminalScript(terminalId, join(home, 'work'), undefined, undefined, true),
    )
    expect(opened.ok && parseOpenTerminal(opened.stdout)).toMatchObject({ ok: true })
    const find = async () =>
      (await listTerminals(local))?.find((t) => t.key.endsWith(terminalId ?? ''))
    
    await vi.waitFor(async () => {
      expect(await find()).toMatchObject({ persistent: true, name: 'work' })
    })
    const terminal = await find()

    const attachments = createAttachments({
      spawnPty: spawn,
      audit: async () => {},
      env: process.env,
      pid: process.pid,
    })
    const sink = recordingSink(9)
    const target = { session: TERMINAL_SESSION, window: terminalId }
    const key = terminal?.key as SessionKey
    expect(
      await attachments.attach(sink, key, target, { cols: 80, rows: 24 }, local, 'control'),
    ).toBe('control')
    attachments.input(key, 'echo maru-$((40 + 2))\r')
    await vi.waitFor(
      () => {
        expect(sink.output).toContain('maru-42')
      },
      { timeout: 5000 },
    )
    attachments.dispose()
  })

  it('lists a terminal and its run window when the app has no UTF-8 locale (Dock launch)', async () => {
    
    
    const dockEnv: NodeJS.ProcessEnv = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key !== 'LANG' && !key.startsWith('LC_')),
    )
    const local = createLocalSource(
      { session: runsSession, root: join(home, 'runs') },
      { tmux: createTmux(dockEnv), exec: createLocalExec(dockEnv) },
    )
    const id = newTerminalId()
    const opened = await local.exec(
      'sh -s',
      openTerminalScript(id, join(home, 'work'), undefined, undefined, true),
    )
    expect(opened.ok && parseOpenTerminal(opened.stdout)).toMatchObject({ ok: true })
    try {
      const found = (await listTerminals(local))?.find((terminal) => terminal.key.endsWith(id))
      expect(found).toMatchObject({ persistent: true })
      expect(await liveWindows(local.tmux, TERMINAL_SESSION)).toContain(
        windowKey(TERMINAL_SESSION, id),
      )
    } finally {
      await tmux(['-L', TERMINAL_SESSION, 'kill-window', '-t', `=${TERMINAL_SESSION}:=${id}`])
    }
  })

  it('lists a terminal after tmux renames the window to zsh', async () => {
    const local = createLocalSource(
      { session: runsSession, root: join(home, 'runs') },
      { tmux, exec: createLocalExec(process.env) },
    )
    const id = newTerminalId()
    const opened = await local.exec(
      'sh -s',
      openTerminalScript(id, join(home, 'work'), undefined, undefined, true),
    )
    expect(opened.ok && parseOpenTerminal(opened.stdout)).toMatchObject({ ok: true })
    const wid = await run(
      '-L',
      TERMINAL_SESSION,
      'display-message',
      '-p',
      '-t',
      `=${TERMINAL_SESSION}:=${id}`,
      '#{window_id}',
    )
    try {
      await run('-L', TERMINAL_SESSION, 'rename-window', '-t', wid, 'zsh')
      const found = (await listTerminals(local))?.find((terminal) => terminal.key.endsWith(id))
      expect(found).toMatchObject({ persistent: true, cwd: join(home, 'work') })
    } finally {
      await tmux(['-L', TERMINAL_SESSION, 'kill-window', '-t', wid])
    }
  })
})
