import * as Tabs from '@radix-ui/react-tabs'
import { useState } from 'react'
import type { Agent } from '../../shared/assistant'
import type { BotTeam } from '../../shared/teamModel'
import { MAX_TEAM_MEMBERS } from '../../shared/teamModel'
import { teamMemberModelKey } from '../../shared/teams'
import { useResolvedAppearance } from './botAppearance'
import { AgentAvatar } from './Avatar'
import { AvatarStack } from './AvatarStack'
import { ModelControls } from './ChatControls'
import type { BotConnection } from './connection'
import { ManageTeamDialog } from './ManageTeamDialog'
import { TeamMemoryPanel } from './TeamMemoryPanel'
import { useChatControls } from './useChatControls'
import { IconButton } from './ui'
import { useT } from '../i18n'
import './bot-computer.css'

type Props = {
  group: BotTeam
  agents: readonly Agent[]
  link: BotConnection
  onClose(): void
  onDeleted(): void
}

function MemberRow({ agent, leader }: { agent: Agent; leader: boolean }) {
  const t = useT()
  const appearance = useResolvedAppearance(agent.id, agent.name)
  return (
    <li className="team-member-row">
      <AgentAvatar id={agent.id} name={agent.name} size="sm" />
      <span className="team-member-meta">
        <span className="team-member-name">{appearance.displayName}</span>
        {agent.title && <span className="team-member-title">{agent.title}</span>}
        {leader && <span className="team-member-note">{t('sidebar.team.leader')}</span>}
      </span>
    </li>
  )
}

function MemberModelPicker({
  agent,
  sessionKey,
  link,
  displayName,
}: {
  agent: Agent
  sessionKey: string
  link: BotConnection
  displayName: string
}) {
  const t = useT()
  const controls = useChatControls(agent.id, sessionKey, link)
  const label = t('sidebar.team.memberModel', { name: displayName })
  return (
    <div className="team-info-member-model" role="group" aria-label={label}>
      <span className="team-info-member-name">
        <AgentAvatar id={agent.id} name={agent.name} size="sm" />
        <span className="team-info-member-name-text">{displayName}</span>
      </span>
      <ModelControls model={controls} scope="none" />
      {controls.error && (
        <p className="bot-info-note" role="alert">
          {controls.error}
        </p>
      )}
    </div>
  )
}

function MemberModelRow({
  group,
  agent,
  link,
}: {
  group: BotTeam
  agent: Agent
  link: BotConnection
}) {
  const t = useT()
  const appearance = useResolvedAppearance(agent.id, agent.name)
  const sessionKey = teamMemberModelKey(group, agent.id)
  if (sessionKey === null) {
    return (
      <div
        className="team-info-member-model"
        role="group"
        aria-label={t('sidebar.team.memberModel', { name: appearance.displayName })}
      >
        <span className="team-info-member-name">
          <AgentAvatar id={agent.id} name={agent.name} size="sm" />
          <span className="team-info-member-name-text">{appearance.displayName}</span>
        </span>
        <p className="bot-info-note">{t('sidebar.team.modelUnavailable')}</p>
      </div>
    )
  }
  return (
    <MemberModelPicker
      agent={agent}
      sessionKey={sessionKey}
      link={link}
      displayName={appearance.displayName}
    />
  )
}

export function TeamInfoRail({ group, agents, link, onClose, onDeleted }: Props) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const savedMembers = group.memberIds.flatMap((id) => {
    const agent = agents.find((candidate) => candidate.id === id)
    return agent ? [agent] : []
  })
  const avatars = group.memberIds.map((id) => ({
    id,
    name: agents.find((agent) => agent.id === id)?.name ?? id,
  }))

  return (
    <>
      <aside
        id="team-info-rail"
        className="right-rail bot-info-rail team-info-rail"
        aria-labelledby="team-info-rail-name"
      >
        <header className="bot-info-rail-header">
          <IconButton
            label={t('sidebar.team.close')}
            icon="close"
            iconSize={14}
            onClick={onClose}
          />
          <AvatarStack members={avatars} size="md" max={MAX_TEAM_MEMBERS} />
          <div className="bot-info-rail-names">
            <h2 id="team-info-rail-name">{group.name}</h2>
            <IconButton
              label={t('sidebar.editTeam')}
              icon="edit"
              iconSize={14}
              size="sm"
              onClick={() => setEditing(true)}
            />
          </div>
          <p className="bot-info-title">
            {t('sidebar.botCount', { count: group.memberIds.length })}
          </p>
        </header>
        <Tabs.Root className="rail-tabs" defaultValue="members">
          <Tabs.List className="bot-info-rail-tabs" aria-label={t('sidebar.team.info')}>
            <Tabs.Trigger value="members">{t('sidebar.team.membersTab')}</Tabs.Trigger>
            <Tabs.Trigger value="memory">{t('sidebar.team.memoryTab')}</Tabs.Trigger>
          </Tabs.List>
          <Tabs.Content className="rail-scroll bot-info-rail-content" value="members">
            <ul
              className="team-info-members"
              aria-label={t('sidebar.team.members', {
                count: group.memberIds.length,
                max: MAX_TEAM_MEMBERS,
              })}
            >
              {savedMembers.map((agent) => (
                <MemberRow key={agent.id} agent={agent} leader={agent.id === group.coordinatorId} />
              ))}
            </ul>
            <section className="team-info-models" aria-label={t('sidebar.team.memberModels')}>
              <h3 className="bot-info-heading">{t('sidebar.team.memberModels')}</h3>
              <div className="team-info-member-models">
                {savedMembers.map((agent) => (
                  <MemberModelRow key={agent.id} group={group} agent={agent} link={link} />
                ))}
              </div>
            </section>
          </Tabs.Content>
          <Tabs.Content className="rail-scroll bot-info-rail-content" value="memory">
            <TeamMemoryPanel
              key={group.id}
              teamId={group.id}
              teamName={group.name}
              variant="rail"
            />
          </Tabs.Content>
        </Tabs.Root>
      </aside>
      {editing && (
        <ManageTeamDialog
          group={group}
          agents={agents}
          mode="edit"
          onClose={() => setEditing(false)}
          onChanged={() => undefined}
          onDelete={() => {
            setEditing(false)
            setDeleting(true)
          }}
          onDeleted={() => undefined}
        />
      )}
      {deleting && (
        <ManageTeamDialog
          group={group}
          agents={agents}
          mode="delete"
          onClose={() => setDeleting(false)}
          onChanged={() => undefined}
          onDeleted={() => {
            setDeleting(false)
            onDeleted()
          }}
        />
      )}
    </>
  )
}
