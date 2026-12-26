import type { Agent, Run } from '../../shared/assistant'
import { useAssistantSelector } from './context'
import { t } from '../i18n'
import type { Work } from './timeline'
import { currentLiveStep } from './work'

export function botHasRunningTurn(
  runs: Iterable<Pick<Run, 'agentId' | 'state'>>,
  agentId: string,
): boolean {
  for (const run of runs) {
    if (run.agentId === agentId && run.state === 'running') return true
  }
  return false
}

export function useBotWorking(agentId: string): boolean {
  return useAssistantSelector((state) => botHasRunningTurn(Object.values(state.runs), agentId))
}

function latestRunningRun(runs: Iterable<Run>, agentId: string): Run | null {
  let latest: Run | null = null
  for (const run of runs) {
    if (run.agentId !== agentId || run.state !== 'running') continue
    if (!latest || run.startedAt > latest.startedAt) latest = run
  }
  return latest
}

function runWork(run: Run): Work {
  return {
    state: run.state,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    steps: run.steps,
    subagents: [],
  }
}

function runActivityLabel(agent: Pick<Agent, 'activity'>, run: Run): string | null {
  const activity = agent.activity?.trim()
  if (activity) return activity
  const progress = run.progress?.trim()
  if (progress) return progress
  const label = currentLiveStep(runWork(run), 'summary')?.label.trim()
  return label || null
}

export function botRunningStart(runs: Iterable<Run>, agentId: string): number | null {
  return latestRunningRun(runs, agentId)?.startedAt ?? null
}

export function botRunningSummary(
  runs: Iterable<Run>,
  agent: Pick<Agent, 'id' | 'activity'>,
): string | null {
  const run = latestRunningRun(runs, agent.id)
  return run ? runActivityLabel(agent, run) : null
}

function teamRunningRuns(runs: Iterable<Run>, memberIds: readonly string[]): Run[] {
  const members = new Set(memberIds)
  return [...runs]
    .filter((run) => run.state === 'running' && members.has(run.agentId))
    .sort((a, b) => a.startedAt - b.startedAt)
}

export function teamRunningStart(runs: Iterable<Run>, memberIds: readonly string[]): number | null {
  return teamRunningRuns(runs, memberIds)[0]?.startedAt ?? null
}

export function teamRunningSummary(
  runs: Iterable<Run>,
  memberIds: readonly string[],
  agents: readonly Pick<Agent, 'id' | 'activity'>[],
): string | null {
  for (const run of teamRunningRuns(runs, memberIds)) {
    const agent = agents.find((candidate) => candidate.id === run.agentId)
    const label = runActivityLabel(agent ?? { activity: null }, run)
    if (label) return label
  }
  for (const id of memberIds) {
    const activity = agents.find((candidate) => candidate.id === id)?.activity?.trim()
    if (activity) return activity
  }
  return null
}

export function useBotRunningStart(agentId: string): number | null {
  return useAssistantSelector((state) => botRunningStart(Object.values(state.runs), agentId))
}

export function useBotRunningSummary(agent: Pick<Agent, 'id' | 'activity'>): string | null {
  return useAssistantSelector((state) => botRunningSummary(Object.values(state.runs), agent))
}

export function useTeamRunningStart(memberIds: readonly string[]): number | null {
  return useAssistantSelector((state) => teamRunningStart(Object.values(state.runs), memberIds))
}

export function useTeamRunningSummary(
  memberIds: readonly string[],
  agents: readonly Pick<Agent, 'id' | 'activity'>[],
): string | null {
  return useAssistantSelector((state) =>
    teamRunningSummary(Object.values(state.runs), memberIds, agents),
  )
}

export function botPresence(
  agent: { readonly activity: string | null },
  working: boolean,
  summary: string | null = null,
): string | null {
  if (agent.activity) return agent.activity
  if (working) return summary?.trim() || t('sidebar.working')
  return null
}
