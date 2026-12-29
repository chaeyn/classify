import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import { MEMORY_TARGET, type MemoryFile, type MemoryItemSummary } from '../../shared/memory'
import { deleteFactItem, listActiveFactItems, type ActiveFactItem } from '../../shared/memory-items'
import { useT } from '../i18n'
import { useAssistant, useAssistantState } from './context'
import { ChoiceMenu } from './ChatControls'
import { ConfirmDelete } from './MemoryFileDialogs'
import { getMemoryRecordsApi } from './memoryRecordsClient'
import {
  MEMORY_FILE_KINDS,
  MEMORY_FILE_KIND_DESCRIPTION,
  MEMORY_FILE_KIND_LABEL,
  formatBytes,
  formatUpdatedAt,
  type MemoryFileKind,
} from './memorySettingsText'
import { selectCurrentAgent } from './store'
import { loadBotTeams, subscribeBotTeams } from './teams'
import { TeamMemoryPanel } from './TeamMemoryPanel'
import { TeamRoutingPanel } from './TeamRoutingPanel'
import { getTeamMemoryApi } from './teamMemoryClient'
import { getTeamRoutingApi } from './teamRoutingClient'
import { MEMORY_DOCUMENTS_FEATURE } from '../../shared/memoryManagement'
import { getMemoryManagementApi, useMemoryFeature } from './memoryManagementClient'
import { Group, Row } from './ui'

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

type Loaded = BotLoaded

type Confirm =
  | { readonly kind: 'fact'; readonly item: ActiveFactItem }
  | { readonly kind: 'file'; readonly row: MemoryFileRow }
  | { readonly kind: 'all-facts' }
  | { readonly kind: 'all-files' }

type Status = { readonly text: string; readonly failed: boolean }

function LegacyMemorySettings({ initialAgentId }: { initialAgentId?: string | undefined } = {}) {
  const t = useT()
  const { memory } = useAssistant()
  const state = useAssistantState()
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
  const routingApi = getTeamRoutingApi()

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

  const reload = useCallback(async (): Promise<Loaded | { error: string }> => {
    if (!selectedTarget || selectedTarget.kind !== 'bot') return { error: t('memory.noTargets') }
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
  }, [memory, selectedTarget, t])

  useEffect(() => {
    if (!selectedTarget || selectedTarget.kind !== 'bot') return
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
  }, [reload, selectedTarget])

  if (!memory && !teamApi && !routingApi) {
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
    if (!loaded || !memory || busy) return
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
    if (!loaded || !memory || busy) return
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
    if (!loaded || !memory || busy) return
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
    if (!loaded || !memory || busy) return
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

  const pickerItems = targets.map((target) => ({
    id: target.key,
    label: target.label,
    group: t(target.kind === 'bot' ? 'memory.groupBots' : 'memory.groupTeams'),
  }))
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
              setError(null)
              setStatus(null)
              setConfirm(null)
            }}
          />
        </Row>
      </Group>
      {error && selectedTarget.kind === 'bot' && (
        <p className="settings-card-note" role="alert">
          {error}
        </p>
      )}
      {selectedTarget.kind === 'bot' && !loaded && !error && (
        <p className="settings-row-description">{t('common.loading')}</p>
      )}
      {loaded && selectedTarget.kind === 'bot' && (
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
                      <span className="settings-row-label">
                        {t(MEMORY_FILE_KIND_LABEL[row.type])}
                      </span>
                      <span className="settings-row-description memory-meta">
                        <span>{t(MEMORY_FILE_KIND_DESCRIPTION[row.type])}</span>
                        <span>{row.item.name}</span>
                        <span>{formatBytes(row.item.size)}</span>
                        <span>{formatUpdatedAt(row.item.updatedAtMs)}</span>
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
      {selectedTarget.kind === 'team' && (
        <>
          <TeamMemoryPanel
            key={`memory:${selectedTarget.id}`}
            teamId={selectedTarget.id}
            teamName={selectedTarget.label}
            variant="settings"
          />
          <TeamRoutingPanel
            key={`routing:${selectedTarget.id}`}
            teamId={selectedTarget.id}
            teamName={selectedTarget.label}
          />
        </>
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
    </section>
  )
}

const MemoryRecordsSettings = lazy(() =>
  import('./MemoryRecordsSettings').then((module) => ({ default: module.MemoryRecordsSettings })),
)

const MemoryScreen = lazy(() =>
  import('./MemoryScreen').then((module) => ({ default: module.MemoryScreen })),
)

export function MemorySettings({
  initialAgentId,
  onOpenImport,
}: {
  initialAgentId?: string | undefined
  onOpenImport?: (() => void) | undefined
} = {}) {
  const t = useT()
  const api = getMemoryRecordsApi()
  const management = getMemoryManagementApi()
  const documents = useMemoryFeature(MEMORY_DOCUMENTS_FEATURE)
  const [legacy, setLegacy] = useState(api === null)
  const onOutdated = useCallback(() => setLegacy(true), [])
  if (legacy || api === null) return <LegacyMemorySettings initialAgentId={initialAgentId} />
  if (management !== null && documents.kind === 'checking') {
    return <p className="settings-row-description">{t('common.loading')}</p>
  }
  if (management !== null && documents.kind === 'ready') {
    return (
      <Suspense fallback={<p className="settings-row-description">{t('common.loading')}</p>}>
        <MemoryScreen records={api} api={management} onOpenImport={onOpenImport} />
      </Suspense>
    )
  }
  return (
    <Suspense fallback={<p className="settings-row-description">{t('common.loading')}</p>}>
      <MemoryRecordsSettings api={api} initialAgentId={initialAgentId} onOutdated={onOutdated} />
    </Suspense>
  )
}
