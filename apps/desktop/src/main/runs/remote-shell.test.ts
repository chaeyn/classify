import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunsSource } from '@chaeyn/classify-runner'
import { createFakeTmux } from '@chaeyn/classify-runner/test-support'
import type { RemoteShell } from '../../shared/remote-shell'
import type { SessionKey } from '../../shared/runs'
import {
  createForegroundReader,
  createRemoteShellWatch,
  probeTmuxPane,
  type ForegroundProbe,
} from './remote-shell'

const KEY = 'term/local/shell-1' as SessionKey

function fakeProcesses() {
  const state = { probe: null as ForegroundProbe | null, calls: 0 }
  return {
    state,
    probe: async () => {
      state.calls++
      return state.probe
    },
  }
}

const shell = (argv: string[], path = '', title = ''): ForegroundProbe => ({
  argv,
  path,
  title,
  shellHost: 'test-mac',
})

describe('createRemoteShellWatch', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function watch() {
    const processes = fakeProcesses()
    const seen: (RemoteShell | null)[] = []
    const remote = createRemoteShellWatch({ probe: processes.probe, delayMs: 100 })
    const poke = () => remote.poke(KEY, 1, (_key, value) => void seen.push(value))
    return { processes, seen, remote, poke }
  }

  it('reports ssh when it becomes the foreground process and clears it when it exits', async () => {
    const { processes, seen, poke } = watch()
    processes.state.probe = shell(['-zsh'])
    poke()
    await vi.advanceTimersByTimeAsync(100)
    expect(seen).toEqual([])

    processes.state.probe = shell(['ssh', 'test@build-box'])
    poke()
    await vi.advanceTimersByTimeAsync(100)
    expect(seen).toEqual([{ host: 'build-box', cwd: null, shellHost: 'test-mac' }])

    poke()
    await vi.advanceTimersByTimeAsync(100)
    expect(seen).toHaveLength(1)

    processes.state.probe = shell(['-zsh'])
    poke()
    await vi.advanceTimersByTimeAsync(100)
    expect(seen.at(-1)).toBeNull()
  })

  it('checks once per delay however much output arrives', async () => {
    const { processes, poke } = watch()
    for (let i = 0; i < 50; i++) poke()
    await vi.advanceTimersByTimeAsync(100)
    expect(processes.state.calls).toBe(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(processes.state.calls).toBe(1)
  })

  it('shows the remote path from OSC 7 and hides the local one', async () => {
    const { processes, seen, poke } = watch()
    processes.state.probe = shell(['ssh', 'alias'], 'file://test-mac/Users/test')
    poke()
    await vi.advanceTimersByTimeAsync(100)
    expect(seen.at(-1)).toEqual({ host: 'alias', cwd: null, shellHost: 'test-mac' })

    processes.state.probe = shell(['ssh', 'alias'], 'file://build-box/srv/my%20app')
    poke()
    await vi.advanceTimersByTimeAsync(100)
    expect(seen.at(-1)).toEqual({ host: 'build-box', cwd: '/srv/my app', shellHost: 'test-mac' })
  })

  it('trusts only pane hints that changed after ssh started when the shell host is unknown', async () => {
    const { processes, seen, poke } = watch()
    const remote = (path: string): ForegroundProbe => ({
      argv: ['ssh', 'inner-box'],
      path,
      title: '',
      shellHost: null,
    })
    processes.state.probe = remote('file://outer-box/home/test')
    poke()
    await vi.advanceTimersByTimeAsync(100)
    expect(seen.at(-1)).toEqual({ host: 'inner-box', cwd: null, shellHost: null })

    processes.state.probe = remote('file://inner-box/srv')
    poke()
    await vi.advanceTimersByTimeAsync(100)
    expect(seen.at(-1)).toEqual({ host: 'inner-box', cwd: '/srv', shellHost: null })
  })

  it('sends a late listener the current state and clears it when the shell ends', async () => {
    const { processes, remote, poke } = watch()
    processes.state.probe = shell(['ssh', 'build-box'])
    poke()
    await vi.advanceTimersByTimeAsync(100)
    const late: (RemoteShell | null)[] = []
    remote.poke(KEY, 2, (_key, value) => void late.push(value))
    expect(late).toEqual([{ host: 'build-box', cwd: null, shellHost: 'test-mac' }])
    remote.forget(KEY)
    expect(late.at(-1)).toBeNull()
  })

  it('stops checking once every view detached', async () => {
    const { processes, remote, poke } = watch()
    poke()
    remote.unlisten(1, KEY)
    await vi.advanceTimersByTimeAsync(500)
    expect(processes.state.calls).toBe(0)
  })
})

const source = (
  kind: 'local' | 'ssh',
  exec: RunsSource['exec'] = async () => ({ ok: true, stdout: '' }),
) =>
  ({
    location: { id: kind === 'local' ? 'local' : 'ssh:test-box', kind, label: 'x' },
    tmux: createFakeTmux().tmux,
    exec,
  }) as unknown as RunsSource

describe('probeTmuxPane', () => {
  it('always reads argv locally, where a wrapper script hides behind its interpreter', async () => {
    const tmux = createFakeTmux()
    const src = { ...source('local'), tmux: tmux.tmux } as RunsSource
    const read = vi.fn(async () => ['/bin/sh', '/usr/local/bin/ssh', 'build-box'])
    tmux.state.pane = 'sh\t100\t\t\n'
    expect((await probeTmuxPane(src, 'shell-1', read, 'test-mac'))?.argv).toEqual([
      '/bin/sh',
      '/usr/local/bin/ssh',
      'build-box',
    ])
    expect(tmux.callsTo('display-message')[0]?.slice(0, 2)).toEqual(['-L', 'maru-term'])
  })

  it('reads argv on a remote host only when the pane runs ssh or mosh', async () => {
    const tmux = createFakeTmux()
    const src = { ...source('ssh'), tmux: tmux.tmux } as RunsSource
    const read = vi.fn(async () => ['ssh', 'build-box'])
    tmux.state.pane = 'zsh\t100\t\ttest-mac\n'
    expect(await probeTmuxPane(src, 'shell-1', read, 'test-mac')).toEqual(shell([], '', 'test-mac'))
    expect(read).not.toHaveBeenCalled()

    tmux.state.pane = 'ssh\t100\tfile://build-box/srv\ttest@build-box: /srv\n'
    expect(await probeTmuxPane(src, 'shell-1', read, 'test-mac')).toEqual(
      shell(['ssh', 'build-box'], 'file://build-box/srv', 'test@build-box: /srv'),
    )
    expect(read).toHaveBeenCalledWith(src, 100)
    expect(tmux.callsTo('display-message')[0]).toContain('=maru-term:=shell-1')
    expect(tmux.state.calls.some((call) => call[0] === '-L')).toBe(false)
  })
})

describe('createForegroundReader', () => {
  it('asks ps on a remote host and splits its argv', async () => {
    const scripts: string[] = []
    const read = createForegroundReader('linux')
    const remote = source('ssh', async (command) => {
      scripts.push(command)
      return { ok: true, stdout: 'ssh -p 22 build-box\n' }
    })
    expect(await read(remote, 321)).toEqual(['ssh', '-p', '22', 'build-box'])
    expect(scripts[0]).toContain('-p 321')
    expect(await read(remote, -1)).toBeNull()
  })

  it('reads the pty foreground process group from /proc on Linux', async () => {
    const files: Record<string, string> = {
      '/proc/100/stat': '100 (my (odd) sh) S 1 100 100 34816 200 4194304 0',
      '/proc/200/cmdline': ['ssh', '-p', '22', 'build-box', ''].join('\0'),
    }
    const readText = async (path: string) => {
      const text = files[path]
      if (text === undefined) throw new Error('ENOENT')
      return text
    }
    const read = createForegroundReader('linux', readText)
    expect(await read(source('local'), 100)).toEqual(['ssh', '-p', '22', 'build-box'])
    expect(await read(source('local'), 300)).toBeNull()
  })
})
