import { useCallback, useSyncExternalStore } from 'react'
import type { WorkerView } from '@chaeyn/classify-jobs'
import type { Agent, Run } from '../../shared/assistant'
import type { MessageKey } from '../i18n'
import { botComputerStore, botStatus, type BotStatus } from './botComputerModel'
import { useAssistant, useNow } from './context'
import type { Transcript } from './store'

export const TEAM_STATUS_LABEL: Record<Exclude<BotStatus, 'idle'>, MessageKey> = {
  working: 'sidebar.team.working',
  waiting: 'sidebar.team.waiting',
}

const STATUS_REFRESH_MS = 15_000

type TeamStatusState = {
  readonly runs: Readonly<Record<string, Run>>
  readonly transcripts: Readonly<Record<string, Transcript>>
}

export function teamBotStatus(
  memberIds: readonly string[],
  agents: readonly Agent[],
  state: TeamStatusState,
  workers: Readonly<Record<string, readonly WorkerView[]>>,
  now: number,
): BotStatus {
  let working = false
  for (const id of memberIds) {
    const agent = agents.find((candidate) => candidate.id === id)
    if (!agent) continue
    const status = botStatus(agent, state, workers[id] ?? [], now)
    if (status === 'waiting') return 'waiting'
    if (status === 'working') working = true
  }
  return working ? 'working' : 'idle'
}

export function useTeamBotStatus(
  memberIds: readonly string[],
  agents: readonly Agent[],
): BotStatus {
  const { store } = useAssistant()
  const now = useNow(true, STATUS_REFRESH_MS)
  const subscribe = useCallback(
    (onChange: () => void) => {
      const stopStore = store.subscribe(onChange)
      const stopWorkers = botComputerStore.subscribe(onChange)
      return () => {
        stopStore()
        stopWorkers()
      }
    },
    [store],
  )
  return useSyncExternalStore(subscribe, () =>
    teamBotStatus(memberIds, agents, store.getState(), botComputerStore.get().workers, now),
  )
}
