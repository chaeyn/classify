import * as Dialog from '@radix-ui/react-dialog'
import { useId, useMemo, useState } from 'react'
import type { Agent } from '../../shared/assistant'
import type { BotTeam } from '../../shared/teamModel'
import { MAX_TEAM_MEMBERS, MIN_TEAM_MEMBERS, normalizeTeamMembers } from '../../shared/teamModel'
import { useResolvedAppearance } from './botAppearance'
import { AgentAvatar } from './Avatar'
import { useAssistant, usePortalContainer } from './context'
import { deleteTeamOptimistic, updateTeamOptimistic } from './teamMutations'
import { useT } from '../i18n'

type Mode = 'edit' | 'delete'

type Props = {
  group: BotTeam
  agents: readonly Agent[]
  mode: Mode
  onClose(): void
  onChanged(): void
  onDelete?(): void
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
        {locked && <span className="team-member-note">{t('sidebar.team.coordinator')}</span>}
      </span>
    </label>
  )
}

export function ManageTeamDialog({
  group,
  agents,
  mode,
  onClose,
  onChanged,
  onDelete,
  onDeleted,
}: Props) {
  const t = useT()
  const { store } = useAssistant()
  const container = usePortalContainer()
  const membersLabelId = useId()
  const [name, setName] = useState(group.name)
  const [selected, setSelected] = useState<string[]>(group.memberIds)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const coordinator = useMemo(
    () => agents.find((agent) => agent.id === group.coordinatorId) ?? null,
    [agents, group.coordinatorId],
  )
  const others = agents.filter((agent) => agent.id !== group.coordinatorId)
  const memberCount = selected.length
  const canSave =
    name.trim() !== '' &&
    memberCount >= MIN_TEAM_MEMBERS &&
    memberCount <= MAX_TEAM_MEMBERS &&
    !busy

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
    if (!normalizeTeamMembers(group.coordinatorId, selected)) {
      setError(t('sidebar.team.keepMembers', { min: MIN_TEAM_MEMBERS, max: MAX_TEAM_MEMBERS }))
      return
    }
    setBusy(true)
    setError(null)
    onClose()
    void updateTeamOptimistic(store, group.id, { name: name.trim(), memberIds: selected }).then(
      () => onChanged(),
    )
  }

  const confirmDelete = () => {
    if (busy) return
    setBusy(true)
    setError(null)
    onClose()
    void deleteTeamOptimistic(store, group, onDeleted)
  }

  if (mode === 'delete') {
    return (
      <Dialog.Root open onOpenChange={(open) => !open && !busy && onClose()}>
        <Dialog.Portal container={container}>
          <Dialog.Overlay className="scrim" data-align="center">
            <Dialog.Content className="memory-dialog" aria-describedby={undefined}>
              <Dialog.Title className="memory-dialog-title">
                {t('sidebar.deleteConfirm', { name: group.name })}
              </Dialog.Title>
              <Dialog.Description className="memory-dialog-description">
                {t('sidebar.team.deleteDescription')}
              </Dialog.Description>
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
                  data-variant="danger"
                  onClick={confirmDelete}
                >
                  {t('sidebar.deleteTeam')}
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>
    )
  }

  return (
    <Dialog.Root open onOpenChange={(open) => !open && !busy && onClose()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="memory-dialog team-dialog" aria-describedby={undefined}>
            <Dialog.Title className="memory-dialog-title">{t('sidebar.editTeam')}</Dialog.Title>
            <Dialog.Description className="memory-dialog-description">
              {t('sidebar.team.editDescription')}
            </Dialog.Description>
            <label className="team-field">
              <span className="team-field-label">{t('sidebar.team.name')}</span>
              <input
                className="text-input"
                value={name}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                  event.preventDefault()
                  save()
                }}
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
            {error && (
              <p className="memory-dialog-description" data-tone="danger" role="alert">
                {error}
              </p>
            )}
            <div className="memory-dialog-actions">
              {onDelete && (
                <button
                  type="button"
                  className="text-button memory-dialog-delete"
                  data-variant="danger"
                  disabled={busy}
                  onClick={onDelete}
                >
                  {t('sidebar.deleteTeam')}
                </button>
              )}
              <Dialog.Close asChild>
                <button type="button" className="text-button" disabled={busy}>
                  {t('common.cancel')}
                </button>
              </Dialog.Close>
              <button type="button" className="text-button" disabled={!canSave} onClick={save}>
                {t('common.save')}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
