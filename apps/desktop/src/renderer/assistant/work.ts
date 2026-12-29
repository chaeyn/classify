import type { RunState, RunStep, Subagent } from '../../shared/assistant'
import { colorSlot, formatDuration } from './format'
import type { IconName } from './icons'
import { presentStep, presentStepSummary } from './stepLabel'
import type { Work } from './timeline'
import { t, type MessageKey } from '../i18n'

const SPAWN_TOOL = 'sessions_spawn'

export function visibleSteps(work: Work): RunStep[] {
  if (work.subagents.length === 0) return work.steps
  return work.steps.filter((step) => step.tool !== SPAWN_TOOL)
}

export type LiveStepSummary = {
  icon: IconName
  label: string
  detail: string | null
  subagentSessionKey: string | null
  startedAt: number
}

function stepSummary(
  step: RunStep,
  presentation: 'detail' | 'summary' = 'detail',
): LiveStepSummary {
  const face = presentation === 'summary' ? presentStepSummary(step) : presentStep(step)
  return {
    icon: face.icon,
    label: face.label,
    detail: face.detail ?? null,
    subagentSessionKey: null,
    startedAt: step.startedAt,
  }
}

function runningSubagentSummary(work: Work): LiveStepSummary | null {
  const subagent = work.subagents.find((candidate) => candidate.state === 'running')
  if (!subagent) return null
  return {
    icon: 'subagents',
    label: subagent.label,
    detail: subagent.activity,
    subagentSessionKey: subagent.sessionKey,
    startedAt: subagent.startedAt,
  }
}

export function traceLiveStep(
  work: Work,
  presentation: 'detail' | 'summary' = 'detail',
): LiveStepSummary | null {
  const runningStep = [...visibleSteps(work)].reverse().find((step) => step.status === 'running')
  if (runningStep) return stepSummary(runningStep, presentation)
  return runningSubagentSummary(work)
}

export function currentLiveStep(
  work: Work,
  presentation: 'detail' | 'summary' = 'detail',
): LiveStepSummary | null {
  const live = traceLiveStep(work, presentation)
  if (live) return live
  const latestStep = visibleSteps(work).at(-1)
  if (work.state === 'running' && latestStep) return stepSummary(latestStep, presentation)
  return null
}

const HEADERS: Record<RunState, MessageKey> = {
  running: 'chat.work.workingFor',
  done: 'chat.work.workedFor',
  error: 'chat.work.failedAfter',
  aborted: 'chat.work.stoppedAfter',
}

const UNTIMED_HEADERS: Record<RunState, MessageKey> = {
  running: 'chat.thread.working',
  done: 'chat.work.worked',
  error: 'chat.briefing.failed',
  aborted: 'chat.work.stopped',
}

export function workLabel(work: Work, now: number): string {
  if (work.untimed) return t(UNTIMED_HEADERS[work.state])
  return t(HEADERS[work.state], {
    duration: formatDuration((work.endedAt ?? now) - work.startedAt),
  })
}

export function subagentCountLabel(count: number): string {
  return t('chat.work.subagents', { count })
}

export function subagentGroupLabel(subagents: Subagent[]): string {
  const total = subagents.length
  const running = subagents.filter((subagent) => subagent.state === 'running').length
  if (running === 0) return subagentCountLabel(total)
  if (running === total) return t('chat.work.runningAll', { count: total })
  return t('chat.work.runningSome', { running, count: total })
}

export function subagentElapsed(subagent: Subagent, now: number): string {
  const elapsed = (subagent.endedAt ?? now) - subagent.startedAt
  return subagent.state !== 'running' && elapsed <= 0 ? '' : formatDuration(elapsed)
}

const SUBAGENT_GROUP_TOKENS = [
  '--group-blue',
  '--group-purple',
  '--group-green',
  '--group-yellow',
  '--group-red',
  '--group-orange',
] as const

export function subagentColor(sessionKey: string): string {
  const token = SUBAGENT_GROUP_TOKENS[colorSlot(sessionKey, SUBAGENT_GROUP_TOKENS.length) - 1]
  return `var(${token ?? '--group-blue'})`
}
