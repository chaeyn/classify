import * as Dialog from '@radix-ui/react-dialog'
import { useId, useMemo, useState } from 'react'
import type { Agent } from '../../shared/assistant'
import { MAX_TEAM_MEMBERS, MIN_TEAM_MEMBERS, normalizeTeamMembers } from '../../shared/teamModel'
import { useResolvedAppearance } from './botAppearance'
import { AgentAvatar } from './Avatar'
import { useAssistant, usePortalContainer } from './context'
import { createTeamOptimistic, teamMembersHint } from './teamMutations'
import { useT } from '../i18n'

type Props = {
  agents: readonly Agent[]
  initialMemberIds?: readonly string[]
  initialLeaderId?: string | null
  onClose(): void
}

function MemberToggle({
  agent,
  checked,
  disabled,
  isLeader,
  onChange,
  onLead,
}: {
  agent: Agent
  checked: boolean
  disabled: boolean
  isLeader: boolean
  onChange(next: boolean): void
  onLead(): void
}) {
  const t = useT()
  const appearance = useResolvedAppearance(agent.id, agent.name)
  return (
    <div className="team-member-row" data-leader={isLeader || undefined}>
      <label className="team-member-pick">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <AgentAvatar id={agent.id} name={agent.name} size="sm" />
        <span className="team-member-meta">
          <span className="team-member-name">{appearance.displayName}</span>
          {agent.title && <span className="team-member-title">{agent.title}</span>}
        </span>
      </label>
      {checked && (
        <label className="team-leader-pick" data-on={isLeader || undefined}>
          <input
            type="radio"
            name="team-leader"
            checked={isLeader}
            aria-label={`${t('sidebar.team.teamLeader')}: ${appearance.displayName}`}
            onChange={onLead}
          />
          <span>{isLeader ? t('sidebar.team.leader') : t('sidebar.team.makeLeader')}</span>
        </label>
      )}
    </div>
  )
}

export function NewTeamDialog({
  agents: roster,
  initialMemberIds,
  initialLeaderId = null,
  onClose,
}: Props) {
  const t = useT()
  const { store } = useAssistant()
  const container = usePortalContainer()
  const membersLabelId = useId()
  const agents = useMemo(() => roster.filter((agent) => !agent.id.startsWith('pending:')), [roster])
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<{ selected: string[]; leaderId: string | null }>(() => {
    const known = new Set(agents.map((agent) => agent.id))
    const selected = [...new Set((initialMemberIds ?? []).filter((id) => known.has(id)))].slice(
      0,
      MAX_TEAM_MEMBERS,
    )
    const leaderId =
      initialLeaderId && selected.includes(initialLeaderId)
        ? initialLeaderId
        : (selected[0] ?? null)
    return { selected, leaderId }
  })
  const [error, setError] = useState<string | null>(null)

  const { selected, leaderId } = picked
  const coordinator = agents.find((agent) => agent.id === leaderId) ?? null
  const memberCount = selected.length
  const blocker =
    agents.length < MIN_TEAM_MEMBERS
      ? t('sidebar.team.needsBots', { count: MIN_TEAM_MEMBERS })
      : null
  const canSubmit =
    !blocker &&
    !!coordinator &&
    name.trim() !== '' &&
    memberCount >= MIN_TEAM_MEMBERS &&
    memberCount <= MAX_TEAM_MEMBERS

  const toggle = (id: string, next: boolean) => {
    setPicked((current) => {
      if (next) {
        if (current.selected.includes(id) || current.selected.length >= MAX_TEAM_MEMBERS) {
          return current
        }
        return { selected: [...current.selected, id], leaderId: current.leaderId ?? id }
      }
      const rest = current.selected.filter((member) => member !== id)
      const leader = current.leaderId === id ? (rest[0] ?? null) : current.leaderId
      return { selected: rest, leaderId: leader }
    })
  }

  const submit = () => {
    if (!canSubmit || !coordinator) return
    const draft = { name: name.trim(), coordinatorId: coordinator.id, memberIds: selected }
    if (!normalizeTeamMembers(draft.coordinatorId, draft.memberIds)) {
      setError(teamMembersHint())
      return
    }
    onClose()
    void createTeamOptimistic(store, draft)
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="memory-dialog team-dialog" aria-describedby={undefined}>
            <Dialog.Title className="memory-dialog-title">{t('sidebar.newTeam')}</Dialog.Title>
            <Dialog.Description className="memory-dialog-description">
              {t('sidebar.team.newDescription', { min: MIN_TEAM_MEMBERS, max: MAX_TEAM_MEMBERS })}
            </Dialog.Description>
            <label className="team-field">
              <span className="team-field-label">{t('sidebar.team.name')}</span>
              <input
                className="text-input"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={t('sidebar.team.namePlaceholder')}
                maxLength={80}
              />
            </label>
            <span className="team-field-label team-members-label" id={membersLabelId}>
              {t('sidebar.team.members', { count: memberCount, max: MAX_TEAM_MEMBERS })}
            </span>
            <div className="team-members" role="group" aria-labelledby={membersLabelId}>
              {agents.map((agent) => {
                const checked = selected.includes(agent.id)
                return (
                  <MemberToggle
                    key={agent.id}
                    agent={agent}
                    checked={checked}
                    disabled={!checked && memberCount >= MAX_TEAM_MEMBERS}
                    isLeader={agent.id === leaderId}
                    onChange={(next) => toggle(agent.id, next)}
                    onLead={() => setPicked((current) => ({ ...current, leaderId: agent.id }))}
                  />
                )
              })}
            </div>
            {blocker && (
              <p className="memory-dialog-description" data-tone="danger" role="status">
                {blocker}
              </p>
            )}
            {error && (
              <p className="memory-dialog-description" data-tone="danger" role="alert">
                {error}
              </p>
            )}
            <div className="memory-dialog-actions">
              <Dialog.Close asChild>
                <button type="button" className="text-button">
                  {t('common.cancel')}
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="text-button"
                data-variant="primary"
                disabled={!canSubmit}
                onClick={submit}
              >
                {t('sidebar.team.create')}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
