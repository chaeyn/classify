import type { TeamPlan, TeamPlanStep } from '@chaeyn/classify-protocol'
import { useContext } from 'react'
import { useT } from '../i18n'
import { seatSessionKey } from '../../shared/teams'
import { AssistantContext, useAssistantSelector } from './context'

const STATE_KEY = {
  waiting: 'chat.teamPlan.waiting',
  running: 'chat.teamPlan.running',
  done: 'chat.teamPlan.done',
  blocked: 'chat.teamPlan.blocked',
} as const

export function showsTeamPlanCard(plan: TeamPlan): boolean {
  return plan.steps.length > 1 || plan.steps.some((step) => step.state === 'blocked')
}

export function TeamPlanCard({ plan, teamId }: { plan: TeamPlan; teamId: string }) {
  const t = useT()
  if (!showsTeamPlanCard(plan)) return null
  return (
    <section className="team-plan" aria-label={t('chat.teamPlan.title')}>
      <div className="team-plan-title">{t('chat.teamPlan.title')}</div>
      <ol className="team-plan-steps">
        {plan.steps.map((step) => (
          <PlanStep key={step.id} step={step} teamId={teamId} />
        ))}
      </ol>
    </section>
  )
}

function PlanStep({ step, teamId }: { step: TeamPlanStep; teamId: string }) {
  const t = useT()
  const environment = useContext(AssistantContext)
  const name = useAssistantSelector(
    (state) => state.index.agents.find((agent) => agent.id === step.bot)?.name ?? step.bot,
  )
  const state = t(STATE_KEY[step.state])
  return (
    <li className={`team-plan-step is-${step.state}`}>
      <button
        type="button"
        className="team-plan-step-button"
        aria-label={t('chat.teamPlan.open', { name, state })}
        onClick={() =>
          environment?.store.dispatch({
            type: 'select-session',
            sessionKey: seatSessionKey(step.bot, teamId),
          })
        }
      >
        <span className="team-plan-step-name">{name}</span>
        <span className="team-plan-step-state">{state}</span>
      </button>
    </li>
  )
}
