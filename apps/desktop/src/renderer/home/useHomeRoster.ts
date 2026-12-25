import { useMemo, useSyncExternalStore } from 'react'
import { useSteadyAssistantState } from '../assistant/context'
import { selectAgents } from '../assistant/store'
import { loadHiddenBots, subscribeHiddenBots } from '../assistant/hiddenBots'
import { loadBotOrder, subscribeBotOrder } from '../assistant/botOrder'
import { loadPinnedBots, subscribePinnedBots } from '../assistant/pinnedBots'
import { loadBotTeams, subscribeBotTeams } from '../assistant/teams'
import { loadTeamOrder, orderTeams, subscribeTeamOrder } from '../assistant/teamOrder'

export function useHomeRoster() {
  const state = useSteadyAssistantState()
  const agents = useMemo(() => selectAgents(state), [state])
  const hiddenIds = useSyncExternalStore(subscribeHiddenBots, loadHiddenBots, loadHiddenBots)
  const groups = useSyncExternalStore(subscribeBotTeams, loadBotTeams, loadBotTeams)
  const teamOrder = useSyncExternalStore(subscribeTeamOrder, loadTeamOrder, loadTeamOrder)
  const orderedTeams = useMemo(() => orderTeams(groups, teamOrder), [groups, teamOrder])
  const pinnedIds = useSyncExternalStore(subscribePinnedBots, loadPinnedBots, loadPinnedBots)
  const botOrder = useSyncExternalStore(subscribeBotOrder, loadBotOrder, loadBotOrder)
  return { state, agents, hiddenIds, groups, orderedTeams, pinnedIds, botOrder }
}
