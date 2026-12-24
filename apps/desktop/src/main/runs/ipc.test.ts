import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PASTE_MAX_BYTES } from '../../shared/media-upload'
import {
  LOCAL_LOCATION,
  RUNS_CHANNEL,
  type RunsListing,
  type WorkspacesSettings,
} from '../../shared/runs'
import {
  createLocalSource,
  createRunsAudit,
  type Pty,
  type RunsSource,
  type ShellExec,
  type SpawnPty,
} from '@chaeyn/classify-runner'
import { createFakeTmux, writeRun } from '@chaeyn/classify-runner/test-support'
import { registerRunsIpc, type RunsIpcDeps } from './ipc'

const LIVE = '20261115-1800-alpha'
const ENDED = '20261115-1700-done'
const LIVE_KEY = `run/local/${LIVE}`
const ENDED_KEY = `run/local/${ENDED}`

const localSettings = (root: string): WorkspacesSettings => ({
  local: { session: 'maru-runs', root },
  remotes: [],
  defaultLocation: LOCAL_LOCATION,
  notifyRunComplete: true,
  defaultNotifyBotId: null,
})

type Listener = (event: unknown, ...args: unknown[]) => unknown

class FakePty implements Pty {
  static nextPid = 5000
  readonly pid = FakePty.nextPid++
  readonly written: string[] = []
  killed = false
  private readonly dataListeners: ((data: string) => void)[] = []
  private readonly exitListeners: ((e: { exitCode: number }) => void)[] = []

  constructor(
    readonly file: string,
    readonly args: string[],
    readonly options: { cols: number; rows: number; env: Record<string, string> },
  ) {}

  onData = (listener: (data: string) => void) => {
    this.dataListeners.push(listener)
    return { dispose: () => {} }
  }
  onExit = (listener: (e: { exitCode: number }) => void) => {
    this.exitListeners.push(listener)
    return { dispose: () => {} }
  }
  write(data: string) {
    this.written.push(data)
  }
  resize(cols: number, rows: number) {
    this.options.cols = cols
    this.options.rows = rows
  }
  kill() {
    this.killed = true
  }
  emitData(data: string) {
    for (const listener of this.dataListeners) listener(data)
  }
  exit() {
    for (const listener of this.exitListeners) listener({ exitCode: 0 })
  }
}

function fakeRemote({
  runs = [] as string[],
  problem = null as string | null,
  ownsWindow = false,
} = {}): RunsSource {
  const records = runs.map((id, i) => ({
    dir: `~/dev/maru-runs/${id}`,
    target: { session: 'maru', window: id },
    ownsWindow,
    summary: {
      id,
      name: id,
      state: 'running',
      startedAt: Date.parse('2026-11-15T18:30:00Z') - i,
      endedAt: null,
      lastActivityAt: null,
      lastLine: null,
      resultFirstLine: null,
      reported: false,
      live: true,
      engine: null,
      ownerSession: null,
      notifyComplete: true,
    },
  }))
  const remoteTmux = createFakeTmux(runs.map((id) => `maru:${id}`))
  return {
    calls: remoteTmux.state.calls,
    location: { id: 'ssh:test-box', kind: 'ssh', label: 'test-box' },
    tmux: remoteTmux.tmux,
    exec: async () => ({ ok: true, stdout: 'E no-tmux\n' }),
    list: async () => ({ records, problem }),
    find: async (id: string) => records.find((r) => r.summary.id === id) ?? null,
    readLog: async () => '',
    markStopped: async () => {},
    markReported: async () => true,
    ptyCommand: (args: readonly string[]) => ['ssh', ['-tt', 'test-box', ...args]],
    plainShell: () => ({ file: 'ssh', args: ['-tt', 'test-box'] }),
    closeWindowAfterStop: false,
  } as unknown as RunsSource
}

function setup(
  root: string,
  auditFile: string,
  {
    windows = [`classify-test:${LIVE}`],
    sessions = [] as string[],
    terminalSessions = [] as string[],
    remotes = [] as RunsSource[],
    remotesFor = null as ((settings: WorkspacesSettings) => RunsSource[]) | null,
    shell = (() => '') as (script: string) => string,
    holdVersion = null as Promise<void> | null,
    spawnError = null as Error | null,
    foreground = null as { argv: string[] | null; pids: number[] } | null,
    uploadExec = undefined as RunsIpcDeps['uploadExec'],
    toPng = undefined as RunsIpcDeps['toPng'],
  } = {},
) {
  const handlers = new Map<string, Listener>()
  const listeners = new Map<string, Listener>()
  const ipcMain = {
    handle: (channel: string, fn: Listener) => handlers.set(channel, fn),
    on: (channel: string, fn: Listener) => listeners.set(channel, fn),
    removeHandler: (channel: string) => handlers.delete(channel),
    removeListener: (channel: string) => listeners.delete(channel),
  }
  const sent: unknown[][] = []
  const contentsEvents = new Map<string, (details: unknown) => void>()
  const contents = {
    id: 7,
    mainFrame: { name: 'main' },
    send: (...args: unknown[]) => sent.push(args),
    isDestroyed: () => false,
    on: (event: string, fn: (details: unknown) => void) => contentsEvents.set(event, fn),
    removeListener: (event: string) => contentsEvents.delete(event),
  }
  const ptys: FakePty[] = []
  const warnings: string[] = []
  const infos: string[] = []
  const spawnPty: SpawnPty = (file, args, options) => {
    if (spawnError) throw spawnError
    const pty = new FakePty(file, args, options)
    ptys.push(pty)
    return pty
  }
  const clipboard = {
    text: '',
    writeText: (t: string) => (clipboard.text = t),
    readText: () => clipboard.text,
  }
  const tmux = createFakeTmux(windows)
  tmux.state.sessions = sessions
  tmux.sessionsOn('maru-term').push(...terminalSessions)
  const rawTmux = tmux.tmux
  const gatedTmux: typeof rawTmux = (args) =>
    holdVersion && args[0] === '-V' ? holdVersion.then(() => rawTmux(args)) : rawTmux(args)
  const scripts: string[] = []
  const exec: ShellExec = async (_command, stdin = '') => {
    scripts.push(stdin)
    return { ok: true, stdout: shell(stdin) }
  }
  const remembered: [string, string][] = []
  const deps = {
    ipcMain,
    clipboard,
    settings: {
      load: async () => ({ settings: localSettings(root), recentFolders: {}, fromEnv: [] }),
      save: async (settings: WorkspacesSettings) => ({ settings, recentFolders: {}, fromEnv: [] }),
      remember: async (location: string, folder: string) =>
        void remembered.push([location, folder]),
    },
    createSources: (settings: WorkspacesSettings) => [
      createLocalSource(settings.local, {
        tmux: gatedTmux,
        exec,
        label: 'This Mac',
        home: '/home/test',
      }),
      ...(remotesFor ? remotesFor(settings) : remotes),
    ],
    spawnPty,
    audit: createRunsAudit(auditFile),
    env: { PATH: '/usr/bin', TMUX: '/tmp/tmux-1000/default,1,0', TMUX_PANE: '%1' },
    pid: 4242,
    hostname: 'test-mac',
    home: root,
    ...(uploadExec ? { uploadExec } : {}),
    ...(toPng ? { toPng } : {}),
    ...(foreground
      ? {
          remoteProbeDelayMs: 1,
          readForeground: async (_source: RunsSource, pid: number) => {
            foreground.pids.push(pid)
            return foreground.argv
          },
        }
      : {}),
    log: {
      warn: (scope: string, message: string, error?: unknown) =>
        void warnings.push(`${scope}: ${message}${error ? `: ${String(error)}` : ''}`),
      info: (scope: string, message: string) => void infos.push(`${scope}: ${message}`),
    },
  } as unknown as RunsIpcDeps
  const ipc = registerRunsIpc({ window: { webContents: contents } as never, deps })
  const dispose = () => ipc.dispose()

  const trusted = { sender: contents, senderFrame: contents.mainFrame }
  const otherWindow = { sender: { id: 8 }, senderFrame: {} }
  const childFrame = { sender: contents, senderFrame: { name: 'iframe' } }
  const invoke = (channel: string, ...args: unknown[]) =>
    Promise.resolve().then(() => handlers.get(channel)?.(trusted, ...args))
  const invokeAs = (event: unknown, channel: string, ...args: unknown[]) =>
    Promise.resolve().then(() => handlers.get(channel)?.(event, ...args))
  const send = (channel: string, ...args: unknown[]) => listeners.get(channel)?.(trusted, ...args)
  const sendAs = (event: unknown, channel: string, ...args: unknown[]) =>
    listeners.get(channel)?.(event, ...args)
  const statuses = () => sent.filter((m) => m[0] === RUNS_CHANNEL.status).map((m) => m[2])
  const viewerOf = (pty: FakePty) => pty.args[pty.args.indexOf('-t') + 1]?.slice(1)

  return {
    ...{
      tmux,
      ptys,
      sent,
      clipboard,
      handlers,
      listeners,
      contentsEvents,
      dispose,
      runs: ipc,
      scripts,
      remembered,
      warnings,
      infos,
    },
    ...{ trusted, otherWindow, childFrame, invoke, invokeAs, send, sendAs, statuses, viewerOf },
  }
}

let root: string
let auditFile: string

async function auditLines(): Promise<{ action: string; key: string; detail: unknown }[]> {
  const text = await readFile(auditFile, 'utf8').catch(() => '')
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line))
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'classify-runs-ipc-'))
  auditFile = join(root, 'user-data', 'audit', 'runs.jsonl')
  await writeRun(root, LIVE, {
    started_at: '2026-11-15T18:00:00Z',
    tmux_target: `classify-test:${LIVE}`,
    'tty.log': 'live output\n',
  })
  await writeRun(root, ENDED, {
    started_at: '2026-11-15T17:00:00Z',
    ended_at: '2026-11-15T17:10:00Z',
    'result.md': 'done',
    tmux_target: `classify-test:${ENDED}`,
    'tty.log': 'hello\r\n\x1b[32mworld\x1b[0m\r\n',
  })
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
})

describe('runs IPC', () => {
  it('lists runs for the trusted window, keyed by location', async () => {
    const t = setup(root, auditFile)
    const listing = (await t.invoke(RUNS_CHANNEL.list)) as RunsListing
    expect(listing.locations).toEqual([
      { id: 'local', kind: 'local', label: 'This Mac', problem: null },
    ])
    expect(listing.runs.map((r) => [r.key, r.location, r.state])).toEqual([
      [LIVE_KEY, 'local', 'running'],
      [ENDED_KEY, 'local', 'succeeded'],
    ])
  })

  it('switches the local runs folder on save and tells open viewers they were disconnected', async () => {
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)
    const next = { ...localSettings(join(root, 'none')) }

    expect(
      await t.invoke(RUNS_CHANNEL.saveSettings, {
        ...next,
        local: { session: 'x', root: 'relative' },
      }),
    ).toMatchObject({ ok: false })
    expect(t.ptys[0]?.killed).toBe(false)
    expect(await t.invoke(RUNS_CHANNEL.saveSettings, next)).toEqual({
      ok: true,
      view: {
        settings: next,
        locations: [{ id: 'local', kind: 'local', label: 'This Mac' }],
        recentFolders: {},
        fromEnv: [],
      },
    })

    expect(t.ptys[0]?.killed).toBe(true)
    expect(t.statuses()).toEqual(['disconnected'])
    expect(((await t.invoke(RUNS_CHANNEL.list)) as RunsListing).runs).toEqual([])
    await expect(t.invokeAs(t.otherWindow, RUNS_CHANNEL.saveSettings, next)).rejects.toThrow()
  })

  it('lists this computer and a remote host together, each with its own problem', async () => {
    const remote = fakeRemote({ problem: 'test-box refused the ssh key.' })
    const t = setup(root, auditFile, { remotes: [remote] })
    const listing = (await t.invoke(RUNS_CHANNEL.list)) as RunsListing

    expect(listing.locations.map((l) => [l.id, l.label, l.problem])).toEqual([
      ['local', 'This Mac', null],
      ['ssh:test-box', 'test-box', 'test-box refused the ssh key.'],
    ])
    expect(listing.runs.map((r) => r.key)).toEqual([LIVE_KEY, ENDED_KEY])
  })

  it('merges runs from both locations newest first, and attaches each on its own machine', async () => {
    const remote = fakeRemote({ runs: ['20261115-1830-remote'] })
    const t = setup(root, auditFile, { remotes: [remote] })
    const listing = (await t.invoke(RUNS_CHANNEL.list)) as RunsListing
    const remoteKey = 'run/ssh:test-box/20261115-1830-remote'

    expect(listing.runs.map((r) => r.key)).toEqual([remoteKey, LIVE_KEY, ENDED_KEY])
    expect(await t.invoke(RUNS_CHANNEL.attach, remoteKey, 80, 24)).toEqual({
      kind: 'live',
      control: 'watching',
    })
    expect(t.ptys[0]?.file).toBe('ssh')
    expect(t.tmux.callsTo('new-session')).toEqual([])
  })

  it('answers a key for a location that is no longer configured with an error', async () => {
    const t = setup(root, auditFile)
    expect(await t.invoke(RUNS_CHANNEL.attach, `run/ssh:gone-box/${LIVE}`, 80, 24)).toMatchObject({
      kind: 'error',
    })
    await expect(t.invoke(RUNS_CHANNEL.attach, `run/ssh:-oProxy/${LIVE}`, 80, 24)).rejects.toThrow()
  })

  it('opens a terminal as a window of the maru-term session and attaches it in control', async () => {
    const t = setup(root, auditFile, {
      windows: [`classify-test:${LIVE}`],
      shell: (script) => (script.includes('maru-term') ? 'O\t/home/test/code/app\n' : ''),
    })
    const opened = (await t.invoke(RUNS_CHANNEL.openTerminal, {
      location: 'local',
      folder: '~/code/app',
    })) as { ok: true; terminal: { key: string; name: string; persistent: boolean } }

    expect(opened).toMatchObject({ ok: true, terminal: { name: 'app', persistent: true } })
    expect(t.scripts.at(-1)).toContain(`cd "$HOME"/code/app`)
    expect(t.remembered).toEqual([['local', '~/code/app']])
    const id = opened.terminal.key.split('/')[2] ?? ''
    t.tmux.windowsOn('maru-term').add(`maru-term\t${id}`)

    expect(await t.invoke(RUNS_CHANNEL.attach, opened.terminal.key, 80, 24)).toEqual({
      kind: 'live',
      control: 'control',
    })
    expect(t.tmux.callsTo('link-window')[0]).toEqual(
      expect.arrayContaining(['-L', 'maru-term', '-s', `=maru-term:=${id}`]),
    )
    expect(t.ptys[0]?.args).toEqual(
      expect.arrayContaining(['-u', '-L', 'maru-term', 'attach-session', '-f', 'ignore-size']),
    )
    t.send(RUNS_CHANNEL.input, opened.terminal.key, 'ls\r')
    expect(t.ptys[0]?.written).toEqual(['ls\r'])

    expect(await t.invoke(RUNS_CHANNEL.closeTerminal, opened.terminal.key)).toEqual({ ok: true })
    expect(t.ptys[0]?.killed).toBe(true)
    expect(t.tmux.callsTo('kill-window')).toEqual([
      ['-L', 'maru-term', 'kill-window', '-t', `=maru-term:=${id}`],
    ])
  })

  it('uses the dedicated tmux socket for local terminal create, list, attach, and close', async () => {
    const t = setup(root, auditFile, {
      windows: [],
      shell: (script) => (script.includes('maru-term') ? 'O\t/home/test/code/app\n' : ''),
    })
    await t.invoke(RUNS_CHANNEL.list)
    const opened = (await t.invoke(RUNS_CHANNEL.openTerminal, {
      location: 'local',
      folder: '~/code/app',
    })) as { ok: true; terminal: { key: string } }
    const script = t.scripts.at(-1) ?? ''
    expect(script).toContain('tmux -L maru-term has-session')
    expect(script).toContain('tmux -L maru-term new-session')
    expect(script).not.toContain('\ntmux has-session')
    expect(script).not.toContain('\ntmux new-session')
    const id = opened.terminal.key.split('/')[2] ?? ''
    t.tmux.windowsOn('maru-term').add(`maru-term\t${id}`)

    t.tmux.state.calls.length = 0
    await t.invoke(RUNS_CHANNEL.list)
    await t.invoke(RUNS_CHANNEL.attach, opened.terminal.key, 80, 24)
    await t.invoke(RUNS_CHANNEL.closeTerminal, opened.terminal.key)

    const terminal = t.tmux.state.calls.filter(
      (call) =>
        call.some((arg) => arg.includes('=maru-term')) ||
        ['new-session', 'link-window', 'set-option'].includes(
          call[0] === '-L' ? (call[2] ?? '') : (call[0] ?? ''),
        ),
    )
    expect(terminal.length).toBeGreaterThan(0)
    expect(terminal.every((call) => call[0] === '-L' && call[1] === 'maru-term')).toBe(true)
    expect(t.tmux.callsTo('list-windows').some((call) => call.includes('=maru-term'))).toBe(true)
  })

  it('reports a restored local terminal missing from the dedicated server as ended', async () => {
    const t = setup(root, auditFile, { windows: [] })
    expect(await t.invoke(RUNS_CHANNEL.attach, 'term/local/term-old', 80, 24)).toEqual({
      kind: 'error',
      reason: 'This terminal has ended.',
    })
    expect(t.tmux.callsTo('new-session')[0]?.slice(0, 2)).toEqual(['-L', 'maru-term'])
    expect(t.tmux.callsTo('kill-session')[0]?.slice(0, 2)).toEqual(['-L', 'maru-term'])
  })

  it('types a command into the new terminal when asked by the app bridge', async () => {
    const t = setup(root, auditFile, {
      windows: [],
      shell: (script) => (script.includes('maru-term') ? 'O\t/home/test/code/app\n' : ''),
    })
    const opened = await t.runs.openTerminal({ location: LOCAL_LOCATION, folder: '~/code/app' }, [
      'echo',
      'hi there',
    ])
    expect(opened.ok).toBe(true)
    const script = t.scripts.at(-1) ?? ''
    expect(script).toMatch(/tmux -L maru-term send-keys -t =maru-term:=\S+ -l -- 'echo /)
    expect(script).toContain('hi there')
    expect(script).toMatch(/tmux -L maru-term send-keys -t =maru-term:=\S+ Enter/)
  })

  it('logs the tmux a terminal opened with and a listing that leaves it out', async () => {
    const t = setup(root, auditFile, {
      windows: [],
      shell: (script) =>
        script.includes('maru-term')
          ? 'D\t/opt/homebrew/bin/tmux\ttmux 3.6b\nO\t/home/test/code\n'
          : '',
    })
    const opened = (await t.invoke(RUNS_CHANNEL.openTerminal, {
      location: 'local',
      folder: '~/code',
    })) as { ok: true; terminal: { key: string } }
    const { key } = opened.terminal
    await vi.waitFor(() =>
      expect(t.infos).toEqual([
        `runs: open terminal ${key}: shell tmux /opt/homebrew/bin/tmux (tmux 3.6b); LC_ALL=unset LC_CTYPE=unset LANG=unset`,
        `runs: open terminal ${key}: app tmux -V unknown`,
      ]),
    )

    await t.invoke(RUNS_CHANNEL.list)
    await t.invoke(RUNS_CHANNEL.list)
    expect(t.warnings).toEqual([
      `runs: terminals on local: 0 of 0 maru-term windows matched; just opened but not listed: ${key}`,
    ])

    t.tmux.windowsOn('maru-term').add(`maru-term\t${key.split('/')[2]}`)
    await t.invoke(RUNS_CHANNEL.list)
    await t.invoke(RUNS_CHANNEL.list)
    expect(t.infos.at(-1)).toBe('runs: terminals on local: 1 of 1 maru-term windows matched')
    expect(t.infos).toHaveLength(3)
  })

  it('returns the new terminal before app tmux -V finishes', async () => {
    let releaseVersion: () => void = () => undefined
    const holdVersion = new Promise<void>((resolve) => {
      releaseVersion = resolve
    })
    const t = setup(root, auditFile, {
      shell: (script) =>
        script.includes('maru-term') ? 'D\t/usr/bin/tmux\ttmux 3.0a\nO\t/home/test\n' : '',
      holdVersion,
    })
    const opened = (await t.invoke(RUNS_CHANNEL.openTerminal, {
      location: 'local',
      folder: '~',
    })) as { ok: true; shellMs: number; terminal: { key: string } }

    expect(opened.ok).toBe(true)
    expect(opened.shellMs).toBeGreaterThanOrEqual(0)
    expect(t.infos).toEqual([
      `runs: open terminal ${opened.terminal.key}: shell tmux /usr/bin/tmux (tmux 3.0a); LC_ALL=unset LC_CTYPE=unset LANG=unset`,
    ])
    expect(t.tmux.callsTo('-V')).toEqual([])

    releaseVersion()
    await vi.waitFor(() =>
      expect(t.infos).toContain(`runs: open terminal ${opened.terminal.key}: app tmux -V unknown`),
    )
    expect(t.tmux.callsTo('-V')).toEqual([['-V']])
    await t.invoke(RUNS_CHANNEL.openTerminal, { location: 'local', folder: '~' })
    expect(t.tmux.callsTo('-V')).toEqual([['-V']])
  })

  it('falls back to a plain login shell when tmux is missing, kept until closed', async () => {
    const t = setup(root, auditFile, { shell: () => 'E no-tmux\n' })
    const opened = (await t.invoke(RUNS_CHANNEL.openTerminal, {
      location: 'local',
      folder: '~/code',
    })) as { ok: true; terminal: { key: string; persistent: boolean } }

    expect(opened).toMatchObject({ ok: true, terminal: { persistent: false } })
    const [pty] = t.ptys
    expect(pty?.args).toEqual(['-l'])
    expect(pty?.options).toMatchObject({ cwd: '/home/test/code' })
    pty?.emitData('$ ')

    expect(await t.invoke(RUNS_CHANNEL.attach, opened.terminal.key, 80, 24)).toEqual({
      kind: 'live',
      control: 'control',
    })
    expect(t.sent).toContainEqual([RUNS_CHANNEL.data, opened.terminal.key, '$ '])
    t.send(RUNS_CHANNEL.input, opened.terminal.key, 'pwd\r')
    expect(pty?.written).toEqual(['pwd\r'])
    t.send(RUNS_CHANNEL.detach, opened.terminal.key)
    expect(pty?.killed).toBe(false)
    const listing = (await t.invoke(RUNS_CHANNEL.list)) as RunsListing
    expect(listing.terminals.map((term) => [term.key, term.persistent])).toEqual([
      [opened.terminal.key, false],
    ])

    expect(await t.invoke(RUNS_CHANNEL.closeTerminal, opened.terminal.key)).toEqual({ ok: true })
    expect(pty?.killed).toBe(true)
    expect(((await t.invoke(RUNS_CHANNEL.list)) as RunsListing).terminals).toEqual([])
  })

  it('shows where an ssh in a plain shell is connected, display only', async () => {
    const foreground = { argv: ['-bash'] as string[] | null, pids: [] as number[] }
    const t = setup(root, auditFile, { shell: () => 'E no-tmux\n', foreground })
    const opened = (await t.invoke(RUNS_CHANNEL.openTerminal, {
      location: 'local',
      folder: '~/code',
    })) as { ok: true; terminal: { key: string } }
    const { key } = opened.terminal
    const [pty] = t.ptys
    const remotes = () => t.sent.filter((m) => m[0] === RUNS_CHANNEL.remote && m[1] === key)
    await t.invoke(RUNS_CHANNEL.attach, key, 80, 24)

    pty?.emitData('$ ')
    await vi.waitFor(() => expect(foreground.pids).toEqual([pty?.pid]))
    expect(remotes()).toEqual([])

    foreground.argv = ['ssh', '-p', '22', '-i', 'key', 'test@build-box', 'uptime']
    pty?.emitData('ssh build-box\r\n')
    await vi.waitFor(() =>
      expect(remotes()).toEqual([
        [RUNS_CHANNEL.remote, key, { host: 'build-box', cwd: null, shellHost: 'test-mac' }],
      ]),
    )
    const listing = (await t.invoke(RUNS_CHANNEL.list)) as RunsListing
    expect(listing.locations.map((l) => [l.id, l.label])).toEqual([[LOCAL_LOCATION, 'This Mac']])
    expect(listing.terminals.map((term) => [term.key, term.location, term.cwd])).toEqual([
      [key, LOCAL_LOCATION, '/home/test/code'],
    ])

    foreground.argv = ['-bash']
    pty?.emitData('logout\r\n$ ')
    await vi.waitFor(() => expect(remotes().at(-1)).toEqual([RUNS_CHANNEL.remote, key, null]))
    expect(remotes()).toHaveLength(2)
  })

  it('reads the ssh host of a tmux terminal from its pane', async () => {
    const foreground = { argv: ['/usr/bin/ssh', '-J', 'jump', 'build-box'], pids: [] as number[] }
    const t = setup(root, auditFile, {
      shell: (script) => (script.includes('maru-term') ? 'O\t/home/test/code\n' : ''),
      foreground,
    })
    const opened = (await t.invoke(RUNS_CHANNEL.openTerminal, {
      location: 'local',
      folder: '~/code',
    })) as { ok: true; terminal: { key: string } }
    const { key } = opened.terminal
    t.tmux.windowsOn('maru-term').add(`maru-term\t${key.split('/')[2]}`)
    t.tmux.state.pane = 'ssh\t4321\tfile://test-mac/home/test/code\ttest-mac\n'
    await t.invoke(RUNS_CHANNEL.attach, key, 80, 24)
    t.ptys.at(-1)?.emitData('ssh build-box\r\n')
    await vi.waitFor(() =>
      expect(t.sent).toContainEqual([
        RUNS_CHANNEL.remote,
        key,
        { host: 'build-box', cwd: null, shellHost: 'test-mac' },
      ]),
    )
    expect(foreground.pids).toEqual([4321])
  })

  it('closes a plain shell that already exited as a success (#304)', async () => {
    const t = setup(root, auditFile, { shell: () => 'E no-tmux\n' })
    const opened = (await t.invoke(RUNS_CHANNEL.openTerminal, {
      location: 'local',
      folder: '~/code',
    })) as { ok: true; terminal: { key: string } }
    t.ptys[0]?.exit()

    expect(await t.invoke(RUNS_CHANNEL.closeTerminal, opened.terminal.key)).toEqual({ ok: true })
    expect(((await t.invoke(RUNS_CHANNEL.list)) as RunsListing).terminals).toEqual([])
  })

  it('closes a tmux terminal whose window already closed with its shell (#304)', async () => {
    const t = setup(root, auditFile, {
      shell: (script) => (script.includes('maru-term') ? 'O\t/home/test/code\n' : ''),
    })
    const opened = (await t.invoke(RUNS_CHANNEL.openTerminal, {
      location: 'local',
      folder: '~/code',
    })) as { ok: true; terminal: { key: string } }
    const id = opened.terminal.key.split('/')[2] ?? ''
    expect(t.tmux.windowsOn('maru-term').has(`maru-term\t${id}`)).toBe(false)

    expect(await t.invoke(RUNS_CHANNEL.closeTerminal, opened.terminal.key)).toEqual({ ok: true })
    expect(t.tmux.callsTo('kill-window')).toEqual([
      ['-L', 'maru-term', 'kill-window', '-t', `=maru-term:=${id}`],
    ])
  })

  it('closes a terminal whose location is no longer configured (#304)', async () => {
    const t = setup(root, auditFile)
    expect(await t.invoke(RUNS_CHANNEL.closeTerminal, 'term/ssh:gone-box/shell-1')).toEqual({
      ok: true,
    })
  })

  it('ends plain shells of a host removed in Settings, and keeps the others', async () => {
    const remote = fakeRemote()
    const t = setup(root, auditFile, {
      remotesFor: (settings) => (settings.remotes.length > 0 ? [remote] : []),
      shell: () => 'E no-tmux\n',
    })
    await t.invoke(RUNS_CHANNEL.saveSettings, {
      ...localSettings(root),
      remotes: [{ host: 'test-box', session: 'maru', root: '~/dev/maru-runs' }],
    })
    await t.invoke(RUNS_CHANNEL.openTerminal, { location: 'ssh:test-box', folder: '~' })
    await t.invoke(RUNS_CHANNEL.openTerminal, { location: 'local', folder: '~' })
    const [remotePty, localPty] = t.ptys

    await t.invoke(RUNS_CHANNEL.saveSettings, localSettings(root))

    expect(remotePty?.killed).toBe(true)
    expect(localPty?.killed).toBe(false)
  })

  it('stops a run Maru launched on an ssh host by closing its window after the grace', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const remote = fakeRemote({ runs: ['20261115-1830-remote'], ownsWindow: true })
    const t = setup(root, auditFile, { remotes: [remote] })
    const result = t.invoke(RUNS_CHANNEL.stop, 'run/ssh:test-box/20261115-1830-remote')
    await vi.advanceTimersByTimeAsync(5000)
    expect(await result).toEqual({ ok: true })
    const calls = (remote as unknown as { calls: string[][] }).calls
    expect(calls.map((c) => c[0])).toEqual(expect.arrayContaining(['send-keys', 'kill-window']))
  })

  it('logs why a shell could not spawn, not only in the pane', async () => {
    const t = setup(root, auditFile, {
      shell: () => 'E no-tmux\n',
      spawnError: new Error('posix_spawnp failed.'),
    })
    expect(await t.invoke(RUNS_CHANNEL.openTerminal, { location: 'local', folder: '~' })).toEqual({
      ok: false,
      reason: 'Could not open a terminal.',
    })
    expect(t.warnings).toEqual(['runs: open terminal on local failed: Error: posix_spawnp failed.'])
  })

  it('says why a terminal could not open', async () => {
    const t = setup(root, auditFile, { shell: () => 'E no-folder\n' })
    expect(
      await t.invoke(RUNS_CHANNEL.openTerminal, { location: 'local', folder: '~/missing' }),
    ).toEqual({ ok: false, reason: 'That folder does not exist on This Mac.' })
    expect(
      await t.invoke(RUNS_CHANNEL.openTerminal, { location: 'local', folder: 'relative' }),
    ).toMatchObject({ ok: false })
    expect(t.remembered).toEqual([])
  })

  it('reports whether a location has tmux', async () => {
    const t = setup(root, auditFile, { shell: () => 'tmux\n' })
    expect(await t.invoke(RUNS_CHANNEL.capabilities, 'local')).toEqual({
      location: 'local',
      tmux: true,
      problem: null,
    })
  })

  it('rejects every request from another window or a child frame', async () => {
    const t = setup(root, auditFile)
    for (const event of [t.otherWindow, t.childFrame]) {
      await expect(t.invokeAs(event, RUNS_CHANNEL.list)).rejects.toThrow()
      await expect(t.invokeAs(event, RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)).rejects.toThrow()
      await expect(t.invokeAs(event, RUNS_CHANNEL.stop, LIVE_KEY)).rejects.toThrow()
      await expect(t.invokeAs(event, RUNS_CHANNEL.readClipboard)).rejects.toThrow()
    }
    expect(t.tmux.callsTo('new-session')).toEqual([])
    expect(t.tmux.callsTo('send-keys')).toEqual([])
    await expect(access(join(root, LIVE, '.stopped'))).rejects.toThrow()
  })

  it('attaches a live run through a pty running tmux attach with ignore-size', async () => {
    const t = setup(root, auditFile)

    expect(await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 100, 30)).toEqual({
      kind: 'live',
      control: 'watching',
    })

    const [created] = t.tmux.callsTo('new-session')
    const viewer = created?.[created.indexOf('-s') + 1] ?? ''
    expect(viewer).toMatch(/^maru-view-4242-/)
    expect(t.tmux.callsTo('link-window')[0]).toEqual(
      expect.arrayContaining(['-s', `=classify-test:=${LIVE}`]),
    )
    expect(t.ptys).toHaveLength(1)
    const [pty] = t.ptys
    expect(pty?.file).toBe('tmux')
    expect(pty?.args).toEqual([
      '-u',
      'attach-session',
      '-f',
      'ignore-size,read-only',
      '-t',
      `=${viewer}`,
    ])
    expect(pty?.options).toMatchObject({ cols: 100, rows: 30 })
    expect(pty?.options.env).toMatchObject({ TERM: 'xterm-256color', COLORTERM: 'truecolor' })
    expect(pty?.options.env).not.toHaveProperty('TMUX')
    expect(pty?.options.env).not.toHaveProperty('TMUX_PANE')
  })

  it('forwards pty output to the window, coalesced', async () => {
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)

    t.ptys[0]?.emitData('hello')
    t.ptys[0]?.emitData(' world')

    await vi.waitFor(() =>
      expect(t.sent.filter((m) => m[0] === RUNS_CHANNEL.data)).toEqual([
        [RUNS_CHANNEL.data, LIVE_KEY, 'hello world'],
      ]),
    )
  })

  it('rejects invalid attach payloads without touching tmux', async () => {
    const t = setup(root, auditFile)
    for (const args of [
      ['../../etc', 80, 24],
      [LIVE, 1, 24],
      [LIVE, 80, 501],
      [LIVE, 80.5, 24],
      [LIVE, '80', 24],
    ]) {
      await expect(t.invoke(RUNS_CHANNEL.attach, ...args)).rejects.toThrow()
    }
    expect(t.tmux.callsTo('new-session')).toEqual([])
    expect(t.ptys).toEqual([])
  })

  it('shows an ended run as its tty.log tail without a pty', async () => {
    const t = setup(root, auditFile)
    expect(await t.invoke(RUNS_CHANNEL.attach, ENDED_KEY, 80, 24)).toEqual({
      kind: 'log',
      text: 'hello\r\n\x1b[32mworld\x1b[0m\r\n',
    })
    expect(t.ptys).toEqual([])
  })

  it('shares one pty between attaches and redraws it for the newcomer', async () => {
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)

    expect(t.ptys).toHaveLength(1)
    await vi.waitFor(() =>
      expect(t.tmux.callsTo('refresh-client')).toEqual([['refresh-client', '-t', '/dev/pts/9']]),
    )
  })

  it('kills the pty and the viewer session only when the last attach detaches', async () => {
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)
    const [pty] = t.ptys
    const viewer = pty ? t.viewerOf(pty) : ''

    t.send(RUNS_CHANNEL.detach, LIVE_KEY)
    expect(pty?.killed).toBe(false)
    expect(t.tmux.callsTo('kill-session')).toEqual([])

    t.send(RUNS_CHANNEL.detach, LIVE_KEY)
    expect(pty?.killed).toBe(true)
    expect(t.tmux.callsTo('kill-session')).toEqual([['kill-session', '-t', `=${viewer}`]])
  })

  it('drops input while watching', async () => {
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)

    t.send(RUNS_CHANNEL.input, LIVE_KEY, 'ls\r')

    expect(t.ptys[0]?.written).toEqual([])
  })

  it('takes control by re-attaching read-write, and hands it back the same way', async () => {
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)
    const watching = t.ptys[0] as FakePty

    expect(await t.invoke(RUNS_CHANNEL.control, LIVE_KEY, 'control')).toBe('control')

    expect(watching.killed).toBe(true)
    expect(t.ptys).toHaveLength(2)
    expect(t.ptys[1]?.args).toEqual(expect.arrayContaining(['-f', 'ignore-size']))
    expect(t.statuses()).toEqual(['connected'])
    t.send(RUNS_CHANNEL.input, LIVE_KEY, 'y\r')
    expect(t.ptys[1]?.written).toEqual(['y\r'])

    expect(await t.invoke(RUNS_CHANNEL.control, LIVE_KEY, 'watching')).toBe('watching')
    expect(t.ptys[2]?.args).toEqual(expect.arrayContaining(['-f', 'ignore-size,read-only']))
    t.send(RUNS_CHANNEL.input, LIVE_KEY, 'n\r')
    expect(t.ptys[2]?.written).toEqual([])
    await expect(t.invoke(RUNS_CHANNEL.control, LIVE_KEY, 'admin')).rejects.toThrow()
    await expect(
      t.invokeAs(t.otherWindow, RUNS_CHANNEL.control, LIVE_KEY, 'control'),
    ).rejects.toThrow()
  })

  it('writes trusted input to the pty and drops untrusted or invalid input', async () => {
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)
    await t.invoke(RUNS_CHANNEL.control, LIVE_KEY, 'control')
    const pty = t.ptys.at(-1)

    t.send(RUNS_CHANNEL.input, LIVE_KEY, 'ls\r')
    t.sendAs(t.otherWindow, RUNS_CHANNEL.input, LIVE_KEY, 'rm -rf ~\r')
    t.sendAs(t.childFrame, RUNS_CHANNEL.input, LIVE_KEY, 'rm -rf ~\r')
    t.send(RUNS_CHANNEL.input, LIVE_KEY, 'x'.repeat(64 * 1024 + 1))
    t.send(RUNS_CHANNEL.input, LIVE_KEY, 42)
    t.send(RUNS_CHANNEL.input, 'bad id', 'ls\r')

    expect(pty?.written).toEqual(['ls\r'])
  })

  it('resizes the pty and scrolls tmux history for valid requests only', async () => {
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)
    const pane = `=${t.ptys[0] ? t.viewerOf(t.ptys[0]) : ''}:`

    t.send(RUNS_CHANNEL.resize, LIVE_KEY, 120, 40)
    t.send(RUNS_CHANNEL.resize, LIVE_KEY, 1000, 40)
    t.send(RUNS_CHANNEL.scroll, LIVE_KEY, -3)
    t.send(RUNS_CHANNEL.scroll, LIVE_KEY, 1001)
    t.send(RUNS_CHANNEL.scroll, LIVE_KEY, 0.5)

    expect(t.ptys[0]?.options).toMatchObject({ cols: 120, rows: 40 })
    await vi.waitFor(() =>
      expect(t.tmux.callsTo('send-keys')).toEqual([
        ['send-keys', '-t', pane, '-X', '-N', '3', 'scroll-up'],
      ]),
    )
    expect(t.tmux.callsTo('copy-mode')).toEqual([['copy-mode', '-e', '-t', pane]])
  })

  it('leaves copy mode before writing control input, and never sends arrow keys', async () => {
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)
    await t.invoke(RUNS_CHANNEL.control, LIVE_KEY, 'control')
    const pane = `=${t.ptys.at(-1) ? t.viewerOf(t.ptys.at(-1) as FakePty) : ''}:`
    t.send(RUNS_CHANNEL.scroll, LIVE_KEY, -3)
    await vi.waitFor(() =>
      expect(t.tmux.callsTo('send-keys')).toEqual([
        ['send-keys', '-t', pane, '-X', '-N', '3', 'scroll-up'],
      ]),
    )
    t.send(RUNS_CHANNEL.input, LIVE_KEY, 'x')
    await vi.waitFor(() =>
      expect(t.tmux.callsTo('send-keys')).toEqual([
        ['send-keys', '-t', pane, '-X', '-N', '3', 'scroll-up'],
        ['send-keys', '-t', pane, '-X', 'cancel'],
      ]),
    )
    expect(t.ptys.at(-1)?.written).toEqual(['x'])
    expect(t.tmux.state.calls.some((args) => args.includes('Up') || args.includes('Down'))).toBe(
      false,
    )
  })

  it('reconnects with backoff when the pty exits while the window is alive', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)

    t.ptys[0]?.exit()
    await vi.waitFor(() => expect(t.statuses()).toEqual(['reconnecting']))
    expect(t.ptys).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(250)
    await vi.waitFor(() => expect(t.statuses()).toEqual(['reconnecting', 'connected']))
    expect(t.ptys).toHaveLength(2)
    expect(t.viewerOf(t.ptys[1] as FakePty)).not.toBe(t.viewerOf(t.ptys[0] as FakePty))

    expect(t.ptys[1]?.args).toEqual(expect.arrayContaining(['ignore-size,read-only']))
  })

  it('gives up after the backoff runs out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)

    for (const delay of [250, 1000, 3000]) {
      t.ptys.at(-1)?.exit()
      await vi.advanceTimersByTimeAsync(delay)
    }
    t.ptys.at(-1)?.exit()

    await vi.waitFor(() => expect(t.statuses().at(-1)).toBe('disconnected'))
    expect(t.ptys).toHaveLength(4)
  })

  it('stops reconnecting once the last viewer detaches', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)
    t.tmux.state.calls.length = 0

    t.ptys[0]?.exit()
    await vi.waitFor(() => expect(t.statuses()).toEqual(['reconnecting']))
    t.send(RUNS_CHANNEL.detach, LIVE_KEY)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(t.ptys).toHaveLength(1)
    expect(t.tmux.callsTo('new-session')).toEqual([])
  })

  it('reports disconnected when the run window is gone', async () => {
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)

    t.tmux.state.windows.clear()
    t.ptys[0]?.exit()

    await vi.waitFor(() => expect(t.statuses()).toEqual(['disconnected']))
    expect(t.ptys).toHaveLength(1)
  })

  it('drops the subscriptions of a reloaded page', async () => {
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)

    t.contentsEvents.get('did-start-navigation')?.({ isMainFrame: true, isSameDocument: false })

    expect(t.ptys[0]?.killed).toBe(true)
  })

  it('stops a run: .stopped, Ctrl-C, then kill-window after the grace period', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const t = setup(root, auditFile)
    const target = `=classify-test:=${LIVE}`

    const result = t.invoke(RUNS_CHANNEL.stop, LIVE_KEY)

    await vi.waitFor(() =>
      expect(t.tmux.callsTo('send-keys')).toEqual([['send-keys', '-t', target, 'C-c']]),
    )
    expect(await readFile(join(root, LIVE, '.stopped'), 'utf8')).toMatch(/^\d{4}-\d\d-\d\dT/)
    expect(t.tmux.callsTo('kill-window')).toEqual([])

    await vi.advanceTimersByTimeAsync(5000)
    expect(await result).toEqual({ ok: true })
    expect(t.tmux.callsTo('kill-window')).toEqual([['kill-window', '-t', target]])
    await expect(access(join(root, LIVE, 'ended_at'))).rejects.toThrow()
  })

  it('leaves the window alone when Ctrl-C ended it within the grace period', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const t = setup(root, auditFile)

    const result = t.invoke(RUNS_CHANNEL.stop, LIVE_KEY)
    await vi.waitFor(() => expect(t.tmux.callsTo('send-keys')).toHaveLength(1))
    t.tmux.state.windows.clear()
    await vi.advanceTimersByTimeAsync(5000)

    expect(await result).toEqual({ ok: true })
    expect(t.tmux.callsTo('kill-window')).toEqual([])
  })

  it('refuses to stop a run that has ended', async () => {
    const t = setup(root, auditFile, { windows: [`classify-test:${ENDED}`] })
    expect(await t.invoke(RUNS_CHANNEL.stop, ENDED_KEY)).toMatchObject({ ok: false })
    await expect(access(join(root, ENDED, '.stopped'))).rejects.toThrow()
    expect(t.tmux.callsTo('send-keys')).toEqual([])
  })

  it('audits attach, detach with the input size, and stop, never the input itself', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)
    await t.invoke(RUNS_CHANNEL.control, LIVE_KEY, 'control')
    t.send(RUNS_CHANNEL.input, LIVE_KEY, 'secret-token-한글\r')
    t.send(RUNS_CHANNEL.detach, LIVE_KEY)
    const stopped = t.invoke(RUNS_CHANNEL.stop, LIVE_KEY)
    await vi.waitFor(() => expect(t.tmux.callsTo('send-keys')).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(5000)
    await stopped

    await vi.waitFor(async () => expect(await auditLines()).toHaveLength(4))
    const lines = await auditLines()
    expect(lines.map((l) => [l.action, l.key])).toEqual([
      ['attach', LIVE_KEY],
      ['control', LIVE_KEY],
      ['detach', LIVE_KEY],
      ['stop', LIVE_KEY],
    ])
    expect(lines[1]?.detail).toEqual({ control: 'control' })
    expect(lines[2]?.detail).toEqual({ inputBytes: Buffer.byteLength('secret-token-한글\r') })
    expect(lines.every((l) => (l as unknown as { client: string }).client === 'desktop')).toBe(true)
    expect(await readFile(auditFile, 'utf8')).not.toContain('secret-token')
    expect((await stat(auditFile)).mode & 0o777).toBe(0o600)
    expect((await stat(join(root, 'user-data', 'audit'))).mode & 0o777).toBe(0o700)
  })

  it('copies to and reads from the clipboard through main', async () => {
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.copy, 'selected text')
    expect(t.clipboard.text).toBe('selected text')
    expect(await t.invoke(RUNS_CHANNEL.readClipboard)).toBe('selected text')
    await expect(t.invoke(RUNS_CHANNEL.copy, 42)).rejects.toThrow()
  })

  it('reaps unattached viewer sessions left by other processes only', async () => {
    const t = setup(root, auditFile, {
      terminalSessions: [
        'maru-view-2-1\t1',
        'maru-view-4242-1\t0',
        'classify-test-runviewer\t0',
        'work\t0',
        'maru-view-1-3\t0',
      ],
    })
    await vi.waitFor(() =>
      expect(t.tmux.callsTo('kill-session')).toEqual([
        ['-L', 'maru-term', 'kill-session', '-t', '=maru-view-1-3'],
      ]),
    )
    expect(t.tmux.callsTo('list-sessions')).toEqual([
      ['-L', 'maru-term', 'list-sessions', '-F', '#{session_name}\t#{session_attached}'],
    ])
  })

  it('types a local terminal path and does not copy the file', async () => {
    const t = setup(root, auditFile)
    const file = join(root, 'note.txt')
    await writeFile(file, 'hello')
    const result = await t.invoke(
      RUNS_CHANNEL.placeFiles,
      { kind: 'session', key: 'term/local/shell-1' },
      { paths: [file], files: [] },
    )
    expect(result).toEqual({ ok: true, text: file })
    await expect(stat(join(root, '.cache', 'maru', 'drops'))).rejects.toThrow()
  })

  it('uploads an ssh terminal drop through sh and types the printed path', async () => {
    const scripts: string[] = []
    const t = setup(root, auditFile, {
      remotes: [fakeRemote()],
      uploadExec:
        () =>
        async (command, stdin = '') => {
          scripts.push(`${command}\n${stdin}`)
          const id = /dest="\$root\/([a-f0-9]{16})"/.exec(stdin)?.[1] ?? ''
          return { ok: true, stdout: `/home/remote/.cache/maru/drops/${id}/note.txt\n` }
        },
    })
    const file = join(root, 'note.txt')
    await writeFile(file, 'hello')
    const result = await t.invoke(
      RUNS_CHANNEL.placeFiles,
      { kind: 'session', key: 'term/ssh:test-box/shell-1' },
      { paths: [file], files: [] },
    )
    expect(result).toEqual({
      ok: true,
      text: expect.stringMatching(
        /^\/home\/remote\/\.cache\/maru\/drops\/[a-f0-9]{16}\/note\.txt$/,
      ),
    })
    expect(scripts[0]).toContain('sh -s')
    expect(scripts[0]).toContain(Buffer.from('hello').toString('base64'))
  })

  it('saves a pasted image on this computer and refuses a pasted file over the paste limit', async () => {
    const t = setup(root, auditFile, { toPng: () => new Uint8Array([1, 2, 3, 4]) })
    const saved = await t.invoke(
      RUNS_CHANNEL.placeFiles,
      { kind: 'here' },
      { paths: [], files: [{ name: 'shot.jpg', bytes: new Uint8Array([9]), png: true }] },
    )
    const text =
      saved && typeof saved === 'object' && 'text' in saved && typeof saved.text === 'string'
        ? saved.text
        : ''
    expect(text.startsWith(join(root, '.cache', 'maru', 'drops'))).toBe(true)
    expect(text.endsWith('/shot.png')).toBe(true)
    expect(new Uint8Array(await readFile(text))).toEqual(new Uint8Array([1, 2, 3, 4]))
    const refused = await t.invoke(
      RUNS_CHANNEL.placeFiles,
      { kind: 'here' },
      {
        paths: [],
        files: [{ name: 'big.png', bytes: new Uint8Array(PASTE_MAX_BYTES + 1), png: true }],
      },
    )
    expect(refused).toEqual({ ok: false, reason: 'big.png is over the 20 MB limit.' })
  })

  it('refuses a drop main cannot place', async () => {
    const t = setup(root, auditFile)
    expect(
      await t.invoke(RUNS_CHANNEL.placeFiles, { kind: 'nope' }, { paths: ['/srv/a'], files: [] }),
    ).toEqual({ ok: false, reason: 'Could not place the file.' })
    expect(
      await t.invoke(
        RUNS_CHANNEL.placeFiles,
        { kind: 'ssh', host: 'test-box' },
        { paths: ['/srv/a'], files: [] },
      ),
    ).toEqual({ ok: false, reason: 'Could not upload the file.' })
  })

  it('closes every attachment and unregisters on dispose', async () => {
    const t = setup(root, auditFile)
    await t.invoke(RUNS_CHANNEL.attach, LIVE_KEY, 80, 24)

    t.dispose()
    t.dispose()

    expect(t.ptys[0]?.killed).toBe(true)
    expect(t.handlers.size).toBe(0)
    expect(t.listeners.size).toBe(0)
  })
})
