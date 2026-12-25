import { useMemo, useSyncExternalStore } from 'react'
import type { Agent } from '../../shared/assistant'
import { TeamAvatarTile } from '../assistant/AvatarStack'
import { botStatus, botComputerStore, type BotStatus } from '../assistant/botComputerModel'
import { useAssistant, useNow } from '../assistant/context'
import { Icon } from '../assistant/icons'
import { requestNewTeam } from '../assistant/settingsNav'
import { selectAgents } from '../assistant/store'
import { revealChatPane } from '../workspace/workspaceStore'
import { useT, type T } from '../i18n'
import { aggregateTeamStatus, teamMemberIds, visibleAgents, type HomeTarget } from './model'
import { useHomeRoster } from './useHomeRoster'

function statusLabel(t: T, status: BotStatus): string | null {
  if (status === 'working') return t('home.status.statusWorking')
  if (status === 'waiting') return t('home.status.statusWaiting')
  return null
}

export function StatusCard() {
  const t = useT()
  const { store } = useAssistant()
  const roster = useHomeRoster()
  const { hiddenIds, orderedTeams } = roster
  const live = useSyncExternalStore(
    (onChange) => store.subscribe(onChange),
    () => store.getState(),
    () => store.getState(),
  )
  const workers = useSyncExternalStore(
    botComputerStore.subscribe,
    () => botComputerStore.get().workers,
    () => botComputerStore.get().workers,
  )
  const now = useNow(true, 15_000)

  const liveAgents = useMemo(() => selectAgents(live), [live])
  const statuses = useMemo(() => {
    const next: Record<string, BotStatus> = {}
    for (const agent of liveAgents) {
      next[agent.id] = botStatus(agent, live, workers[agent.id] ?? [], now)
    }
    return next
  }, [liveAgents, live, workers, now])

  const visible = useMemo(() => visibleAgents(liveAgents, hiddenIds), [liveAgents, hiddenIds])

  const teamRows = useMemo(
    () =>
      orderedTeams.map((group) => {
        const memberIds = teamMemberIds(group)
        const members = memberIds.flatMap((id) => {
          const agent = liveAgents.find((candidate) => candidate.id === id)
          return agent ? [agent] : []
        })
        return {
          group,
          memberIds,
          members,
          status: aggregateTeamStatus(statuses, memberIds),
        }
      }),
    [orderedTeams, liveAgents, statuses],
  )

  const teamMemberSet = useMemo(() => {
    const ids = new Set<string>()
    for (const row of teamRows) for (const id of row.memberIds) ids.add(id)
    return ids
  }, [teamRows])

  const standalone = visible.filter(
    (agent) => !teamMemberSet.has(agent.id) && (statuses[agent.id] ?? 'idle') !== 'idle',
  )

  const openTarget = (target: HomeTarget) => {
    if (target.kind === 'team') {
      store.dispatch({
        type: 'select-group',
        groupId: target.group.id,
        coordinatorId: target.group.coordinatorId,
        sessionKey: target.group.sessionKey,
      })
    } else {
      store.dispatch({ type: 'select-agent', agentId: target.agent.id })
    }
    revealChatPane()
  }

  const chip = (agent: Agent) => {
    const status = statuses[agent.id] ?? 'idle'
    const label = statusLabel(t, status)
    const title = label ? `${agent.name}, ${label}` : agent.name
    return (
      <button
        key={agent.id}
        type="button"
        className="home-member-chip"
        data-status={status}
        title={title}
        aria-label={title}
        onClick={() => openTarget({ kind: 'agent', agent })}
      >
        <span className="home-status-dot" data-status={status} aria-hidden="true" />
        <span className="home-member-name">{agent.name}</span>
      </button>
    )
  }

  return (
    <section className="home-card home-card-status" aria-label={t('home.status.title')}>
      <header className="home-card-head">
        <h3 className="home-card-title">
          <Icon name="subagents" size={14} />
          {t('home.status.title')}
        </h3>
      </header>

      {teamRows.length === 0 && standalone.length === 0 ? (
        <div className="home-empty-row">
          <span>{t('home.status.noTeam')}</span>
          <button type="button" className="home-link-button" onClick={() => requestNewTeam()}>
            {t('home.status.createTeam')}
          </button>
        </div>
      ) : (
        <div className="home-team-list">
          {teamRows.map(({ group, members, status }) => {
            const statusText = statusLabel(t, status)
            const countLabel = t('sidebar.botCount', { count: members.length })
            const label = statusText
              ? `${group.name}, ${countLabel}, ${statusText}`
              : `${group.name}, ${countLabel}`
            return (
              <button
                key={group.id}
                type="button"
                className="home-team-open"
                aria-label={label}
                onClick={() => openTarget({ kind: 'team', group })}
              >
                <span className="home-team-avatar">
                  <TeamAvatarTile
                    members={members.map((agent) => ({ id: agent.id, name: agent.name }))}
                  />
                </span>
                <span className="home-team-meta">
                  <span className="home-team-name">{group.name}</span>
                  <span className="home-team-count">
                    {statusText && (
                      <>
                        <span className="home-team-status" data-status={status}>
                          <span
                            className="home-status-dot"
                            data-status={status}
                            aria-hidden="true"
                          />
                          {statusText}
                        </span>
                        <span className="home-team-sep" aria-hidden="true">
                          ,{' '}
                        </span>
                      </>
                    )}
                    {countLabel}
                  </span>
                </span>
              </button>
            )
          })}
          {standalone.length > 0 && (
            <div className="home-standalone-chips">{standalone.map((agent) => chip(agent))}</div>
          )}
        </div>
      )}
    </section>
  )
}
