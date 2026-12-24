import { describe, expect, it } from 'vitest'
import type { UpdaterSnapshot } from '../../shared/updater'
import { installReadyUpdate, releaseText } from './release-update'

function snapshot(kind: UpdaterSnapshot['status']['kind'], version = '0.1.1'): UpdaterSnapshot {
  const status =
    kind === 'ready' || kind === 'available' || kind === 'updating-server'
      ? { kind, version }
      : kind === 'error'
        ? { kind, message: 'offline' }
        : kind === 'disabled'
          ? { kind, reason: 'dev' as const }
          : kind === 'downloading'
            ? { kind, percent: 10 }
            : { kind }
  return {
    status,
    settings: { autoCheck: true, channel: 'stable' },
    currentVersion: '0.1.0',
    releaseNotes: '',
    allowed: true,
    gate: { kind: 'optional', latest: '0.1.1', text: 'Ready.' },
    server: null,
    devices: [],
  }
}

describe('installReadyUpdate', () => {
  it('restarts when the update is ready and nothing is running', async () => {
    let restarted = false
    const result = await installReadyUpdate({
      get: async () => snapshot('ready'),
      check: async () => snapshot('ready'),
      restart: async () => {
        restarted = true
        return { ok: true }
      },
      onChange: () => () => undefined,
      assistantRunning: false,
      workspaceRunning: async () => false,
    })
    expect(result).toEqual({ kind: 'started' })
    expect(restarted).toBe(true)
  })

  it('asks before restarting over a running agent', async () => {
    const result = await installReadyUpdate({
      get: async () => snapshot('ready'),
      check: async () => snapshot('ready'),
      restart: async () => {
        throw new Error('should wait')
      },
      onChange: () => () => undefined,
      assistantRunning: true,
      workspaceRunning: async () => false,
    })
    expect(result.kind).toBe('confirm')
  })

  it('reports a failed check without starting', async () => {
    const result = await installReadyUpdate({
      get: async () => snapshot('idle'),
      check: async () => snapshot('error'),
      restart: async () => {
        throw new Error('should not restart')
      },
      onChange: () => () => undefined,
      assistantRunning: false,
      workspaceRunning: async () => false,
    })
    expect(result).toEqual({ kind: 'failed', message: 'offline' })
  })

  it('reports why the server step stopped the restart', async () => {
    const result = await installReadyUpdate({
      get: async () => snapshot('ready'),
      check: async () => snapshot('ready'),
      restart: async () => ({ ok: false, message: 'Classify Server did not update.' }),
      onChange: () => () => undefined,
      assistantRunning: false,
      workspaceRunning: async () => false,
    })
    expect(result).toEqual({ kind: 'failed', message: 'Classify Server did not update.' })
  })
})

describe('releaseText', () => {
  it('keeps the feed text and fills an empty one', () => {
    expect(releaseText('  Hello  ', 'fallback')).toBe('  Hello  ')
    expect(releaseText('   ', 'Update Maru to continue.')).toBe('Update Maru to continue.')
  })
})
