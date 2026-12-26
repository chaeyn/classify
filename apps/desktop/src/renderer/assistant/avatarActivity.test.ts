import { describe, expect, it } from 'vitest'
import type { Agent, Run, RunStep } from '../../shared/assistant'
import {
  botHasRunningTurn,
  botPresence,
  botRunningStart,
  botRunningSummary,
  teamRunningStart,
  teamRunningSummary,
} from './avatarActivity'

function run(agentId: string, state: Run['state'], extra: Partial<Run> = {}): Run {
  return {
    runId: `${agentId}-${state}`,
    sessionKey: `agent:${agentId}:main`,
    agentId,
    state,
    startedAt: 1,
    endedAt: state === 'running' ? null : 2,
    progress: null,
    draft: '',
    error: null,
    steps: [],
    ...extra,
  }
}

const step: RunStep = {
  id: 'step-1',
  tool: 'read',
  title: 'Read plan.md',
  status: 'running',
  startedAt: 1,
  endedAt: null,
  input: '{"path":"plan.md"}',
  output: null,
}

const agent = (id: string, activity: string | null = null): Agent => ({
  id,
  name: id,
  emoji: null,
  title: null,
  isDefault: false,
  status: 'idle',
  unread: 0,
  activity,
})

describe('botHasRunningTurn', () => {
  it('is true only for a running turn of that bot', () => {
    const runs = [run('writing', 'done'), run('research', 'running'), run('writing', 'aborted')]
    expect(botHasRunningTurn(runs, 'research')).toBe(true)
    expect(botHasRunningTurn(runs, 'writing')).toBe(false)
    expect(botHasRunningTurn(runs, 'chief')).toBe(false)
  })
})

describe('botPresence', () => {
  it('prefers the live action, then Working, and says nothing while idle', () => {
    expect(botPresence({ activity: 'Reading notes' }, true)).toBe('Reading notes')
    expect(botPresence({ activity: null }, true)).toBe('Working')
    expect(botPresence({ activity: null }, false)).toBeNull()
    expect(botPresence({ activity: null }, true, 'Searching notes')).toBe('Searching notes')
  })
})

describe('bot running activity', () => {
  it('uses agent activity, then progress, then the current step summary', () => {
    const runs = [
      run('research', 'running', {
        startedAt: 10,
        progress: 'Checking deploy',
        steps: [step],
      }),
    ]
    expect(botRunningStart(runs, 'research')).toBe(10)
    expect(botRunningSummary(runs, agent('research'))).toBe('Checking deploy')
    expect(botRunningSummary(runs, agent('research', 'Browsing the web'))).toBe('Browsing the web')
    expect(
      botRunningSummary(
        [run('research', 'running', { startedAt: 10, steps: [step] })],
        agent('research'),
      ),
    ).toBe('Reading plan.md')
    expect(botRunningSummary(runs, agent('writing'))).toBeNull()
    expect(botRunningStart([run('research', 'done')], 'research')).toBeNull()
  })

  it('uses the latest running turn for a bot', () => {
    const runs = [
      run('research', 'running', { runId: 'old', startedAt: 10, progress: 'Old task' }),
      run('research', 'running', { runId: 'new', startedAt: 20, progress: 'New task' }),
    ]
    expect(botRunningStart(runs, 'research')).toBe(20)
    expect(botRunningSummary(runs, agent('research'))).toBe('New task')
  })
})

describe('team running activity', () => {
  it('counts from the earliest running member and uses a running member summary', () => {
    const agents = [agent('chief'), agent('research'), agent('writing')]
    const runs = [
      run('writing', 'done', { startedAt: 1 }),
      run('chief', 'running', { startedAt: 30, progress: 'Drafting' }),
      run('research', 'running', { startedAt: 10, progress: 'Searching' }),
    ]
    expect(teamRunningStart(runs, ['chief', 'research'])).toBe(10)
    expect(teamRunningSummary(runs, ['chief', 'research'], agents)).toBe('Searching')
    expect(teamRunningStart(runs, ['writing'])).toBeNull()
    expect(teamRunningSummary(runs, ['writing'], agents)).toBeNull()
  })

  it('falls back to a member activity when no running run has a summary', () => {
    const agents = [agent('chief'), agent('research', 'Reading notes')]
    expect(teamRunningSummary([], ['chief', 'research'], agents)).toBe('Reading notes')
  })
})
