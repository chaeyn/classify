import * as Switch from '@radix-ui/react-switch'
import type {
  MemoryExportTarget,
  MemoryExternalKind,
  MemoryExternalSource,
} from '@chaeyn/classify-protocol'
import { useEffect, useState } from 'react'
import type {
  MemoryManagementApi,
  MemorySourceProvidersResult,
} from '../../shared/memoryManagement'
import type { ServerDevice } from '../../shared/server-devices'
import { useT, type MessageKey } from '../i18n'
import type { ServerFeature } from '../update/useServerFeature'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { ChoiceMenu } from './ChatControls'
import { Icon } from './icons'
import {
  PROVIDER_REASON_LABEL,
  SOURCE_KIND_DESCRIPTION,
  SOURCE_KIND_LABEL,
  deviceLabel,
} from './memoryManagementText'
import { MemoryConfirmDialog } from './memoryManagementUi'
import { formatRecordDate } from './memorySettingsText'

type Load<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: T }
  | { readonly kind: 'error'; readonly message: string }

const KIND_ORDER: readonly MemoryExternalKind[] = ['aside', 'obsidian', 'folder', 'file']

const EXPORT_STATUS_LABEL: Record<MemoryExportTarget['status'], MessageKey> = {
  idle: 'memory.management.exports.status.idle',
  exporting: 'memory.management.exports.status.exporting',
  error: 'memory.management.exports.status.error',
}

function sourceStatusLabel(t: ReturnType<typeof useT>, source: MemoryExternalSource): string {
  if (!source.enabled) return t('memory.management.sources.status.disabled')
  if (source.status === 'syncing') return t('memory.management.sources.status.syncing')
  if (source.status === 'error') return t('memory.management.sources.status.error')
  if (!source.deviceOnline) return t('memory.management.sources.status.offline')
  return t('memory.management.sources.status.synced')
}

function eligibleDevices(devices: readonly ServerDevice[]): readonly ServerDevice[] {
  return devices.filter((device) => device.kind === 'primary' || device.kind === 'joined')
}

export function MemorySources({
  api,
  sourceFeature,
  exportFeature,
  devices,
  onBack,
}: {
  api: MemoryManagementApi
  sourceFeature: ServerFeature
  exportFeature: ServerFeature
  devices: readonly ServerDevice[]
  onBack(): void
}) {
  const t = useT()
  const sourceReady = sourceFeature.kind === 'ready'
  const exportReady = exportFeature.kind === 'ready'
  const selectable = eligibleDevices(devices)
  const defaultDevice =
    selectable.find((device) => device.kind === 'primary')?.id ?? selectable[0]?.id ?? ''

  const [sourcesState, setSourcesState] = useState<Load<readonly MemoryExternalSource[]>>({
    kind: 'loading',
  })
  const [exportsState, setExportsState] = useState<Load<readonly MemoryExportTarget[]>>({
    kind: 'loading',
  })
  const [reloadKey, setReloadKey] = useState(0)
  const [screenNotice, setScreenNotice] = useState<{
    readonly text: string
    readonly failed: boolean
  } | null>(null)
  const [cardErrors, setCardErrors] = useState<Map<string, string>>(new Map())
  const [busyId, setBusyId] = useState<string | null>(null)
  const [disableTarget, setDisableTarget] = useState<MemoryExternalSource | null>(null)
  const [removeTarget, setRemoveTarget] = useState<MemoryExternalSource | null>(null)
  const [removeExportTarget, setRemoveExportTarget] = useState<MemoryExportTarget | null>(null)
  const [confirmBusy, setConfirmBusy] = useState(false)

  const [addOpen, setAddOpen] = useState(false)
  const [addDevice, setAddDevice] = useState(defaultDevice)
  const [providersState, setProvidersState] = useState<Load<MemorySourceProvidersResult>>({
    kind: 'loading',
  })
  const [addKind, setAddKind] = useState<MemoryExternalKind | null>(null)
  const [addPath, setAddPath] = useState('')
  const [addLabel, setAddLabel] = useState('')
  const [addBusy, setAddBusy] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)

  const [exportAddOpen, setExportAddOpen] = useState(false)
  const [exportDevice, setExportDevice] = useState(defaultDevice)
  const [exportPath, setExportPath] = useState('')
  const [exportLabel, setExportLabel] = useState('')
  const [exportBusy, setExportBusy] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exportHintVisible, setExportHintVisible] = useState(false)

  useEffect(() => {
    if (!sourceReady) return
    let live = true
    void api.sources().then((result) => {
      if (!live) return
      if (!result.ok) {
        setSourcesState({
          kind: 'error',
          message: t('memory.management.sources.loadFailed', { reason: result.error }),
        })
        return
      }
      setSourcesState({ kind: 'ready', value: result.value.sources })
    })
    return () => {
      live = false
    }
  }, [api, sourceReady, reloadKey, t])

  useEffect(() => {
    if (!exportReady) return
    let live = true
    void api.exports().then((result) => {
      if (!live) return
      if (!result.ok) {
        setExportsState({
          kind: 'error',
          message: t('memory.management.exports.loadFailed', { reason: result.error }),
        })
        return
      }
      setExportsState({ kind: 'ready', value: result.value.targets })
    })
    return () => {
      live = false
    }
  }, [api, exportReady, reloadKey, t])

  useEffect(() => {
    if (!addOpen || !sourceReady || addDevice === '') return
    let live = true
    void api.sourceProviders(addDevice).then((result) => {
      if (!live) return
      if (!result.ok) {
        setProvidersState({
          kind: 'error',
          message: t('memory.management.sources.providersFailed', { reason: result.error }),
        })
        return
      }
      setProvidersState({ kind: 'ready', value: result.value })
    })
    return () => {
      live = false
    }
  }, [api, addOpen, addDevice, sourceReady, t])

  const reload = () => setReloadKey((key) => key + 1)
  const setCardError = (id: string, message: string | null) => {
    setCardErrors((current) => {
      const next = new Map(current)
      if (message === null) next.delete(id)
      else next.set(id, message)
      return next
    })
  }

  const applyEnabled = async (source: MemoryExternalSource, enabled: boolean) => {
    setBusyId(source.id)
    setCardError(source.id, null)
    const result = await api.sourceSet({ id: source.id, enabled })
    setBusyId(null)
    if (!result.ok) {
      setCardError(source.id, t('memory.management.sources.changeFailed', { reason: result.error }))
      setScreenNotice(null)
      return
    }
    setScreenNotice({
      text: enabled
        ? t('memory.management.sources.enabled', { label: source.label })
        : t('memory.management.sources.disabled', { label: source.label }),
      failed: false,
    })
    reload()
  }

  const requestToggle = (source: MemoryExternalSource, enabled: boolean) => {
    if (busyId !== null) return
    if (!enabled) {
      setDisableTarget(source)
      return
    }
    void applyEnabled(source, true)
  }

  const syncSource = async (source: MemoryExternalSource) => {
    if (busyId !== null) return
    setBusyId(source.id)
    setCardError(source.id, null)
    const result = await api.sourceSync(source.id)
    setBusyId(null)
    if (!result.ok) {
      setCardError(source.id, t('memory.management.sources.syncFailed', { reason: result.error }))
      return
    }
    setScreenNotice({
      text: t('memory.management.sources.synced', { label: source.label }),
      failed: false,
    })
    reload()
  }

  const confirmDisable = async () => {
    if (!disableTarget || confirmBusy) return
    setConfirmBusy(true)
    const target = disableTarget
    const result = await api.sourceSet({ id: target.id, enabled: false })
    setConfirmBusy(false)
    setDisableTarget(null)
    if (!result.ok) {
      setCardError(target.id, t('memory.management.sources.changeFailed', { reason: result.error }))
      return
    }
    setScreenNotice({
      text: t('memory.management.sources.disabled', { label: target.label }),
      failed: false,
    })
    reload()
  }

  const confirmRemoveSource = async () => {
    if (!removeTarget || confirmBusy) return
    setConfirmBusy(true)
    const target = removeTarget
    const result = await api.sourceRemove(target.id)
    setConfirmBusy(false)
    setRemoveTarget(null)
    if (!result.ok) {
      setCardError(target.id, t('memory.management.sources.removeFailed', { reason: result.error }))
      return
    }
    setScreenNotice({
      text: t('memory.management.sources.removed', { label: target.label }),
      failed: false,
    })
    reload()
  }

  const confirmRemoveExport = async () => {
    if (!removeExportTarget || confirmBusy) return
    setConfirmBusy(true)
    const target = removeExportTarget
    const result = await api.exportRemove(target.id)
    setConfirmBusy(false)
    setRemoveExportTarget(null)
    if (!result.ok) {
      setScreenNotice({
        text: t('memory.management.exports.removeFailed', { reason: result.error }),
        failed: true,
      })
      return
    }
    setScreenNotice({
      text: t('memory.management.exports.removed', { label: target.label }),
      failed: false,
    })
    reload()
  }

  const runExport = async (target: MemoryExportTarget) => {
    if (busyId !== null) return
    setBusyId(target.id)
    setCardError(target.id, null)
    const result = await api.exportRun(target.id)
    setBusyId(null)
    if (!result.ok) {
      setCardError(target.id, t('memory.management.exports.runFailed', { reason: result.error }))
      return
    }
    setScreenNotice({
      text: t('memory.management.exports.exported', { label: target.label }),
      failed: false,
    })
    reload()
  }

  const openAdd = () => {
    setAddOpen(true)
    setAddDevice(defaultDevice)
    setAddKind(null)
    setAddPath('')
    setAddLabel('')
    setAddError(null)
    setProvidersState({ kind: 'loading' })
  }

  const chosenDevice = selectable.find((device) => device.id === addDevice) ?? null
  const chosenDeviceName = chosenDevice?.name ?? addDevice
  const isLocalDevice = chosenDevice?.kind === 'primary'

  const pickPath = async () => {
    if (!addKind) return
    const kind = addKind === 'file' ? 'file' : 'folder'
    const result = await api.pickPath(kind)
    if (!result.ok) {
      setAddError(result.error)
      return
    }
    if (result.path !== null) setAddPath(result.path)
  }

  const submitAdd = async () => {
    if (!addKind || addPath.trim() === '' || addBusy) return
    setAddBusy(true)
    setAddError(null)
    const result = await api.sourceAdd({
      kind: addKind,
      device: addDevice,
      path: addPath.trim(),
      ...(addLabel.trim() === '' ? {} : { label: addLabel.trim() }),
    })
    setAddBusy(false)
    if (!result.ok) {
      setAddError(t('memory.management.sources.addFailed', { reason: result.error }))
      return
    }
    setAddOpen(false)
    setScreenNotice({
      text: t('memory.management.sources.added', { label: result.value.source.label }),
      failed: false,
    })
    reload()
  }

  const openExportAdd = () => {
    setExportAddOpen(true)
    setExportDevice(defaultDevice)
    setExportPath('')
    setExportLabel('')
    setExportError(null)
  }

  const exportChosen = selectable.find((device) => device.id === exportDevice) ?? null
  const exportDeviceName = exportChosen?.name ?? exportDevice
  const exportLocalDevice = exportChosen?.kind === 'primary'

  const pickExportPath = async () => {
    const result = await api.pickPath('folder')
    if (!result.ok) {
      setExportError(result.error)
      return
    }
    if (result.path !== null) setExportPath(result.path)
  }

  const submitExport = async () => {
    if (exportPath.trim() === '' || exportBusy) return
    setExportBusy(true)
    setExportError(null)
    const result = await api.exportAdd({
      device: exportDevice,
      path: exportPath.trim(),
      ...(exportLabel.trim() === '' ? {} : { label: exportLabel.trim() }),
    })
    setExportBusy(false)
    if (!result.ok) {
      setExportError(t('memory.management.exports.addFailed', { reason: result.error }))
      return
    }
    setExportAddOpen(false)
    setExportHintVisible(true)
    setScreenNotice({
      text: t('memory.management.exports.added', { label: result.value.target.label }),
      failed: false,
    })
    reload()
  }

  const deviceItems = selectable.map((device) => ({ id: device.id, label: device.name }))

  return (
    <div className="memory-sources">
      <div className="memory-screen-header">
        <button
          type="button"
          className="icon-button"
          aria-label={t('common.back')}
          onClick={onBack}
        >
          <Icon name="chevronLeft" size={16} />
        </button>
        <h3 className="memory-screen-title">{t('memory.management.sources.title')}</h3>
      </div>
      <p className="settings-lede">{t('memory.management.sources.lede')}</p>

      {screenNotice !== null && (
        <p
          className="settings-card-note memory-screen-notice"
          data-tone={screenNotice.failed ? 'danger' : undefined}
          role={screenNotice.failed ? 'alert' : 'status'}
        >
          {screenNotice.text}
        </p>
      )}

      <section
        className="settings-group"
        aria-label={t('memory.management.sources.connectedTitle')}
      >
        <div className="memory-section-head">
          <h4 className="settings-group-title">{t('memory.management.sources.connectedTitle')}</h4>
          {sourceReady && !addOpen && (
            <button
              type="button"
              className="text-button"
              data-variant="primary"
              data-size="sm"
              onClick={openAdd}
            >
              {t('memory.management.sources.addSource')}
            </button>
          )}
        </div>
        {sourceFeature.kind === 'missing' ? (
          <div className="settings-card memory-card-padded">
            <UpdateNeeded missing={sourceFeature.missing} />
          </div>
        ) : sourceFeature.kind === 'checking' ? (
          <p className="settings-card-note">{t('common.loading')}</p>
        ) : (
          <>
            {sourcesState.kind === 'loading' && (
              <p className="settings-card-note">{t('common.loading')}</p>
            )}
            {sourcesState.kind === 'error' && (
              <p className="settings-card-note" data-tone="danger" role="alert">
                {sourcesState.message}
              </p>
            )}
            {sourcesState.kind === 'ready' && sourcesState.value.length === 0 && (
              <div className="settings-card memory-card-padded">
                <p className="settings-card-note">{t('memory.management.sources.empty')}</p>
              </div>
            )}
            {sourcesState.kind === 'ready' && sourcesState.value.length > 0 && (
              <ul className="memory-card-list">
                {sourcesState.value.map((source) => {
                  const busy = busyId === source.id
                  const error = cardErrors.get(source.id)
                  return (
                    <li key={source.id} className="settings-card memory-source-card">
                      <div className="memory-card-head">
                        <span className="memory-card-icon" aria-hidden="true">
                          <Icon
                            name={
                              source.kind === 'file'
                                ? 'fileText'
                                : source.kind === 'aside'
                                  ? 'sparkles'
                                  : 'folder'
                            }
                            size={16}
                          />
                        </span>
                        <div className="memory-card-title-block">
                          <span className="memory-card-title">{source.label}</span>
                          <span className="memory-card-subtitle">
                            {t(SOURCE_KIND_LABEL[source.kind])}
                          </span>
                        </div>
                        <Switch.Root
                          className="switch"
                          checked={source.enabled}
                          disabled={busy}
                          aria-label={t('memory.management.sources.toggle', {
                            label: source.label,
                          })}
                          onCheckedChange={(checked) => requestToggle(source, checked)}
                        >
                          <Switch.Thumb className="switch-thumb" />
                        </Switch.Root>
                      </div>
                      <div className="memory-source-meta">
                        <span>
                          {t('memory.management.sources.device', {
                            device: deviceLabel(devices, source.deviceId),
                          })}
                        </span>
                        <code className="memory-source-path">{source.rootPath}</code>
                      </div>
                      <div className="memory-source-status-row">
                        <span
                          className="memory-source-status"
                          data-tone={
                            !source.enabled ? 'muted' : source.status === 'error' ? 'error' : 'ok'
                          }
                        >
                          {sourceStatusLabel(t, source)}
                        </span>
                        {source.lastSyncAt !== null && (
                          <span>
                            {t('memory.management.sources.lastSync', {
                              time: formatRecordDate(source.lastSyncAt, true),
                            })}
                          </span>
                        )}
                        <span>
                          {t('memory.management.sources.fileCount', {
                            count: source.fileCount,
                          })}
                        </span>
                        <span>
                          {t('memory.management.sources.chunkCount', {
                            count: source.chunkCount,
                          })}
                        </span>
                        {source.blockedSecretCount > 0 && (
                          <span>
                            {t('memory.management.sources.blockedCount', {
                              count: source.blockedSecretCount,
                            })}
                          </span>
                        )}
                      </div>
                      {source.lastError !== null && (
                        <p className="settings-card-note" data-tone="danger">
                          {source.lastError}
                        </p>
                      )}
                      {error !== undefined && (
                        <p className="settings-card-note" data-tone="danger" role="alert">
                          {error}
                        </p>
                      )}
                      <div className="memory-card-actions">
                        <button
                          type="button"
                          className="text-button"
                          data-size="sm"
                          disabled={!source.enabled || busy}
                          onClick={() => void syncSource(source)}
                        >
                          {busy && source.enabled
                            ? t('memory.management.sources.syncing')
                            : t('memory.management.sources.syncNow')}
                        </button>
                        <button
                          type="button"
                          className="text-button"
                          data-variant="danger"
                          data-size="sm"
                          disabled={busy}
                          onClick={() => setRemoveTarget(source)}
                        >
                          {t('common.remove')}
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </>
        )}
      </section>

      {sourceReady && addOpen && (
        <section
          className="settings-group memory-add-source"
          aria-label={t('memory.management.sources.addSource')}
        >
          <h4 className="settings-group-title">{t('memory.management.sources.addSource')}</h4>
          <div className="settings-card memory-add-card">
            {selectable.length === 0 ? (
              <p className="settings-card-note">{t('memory.management.sources.noDevices')}</p>
            ) : (
              <>
                <div className="settings-row">
                  <div className="settings-row-text">
                    <span className="settings-row-label">
                      {t('memory.management.sources.deviceChoice')}
                    </span>
                  </div>
                  <div className="settings-row-control">
                    <ChoiceMenu
                      name={t('memory.management.sources.deviceChoice')}
                      text={chosenDeviceName || t('memory.management.sources.pickDevice')}
                      availability={{ ok: true }}
                      items={deviceItems}
                      value={addDevice}
                      align="end"
                      side="bottom"
                      onSelect={(value) => {
                        setAddDevice(value)
                        setAddKind(null)
                        setAddPath('')
                        setAddLabel('')
                        setAddError(null)
                        setProvidersState({ kind: 'loading' })
                      }}
                    />
                  </div>
                </div>
                {providersState.kind === 'loading' && (
                  <p className="settings-card-note">{t('common.loading')}</p>
                )}
                {providersState.kind === 'error' && (
                  <p className="settings-card-note" data-tone="danger" role="alert">
                    {providersState.message}
                  </p>
                )}
                {providersState.kind === 'ready' && (
                  <div className="memory-provider-list">
                    {KIND_ORDER.map((kind) => {
                      const provider = providersState.value.kinds.find(
                        (entry) => entry.kind === kind,
                      )
                      const available = provider?.available === true
                      const reason =
                        provider?.reason === null || provider?.reason === undefined
                          ? null
                          : t(PROVIDER_REASON_LABEL[provider.reason], {
                              provider: t(SOURCE_KIND_LABEL[kind]),
                              device: chosenDeviceName,
                            })
                      return (
                        <button
                          key={kind}
                          type="button"
                          className="memory-provider-card"
                          aria-pressed={addKind === kind}
                          disabled={!available}
                          onClick={() => {
                            setAddKind(kind)
                            setAddPath('')
                            setAddError(null)
                          }}
                        >
                          <span className="memory-provider-title">
                            {t(SOURCE_KIND_LABEL[kind])}
                            {provider?.version != null && (
                              <span className="memory-provider-version">
                                {t('memory.management.sources.version', {
                                  version: provider.version,
                                })}
                              </span>
                            )}
                          </span>
                          <span className="memory-provider-description">
                            {t(SOURCE_KIND_DESCRIPTION[kind])}
                          </span>
                          {!available && (
                            <span className="memory-provider-reason">
                              {reason ??
                                t('memory.management.sources.providerUnavailable', {
                                  provider: t(SOURCE_KIND_LABEL[kind]),
                                  device: chosenDeviceName,
                                })}
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}

                {addKind !== null && (
                  <form
                    className="memory-add-form"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void submitAdd()
                    }}
                  >
                    <div className="memory-field">
                      <label className="memory-field-label" htmlFor="memory-source-path">
                        {addKind === 'file'
                          ? t('memory.management.sources.pathFile')
                          : t('memory.management.sources.pathFolder')}
                      </label>
                      <div className="memory-path-row">
                        <input
                          id="memory-source-path"
                          className="text-input memory-path-input"
                          value={addPath}
                          aria-invalid={addPath.trim() === '' || undefined}
                          onChange={(event) => {
                            setAddPath(event.currentTarget.value)
                            setAddError(null)
                          }}
                        />
                        {(addKind === 'folder' || addKind === 'file') && isLocalDevice && (
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => void pickPath()}
                          >
                            {addKind === 'file'
                              ? t('memory.management.sources.chooseFile')
                              : t('memory.management.sources.chooseFolder')}
                          </button>
                        )}
                      </div>
                      {!isLocalDevice && (
                        <span className="memory-field-hint">
                          {t('memory.management.sources.pathOnDevice', {
                            device: chosenDeviceName,
                          })}
                        </span>
                      )}
                    </div>
                    <div className="memory-field">
                      <label className="memory-field-label" htmlFor="memory-source-label">
                        {t('memory.management.sources.optionalLabel')}
                      </label>
                      <input
                        id="memory-source-label"
                        className="text-input memory-path-input"
                        maxLength={128}
                        value={addLabel}
                        onChange={(event) => setAddLabel(event.currentTarget.value)}
                      />
                    </div>
                    {addError !== null && (
                      <p className="settings-card-note" data-tone="danger" role="alert">
                        {addError}
                      </p>
                    )}
                    <div className="memory-record-form-actions">
                      <button
                        type="button"
                        className="text-button"
                        disabled={addBusy}
                        onClick={() => {
                          setAddOpen(false)
                          setAddKind(null)
                          setAddError(null)
                        }}
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="submit"
                        className="text-button"
                        data-variant="primary"
                        disabled={addBusy || addPath.trim() === ''}
                      >
                        {addBusy
                          ? t('memory.management.sources.adding')
                          : t('memory.management.sources.add')}
                      </button>
                    </div>
                  </form>
                )}
              </>
            )}
          </div>
        </section>
      )}

      <section className="settings-group" aria-label={t('memory.management.exports.title')}>
        <div className="memory-section-head">
          <h4 className="settings-group-title">{t('memory.management.exports.title')}</h4>
          {exportReady && !exportAddOpen && (
            <button type="button" className="text-button" data-size="sm" onClick={openExportAdd}>
              {t('memory.management.exports.addExport')}
            </button>
          )}
        </div>
        {exportFeature.kind === 'missing' ? (
          <div className="settings-card memory-card-padded">
            <UpdateNeeded missing={exportFeature.missing} />
          </div>
        ) : exportFeature.kind === 'checking' ? (
          <p className="settings-card-note">{t('common.loading')}</p>
        ) : (
          <>
            {exportHintVisible && (
              <p className="settings-card-note memory-export-hint">
                {t('memory.management.exports.asideHint')}
              </p>
            )}
            {exportsState.kind === 'loading' && (
              <p className="settings-card-note">{t('common.loading')}</p>
            )}
            {exportsState.kind === 'error' && (
              <p className="settings-card-note" data-tone="danger" role="alert">
                {exportsState.message}
              </p>
            )}
            {exportsState.kind === 'ready' && exportsState.value.length === 0 && (
              <div className="settings-card memory-card-padded">
                <p className="settings-card-note">{t('memory.management.exports.empty')}</p>
              </div>
            )}
            {exportsState.kind === 'ready' && exportsState.value.length > 0 && (
              <ul className="memory-card-list">
                {exportsState.value.map((target) => {
                  const busy = busyId === target.id
                  const error = cardErrors.get(target.id)
                  return (
                    <li key={target.id} className="settings-card memory-export-card">
                      <div className="memory-card-head">
                        <span className="memory-card-icon" aria-hidden="true">
                          <Icon name="download" size={16} />
                        </span>
                        <div className="memory-card-title-block">
                          <span className="memory-card-title">{target.label}</span>
                          <span className="memory-card-subtitle">
                            {t('memory.management.exports.device', {
                              device: deviceLabel(devices, target.deviceId),
                            })}
                          </span>
                        </div>
                      </div>
                      <code className="memory-source-path">{target.rootPath}</code>
                      <div className="memory-source-status-row">
                        <span
                          className="memory-source-status"
                          data-tone={target.status === 'error' ? 'error' : 'ok'}
                        >
                          {t(EXPORT_STATUS_LABEL[target.status])}
                        </span>
                        {target.lastExportAt !== null && (
                          <span>
                            {t('memory.management.exports.lastExport', {
                              time: formatRecordDate(target.lastExportAt, true),
                            })}
                          </span>
                        )}
                      </div>
                      {target.lastError !== null && (
                        <p className="settings-card-note" data-tone="danger">
                          {target.lastError}
                        </p>
                      )}
                      {error !== undefined && (
                        <p className="settings-card-note" data-tone="danger" role="alert">
                          {error}
                        </p>
                      )}
                      <div className="memory-card-actions">
                        <button
                          type="button"
                          className="text-button"
                          data-size="sm"
                          disabled={busy}
                          onClick={() => void runExport(target)}
                        >
                          {busy
                            ? t('memory.management.exports.running')
                            : t('memory.management.exports.runNow')}
                        </button>
                        <button
                          type="button"
                          className="text-button"
                          data-variant="danger"
                          data-size="sm"
                          disabled={busy}
                          onClick={() => setRemoveExportTarget(target)}
                        >
                          {t('common.remove')}
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
            {exportAddOpen && (
              <form
                className="settings-card memory-add-card memory-export-add"
                onSubmit={(event) => {
                  event.preventDefault()
                  void submitExport()
                }}
              >
                {selectable.length === 0 ? (
                  <p className="settings-card-note">{t('memory.management.sources.noDevices')}</p>
                ) : (
                  <>
                    <div className="settings-row">
                      <div className="settings-row-text">
                        <span className="settings-row-label">
                          {t('memory.management.sources.deviceChoice')}
                        </span>
                      </div>
                      <div className="settings-row-control">
                        <ChoiceMenu
                          name={t('memory.management.sources.deviceChoice')}
                          text={exportDeviceName || t('memory.management.sources.pickDevice')}
                          availability={{ ok: true }}
                          items={deviceItems}
                          value={exportDevice}
                          align="end"
                          side="bottom"
                          onSelect={(value) => {
                            setExportDevice(value)
                            setExportPath('')
                            setExportError(null)
                          }}
                        />
                      </div>
                    </div>
                    <div className="memory-field">
                      <label className="memory-field-label" htmlFor="memory-export-path">
                        {t('memory.management.exports.folderPath')}
                      </label>
                      <div className="memory-path-row">
                        <input
                          id="memory-export-path"
                          className="text-input memory-path-input"
                          value={exportPath}
                          aria-invalid={exportPath.trim() === '' || undefined}
                          onChange={(event) => {
                            setExportPath(event.currentTarget.value)
                            setExportError(null)
                          }}
                        />
                        {exportLocalDevice && (
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => void pickExportPath()}
                          >
                            {t('memory.management.sources.chooseFolder')}
                          </button>
                        )}
                      </div>
                      {!exportLocalDevice && (
                        <span className="memory-field-hint">
                          {t('memory.management.sources.pathOnDevice', {
                            device: exportDeviceName,
                          })}
                        </span>
                      )}
                    </div>
                    <div className="memory-field">
                      <label className="memory-field-label" htmlFor="memory-export-label">
                        {t('memory.management.sources.optionalLabel')}
                      </label>
                      <input
                        id="memory-export-label"
                        className="text-input memory-path-input"
                        maxLength={128}
                        value={exportLabel}
                        onChange={(event) => setExportLabel(event.currentTarget.value)}
                      />
                    </div>
                    {exportError !== null && (
                      <p className="settings-card-note" data-tone="danger" role="alert">
                        {exportError}
                      </p>
                    )}
                    <p className="settings-card-note">{t('memory.management.exports.asideHint')}</p>
                    <div className="memory-record-form-actions">
                      <button
                        type="button"
                        className="text-button"
                        disabled={exportBusy}
                        onClick={() => {
                          setExportAddOpen(false)
                          setExportError(null)
                        }}
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="submit"
                        className="text-button"
                        data-variant="primary"
                        disabled={exportBusy || exportPath.trim() === ''}
                      >
                        {exportBusy
                          ? t('memory.management.exports.adding')
                          : t('memory.management.exports.add')}
                      </button>
                    </div>
                  </>
                )}
              </form>
            )}
          </>
        )}
      </section>

      {disableTarget !== null && (
        <MemoryConfirmDialog
          title={t('memory.management.sources.disableTitle')}
          description={t('memory.management.sources.disableDescription', {
            label: disableTarget.label,
          })}
          confirmLabel={t('memory.management.sources.disableConfirm')}
          busy={confirmBusy}
          onCancel={() => setDisableTarget(null)}
          onConfirm={() => void confirmDisable()}
        />
      )}
      {removeTarget !== null && (
        <MemoryConfirmDialog
          title={t('memory.management.sources.removeTitle')}
          description={t('memory.management.sources.removeDescription', {
            label: removeTarget.label,
          })}
          confirmLabel={t('common.remove')}
          tone="danger"
          busy={confirmBusy}
          onCancel={() => setRemoveTarget(null)}
          onConfirm={() => void confirmRemoveSource()}
        />
      )}
      {removeExportTarget !== null && (
        <MemoryConfirmDialog
          title={t('memory.management.exports.removeTitle')}
          description={t('memory.management.exports.removeDescription')}
          confirmLabel={t('common.remove')}
          tone="danger"
          busy={confirmBusy}
          onCancel={() => setRemoveExportTarget(null)}
          onConfirm={() => void confirmRemoveExport()}
        />
      )}
    </div>
  )
}
