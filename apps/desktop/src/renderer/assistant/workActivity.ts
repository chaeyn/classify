import type { RunStep, WorkStepKind } from '../../shared/assistant'
import type { IconName } from './icons'
import { kindIcon, stepKindOf, stepSkillName } from './stepLabel'
import { t, type MessageKey } from '../i18n'

export type ActivityGroup = {
  kind: WorkStepKind
  icon: IconName
  count: number
  label: string
}

const ORDER: readonly WorkStepKind[] = [
  'skill',
  'web',
  'shell',
  'read',
  'edit',
  'search',
  'connector',
  'worker',
  'memory',
  'screen',
  'other',
]

const PHRASES: Record<WorkStepKind, MessageKey> = {
  skill: 'chat.work.activity.skills',
  web: 'chat.work.activity.web',
  shell: 'chat.work.activity.commands',
  read: 'chat.work.activity.reads',
  edit: 'chat.work.activity.edits',
  search: 'chat.work.activity.searches',
  connector: 'chat.work.activity.connectors',
  worker: 'chat.work.activity.workers',
  memory: 'chat.work.activity.memory',
  screen: 'chat.work.activity.screen',
  other: 'chat.work.activity.other',
}

export function activityGroups(steps: readonly RunStep[]): ActivityGroup[] {
  const counts = new Map<WorkStepKind, number>()
  const skills = new Set<string>()
  for (const step of steps) {
    const kind = stepKindOf(step)
    if (kind === 'skill') {
      skills.add(stepSkillName(step) ?? `step:${step.id}`)
      continue
    }
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  if (skills.size > 0) counts.set('skill', skills.size)
  return ORDER.flatMap((kind) => {
    const count = counts.get(kind) ?? 0
    if (count <= 0) return []
    return [
      {
        kind,
        icon: kindIcon(kind),
        count,
        label: t(PHRASES[kind], { count }),
      },
    ]
  })
}
