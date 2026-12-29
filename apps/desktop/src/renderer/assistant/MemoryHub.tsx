import * as Switch from '@radix-ui/react-switch'
import type { FeatureMissing } from '@chaeyn/classify-protocol'
import { useEffect, useState } from 'react'
import type {
  MemoryHistoryRun,
  MemoryManagementApi,
  MemoryManagementStatus,
  MemorySettings,
  MemorySettingsPatch,
  MemorySource,
} from '../../shared/memoryManagement'
import { useT, type MessageKey } from '../i18n'
import type { ServerFeature } from '../update/useServerFeature'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { ChoiceMenu } from './ChatControls'
import { Icon } from './icons'
import { MemoryConnectDialog } from './MemoryConnectDialog'
import { copyConfigText } from './memoryManagementClient'
import {
  HISTORY_STATUS_LABEL,
  formatRelative,
  historyRunTitle,
  keepDaysValueLabel,
} from './memoryManagementText'

type StatusState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly status: MemoryManagementStatus }
  | { readonly kind: 'error'; readonly message: string }

type SettingsState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly settings: MemorySettings }
  | { readonly kind: 'error'; readonly message: string }

const HEALTH_CODE_LABEL: Record<string, MessageKey> = {
  index_stale: 'memory.management.health.indexStale',
  source_error: 'memory.management.health.sourceError',
  export_error: 'memory.management.health.exportError',
}

function sourcesSubtitle(
  t: ReturnType<typeof useT>,
  sources: readonly MemorySource[] | null,
): string {
  if (sources === null) return t('common.loading')
  if (sources.length === 0) return t('memory.management.hub.sourcesNone')
  const syncing = sources.filter((source) => source.enabled && source.status === 'syncing').length
  if (syncing > 0) return t('memory.management.hub.sourcesSyncing', { count: syncing })
  const failed = sources.filter(
    (source) => source.enabled && (source.status === 'error' || !source.deviceOnline),
  ).length
  if (failed > 0) return t('memory.management.hub.sourcesError', { count: failed })
  return t('memory.management.hub.sourcesSynced', { count: sources.length })
}

function historySubtitle(
  t: ReturnType<typeof useT>,
  runs: readonly MemoryHistoryRun[] | null,
): string {
  if (runs === null) return t('common.loading')
  const run = runs[0]
  if (!run) return t('memory.management.hub.noRuns')
  return t('memory.management.hub.lastRun', {
    title: historyRunTitle(run),
    status: t(HISTORY_STATUS_LABEL[run.status]),
  })
}

function HubRow({
  icon,
  title,
  subtitle,
  disabled,
  featureMissing,
  onClick,
}: {
  icon: 'fileText' | 'clock' | 'folder' | 'download'
  title: string
  subtitle: string | null
  disabled?: boolean
  featureMissing?: FeatureMissing | undefined
  onClick?(): void
}) {
  return (
    <li className="memory-hub-row">
      <button
        type="button"
        className="memory-hub-row-main"
        disabled={disabled === true}
        onClick={onClick}
      >
        <span className="memory-hub-row-icon" aria-hidden="true">
          <Icon name={icon} size={16} />
        </span>
        <span className="memory-hub-row-text">
          <span className="memory-hub-row-title">{title}</span>
          {subtitle !== null && <span className="memory-hub-row-subtitle">{subtitle}</span>}
        </span>
        <Icon name="chevronRight" size={16} />
      </button>
      {featureMissing && (
        <div className="memory-hub-row-update">
          <UpdateNeeded missing={featureMissing} />
        </div>
      )}
    </li>
  )
}

export function MemoryHub({
  api,
  sourceFeature,
  historyFeature,
  agentFeature,
  onOpen,
  onOpenImport,
}: {
  api: MemoryManagementApi
  sourceFeature: ServerFeature
  historyFeature: ServerFeature
  agentFeature: ServerFeature
  onOpen(view: 'overview' | 'sources' | 'history'): void
  onOpenImport?: (() => void) | undefined
}) {
  const t = useT()
  const [statusState, setStatusState] = useState<StatusState>({ kind: 'loading' })
  const [sources, setSources] = useState<readonly MemorySource[] | null>(null)
  const [latestRuns, setLatestRuns] = useState<readonly MemoryHistoryRun[] | null>(null)
  const [settingsState, setSettingsState] = useState<SettingsState>({ kind: 'loading' })
  const [reloadKey, setReloadKey] = useState(0)
  const [rebuilding, setRebuilding] = useState(false)
  const [rebuildNotice, setRebuildNotice] = useState<{
    readonly text: string
    readonly failed: boolean
  } | null>(null)
  const [savingSettings, setSavingSettings] = useState(false)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const [connectOpen, setConnectOpen] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed' | 'error'>('idle')
  const [copyError, setCopyError] = useState<string | null>(null)

  const sourceReady = sourceFeature.kind === 'ready'
  const historyReady = historyFeature.kind === 'ready'

  useEffect(() => {
    let live = true
    void api.status().then((result) => {
      if (!live) return
      if (!result.ok) {
        setStatusState({
          kind: 'error',
          message: t('memory.management.hub.statusFailed', { reason: result.error }),
        })
        return
      }
      setStatusState({ kind: 'ready', status: result.value })
    })
    return () => {
      live = false
    }
  }, [api, reloadKey, t])

  useEffect(() => {
    if (!sourceReady) return
    let live = true
    void api.sources().then((result) => {
      if (!live) return
      setSources(result.ok ? result.value.sources : [])
    })
    return () => {
      live = false
    }
  }, [api, sourceReady, reloadKey])

  useEffect(() => {
    if (!historyReady) return
    let live = true
    void api.history({ limit: 1 }).then((result) => {
      if (!live) return
      setLatestRuns(result.ok ? result.value.runs : [])
    })
    return () => {
      live = false
    }
  }, [api, historyReady, reloadKey])

  useEffect(() => {
    if (!historyReady) return
    let live = true
    void api.settingsGet().then((result) => {
      if (!live) return
      if (!result.ok) {
        setSettingsState({
          kind: 'error',
          message: t('memory.management.settings.loadFailed', { reason: result.error }),
        })
        return
      }
      setSettingsState({ kind: 'ready', settings: result.value })
    })
    return () => {
      live = false
    }
  }, [api, historyReady, reloadKey, t])

  const rebuild = async () => {
    if (rebuilding) return
    setRebuilding(true)
    setRebuildNotice(null)
    const result = await api.reindex()
    setRebuilding(false)
    if (!result.ok) {
      setRebuildNotice({
        text: t('memory.management.hub.rebuildFailed', { reason: result.error }),
        failed: true,
      })
      return
    }
    setRebuildNotice({
      text: t('memory.management.hub.rebuilt', { count: result.value.indexed }),
      failed: false,
    })
    setReloadKey((key) => key + 1)
  }

  const saveSettings = async (patch: MemorySettingsPatch) => {
    if (savingSettings || settingsState.kind !== 'ready') return
    setSavingSettings(true)
    setSettingsError(null)
    const result = await api.settingsUpdate(patch)
    setSavingSettings(false)
    if (!result.ok) {
      setSettingsError(t('memory.management.settings.saveFailed', { reason: result.error }))
      return
    }
    setSettingsState({ kind: 'ready', settings: result.value })
    setReloadKey((key) => key + 1)
  }

  const copyConfig = async () => {
    setCopyError(null)
    setCopyState('idle')
    const result = await api.agentEndpoint()
    if (!result.ok) {
      setCopyState('error')
      setCopyError(t('memory.management.connect.endpointFailed', { reason: result.error }))
      return
    }
    if (result.value.stdio === null) {
      setConnectOpen(true)
      return
    }
    const text = JSON.stringify(
      {
        mcpServers: {
          classify: {
            command: result.value.stdio.command,
            args: [...result.value.stdio.args],
          },
        },
      },
      null,
      2,
    )
    const ok = await copyConfigText(text)
    if (!ok) {
      setCopyState('failed')
      return
    }
    setCopyState('copied')
  }

  const status = statusState.kind === 'ready' ? statusState.status : null
  const healthy = status?.health === undefined || status.health.ok
  const problems = status?.health?.problems ?? []
  const updated = status ? formatRelative(status.lastUpdatedAt ?? null) : null
  const settings = settingsState.kind === 'ready' ? settingsState.settings : null
  const keepOptionValues = [30, 90, 180, 365]
  const keepOptions: { readonly id: string; readonly label: string }[] = [
    { id: 'forever', label: t('memory.management.settings.keepForever') },
    ...keepOptionValues.map((days) => ({
      id: String(days),
      label: t('memory.management.days', { count: days }),
    })),
  ]
  if (
    settings !== null &&
    settings.keepDays !== null &&
    !keepOptionValues.includes(settings.keepDays)
  ) {
    keepOptions.push({
      id: String(settings.keepDays),
      label: t('memory.management.days', { count: settings.keepDays }),
    })
  }
  const keepValue =
    settings === null
      ? 'forever'
      : settings.keepDays === null
        ? 'forever'
        : String(settings.keepDays)

  return (
    <div className="memory-hub">
      <section className="settings-group" aria-label={t('memory.management.hub.statusTitle')}>
        <h4 className="settings-group-title">{t('memory.management.hub.statusTitle')}</h4>
        <div className="settings-card memory-status-card">
          {statusState.kind === 'loading' && (
            <p className="settings-card-note">{t('common.loading')}</p>
          )}
          {statusState.kind === 'error' && (
            <p className="settings-card-note" data-tone="danger" role="alert">
              {statusState.message}
            </p>
          )}
          {status !== null && (
            <>
              <div className="memory-status-head">
                <div className="memory-status-label">
                  <span
                    className="memory-status-dot"
                    data-tone={healthy ? 'ok' : 'warn'}
                    aria-hidden="true"
                  />
                  <span>
                    {healthy
                      ? t('memory.management.hub.working')
                      : t('memory.management.hub.needsAttention')}
                  </span>
                </div>
                <button
                  type="button"
                  className="text-button"
                  disabled={rebuilding}
                  aria-busy={rebuilding || undefined}
                  onClick={() => void rebuild()}
                >
                  {rebuilding
                    ? t('memory.management.hub.rebuilding')
                    : t('memory.management.hub.rebuild')}
                </button>
              </div>
              {problems.length > 0 && (
                <ul className="memory-problem-list">
                  {problems.map((problem) => {
                    const key = HEALTH_CODE_LABEL[problem.code]
                    return (
                      <li key={problem.code}>
                        {key === undefined
                          ? t('memory.management.health.unknown')
                          : t(key, { count: problem.count })}
                      </li>
                    )
                  })}
                </ul>
              )}
              <div className="memory-status-meta">
                {updated !== null && (
                  <span>{t('memory.management.hub.updated', { time: updated })}</span>
                )}
                <span>{t('memory.management.count.items', { count: status.total })}</span>
                {status.chunkCount !== undefined && (
                  <span>{t('memory.management.count.chunks', { count: status.chunkCount })}</span>
                )}
              </div>
              {rebuildNotice !== null && (
                <p
                  className="settings-card-note memory-hub-notice"
                  data-tone={rebuildNotice.failed ? 'danger' : undefined}
                  role={rebuildNotice.failed ? 'alert' : 'status'}
                >
                  {rebuildNotice.text}
                </p>
              )}
            </>
          )}
        </div>
      </section>

      <section className="settings-group" aria-label={t('memory.management.hub.navigateTitle')}>
        <h4 className="settings-group-title">{t('memory.management.hub.navigateTitle')}</h4>
        <div className="settings-card memory-hub-nav">
          <ul className="memory-hub-rows">
            <HubRow
              icon="fileText"
              title={t('memory.management.hub.overview')}
              subtitle={
                status === null
                  ? t('common.loading')
                  : t('memory.management.hub.overviewSubtitle', {
                      active: status.byStatus.active,
                      pending: status.pendingReview,
                    })
              }
              onClick={() => onOpen('overview')}
            />
            <HubRow
              icon="clock"
              title={t('memory.management.hub.history')}
              subtitle={historyReady ? historySubtitle(t, latestRuns) : null}
              disabled={!historyReady}
              featureMissing={
                historyFeature.kind === 'missing' ? historyFeature.missing : undefined
              }
              onClick={() => onOpen('history')}
            />
            <HubRow
              icon="folder"
              title={t('memory.management.hub.sources')}
              subtitle={sourceReady ? sourcesSubtitle(t, sources) : null}
              disabled={!sourceReady}
              featureMissing={sourceFeature.kind === 'missing' ? sourceFeature.missing : undefined}
              onClick={() => onOpen('sources')}
            />
            <HubRow
              icon="download"
              title={t('memory.management.hub.import')}
              subtitle={t('memory.management.hub.importSubtitle')}
              onClick={() => onOpenImport?.()}
            />
          </ul>
        </div>
      </section>

      <section className="settings-group" aria-label={t('memory.management.external.title')}>
        <h4 className="settings-group-title">{t('memory.management.external.title')}</h4>
        <div className="settings-card memory-external-card">
          <p className="settings-card-note">{t('memory.management.external.description')}</p>
          {agentFeature.kind === 'missing' ? (
            <UpdateNeeded missing={agentFeature.missing} />
          ) : agentFeature.kind === 'checking' ? (
            <p className="settings-card-note">{t('common.loading')}</p>
          ) : (
            <div className="memory-external-actions">
              <button
                type="button"
                className="text-button"
                data-variant="primary"
                onClick={() => setConnectOpen(true)}
              >
                {t('memory.management.external.connect')}
              </button>
              <button type="button" className="text-button" onClick={() => void copyConfig()}>
                {t('memory.management.external.copyConfig')}
              </button>
              {copyState === 'copied' && (
                <span className="status-line" data-tone="ok" role="status">
                  <span className="status-line-dot" aria-hidden="true" />
                  <span>{t('common.copied')}</span>
                </span>
              )}
              {copyState === 'failed' && (
                <p className="settings-card-note" data-tone="danger" role="alert">
                  {t('memory.management.connect.copyFailed')}
                </p>
              )}
              {copyState === 'error' && copyError !== null && (
                <p className="settings-card-note" data-tone="danger" role="alert">
                  {copyError}
                </p>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="settings-group" aria-label={t('memory.management.settings.title')}>
        <h4 className="settings-group-title">{t('memory.management.settings.title')}</h4>
        <div className="settings-card memory-settings-card">
          {!historyReady ? (
            historyFeature.kind === 'missing' ? (
              <div className="memory-card-padded">
                <UpdateNeeded missing={historyFeature.missing} />
              </div>
            ) : (
              <p className="settings-card-note">{t('common.loading')}</p>
            )
          ) : settingsState.kind === 'loading' ? (
            <p className="settings-card-note">{t('common.loading')}</p>
          ) : settingsState.kind === 'error' ? (
            <p className="settings-card-note" data-tone="danger" role="alert">
              {settingsState.message}
            </p>
          ) : settings !== null ? (
            <>
              <div className="settings-row">
                <div className="settings-row-text">
                  <span className="settings-row-label">
                    {t('memory.management.settings.autoGenerate')}
                  </span>
                  <span className="settings-row-description">
                    {t('memory.management.settings.autoGenerateHint')}
                  </span>
                </div>
                <div className="settings-row-control">
                  <Switch.Root
                    className="switch"
                    checked={settings.autoGenerate}
                    disabled={savingSettings}
                    aria-label={t('memory.management.settings.autoGenerate')}
                    onCheckedChange={(checked) => void saveSettings({ autoGenerate: checked })}
                  >
                    <Switch.Thumb className="switch-thumb" />
                  </Switch.Root>
                </div>
              </div>
              <div className="settings-row">
                <div className="settings-row-text">
                  <span className="settings-row-label">
                    {t('memory.management.settings.keepDays')}
                  </span>
                  <span className="settings-row-description">
                    {t('memory.management.settings.keepDaysHint')}
                  </span>
                </div>
                <div className="settings-row-control">
                  <ChoiceMenu
                    name={t('memory.management.settings.keepDays')}
                    text={keepDaysValueLabel(settings.keepDays)}
                    availability={
                      savingSettings
                        ? { ok: false, reason: t('memory.management.settings.saving') }
                        : { ok: true }
                    }
                    items={keepOptions.map((option) => ({ id: option.id, label: option.label }))}
                    value={keepValue}
                    align="end"
                    side="bottom"
                    onSelect={(value) => {
                      const keepDays = value === 'forever' ? null : Number(value)
                      if (keepDays === settings.keepDays) return
                      void saveSettings({ keepDays })
                    }}
                  />
                </div>
              </div>
              <p className="settings-card-note">{t('memory.management.settings.keepDaysNote')}</p>
              {settingsError !== null && (
                <p className="settings-card-note" data-tone="danger" role="alert">
                  {settingsError}
                </p>
              )}
            </>
          ) : null}
        </div>
      </section>

      {connectOpen && <MemoryConnectDialog api={api} onClose={() => setConnectOpen(false)} />}
    </div>
  )
}
