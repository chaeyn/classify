import { describe, expect, it } from 'vitest'
import { createAttachments, type Pty, type RunSink } from './attachments.js'
import {
  LOCAL_LOCATION,
  parseRunId,
  sshLocation,
  type RunId,
  type SessionKey,
} from './model.js'
import type { RunsSource } from './source.js'
import { createFakeTmux } from './test-support.js'

function fakePty(file: string, args: string[]) {
  const listeners: {
    data: ((data: string) => void)[]
    exit: ((event: { exitCode: number }) => void)[]
  } = { data: [], exit: [] }
  const pty: Pty = {
    pid: 123,
    onData: (listener) => {
      listeners.data.push(listener)
      return { dispose: () => {} }
    },
    onExit: (listener) => {
      listeners.exit.push(listener)
      return { dispose: () => {} }
    },
    write: () => {},
    resize: () => {},
    kill: () => {},
  }
  return { file, args, pty }
}

function fakeSource(
  kind: 'local' | 'ssh',
  tmux: ReturnType<typeof createFakeTmux>['tmux'],
): RunsSource {
  return {
    location: {
      id: kind === 'local' ? LOCAL_LOCATION : sshLocation('test-box'),
      kind,
      label: 'test-box',
    },
    tmux,
    exec: () => Promise.resolve({ ok: true, stdout: '' }),
    list: () => Promise.resolve({ records: [], problem: null }),
    find: () => Promise.resolve(null),
    readLog: () => Promise.resolve(''),
    markStopped: () => Promise.resolve(),
    markReported: () => Promise.resolve(true),
    ptyCommand: (args: readonly string[]) =>
      kind === 'local' ? ['tmux', ['-u', ...args]] : ['ssh', ['-tt', 'test-box', ...args]],
    plainShell: () => ({ file: 'sh', args: [] }),
    closeWindowAfterStop: false,
  } as unknown as RunsSource
}

const windowId = parseRunId('term-1') as RunId

const sink: RunSink = {
  id: 1,
  data: () => {},
  status: () => {},
}

describe('attachments tmux sockets', () => {
  it('attaches a local terminal through the dedicated maru-term socket', async () => {
    const fake = createFakeTmux()
    fake.windowsOn('maru-term').add('maru-term\tterm-1')
    const source = fakeSource('local', fake.tmux)
    const spawned: ReturnType<typeof fakePty>[] = []
    const attachments = createAttachments({
      spawnPty: (file, args) => {
        const entry = fakePty(file, args)
        spawned.push(entry)
        return entry.pty
      },
      audit: async () => {},
      env: {},
      pid: 42,
    })
    const key = 'term/local/term-1' as SessionKey

    await attachments.attach(
      sink,
      key,
      { session: 'maru-term', window: windowId },
      { cols: 80, rows: 24 },
      source,
      'control',
    )

    expect(fake.callsTo('new-session')[0]?.slice(0, 2)).toEqual(['-L', 'maru-term'])
    expect(fake.callsTo('link-window')[0]?.slice(0, 2)).toEqual(['-L', 'maru-term'])
    expect(fake.callsTo('set-option')[0]?.slice(0, 2)).toEqual(['-L', 'maru-term'])
    expect(fake.state.calls.every((call) => call[0] === '-L' && call[1] === 'maru-term')).toBe(true)
    expect(spawned[0]?.file).toBe('tmux')
    expect(spawned[0]?.args).toEqual(
      expect.arrayContaining(['-L', 'maru-term', 'attach-session', '-t', '=maru-view-42-1']),
    )

    attachments.detach(sink.id, key)
    expect(fake.callsTo('kill-session')).toEqual([
      ['-L', 'maru-term', 'kill-session', '-t', '=maru-view-42-1'],
    ])
  })

  it('keeps a remote terminal attachment on the default tmux server', async () => {
    const fake = createFakeTmux()
    fake.windowsOn(null).add('maru-term\tterm-1')
    const source = fakeSource('ssh', fake.tmux)
    const spawned: ReturnType<typeof fakePty>[] = []
    const attachments = createAttachments({
      spawnPty: (file, args) => {
        const entry = fakePty(file, args)
        spawned.push(entry)
        return entry.pty
      },
      audit: async () => {},
      env: {},
      pid: 42,
    })
    const key = 'term/ssh:test-box/term-1' as SessionKey

    await attachments.attach(
      sink,
      key,
      { session: 'maru-term', window: windowId },
      { cols: 80, rows: 24 },
      source,
      'control',
    )

    expect(fake.state.calls.every((call) => call[0] !== '-L')).toBe(true)
    expect(spawned[0]?.file).toBe('ssh')
    expect(spawned[0]?.args).not.toContain('-L')
    expect(spawned[0]?.args).toEqual(
      expect.arrayContaining(['-tt', 'test-box', 'attach-session', '-t', '=maru-view-42-1']),
    )

    attachments.detach(sink.id, key)
    expect(fake.callsTo('kill-session')).toEqual([['kill-session', '-t', '=maru-view-42-1']])
  })

  it('reaps stale local terminal viewers on the dedicated socket and remote viewers on default', async () => {
    const local = createFakeTmux()
    local.sessionsOn('maru-term').push('maru-view-2-1\t0')
    local.state.sessions = ['maru-view-3-1\t0']
    const attachments = createAttachments({
      spawnPty: () => fakePty('sh', []).pty,
      audit: async () => {},
      env: {},
      pid: 42,
    })

    await attachments.reapStaleViewers(local.tmux, true)

    expect(local.callsTo('list-sessions')).toEqual([
      ['-L', 'maru-term', 'list-sessions', '-F', '#{session_name}\t#{session_attached}'],
    ])
    expect(local.callsTo('kill-session')).toEqual([
      ['-L', 'maru-term', 'kill-session', '-t', '=maru-view-2-1'],
    ])

    const remote = createFakeTmux()
    remote.state.sessions = ['maru-view-2-1\t0']
    await attachments.reapStaleViewers(remote.tmux, false)
    expect(remote.callsTo('list-sessions')).toEqual([
      ['list-sessions', '-F', '#{session_name}\t#{session_attached}'],
    ])
    expect(remote.callsTo('kill-session')).toEqual([['kill-session', '-t', '=maru-view-2-1']])
  })
})
