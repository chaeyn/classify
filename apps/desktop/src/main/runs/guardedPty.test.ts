import type { Pty } from '@chaeyn/classify-runner'
import { describe, expect, it, vi } from 'vitest'
import { guardPty } from './guardedPty'

function fakePty() {
  const dataListeners = new Set<(data: string) => void>()
  const exitListeners = new Set<(event: { exitCode: number; signal?: number }) => void>()
  const written: string[] = []
  let killed = false
  const pty: Pty = {
    pid: 4242,
    onData: (listener) => {
      dataListeners.add(listener)
      return { dispose: () => void dataListeners.delete(listener) }
    },
    onExit: (listener) => {
      exitListeners.add(listener)
      return { dispose: () => void exitListeners.delete(listener) }
    },
    write: (data) => void written.push(data),
    resize: () => undefined,
    kill: () => {
      killed = true
    },
  }
  return {
    pty,
    written,
    killed: () => killed,
    emitData: (data: string) => {
      for (const listener of [...dataListeners]) listener(data)
    },
    emitExit: () => {
      for (const listener of [...exitListeners]) listener({ exitCode: 0 })
    },
  }
}

describe('guardPty', () => {
  it('contains a listener that throws when the pty closes and reports it', () => {
    const fake = fakePty()
    const report = vi.fn()
    const pty = guardPty(fake.pty, report)
    pty.onData(() => {
      throw new Error('data after close')
    })
    pty.onExit(() => {
      throw new Error('exit after close')
    })
    pty.write('input')
    pty.resize(100, 40)
    pty.kill()
    expect(pty.pid).toBe(4242)
    expect(fake.written).toEqual(['input'])
    expect(fake.killed()).toBe(true)
    expect(() => fake.emitData('late')).not.toThrow()
    expect(() => fake.emitExit()).not.toThrow()
    expect(report).toHaveBeenCalledWith('pty data', expect.any(Error))
    expect(report).toHaveBeenCalledWith('pty exit', expect.any(Error))
  })
})
