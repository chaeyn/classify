import { describe, expect, it } from 'vitest'
import { parseWorkerPaneRef, subagentPaneRef, workerPaneRef } from './workerPaneRef'

describe('worker pane refs', () => {
  it('round-trips an agent, session, team, and worker', () => {
    const ref = workerPaneRef({
      agentId: 'chief',
      sessionKey: 'agent:chief:main',
      teamId: 'team-1',
      workerId: 'worker-1',
    })
    expect(parseWorkerPaneRef(ref)).toEqual({
      agentId: 'chief',
      sessionKey: 'agent:chief:main',
      teamId: 'team-1',
      workerId: 'worker-1',
    })
  })

  it('leaves out a missing worker so a list tab and a detail tab differ', () => {
    const list = workerPaneRef({ agentId: 'chief', sessionKey: null, teamId: null, workerId: null })
    const detail = workerPaneRef({
      agentId: 'chief',
      sessionKey: null,
      teamId: null,
      workerId: 'worker-1',
    })
    expect(list).not.toBe(detail)
    expect(parseWorkerPaneRef(list)?.workerId).toBeNull()
    expect(parseWorkerPaneRef(detail)?.workerId).toBe('worker-1')
  })

  it('ignores a ref of another kind', () => {
    expect(parseWorkerPaneRef('https://example.com/')).toBeNull()
    expect(parseWorkerPaneRef(null)).toBeNull()
  })

  it('names a subagent tab after its session', () => {
    expect(subagentPaneRef('agent:chief:sub-1')).toBe('subagent:agent:chief:sub-1')
  })
})
