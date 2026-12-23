import type { WorkerView } from '@chaeyn/classify-jobs'
import { describe, expect, it } from 'vitest'
import { workerStopButton } from './workerStop'

const STARTED = '2026-11-17T10:00:00.000Z'

const worker = (fields: Partial<WorkerView> = {}): WorkerView => ({
  version: 1,
  id: 'fix',
  title: 'Fix login test',
  kind: 'local-agent',
  where: { kind: 'node', label: 'this computer' },
  status: 'running',
  startedAt: STARTED,
  updatedAt: STARTED,
  source: 'record',
  stale: false,
  capabilities: ['steer', 'stop'],
  ...fields,
})

const idle = { canControl: true, stopRequestedFor: null }
const requested = { canControl: true, stopRequestedFor: STARTED }

describe('workerStopButton', () => {
  it.each(['queued', 'running', 'waiting', 'blocked'] as const)(
    'shows Stop while the Worker is %s',
    (status) => {
      expect(workerStopButton(worker({ status }), idle)).toBe('stop')
    },
  )

  it('shows Stopping after a stop is sent for this run', () => {
    expect(workerStopButton(worker(), requested)).toBe('stopping')
  })

  it.each(['done', 'failed', 'cancelled'] as const)(
    'goes back to Send once the Worker is %s, even mid-stop',
    (status) => {
      expect(workerStopButton(worker({ status }), idle)).toBe('hidden')
      expect(workerStopButton(worker({ status }), requested)).toBe('hidden')
    },
  )

  it('hides Stop for a stale Worker', () => {
    expect(workerStopButton(worker({ stale: true }), idle)).toBe('hidden')
  })

  it('hides Stop for a Worker without the stop capability', () => {
    expect(workerStopButton(worker({ capabilities: ['steer'] }), idle)).toBe('hidden')
  })

  it('hides Stop without the Workers control bridge', () => {
    expect(workerStopButton(worker(), { canControl: false, stopRequestedFor: null })).toBe('hidden')
  })

  it('offers Stop again when the same Worker re-runs', () => {
    const rerun = worker({ startedAt: '2026-11-17T11:00:00.000Z' })
    expect(workerStopButton(rerun, requested)).toBe('stop')
  })
})
