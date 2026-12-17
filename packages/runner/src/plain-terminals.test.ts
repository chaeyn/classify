import { describe, expect, it } from 'vitest'
import type { Pty, RunSink, SpawnPty } from './attachments.js'
import { createPlainTerminals } from './plain-terminals.js'
import type { ShellExec } from './shell.js'
import { createLocalSource } from './source.js'
import { createFakeTmux } from './test-support.js'

function fakePty(pid: number) {
  const dataListeners = new Set<(data: string) => void>()
  const exitListeners = new Set<(event: { exitCode: number }) => void>()
  const pty: Pty = {
    pid,
    onData: (listener) => {
      dataListeners.add(listener)
      return { dispose: () => void dataListeners.delete(listener) }
    },
    onExit: (listener) => {
      exitListeners.add(listener)
      return { dispose: () => void exitListeners.delete(listener) }
    },
    write: () => {},
    resize: () => {},
    kill: () => {},
  }
  return {
    pty,
    data: (chunk: string) => {
      for (const listener of [...dataListeners]) listener(chunk)
    },
    exit: () => {
      for (const listener of [...exitListeners]) listener({ exitCode: 0 })
    },
  }
}

describe('plain terminals', () => {
  it('reports the shell pid of an open terminal until it exits', () => {
    const shell = fakePty(4242)
    const spawnPty: SpawnPty = () => shell.pty
    const terminals = createPlainTerminals({ spawnPty, env: () => ({}) })
    const exec: ShellExec = () => Promise.resolve({ ok: true, stdout: '' })
    const source = createLocalSource(
      { session: 'maru-runs', root: '~/.maru/runs' },
      { tmux: createFakeTmux().tmux, exec, shell: '/bin/sh', home: '/home/test' },
    )

    const { key } = terminals.open(source, '~', { cols: 80, rows: 24 })

    expect(terminals.pid(key)).toBe(4242)
    shell.exit()
    expect(terminals.pid(key)).toBeNull()
  })

  function openWithSink(pid: number) {
    const shell = fakePty(pid)
    const terminals = createPlainTerminals({ spawnPty: () => shell.pty, env: () => ({}) })
    const exec: ShellExec = () => Promise.resolve({ ok: true, stdout: '' })
    const source = createLocalSource(
      { session: 'maru-runs', root: '~/.maru/runs' },
      { tmux: createFakeTmux().tmux, exec, shell: '/bin/sh', home: '/home/test' },
    )
    const events: string[] = []
    const sink: RunSink = {
      id: 7,
      data: (_key, data) => void events.push(`data:${data}`),
      status: (_key, status) => void events.push(`status:${status}`),
    }
    const { key } = terminals.open(source, '~', { cols: 80, rows: 24 })
    terminals.attach(sink, key)
    return { shell, terminals, key, events }
  }

  it('stops delivering output to the sink after the terminal exits', () => {
    const { shell, terminals, key, events } = openWithSink(4343)
    shell.data('before')
    shell.exit()
    shell.data('after')
    expect(terminals.pid(key)).toBeNull()
    expect(events).toEqual(['data:before', 'status:disconnected'])
  })

  it('stops delivering output to the sink after the terminal closes', () => {
    const { shell, terminals, key, events } = openWithSink(4444)
    shell.data('before')
    expect(terminals.close(key)).toBe(true)
    shell.data('after')
    expect(events).toEqual(['data:before', 'status:disconnected'])
  })
})
