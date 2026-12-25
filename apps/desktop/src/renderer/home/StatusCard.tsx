import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useMemo, useState, useSyncExternalStore } from 'react'
import type { Agent } from '../../shared/assistant'
import type { BotTeam } from '../../shared/teamModel'
import { TeamAvatarTile } from '../assistant/AvatarStack'
import { botStatus, botComputerStore, type BotStatus } from '../assistant/botComputerModel'
import { useAssistant, useNow, usePortalContainer } from '../assistant/context'
import { Icon } from '../assistant/icons'
import { requestNewTeam } from '../assistant/settingsNav'
import { selectAgents } from '../assistant/store'
import { revealChatPane } from '../workspace/workspaceStore'
import { useT, type T } from '../i18n'
import {
  aggregateTeamStatus,
  summarizeStatuses,
  teamMemberIds,
  visibleAgents,
  type HomeTarget,
} from './model'
import { useHomeRoster } from './useHomeRoster'

function statusLabel(t: T, status: BotStatus): string | null {
  if (status === 'working') return t('home.status.statusWorking')
  if (status === 'waiting') return t('home.status.statusWaiting')
  return null
}

function shortBotName(agent: Agent, teamName: string): string {
  const words = teamName.trim().split(/\s+/)
  const withoutSuffix = words.at(-1)?.toLowerCase() === 'team' ? words.slice(0, -1) : words
  const prefix = withoutSuffix.join(' ')
  if (prefix && agent.name.startsWith(`${prefix} `)) return agent.name.slice(prefix.length + 1)
  return agent.name
}

export function StatusCard() {
  const t = useT()
  const container = usePortalContainer()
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
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())

  const liveAgents = useMemo(() => selectAgents(live), [live])
  const statuses = useMemo(() => {
    const next: Record<string, BotStatus> = {}
    for (const agent of liveAgents) {
      next[agent.id] = botStatus(agent, live, workers[agent.id] ?? [], now)
    }
    return next
  }, [liveAgents, live, workers, now])

  const visible = useMemo(() => visibleAgents(liveAgents, hiddenIds), [liveAgents, hiddenIds])
  const summary = summarizeStatuses(
    statuses,
    visible.map((agent) => agent.id),
  )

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

  const chip = (agent: Agent, team?: BotTeam) => {
    const status = statuses[agent.id] ?? 'idle'
    const label = statusLabel(t, status)
    const text = team ? shortBotName(agent, team.name) : agent.name
    const title = label
      ? t('home.status.memberStatus', { name: agent.name, status: label })
      : agent.name
    return (
      <button
        key={agent.id}
        type="button"
        className="home-member-chip"
        data-status={status}
        title={title}
        aria-label={title}
        onClick={(event) => {
          event.stopPropagation()
          openTarget({ kind: 'agent', agent })
        }}
      >
        <span className="home-status-dot" data-status={status} aria-hidden="true" />
        <span className="home-member-name">{text}</span>
      </button>
    )
  }

  const toggleExpanded = (groupId: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      return next
    })
  }

  return (
    <section className="home-card home-card-status" aria-label={t('home.status.title')}>
      <header className="home-card-head">
        <h3 className="home-card-title">
          <Icon name="subagents" size={14} />
          {t('home.status.title')}
        </h3>
        <div className="home-status-counts">
          <span className="home-status-count" data-status="working">
            {t('home.status.working', { count: summary.working })}
          </span>
          <span className="home-status-count" data-status="waiting">
            {t('home.status.waiting', { count: summary.waiting })}
          </span>
          <span className="home-status-count" data-status="idle">
            {t('home.status.idle', { count: summary.idle })}
          </span>
        </div>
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
            const isExpanded = expanded.has(group.id)
            const shown = isExpanded ? members : members.slice(0, 6)
            const overflow = isExpanded ? [] : members.slice(6)
            const statusText = statusLabel(t, status)
            const countLabel = t('sidebar.botCount', { count: members.length })
            const label = statusText
              ? `${group.name}, ${countLabel}, ${statusText}`
              : `${group.name}, ${countLabel}`
            return (
              <div key={group.id} className="home-team-row" data-expanded={isExpanded || undefined}>
                <div className="home-team-main">
                  <button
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
                  <button
                    type="button"
                    className="home-team-disclosure"
                    aria-expanded={isExpanded}
                    aria-label={isExpanded ? t('home.status.hideBots') : t('home.status.showBots')}
                    onClick={() => toggleExpanded(group.id)}
                  >
                    <Icon name={isExpanded ? 'chevronUp' : 'chevronDown'} size={12} />
                  </button>
                  <div className="home-team-chips">
                    {shown.map((agent) => chip(agent, group))}
                    {overflow.length > 0 && (
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger asChild>
                          <button type="button" className="home-member-chip home-member-overflow">
                            +{overflow.length}
                          </button>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Portal container={container}>
                          <DropdownMenu.Content
                            className="menu home-member-menu"
                            side="bottom"
                            align="start"
                            sideOffset={4}
                          >
                            {overflow.map((agent) => {
                              const memberStatus = statuses[agent.id] ?? 'idle'
                              const memberLabel = statusLabel(t, memberStatus)
                              return (
                                <DropdownMenu.Item
                                  key={agent.id}
                                  className="menu-item"
                                  onSelect={() => openTarget({ kind: 'agent', agent })}
                                >
                                  <span
                                    className="home-status-dot"
                                    data-status={memberStatus}
                                    aria-hidden="true"
                                  />
                                  <span>{agent.name}</span>
                                  {memberLabel && (
                                    <span className="home-member-menu-status">{memberLabel}</span>
                                  )}
                                </DropdownMenu.Item>
                              )
                            })}
                          </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                      </DropdownMenu.Root>
                    )}
                  </div>
                </div>
              </div>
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
