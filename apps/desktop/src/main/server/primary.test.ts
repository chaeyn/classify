import type { ShellExec } from '@chaeyn/classify-runner'
import { describe, expect, it, vi } from 'vitest'
import { oldMainScript, runOldMain } from './primary'

describe('Go back and Delete copy on the old main device', () => {
  it('shows the command when the app has no way to the old main device', async () => {
    const exec = vi.fn()
    expect(await runOldMain({ kind: 'manual' }, 'back', exec)).toEqual({
      state: 'manual',
      command: 'classify primary back',
    })
    expect(exec).not.toHaveBeenCalled()
  })

  it('runs the installed maru without the terminal question', async () => {
    const shell = vi.fn<ShellExec>(async () => ({ ok: true, stdout: '' }))
    const exec = vi.fn(() => shell)
    expect(await runOldMain({ kind: 'ssh', host: 'test-box' }, 'forget', exec)).toEqual({
      state: 'done',
    })
    expect(exec).toHaveBeenCalledWith({ kind: 'ssh', host: 'test-box' })
    expect(shell).toHaveBeenCalledWith(oldMainScript('forget'))
    expect(oldMainScript('forget')).toMatch(/\/bin\/maru" primary forget --yes 2>&1$/)
  })

  it('reports the last line the command printed and the command to finish by hand', async () => {
    const shell: ShellExec = async () => ({
      ok: false,
      problem: 'A command on this computer failed (exit 1).',
      stdout: 'checking\nThe copy was already deleted.\n',
    })
    expect(await runOldMain({ kind: 'local' }, 'back', () => shell)).toEqual({
      state: 'failed',
      error: 'A command on this computer failed (exit 1). The copy was already deleted.',
      command: 'classify primary back',
    })
  })
})
