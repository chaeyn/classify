import { describe, expect, it } from 'vitest'
import { LOCAL_LOCATION, parseLocationId, type LocationId } from '../../shared/runs'
import type { TmuxResult } from '@chaeyn/classify-runner'
import { createTmuxVersionCache, type TmuxVersionSource } from './tmuxVersion'

function source(id: LocationId, tmux: TmuxVersionSource['tmux']): TmuxVersionSource {
  return {
    location: { id, kind: 'local', label: 'This computer' },
    tmux,
  }
}

describe('createTmuxVersionCache', () => {
  it('asks tmux once per location and shares the in-flight lookup', async () => {
    let release: (result: TmuxResult) => void = () => undefined
    const pending = new Promise<TmuxResult>((resolve) => {
      release = resolve
    })
    const calls: string[][] = []
    const tmux: TmuxVersionSource['tmux'] = (args) => {
      calls.push([...args])
      return pending
    }
    const cache = createTmuxVersionCache()
    const local = source(LOCAL_LOCATION, tmux)
    const first = cache.version(local)
    const second = cache.version(local)
    expect(calls).toEqual([['-V']])
    release({ ok: true, stdout: 'tmux 3.4\n' })
    await expect(first).resolves.toBe('tmux 3.4')
    await expect(second).resolves.toBe('tmux 3.4')
    await expect(cache.version(local)).resolves.toBe('tmux 3.4')
    expect(calls).toEqual([['-V']])
  })

  it('keeps a separate version for each location', async () => {
    const calls: string[] = []
    const tmux =
      (label: string): TmuxVersionSource['tmux'] =>
      () => {
        calls.push(label)
        return Promise.resolve({ ok: true, stdout: label })
      }
    const remote = parseLocationId('ssh:test-box')
    if (!remote) throw new Error('expected ssh location')
    const cache = createTmuxVersionCache()
    await expect(cache.version(source(LOCAL_LOCATION, tmux('local-tmux')))).resolves.toBe(
      'local-tmux',
    )
    await expect(cache.version(source(remote, tmux('remote-tmux')))).resolves.toBe('remote-tmux')
    expect(calls).toEqual(['local-tmux', 'remote-tmux'])
  })

  it('records a failed lookup without asking again', async () => {
    let calls = 0
    const cache = createTmuxVersionCache()
    const failed = source(LOCAL_LOCATION, () => {
      calls += 1
      return Promise.resolve({ ok: false, error: 'not found' })
    })
    await expect(cache.version(failed)).resolves.toBe('failed: not found')
    await expect(cache.version(failed)).resolves.toBe('failed: not found')
    expect(calls).toBe(1)
  })
})
