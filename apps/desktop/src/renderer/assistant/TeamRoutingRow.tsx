import type { TeamRoutingEvent } from '@chaeyn/maru-protocol'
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
