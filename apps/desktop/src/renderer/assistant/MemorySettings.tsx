import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { FeatureMissing, TeamMemoryRule } from '@chaeyn/maru-protocol'
import { MEMORY_TARGET, type MemoryFile, type MemoryItemSummary } from '../../shared/memory'
import { deleteFactItem, listActiveFactItems, type ActiveFactItem } from '../../shared/memory-items'
import type { TeamMemoryView } from '../../shared/teamMemory'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { useT, type MessageKey } from '../i18n'
import { useAssistant, useAssistantState } from './context'
import { ChoiceMenu } from './ChatControls'
import { ConfirmDelete } from './MemoryFileDialogs'
import {
  MEMORY_FILE_KINDS,
  formatBytes,
  formatUpdatedAt,
  type MemoryFileKind,
} from './memorySettingsText'
import { selectCurrentAgent } from './store'
import { loadBotTeams, subscribeBotTeams } from './teams'
import { getTeamMemoryApi } from './teamMemoryClient'
import { Group, Row } from './ui'

const KIND_LABEL: Record<MemoryFileKind, MessageKey> = {
  profile: 'memory.fileKind.profile',
  episodic: 'memory.fileKind.episodic',
  site: 'memory.fileKind.site',
  work: 'memory.fileKind.work',
  'artifacts-code': 'memory.fileKind.artifactsCode',
  'artifacts-logs': 'memory.fileKind.artifactsLogs',
  'artifacts-cache': 'memory.fileKind.artifactsCache',
}

const KIND_DESCRIPTION: Record<MemoryFileKind, MessageKey> = {
  profile: 'memory.fileKindDescription.profile',
  episodic: 'memory.fileKindDescription.episodic',
  site: 'memory.fileKindDescription.site',
  work: 'memory.fileKindDescription.work',
  'artifacts-code': 'memory.fileKindDescription.artifactsCode',
  'artifacts-logs': 'memory.fileKindDescription.artifactsLogs',
  'artifacts-cache': 'memory.fileKindDescription.artifactsCache',
}

type MemoryFileRow = {
  readonly type: MemoryFileKind
  readonly item: MemoryItemSummary
}

type MemoryTarget = {
  readonly key: string
  readonly kind: 'bot' | 'team'
  readonly id: string
  readonly label: string
}

type BotLoaded = {
  readonly kind: 'bot'
  readonly targetKey: string
  readonly agentId: string
  readonly canWrite: boolean
  readonly writeReason: string | null
  readonly factsFile: MemoryFile
  readonly facts: readonly ActiveFactItem[]
  readonly files: readonly MemoryFileRow[]
}

type TeamLoaded = {
  readonly kind: 'team'
  readonly targetKey: string
  readonly teamId: string
  readonly view: TeamMemoryView
}

type OutdatedLoaded = {
  readonly kind: 'outdated'
  readonly targetKey: string
  readonly missing: FeatureMissing
}

type Loaded = BotLoaded | TeamLoaded | OutdatedLoaded

type Confirm =
  | { readonly kind: 'fact'; readonly item: ActiveFactItem }
  | { readonly kind: 'file'; readonly row: MemoryFileRow }
  | { readonly kind: 'all-facts' }
  | { readonly kind: 'all-files' }
  | { readonly kind: 'team-rule'; readonly rule: TeamMemoryRule }
  | { readonly kind: 'all-team' }

type Status = { readonly text: string; readonly failed: boolean }

export function MemorySettings({ initialAgentId }: { initialAgentId?: string | undefined } = {}) {
  const t = useT()
  const { memory } = useAssistant()
  const state = useAssistantState()
  const teamFeature = useServerFeature('team.memory.read')
  const agents = state.index.agents
  const currentAgentId = selectCurrentAgent(state)?.id
  const teams = useSyncExternalStore(subscribeBotTeams, loadBotTeams, loadBotTeams)
  const [chosen, setChosen] = useState(initialAgentId ? `bot:${initialAgentId}` : '')
  const [loadedState, setLoadedState] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const teamApi = getTeamMemoryApi()

  const targets = useMemo<MemoryTarget[]>(
    () => [
      ...agents.map((agent) => ({
        key: `bot:${agent.id}`,
        kind: 'bot' as const,
        id: agent.id,
        label: agent.name,
      })),
      ...teams.map((team) => ({
        key: `team:${team.id}`,
        kind: 'team' as const,
        id: team.id,
        label: team.name,
      })),
    ],
    [agents, teams],
  )

  const selectedTarget = useMemo(() => {
    const exact = targets.find((target) => target.key === chosen)
    if (exact) return exact
    const current = currentAgentId
      ? targets.find((target) => target.key === `bot:${currentAgentId}`)
      : undefined
    return current ?? targets[0] ?? null
  }, [targets, chosen, currentAgentId])

  const selectedKey = selectedTarget?.key ?? ''
  const loaded = loadedState?.targetKey === selectedKey ? loadedState : null
  const teamBlocked = selectedTarget?.kind === 'team' && teamFeature.kind !== 'ready'

  const reload = useCallback(async (): Promise<Loaded | { error: string }> => {
    if (!selectedTarget) return { error: t('memory.noTargets') }
    if (selectedTarget.kind === 'team') {
      if (!teamApi) return { error: t('memory.needsServer') }
      const result = await teamApi.read(selectedTarget.id)
      if (!result.ok) {
        if (result.code === 'outdated') {
          return { kind: 'outdated', targetKey: selectedTarget.key, missing: result.missing }
        }
        return { error: result.error }
      }
      return {
        kind: 'team',
        targetKey: selectedTarget.key,
        teamId: selectedTarget.id,
        view: result.value,
      }
    }
    if (!memory) return { error: t('memory.needsServer') }
    const snapshot = await memory.load(selectedTarget.id)
    if ('error' in snapshot) return { error: snapshot.error }
    const factsList = await memory.listByType(selectedTarget.id, 'facts')
    const factsName =
      ('error' in factsList
        ? null
        : (factsList.items.find((item) => !item.missing)?.name ?? factsList.items[0]?.name)) ??
      MEMORY_TARGET.facts
    const factsFile = await memory.read(selectedTarget.id, factsName)
    if ('error' in factsFile) return { error: factsFile.error }
    const lists = await Promise.all(
      MEMORY_FILE_KINDS.map(async (type) => ({
        type,
        result: await memory.listByType(selectedTarget.id, type),
      })),
    )
    const files: MemoryFileRow[] = []
    for (const { type, result } of lists) {
      if ('error' in result) return { error: result.error }
      for (const item of result.items) {
        if (!item.missing && item.size !== 0) files.push({ type, item })
      }
    }
    return {
      kind: 'bot',
      targetKey: selectedTarget.key,
      agentId: selectedTarget.id,
      canWrite: snapshot.access.canWrite,
      writeReason: snapshot.access.canWrite ? null : snapshot.access.reason,
      factsFile,
      facts: listActiveFactItems(factsFile.content).items,
      files,
    }
  }, [memory, selectedTarget, t, teamApi])

  useEffect(() => {
    if (!selectedTarget || teamBlocked) return
    let cancelled = false
    void reload().then((next) => {
      if (cancelled) return
      setConfirm(null)
      setStatus(null)
      if ('error' in next) {
        setError(next.error)
        setLoadedState(null)
        return
      }
      setError(null)
      setLoadedState(next)
    })
    return () => {
      cancelled = true
    }
  }, [reload, selectedTarget, teamBlocked])

  if (!memory && !teamApi) {
    return <p className="settings-row-description">{t('memory.needsServer')}</p>
  }
  if (targets.length === 0 || !selectedTarget) {
    return <p className="settings-row-description">{t('memory.noTargets')}</p>
  }

  const refresh = async (message?: Status | null) => {
    const next = await reload()
    if ('error' in next) {
      setError(next.error)
      setLoadedState(null)
      return
    }
    setError(null)
    setLoadedState(next)
    if (message !== undefined) setStatus(message)
  }

  const deleteFact = async (item: ActiveFactItem) => {
    if (!loaded || loaded.kind !== 'bot' || !memory || busy) return
    setConfirm(null)
    setBusy(true)
    setStatus(null)
    const content = deleteFactItem(loaded.factsFile.content, item.index)
    if (content === null) {
      setBusy(false)
      return
    }
    const result = await memory.save({
      agentId: loaded.agentId,
      name: loaded.factsFile.name,
      content,
      expectedHash: loaded.factsFile.missing ? null : loaded.factsFile.hash,
    })
    setBusy(false)
    if (!result.ok) {
      if (result.code === 'conflict')
        await refresh({ text: t('memory.conflictReloaded'), failed: true })
      else
        setStatus({
          text: t('memory.notSaved', {
            reason: result.code === 'error' ? result.reason : result.code,
          }),
          failed: true,
        })
      return
    }
    setLoadedState({
      ...loaded,
      factsFile: result.file,
      facts: listActiveFactItems(result.file.content).items,
    })
    setStatus({ text: t('memory.deleted'), failed: false })
  }

  const deleteFile = async (row: MemoryFileRow) => {
    if (!loaded || loaded.kind !== 'bot' || !memory || busy) return
    setConfirm(null)
    setBusy(true)
    setStatus(null)
    const result = await memory.deleteItem({
      agentId: loaded.agentId,
      name: row.item.name,
      expectedHash: row.item.hash,
    })
    setBusy(false)
    if (!result.ok) {
      if (result.code === 'conflict')
        await refresh({ text: t('memory.conflictReloaded'), failed: true })
      else setStatus({ text: t('memory.clearFailed', { name: row.item.name }), failed: true })
      return
    }
    setLoadedState({ ...loaded, files: loaded.files.filter((entry) => entry !== row) })
    setStatus({ text: t('memory.deleted'), failed: false })
  }

  const deleteAllFacts = async () => {
    if (!loaded || loaded.kind !== 'bot' || !memory || busy) return
    setConfirm(null)
    setBusy(true)
    setStatus({ text: t('memory.clearing'), failed: false })
    const result = await memory.deleteType({ agentId: loaded.agentId, type: 'facts' })
    setBusy(false)
    if (!result.ok) {
      setStatus({ text: t('memory.clearFailed', { name: t('memory.factsTitle') }), failed: true })
      return
    }
    await refresh({ text: t('memory.deleted'), failed: false })
  }

  const deleteAllFiles = async () => {
    if (!loaded || loaded.kind !== 'bot' || !memory || busy) return
    setConfirm(null)
    setBusy(true)
    setStatus({ text: t('memory.clearing'), failed: false })
    let removed = 0
    let failed = false
    for (const row of loaded.files) {
      const result = await memory.deleteItem({
        agentId: loaded.agentId,
        name: row.item.name,
        expectedHash: row.item.hash,
      })
      if (result.ok) removed += 1
      else if (result.code !== 'conflict') failed = true
    }
    setBusy(false)
    await refresh(
      failed
        ? { text: t('memory.clearFailed', { name: t('memory.filesTitle') }), failed: true }
        : { text: t('memory.clearedFiles', { count: removed }), failed: false },
    )
  }

  const deleteTeamRule = async (rule: TeamMemoryRule) => {
    if (!loaded || loaded.kind !== 'team' || !teamApi || busy) return
    setConfirm(null)
    setBusy(true)
    setStatus(null)
    const result = await teamApi.change(loaded.teamId, { op: 'remove', old: rule.text })
    setBusy(false)
    if (!result.ok) {
      if (result.code === 'outdated') {
        setLoadedState({ kind: 'outdated', targetKey: loaded.targetKey, missing: result.missing })
        return
      }
      setStatus({
        text: t('memory.teamChangeFailed', { reason: result.error }),
        failed: true,
      })
      return
    }
    setLoadedState({ ...loaded, view: result.value })
    setStatus({ text: t('memory.deleted'), failed: false })
  }

  const deleteAllTeam = async () => {
    if (!loaded || loaded.kind !== 'team' || !teamApi || busy) return
    setConfirm(null)
    setBusy(true)
    setStatus(null)
    const result = await teamApi.change(loaded.teamId, { op: 'clear' })
    setBusy(false)
    if (!result.ok) {
      if (result.code === 'outdated') {
        setLoadedState({ kind: 'outdated', targetKey: loaded.targetKey, missing: result.missing })
        return
      }
      setStatus({
        text: t('memory.teamChangeFailed', { reason: result.error }),
        failed: true,
      })
      return
    }
    setLoadedState({ ...loaded, view: result.value })
    setStatus({ text: t('memory.deleted'), failed: false })
  }

  const pickerItems = targets.map((target) => ({
    id: target.key,
    label: target.label,
    group: t(target.kind === 'bot' ? 'memory.groupBots' : 'memory.groupTeams'),
  }))
  const featureMissing =
    selectedTarget.kind === 'team' && teamFeature.kind === 'missing' ? teamFeature.missing : null

  return (
    <section className="memory-settings" aria-label={t('memory.title')}>
      <Group title={t('memory.show')}>
        <Row label={t('memory.target')} description={t('memory.targetHint')}>
          <ChoiceMenu
            name={t('memory.target')}
            text={selectedTarget.label}
            availability={{ ok: true }}
            items={pickerItems}
            value={selectedTarget.key}
            align="end"
            side="bottom"
            onSelect={(key) => {
              setChosen(key)
              setStatus(null)
              setConfirm(null)
            }}
          />
        </Row>
      </Group>
      {error && (
        <p className="settings-card-note" role="alert">
          {error}
        </p>
      )}
      {featureMissing && <TeamOutdated missing={featureMissing} />}
      {!featureMissing && !loaded && !error && (
        <p className="settings-row-description">{t('common.loading')}</p>
      )}
      {loaded?.kind === 'outdated' && <TeamOutdated missing={loaded.missing} />}
      {loaded?.kind === 'bot' && (
        <>
          <section
            className="settings-group memory-facts-group"
            aria-label={t('memory.factsTitle')}
          >
            <h4 className="settings-group-title">{t('memory.factsTitle')}</h4>
            <p className="settings-lede">{t('memory.factsDescription')}</p>
            <div className="settings-card">
              <div className="settings-row memory-settings-summary">
                <div className="settings-row-text">
                  <span className="settings-row-label">
                    {t('memory.itemCount', { count: loaded.facts.length })}
                  </span>
                </div>
                {loaded.canWrite && (
                  <div className="settings-row-actions">
                    <button
                      type="button"
                      className="text-button"
                      data-variant="danger"
                      disabled={loaded.facts.length === 0 || busy}
                      onClick={() => setConfirm({ kind: 'all-facts' })}
                    >
                      {t('memory.deleteAll')}
                    </button>
                  </div>
                )}
              </div>
              {!loaded.canWrite && loaded.writeReason && (
                <p className="settings-card-note">{loaded.writeReason}</p>
              )}
              {status && (
                <p
                  className="settings-card-note"
                  data-tone={status.failed ? 'danger' : undefined}
                  role={status.failed ? 'alert' : 'status'}
                >
                  {status.text}
                </p>
              )}
              <ul className="memory-settings-list">
                {loaded.facts.map((item) => (
                  <li
                    key={`${item.firstLine}:${item.index}`}
                    className="settings-row memory-settings-item"
                  >
                    <div className="settings-row-text">
                      <span className="settings-row-label">{item.text}</span>
                      {item.date !== null && (
                        <span className="settings-row-description">
                          {t('memory.factAsOf', { date: item.date })}
                        </span>
                      )}
                    </div>
                    {loaded.canWrite && (
                      <div className="settings-row-actions">
                        <button
                          type="button"
                          className="text-button"
                          data-variant="danger"
                          disabled={busy}
                          onClick={() => setConfirm({ kind: 'fact', item })}
                        >
                          {t('common.delete')}
                        </button>
                      </div>
                    )}
                  </li>
                ))}
                {loaded.facts.length === 0 && (
                  <li className="settings-row memory-settings-empty">{t('memory.items.empty')}</li>
                )}
              </ul>
            </div>
          </section>
          <section
            className="settings-group memory-files-group"
            aria-label={t('memory.filesTitle')}
          >
            <h4 className="settings-group-title">{t('memory.filesTitle')}</h4>
            <p className="settings-lede">{t('memory.filesDescription')}</p>
            <div className="settings-card">
              <div className="settings-row memory-settings-summary">
                <div className="settings-row-text">
                  <span className="settings-row-label">
                    {t('memory.itemCount', { count: loaded.files.length })}
                  </span>
                </div>
                {loaded.canWrite && (
                  <div className="settings-row-actions">
                    <button
                      type="button"
                      className="text-button"
                      data-variant="danger"
                      disabled={loaded.files.length === 0 || busy}
                      onClick={() => setConfirm({ kind: 'all-files' })}
                    >
                      {t('memory.deleteAll')}
                    </button>
                  </div>
                )}
              </div>
              <ul className="memory-settings-list">
                {loaded.files.map((row) => (
                  <li key={row.item.name} className="settings-row memory-settings-item">
                    <div className="settings-row-text">
                      <span className="settings-row-label">{t(KIND_LABEL[row.type])}</span>
                      <span className="settings-row-description">
                        {t(KIND_DESCRIPTION[row.type])} · {row.item.name} ·{' '}
                        {formatBytes(row.item.size)} · {formatUpdatedAt(row.item.updatedAtMs)}
                      </span>
                    </div>
                    {loaded.canWrite && (
                      <div className="settings-row-actions">
                        <button
                          type="button"
                          className="text-button"
                          data-variant="danger"
                          disabled={busy}
                          onClick={() => setConfirm({ kind: 'file', row })}
                        >
                          {t('common.delete')}
                        </button>
                      </div>
                    )}
                  </li>
                ))}
                {loaded.files.length === 0 && (
                  <li className="settings-row memory-settings-empty">{t('memory.noFiles')}</li>
                )}
              </ul>
            </div>
          </section>
        </>
      )}
      {loaded?.kind === 'team' && selectedTarget.kind === 'team' && (
        <TeamMemoryCard
          teamName={selectedTarget.label}
          view={loaded.view}
          busy={busy}
          status={status}
          onDelete={(rule) => setConfirm({ kind: 'team-rule', rule })}
          onDeleteAll={() => setConfirm({ kind: 'all-team' })}
        />
      )}
      {confirm?.kind === 'fact' && (
        <ConfirmDelete
          title={t('memory.confirm.deleteFact')}
          path={confirm.item.text}
          confirmWord={t('common.delete')}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void deleteFact(confirm.item)}
        />
      )}
      {confirm?.kind === 'file' && (
        <ConfirmDelete
          title={t('memory.confirm.deleteFile')}
          path={confirm.row.item.name}
          confirmWord={t('common.delete')}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void deleteFile(confirm.row)}
        />
      )}
      {confirm?.kind === 'all-facts' && (
        <ConfirmDelete
          title={t('memory.confirm.deleteAllFacts')}
          confirmWord={t('memory.factsTitle')}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void deleteAllFacts()}
        />
      )}
      {confirm?.kind === 'all-files' && (
        <ConfirmDelete
          title={t('memory.confirm.deleteAllFiles')}
          confirmWord={t('memory.filesTitle')}
          extraCodeAck={
            loaded?.kind === 'bot' && loaded.files.some((row) => row.type === 'artifacts-code')
          }
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void deleteAllFiles()}
        />
      )}
      {confirm?.kind === 'team-rule' && (
        <ConfirmDelete
          title={t('memory.confirm.deleteTeamRule')}
          path={confirm.rule.text}
          confirmWord={t('common.delete')}
          typeText={t('memory.confirm.teamType')}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void deleteTeamRule(confirm.rule)}
        />
      )}
      {confirm?.kind === 'all-team' && (
        <ConfirmDelete
          title={t('memory.confirm.deleteAllTeam')}
          confirmWord={t('memory.teamTitle')}
          typeText={t('memory.confirm.teamType')}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void deleteAllTeam()}
        />
      )}
    </section>
  )
}

function TeamOutdated({ missing }: { missing: FeatureMissing }) {
  const t = useT()
  return (
    <section className="settings-group memory-team-group" aria-label={t('memory.teamTitle')}>
      <h4 className="settings-group-title">{t('memory.teamTitle')}</h4>
      <div className="settings-card">
        <div className="settings-row">
          <UpdateNeeded missing={missing} />
        </div>
      </div>
    </section>
  )
}

function TeamMemoryCard({
  teamName,
  view,
  busy,
  status,
  onDelete,
  onDeleteAll,
}: {
  teamName: string
  view: TeamMemoryView
  busy: boolean
  status: Status | null
  onDelete(rule: TeamMemoryRule): void
  onDeleteAll(): void
}) {
  const t = useT()
  const over = view.tokens > view.cap
  return (
    <section className="settings-group memory-team-group" aria-label={t('memory.teamTitle')}>
      <h4 className="settings-group-title">{t('memory.teamTitle')}</h4>
      <p className="settings-lede">{t('memory.teamDescription', { team: teamName })}</p>
      <div className="settings-card">
        <div className="settings-row memory-settings-summary">
          <div className="settings-row-text">
            <span className="settings-row-label">
              {t('memory.teamRuleCount', { count: view.rules.length })}
            </span>
            <span className="settings-row-description">
              {t('memory.teamUsage', { tokens: view.tokens, cap: view.cap })}
            </span>
          </div>
          <div className="settings-row-actions">
            <button
              type="button"
              className="text-button"
              data-variant="danger"
              disabled={view.rules.length === 0 || busy}
              onClick={onDeleteAll}
            >
              {t('memory.deleteAll')}
            </button>
          </div>
        </div>
        {over && (
          <p className="settings-card-note" data-tone="warning">
            {t('memory.teamOverCap', { cap: view.cap })}
          </p>
        )}
        {status && (
          <p
            className="settings-card-note"
            data-tone={status.failed ? 'danger' : undefined}
            role={status.failed ? 'alert' : 'status'}
          >
            {status.text}
          </p>
        )}
        <ul className="memory-settings-list">
          {view.rules.map((rule) => (
            <li key={rule.text} className="settings-row memory-settings-item">
              <div className="settings-row-text">
                <span className="settings-row-label">{rule.text}</span>
                {rule.date !== null && (
                  <span className="settings-row-description">
                    {t('memory.factAsOf', { date: rule.date })}
                  </span>
                )}
              </div>
              <div className="settings-row-actions">
                <button
                  type="button"
                  className="text-button"
                  data-variant="danger"
                  disabled={busy}
                  onClick={() => onDelete(rule)}
                >
                  {t('common.delete')}
                </button>
              </div>
            </li>
          ))}
          {view.rules.length === 0 && (
            <li className="settings-row memory-settings-empty">{t('memory.teamEmpty')}</li>
          )}
        </ul>
      </div>
    </section>
  )
}
