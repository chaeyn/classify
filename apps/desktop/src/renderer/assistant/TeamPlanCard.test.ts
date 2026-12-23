import type { TeamPlan, TeamPlanStep } from '@chaeyn/classify-protocol'
import { describe, expect, it } from 'vitest'
import { showsTeamPlanCard } from './TeamPlanCard'

const step = (id: string, state: TeamPlanStep['state']): TeamPlanStep => ({
  id,
  bot: `bot-${id}`,
  task: 'task',
  after: [],
  state,
})

const plan = (steps: TeamPlanStep[]): TeamPlan => ({
  answerer: 'bot-a',
  state: 'running',
  source: 'jev',
  steps,
})

describe('showsTeamPlanCard', () => {
  it('hides a one-step plan that the activity row already shows', () => {
    for (const state of ['waiting', 'running', 'done'] as const) {
      expect(showsTeamPlanCard(plan([step('a', state)]))).toBe(false)
    }
  })

  it('shows a one-step plan whose step is blocked', () => {
    expect(showsTeamPlanCard(plan([step('a', 'blocked')]))).toBe(true)
  })

  it('shows a plan with two or more steps', () => {
    expect(showsTeamPlanCard(plan([step('a', 'done'), step('b', 'running')]))).toBe(true)
  })
})
