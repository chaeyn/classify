import type { TeamRoutingEvent } from '@chaeyn/classify-protocol'
import { hidesTeamRoutingRow } from '../../shared/teamRouting'
import { getTeamRoutingApi } from './teamRoutingClient'
import { UndoableRuleRow } from './UndoableRuleRow'

export function TeamRoutingRow({
  id,
  text,
  event,
}: {
  id: string
  text: string
  event: TeamRoutingEvent
}) {
  if (hidesTeamRoutingRow(event)) return null
  return (
    <UndoableRuleRow
      id={id}
      text={text}
      team={event.team}
      undone={event.undone}
      kind="teamRouting"
      api={getTeamRoutingApi()}
    />
  )
}
