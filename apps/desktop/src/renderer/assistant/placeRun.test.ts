import { describe, expect, it } from 'vitest'
import { applyPlaceEvent, failedStage, finishPlaceRun, startPlaceRun } from './placeRun'

const SSH = { kind: 'ssh', host: 'test-box' } as const

describe('placeRun', () => {
  it('marks each stage as it starts and ticks the one before', () => {
    let run = startPlaceRun(SSH, 'check', null)
    run = applyPlaceEvent(run, { kind: 'stage', stage: 'check' })
    run = applyPlaceEvent(run, { kind: 'line', stage: 'check', line: 'Linux, Node 24.1.0.' })
    run = applyPlaceEvent(run, { kind: 'stage', stage: 'install' })
    expect(run.rows.map((row) => row.state)).toEqual(['done', 'running', 'waiting', 'waiting'])
    expect(run.rows[0]?.line).toBe('Linux, Node 24.1.0.')
  })

  it('shows the failed stage with its reason, and a retry from it keeps the stages before', () => {
    let run = startPlaceRun(SSH, 'check', null)
    run = applyPlaceEvent(run, { kind: 'stage', stage: 'check' })
    run = applyPlaceEvent(run, { kind: 'note', text: 'test-box already runs Maru.' })
    run = applyPlaceEvent(run, { kind: 'stage', stage: 'install' })
    run = finishPlaceRun(run, { kind: 'failed', stage: 'install', reason: 'npm install failed' })
    expect(run.result).toBe('failed')
    expect(failedStage(run)).toBe('install')
    expect(run.rows[1]).toEqual({ stage: 'install', state: 'failed', line: 'npm install failed' })

    const retry = startPlaceRun(SSH, 'install', run)
    expect(retry.rows.map((row) => row.state)).toEqual(['done', 'waiting', 'waiting', 'waiting'])
    expect(retry.notes).toEqual(['test-box already runs Maru.'])
    expect(startPlaceRun(SSH, 'check', run).notes).toEqual([])
  })

  it('has two stages for an address and ticks them all when connected', () => {
    const place = { kind: 'address', url: 'wss://classify.example.com', code: 'test-code' } as const
    const run = finishPlaceRun(startPlaceRun(place, 'check', null), { kind: 'connected' })
    expect(run.rows.map((row) => [row.stage, row.state])).toEqual([
      ['check', 'done'],
      ['connect', 'done'],
    ])
  })
})
