import { useId, useState } from 'react'
import type { Agent } from '../../shared/assistant'
import type { BotTeam } from '../../shared/teamModel'
import { MAX_TEAM_MEMBERS, MIN_TEAM_MEMBERS, normalizeTeamMembers } from '../../shared/teamModel'
import { teamMemberModelKey } from '../../shared/teams'
import { useResolvedAppearance } from './botAppearance'
import { AgentAvatar } from './Avatar'
import { AvatarStack } from './AvatarStack'
import { ModelControls } from './ChatControls'
import type { BotConnection } from './connection'
import { useAssistant } from './context'
import { ManageTeamDialog } from './ManageTeamDialog'
import { updateTeamOptimistic } from './teamMutations'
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

function MemberToggle({
  agent,
  checked,
  disabled,
  locked,
  onChange,
}: {
  agent: Agent
  checked: boolean
  disabled: boolean
  locked: boolean
  onChange(next: boolean): void
}) {
  const t = useT()
  const appearance = useResolvedAppearance(agent.id, agent.name)
  return (
    <label className="team-member-row" data-locked={locked || undefined}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled || locked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <AgentAvatar id={agent.id} name={agent.name} size="sm" />
      <span className="team-member-meta">
        <span className="team-member-name">{appearance.displayName}</span>
        {agent.title && <span className="team-member-title">{agent.title}</span>}
        {locked && <span className="team-member-note">{t('sidebar.team.leader')}</span>}
      </span>
    </label>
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
        <span>{displayName}</span>
      </span>
      <ModelControls model={controls} />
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
          <span>{appearance.displayName}</span>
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
  const { store } = useAssistant()
  const membersLabelId = useId()
  const [name, setName] = useState(group.name)
  const [selected, setSelected] = useState<string[]>(group.memberIds)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)

  const coordinator = agents.find((agent) => agent.id === group.coordinatorId) ?? null
  const others = agents.filter((agent) => agent.id !== group.coordinatorId)
  const memberCount = selected.length
  const canSave =
    name.trim() !== '' &&
    memberCount >= MIN_TEAM_MEMBERS &&
    memberCount <= MAX_TEAM_MEMBERS &&
    !busy
  const savedMembers = group.memberIds.flatMap((id) => {
    const agent = agents.find((candidate) => candidate.id === id)
    return agent ? [agent] : []
  })
  const avatars = group.memberIds.map((id) => ({
    id,
    name: agents.find((agent) => agent.id === id)?.name ?? id,
  }))

  const toggle = (id: string, next: boolean) => {
    setSelected((current) => {
      if (next) {
        if (current.includes(id) || current.length >= MAX_TEAM_MEMBERS) return current
        return [...current, id]
      }
      if (id === group.coordinatorId) return current
      return current.filter((member) => member !== id)
    })
  }

  const save = () => {
    if (!canSave) return
    const memberIds = normalizeTeamMembers(group.coordinatorId, selected)
    if (!memberIds) {
      setError(t('sidebar.team.keepMembers', { min: MIN_TEAM_MEMBERS, max: MAX_TEAM_MEMBERS }))
      return
    }
    setBusy(true)
    setError(null)
    void updateTeamOptimistic(store, group.id, { name: name.trim(), memberIds }).then(() =>
      setBusy(false),
    )
  }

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
          <AvatarStack members={avatars} size="md" max={6} />
          <h2 id="team-info-rail-name">{group.name}</h2>
          <p className="bot-info-title">
            {t('sidebar.botCount', { count: group.memberIds.length })}
          </p>
        </header>
        <div className="rail-scroll bot-info-rail-content team-info-rail-content">
          <form
            className="team-info-form"
            onSubmit={(event) => {
              event.preventDefault()
              save()
            }}
          >
            <label className="team-field">
              <span className="team-field-label">{t('sidebar.team.name')}</span>
              <input
                className="text-input"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={80}
              />
            </label>
            <span className="team-field-label team-members-label" id={membersLabelId}>
              {t('sidebar.team.members', { count: memberCount, max: MAX_TEAM_MEMBERS })}
            </span>
            <div className="team-members" role="group" aria-labelledby={membersLabelId}>
              {coordinator && (
                <MemberToggle
                  agent={coordinator}
                  checked
                  disabled={busy}
                  locked
                  onChange={() => undefined}
                />
              )}
              {others.map((agent) => {
                const checked = selected.includes(agent.id)
                const atCap = !checked && memberCount >= MAX_TEAM_MEMBERS
                return (
                  <MemberToggle
                    key={agent.id}
                    agent={agent}
                    checked={checked}
                    disabled={busy || atCap}
                    locked={false}
                    onChange={(next) => toggle(agent.id, next)}
                  />
                )
              })}
            </div>
            <section className="team-info-models" aria-label={t('sidebar.team.memberModels')}>
              <h3 className="bot-info-heading">{t('sidebar.team.memberModels')}</h3>
              <div className="team-info-member-models">
                {savedMembers.map((agent) => (
                  <MemberModelRow key={agent.id} group={group} agent={agent} link={link} />
                ))}
              </div>
            </section>
            {error && (
              <p className="memory-dialog-description" data-tone="danger" role="alert">
                {error}
              </p>
            )}
            <div className="team-info-actions">
              <button
                type="button"
                className="text-button"
                data-variant="danger"
                disabled={busy}
                onClick={() => setDeleting(true)}
              >
                {t('sidebar.deleteTeam')}
              </button>
              <button
                type="submit"
                className="text-button"
                data-variant="primary"
                disabled={!canSave}
              >
                {t('common.save')}
              </button>
            </div>
          </form>
        </div>
      </aside>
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
