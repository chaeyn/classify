import type { TeamMemoryEvent } from '@chaeyn/classify-protocol'
import { getTeamMemoryApi } from './teamMemoryClient'
import { UndoableRuleRow } from './UndoableRuleRow'

export function TeamMemoryRow({
  id,
  text,
  event,
}: {
  id: string
  text: string
  event: TeamMemoryEvent
}) {
  return (
    <UndoableRuleRow
      id={id}
      text={text}
      team={event.team}
      undone={event.undone}
      kind="teamMemory"
      api={getTeamMemoryApi()}
    />
  )
}
