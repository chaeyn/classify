import { describe, expect, it } from 'vitest'
import type { JobView } from '../../shared/jobs'
import { liveJobCards } from './jobEvents'
import { rosterJobSubtitle } from './jobRoster'

const running: JobView = {
  version: 1,
  id: 'a',
  title: 'Build',
  kind: 'ci',
  where: { kind: 'cloud', label: 'github' },
  status: 'running',
  startedAt: '2026-11-17T10:00:00.000Z',
  updatedAt: '2026-11-17T10:01:00.000Z',
  progress: 'tests',
  source: 'record',
  stale: false,
  capabilities: [],
}

const done: JobView = {
  ...running,
  id: 'b',
  status: 'done',
  updatedAt: '2026-11-17T10:02:00.000Z',
}

const heartbeat: JobView = {
  ...running,
  id: 'cron:heartbeat:run-1',
  title: 'heartbeat-test',
  kind: 'cron',
  where: { kind: 'node', label: 'this computer' },
  source: 'cron',
}

describe('jobEvents', () => {
  it('keeps only live cards', () => {
    expect(liveJobCards([running, done]).map((job) => job.id)).toEqual(['a'])
  })

  it('keeps running routine runs out of live cards and the roster subtitle', () => {
    expect(liveJobCards([heartbeat, running]).map((job) => job.id)).toEqual(['a'])
    expect(rosterJobSubtitle([heartbeat])).toBeNull()
  })

  it('picks roster subtitle from the top live worker', () => {
    expect(rosterJobSubtitle([running, done])).toBe('Build · tests')
  })
})

describe('command Worker roster subtitle', () => {
  it('shows one plain line for a multi-line progress report', () => {
    const command: JobView = {
      ...running,
      kind: 'command',
      progress: '## Evaluation report\n\n| Metric | Value |\n| --- | --- |\n| F1 | 0.88 |',
    }
    expect(rosterJobSubtitle([command])).toBe('Build · Evaluation report')
    expect(rosterJobSubtitle([{ ...command, activity: 'Writing eval/report.md' }])).toBe(
      'Build · Writing eval/report.md',
    )
  })
})
