import { describe, expect, it, vi } from 'vitest'
import type { SshRunner } from '@chaeyn/classify-runner'
import { registerCandidatesIpc } from './candidates-ipc'

describe('registerCandidatesIpc', () => {
  it('tests a host through ssh and removes its handler on dispose', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipcMain = {
      handle: vi.fn((channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, handler)
      }),
      removeHandler: vi.fn((channel: string) => handlers.delete(channel)),
    }
    const runSsh = vi.fn<SshRunner>(async () => ({
      code: 0,
      stdout: 'maru-tmux=1\n',
      stderr: '',
      timedOut: false,
    }))
    const dispose = registerCandidatesIpc({
      ipcMain: ipcMain as never,
      ssh: { socketDir: '/tmp/s', hostKeys: 'ssh-config' },
      runSsh,
    })
    expect(await handlers.get('runs:test-host')?.({}, ' test-box ')).toEqual({
      ok: true,
      tmux: true,
    })
    expect(runSsh.mock.calls[0]?.[0]).toContain('test-box')
    expect(runSsh.mock.calls[0]?.[0].join(' ')).not.toContain('StrictHostKeyChecking')
    expect(await handlers.get('runs:test-host')?.({}, 42)).toMatchObject({ ok: false })
    dispose()
    expect(handlers.size).toBe(0)
  })
})
