import * as Dialog from '@radix-ui/react-dialog'
import * as Switch from '@radix-ui/react-switch'
import { displayVersion } from '@chaeyn/maru-protocol'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  isoDay,
  type MaruServerApi,
  type MaruServerPath,
  type MaruServerReach,
} from '../../shared/connection'
import { isSshHost } from '../../shared/runs'
import {
  canBecomeMain,
  canMachineBecomeMain,
  computerAllowed,
  DEVICE_KIND_LABEL,
  DEVICE_NAME_MAX,
  machineMoveDevice,
  machineRenameTarget,
  oldMainWay,
  OLD_MAIN_COMMANDS,
  probeFixHint,
  type ComputerPermission,
  type DeviceComputer,
  type MainDeviceHandover,
  type MainDeviceView,
  type OldMainAction,
  type OldMainResult,
  type ServerDevice,
  type ServerDevicesApi,
  type ServerDeviceResult,
  type ServerMachine,
} from '../../shared/server-devices'
import { pathLabel, reachLabel, useMaruServerView, useRelayLimitNotice } from './connection'
import { ChangeReach } from './ConnectionSettings'
import { useNow, usePortalContainer } from './context'
import { Icon } from './icons'
import { MacServerSection } from './MacServerSection'
import { MainDeviceMove } from './MainDeviceMove'
import { requestOpenSettings } from './settingsNav'
import { Group } from './ui'
import { serverDevicesApi, useServerDevices } from './useServerDevices'
import { macServerApi, useMacServer } from './useMacServer'
import type { MacServerApi, MacServerView } from '../../shared/mac-server'
import { t, useT, type MessageKey, type T } from '../i18n'
import { useServerFeature } from '../update/useServerFeature'

type Notice = { tone: 'ok' | 'pending' | 'error'; text: string; hint?: string }

function StatusLine({ notice }: { notice: Notice }) {
  return (
    <div
      className="status-line"
      data-tone={notice.tone}
      role={notice.tone === 'error' ? 'alert' : 'status'}
    >
      <span className="status-line-dot" aria-hidden="true" />
      <span>
        {notice.text}
        {notice.hint && <span className="devices-hint">{notice.hint}</span>}
      </span>
    </div>
  )
}

const MARKER = '\u0001'

function withCode(text: string, code: string) {
  const [before = '', after = ''] = text.split(MARKER)
  return (
    <>
      {before}
      <code className="old-main-command">{code}</code>
      {after}
    </>
  )
}

function describe(device: ServerDevice, translate: T): string {
  const kind = translate(DEVICE_KIND_LABEL[device.kind])
  switch (device.kind) {
    case 'primary':
      return translate('system.devices.describe.primary')
    case 'ssh':
      return translate('system.devices.describe.ssh', { kind, alias: device.sshAlias ?? '' })
    case 'joined':
      return translate('system.devices.describe.joined', { kind })
    case 'client':
      return translate('system.devices.describe.client', { kind })
  }
}

function describeMachine(machine: ServerMachine, translate: T): string {
  const daemon = machine.daemon
  if (machine.app && daemon) {
    if (daemon.kind === 'primary') return translate('system.devices.describe.mergedPrimary')
    return daemon.state === 'offline'
      ? translate('system.devices.describe.mergedOffline')
      : translate('system.devices.describe.merged')
  }
  if (daemon) {
    const kind = translate(DEVICE_KIND_LABEL[daemon.kind])
    switch (daemon.kind) {
      case 'primary':
        return translate('system.devices.describe.primary')
      case 'ssh':
        return translate('system.devices.describe.ssh', { kind, alias: daemon.sshAlias ?? '' })
      case 'joined':
        return translate('system.devices.describe.joined', { kind })
      case 'client':
        return translate('system.devices.describe.client', { kind })
    }
  }
  return translate('system.devices.appOnly')
}

function failureText(
  result: Extract<ServerDeviceResult, { ok: false }>,
  key: MessageKey,
  name: string,
): Notice {
  return { tone: 'error', text: t(key, { name, error: result.error }) }
}

type RevokeTarget =
  { kind: 'device'; device: ServerDevice } | { kind: 'machine'; machine: ServerMachine }

function revokeDescription(target: RevokeTarget | null, translate: T): string {
  if (!target) return ''
  if (target.kind === 'device') {
    if (target.device.self) return translate('system.devices.revokeSelf')
    if (target.device.kind === 'ssh') return translate('system.devices.revokeSsh')
    return translate('system.devices.revokeOther')
  }
  const { machine } = target
  if (machine.app && machine.daemon) {
    return machine.self
      ? translate('system.devices.revokeMachineSelf')
      : translate('system.devices.revokeMachineBoth', { name: machine.name })
  }
  if (machine.daemon?.kind === 'ssh') return translate('system.devices.revokeSsh')
  if (machine.daemon) return translate('system.devices.revokeMachineDaemon', { name: machine.name })
  return machine.self
    ? translate('system.devices.revokeSelf')
    : translate('system.devices.revokeOther')
}

function RevokeDialog({
  target,
  onCancel,
  onConfirm,
}: {
  target: RevokeTarget | null
  onCancel(): void
  onConfirm(target: RevokeTarget): void
}) {
  const t = useT()
  const container = usePortalContainer()
  const name = target ? (target.kind === 'machine' ? target.machine.name : target.device.name) : ''
  return (
    <Dialog.Root open={target !== null} onOpenChange={(open) => !open && onCancel()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="confirm-dialog" role="alertdialog">
            <Dialog.Title className="confirm-dialog-title">
              <Icon name="alert" size={16} />
              {t('system.devices.revokeTitle', { name })}
            </Dialog.Title>
            <Dialog.Description className="confirm-dialog-description">
              {revokeDescription(target, t)}
            </Dialog.Description>
            <div className="confirm-dialog-actions">
              <Dialog.Close asChild>
                <button type="button" className="text-button">
                  {t('common.cancel')}
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="text-button"
                data-variant="danger"
                onClick={() => target && onConfirm(target)}
              >
                {t('system.devices.revoke')}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function ReachLine({ reach, onChange }: { reach: MaruServerReach; onChange: (() => void) | null }) {
  const t = useT()
  const address = reach.kind === 'address' ? reach.url : null
  const overSsh =
    address === null ? t('system.devices.reachOver', { reach: reachLabel(reach) }) : null
  return (
    <span className="settings-row-description devices-reach">
      {address ? (
        <>
          <span className="devices-reach-lead">{t('system.devices.reachAt')}</span>
          <span className="devices-address" title={address}>
            {address}
          </span>
        </>
      ) : (
        <span className="devices-address" title={overSsh ?? undefined}>
          {overSsh}
        </span>
      )}
      {onChange && (
        <button type="button" className="link-button" onClick={onChange}>
          {t('system.devices.change')}
        </button>
      )}
    </span>
  )
}

const PERMISSION_LABEL: Record<ComputerPermission, MessageKey> = {
  granted: 'system.devices.computer.allowed',
  not_required: 'system.devices.computer.allowed',
  denied: 'system.devices.computer.notAllowed',
  unknown: 'system.devices.computer.unknown',
}

function ComputerUse({
  api,
  deviceId,
  deviceName,
}: {
  api: ServerDevicesApi
  deviceId: string
  deviceName: string
}) {
  const t = useT()
  const feature = useServerFeature('computer.status')
  const [status, setStatus] = useState<DeviceComputer | null>(null)
  const [granting, setGranting] = useState(false)
  const [note, setNote] = useState<Notice | null>(null)
  const ready = feature.kind === 'ready'
  const needsPermission =
    ready &&
    !granting &&
    Boolean(
      status?.ok &&
      status.installed &&
      status.pinned &&
      !(computerAllowed(status.accessibility) && computerAllowed(status.screenRecording)),
    )
  const load = async () => {
    setStatus(await api.computer(deviceId))
  }
  useEffect(() => {
    if (!ready) return
    let live = true
    void api.computer(deviceId).then((next) => {
      if (live) setStatus(next)
    })
    return () => {
      live = false
    }
  }, [ready, api, deviceId])
  useEffect(() => {
    if (!needsPermission) return
    let live = true
    let checking = false
    const onFocus = () => {
      if (checking) return
      checking = true
      void api.computer(deviceId).then(
        (next) => {
          checking = false
          if (live) setStatus(next)
        },
        () => {
          checking = false
        },
      )
    }
    window.addEventListener('focus', onFocus)
    return () => {
      live = false
      window.removeEventListener('focus', onFocus)
    }
  }, [needsPermission, api, deviceId])
  if (status?.ok && !status.installed && status.reason) {
    return (
      <span className="settings-row-description devices-computer" role="status">
        <span className="devices-computer-text">{status.reason}</span>
      </span>
    )
  }
  if (!status?.ok || !status.installed) return null
  const allowed = computerAllowed(status.accessibility) && computerAllowed(status.screenRecording)
  const grant = async () => {
    setGranting(true)
    const result = await api.grant(deviceId)
    setGranting(false)
    setNote(
      result.ok
        ? {
            tone: 'pending',
            text: t('system.devices.computer.grantStarted', { name: deviceName }),
          }
        : { tone: 'error', text: t('system.devices.computer.grantFailed', { error: result.text }) },
    )
    await load()
  }
  return (
    <>
      <span
        className="settings-row-description devices-computer"
        data-tone={status.pinned ? undefined : 'warn'}
        role={status.pinned ? undefined : 'status'}
      >
        {!status.pinned && (
          <span className="devices-computer-warn-icon" aria-hidden="true">
            <Icon name="alert" size={14} />
          </span>
        )}
        <span className="devices-computer-text">
          {status.pinned
            ? t('system.devices.computer.summary', {
                version: status.version ?? '',
                accessibility: t(PERMISSION_LABEL[status.accessibility]),
                screenRecording: t(PERMISSION_LABEL[status.screenRecording]),
              })
            : t('system.devices.computer.unpinned', { version: status.version ?? '' })}
        </span>
        {status.pinned && !allowed && (
          <button
            type="button"
            className="link-button"
            aria-label={t('system.devices.computer.grantNamed', { name: deviceName })}
            disabled={granting}
            onClick={() => void grant()}
          >
            {granting ? t('system.devices.computer.granting') : t('system.devices.computer.grant')}
          </button>
        )}
        {note && !allowed && (
          <button type="button" className="link-button" onClick={() => void load()}>
            {t('system.devices.computer.checkAgain')}
          </button>
        )}
      </span>
      {note && !allowed && <StatusLine notice={note} />}
    </>
  )
}

function DeviceRow({
  device,
  api,
  disabled,
  reach,
  path,
  handover,
  onRename,
  onRevoke,
  onChangeReach,
  onMakeMain,
  onOldMain,
}: {
  device: ServerDevice
  api: ServerDevicesApi | null
  disabled: boolean
  reach: MaruServerReach | null
  path: MaruServerPath | null
  handover: MainDeviceHandover | null
  onRename(name: string): Promise<boolean>
  onRevoke(): void
  onChangeReach: (() => void) | null
  onMakeMain(): void
  onOldMain(action: OldMainAction): void
}) {
  const t = useT()
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const editing = draft !== null
  useEffect(() => {
    if (editing) inputRef.current?.focus()
  }, [editing])
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (draft === null || draft.trim() === '') return
    setSaving(true)
    const ok = await onRename(draft.trim())
    setSaving(false)
    if (ok) setDraft(null)
  }
  if (draft !== null) {
    return (
      <form className="settings-row devices-row" onSubmit={(event) => void save(event)}>
        <div className="settings-row-text">
          <label className="settings-row-label" htmlFor={inputId}>
            {t('system.devices.renameNamed', { name: device.name })}
          </label>
          <span className="settings-row-description">{describe(device, t)}</span>
        </div>
        <div className="settings-row-control devices-rename">
          <input
            id={inputId}
            className="text-input"
            autoComplete="off"
            spellCheck={false}
            maxLength={DEVICE_NAME_MAX}
            value={draft}
            ref={inputRef}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="inline-controls">
            <button type="button" className="text-button" onClick={() => setDraft(null)}>
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="text-button"
              data-variant="primary"
              disabled={disabled || saving || draft.trim() === ''}
            >
              {saving ? t('common.saving') : t('common.save')}
            </button>
          </div>
        </div>
      </form>
    )
  }
  return (
    <div className="settings-row devices-row" data-kind={device.kind}>
      <div className="settings-row-text">
        <span className="settings-row-label">
          {device.name}
          {device.kind === 'primary' && (
            <span className="devices-badge" data-tone="main">
              {t('system.devices.mainDevice')}
            </span>
          )}
          {device.self && <span className="devices-badge">{t('system.devices.thisDevice')}</span>}
        </span>
        <span className="settings-row-description">{describe(device, t)}</span>
        {device.kind === 'primary' && reach && <ReachLine reach={reach} onChange={onChangeReach} />}
        {device.kind === 'primary' && path && (
          <span className="settings-row-description devices-reach devices-path">
            {pathLabel(path)}
          </span>
        )}
        {api && device.online && (device.kind === 'primary' || device.kind === 'joined') && (
          <ComputerUse api={api} deviceId={device.id} deviceName={device.name} />
        )}
        {handover && (
          <span className="settings-row-description devices-reach">
            {t('system.devices.handover', {
              at: isoDay(handover.at),
              keepUntil: isoDay(handover.keepUntil),
            })}
          </span>
        )}
      </div>
      <div className="settings-row-control">
        <div className="inline-controls devices-row-actions">
          {handover && (
            <>
              <button
                type="button"
                className="text-button"
                aria-label={t('system.devices.goBackTo', { name: device.name })}
                onClick={() => onOldMain('back')}
              >
                {t('system.devices.goBack')}
              </button>
              <button
                type="button"
                className="text-button"
                data-variant="danger"
                aria-label={t('system.devices.deleteCopyOn', { name: device.name })}
                onClick={() => onOldMain('forget')}
              >
                {t('system.devices.deleteCopy')}
              </button>
            </>
          )}
          {canBecomeMain(device) && (
            <button type="button" className="text-button" disabled={disabled} onClick={onMakeMain}>
              {t('system.devices.makeMain')}
            </button>
          )}
          <button
            type="button"
            className="text-button"
            aria-label={t('system.devices.renameNamed', { name: device.name })}
            disabled={disabled}
            onClick={() => setDraft(device.name)}
          >
            {t('common.rename')}
          </button>
          {device.kind !== 'primary' ? (
            <button
              type="button"
              className="text-button"
              data-variant="danger"
              aria-label={t('system.devices.revokeNamed', { name: device.name })}
              disabled={disabled}
              onClick={onRevoke}
            >
              {t('system.devices.revoke')}
            </button>
          ) : (
            <span className="text-button devices-action-spacer" aria-hidden="true">
              {t('system.devices.revoke')}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

function MachineRow({
  machine,
  api,
  disabled,
  canStopDaemon,
  reach,
  path,
  handover,
  onRename,
  onRevoke,
  onStopDaemon,
  onTurnOnWorkers,
  onChangeReach,
  onMakeMain,
  onOldMain,
  mac,
}: {
  machine: ServerMachine
  api: ServerDevicesApi | null
  mac: { view: MacServerView; api: MacServerApi } | null
  disabled: boolean
  canStopDaemon: boolean
  reach: MaruServerReach | null
  path: MaruServerPath | null
  handover: MainDeviceHandover | null
  onRename(name: string): Promise<boolean>
  onRevoke(): void
  onStopDaemon(): Promise<boolean>
  onTurnOnWorkers(): void
  onChangeReach: (() => void) | null
  onMakeMain(): void
  onOldMain(action: OldMainAction): void
}) {
  const t = useT()
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [stopping, setStopping] = useState(false)
  const inputId = useId()
  const workersId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const editing = draft !== null
  useEffect(() => {
    if (editing) inputRef.current?.focus()
  }, [editing])

  const daemon = machine.daemon
  const isPrimary = daemon?.kind === 'primary'
  const appOnly = machine.app !== null && daemon === null
  const canToggleWorkers = daemon?.kind === 'joined' && mac === null
  const canRename = machineRenameTarget(machine) !== null
  const workersLabel = machine.self
    ? t('system.devices.runWorkersThisMac')
    : t('system.devices.runWorkersOn', { name: machine.name })
  const showComputer =
    api !== null &&
    daemon !== null &&
    (daemon.kind === 'primary' || daemon.kind === 'joined') &&
    daemon.state === 'online'

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (draft === null || draft.trim() === '') return
    setSaving(true)
    const ok = await onRename(draft.trim())
    setSaving(false)
    if (ok) setDraft(null)
  }

  const handleStopDaemon = async () => {
    setStopping(true)
    const ok = await onStopDaemon()
    if (!ok) setStopping(false)
  }

  if (draft !== null) {
    return (
      <form className="settings-row devices-row" onSubmit={(event) => void save(event)}>
        <div className="settings-row-text">
          <label className="settings-row-label" htmlFor={inputId}>
            {t('system.devices.renameNamed', { name: machine.name })}
          </label>
          <span className="settings-row-description">{describeMachine(machine, t)}</span>
        </div>
        <div className="settings-row-control devices-rename">
          <input
            id={inputId}
            className="text-input"
            autoComplete="off"
            spellCheck={false}
            maxLength={DEVICE_NAME_MAX}
            value={draft}
            ref={inputRef}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="inline-controls">
            <button type="button" className="text-button" onClick={() => setDraft(null)}>
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="text-button"
              data-variant="primary"
              disabled={disabled || saving || draft.trim() === ''}
            >
              {saving ? t('common.saving') : t('common.save')}
            </button>
          </div>
        </div>
      </form>
    )
  }

  return (
    <div
      className="settings-row devices-row"
      data-kind={daemon?.kind ?? machine.app?.kind ?? 'client'}
      data-merged={machine.merged ? 'true' : undefined}
    >
      <div className="settings-row-text">
        <span className="settings-row-label">
          {machine.name}
          {isPrimary && (
            <span className="devices-badge" data-tone="main">
              {t('system.devices.mainDevice')}
            </span>
          )}
          {machine.self && <span className="devices-badge">{t('system.devices.thisDevice')}</span>}
        </span>
        {(machine.state || machine.version) && (
          <span className="settings-row-description devices-meta">
            {machine.state && (
              <span className="devices-state" data-state={machine.state}>
                <span className="devices-state-dot" aria-hidden="true" />
                {machine.state === 'online'
                  ? t('system.devices.state.online')
                  : t('system.devices.state.offline')}
              </span>
            )}
            {machine.state && machine.version && (
              <span className="devices-meta-sep" aria-hidden="true">
                ·
              </span>
            )}
            {machine.version && (
              <span className="devices-version">
                {t('system.devices.version', { version: displayVersion(machine.version) })}
              </span>
            )}
          </span>
        )}
        {appOnly && mac ? (
          <span className="settings-row-description">{t('system.devices.appOnly')}</span>
        ) : appOnly ? (
          <span className="settings-row-description devices-app-only">
            <span>{t('system.devices.appOnly')}</span>
            <span className="devices-meta-sep" aria-hidden="true">
              ·
            </span>
            <button type="button" className="link-button" onClick={onTurnOnWorkers}>
              {t('system.devices.turnOnWorkers')}
            </button>
          </span>
        ) : (
          <span className="settings-row-description">{describeMachine(machine, t)}</span>
        )}
        {isPrimary && reach && <ReachLine reach={reach} onChange={onChangeReach} />}
        {isPrimary && path && (
          <span className="settings-row-description devices-reach devices-path">
            {pathLabel(path)}
          </span>
        )}
        {mac && <MacServerSection view={mac.view} api={mac.api} isMain={isPrimary} />}
        {showComputer && <ComputerUse api={api} deviceId={daemon.id} deviceName={machine.name} />}
        {handover && (
          <span className="settings-row-description devices-reach">
            {t('system.devices.handover', {
              at: isoDay(handover.at),
              keepUntil: isoDay(handover.keepUntil),
            })}
          </span>
        )}
        {canToggleWorkers && (
          <div className="devices-workers-toggle">
            <label className="devices-workers-label" htmlFor={workersId}>
              {workersLabel}
            </label>
            <Switch.Root
              id={workersId}
              className="switch"
              checked={!stopping}
              disabled={disabled || stopping || !canStopDaemon}
              onCheckedChange={(checked) => {
                if (!checked) void handleStopDaemon()
              }}
              aria-label={workersLabel}
            >
              <Switch.Thumb className="switch-thumb" />
            </Switch.Root>
          </div>
        )}
      </div>
      <div className="settings-row-control">
        <div className="inline-controls devices-row-actions">
          {handover && (
            <>
              <button
                type="button"
                className="text-button"
                aria-label={t('system.devices.goBackTo', { name: machine.name })}
                onClick={() => onOldMain('back')}
              >
                {t('system.devices.goBack')}
              </button>
              <button
                type="button"
                className="text-button"
                data-variant="danger"
                aria-label={t('system.devices.deleteCopyOn', { name: machine.name })}
                onClick={() => onOldMain('forget')}
              >
                {t('system.devices.deleteCopy')}
              </button>
            </>
          )}
          {canMachineBecomeMain(machine) && (
            <button type="button" className="text-button" disabled={disabled} onClick={onMakeMain}>
              {t('system.devices.makeMain')}
            </button>
          )}
          {canRename && (
            <button
              type="button"
              className="text-button"
              aria-label={t('system.devices.renameNamed', { name: machine.name })}
              disabled={disabled}
              onClick={() => setDraft(machine.name)}
            >
              {t('common.rename')}
            </button>
          )}
          {!isPrimary ? (
            <button
              type="button"
              className="text-button"
              data-variant="danger"
              aria-label={t('system.devices.revokeNamed', { name: machine.name })}
              disabled={disabled}
              onClick={onRevoke}
            >
              {t('system.devices.revoke')}
            </button>
          ) : (
            <span className="text-button devices-action-spacer" aria-hidden="true">
              {t('system.devices.revoke')}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

function AddSshDevice({ api, disabled }: { api: ServerDevicesApi; disabled: boolean }) {
  const t = useT()
  const [host, setHost] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const ids = { host: useId(), name: useId() }
  const trimmed = host.trim()
  const valid = isSshHost(trimmed)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!valid) return
    setBusy(true)
    setNotice({ tone: 'pending', text: t('system.devices.checkingHost', { host: trimmed }) })
    const result = await api.add({ host: trimmed, name: name.trim() })
    setBusy(false)
    if (result.ok) {
      setNotice({ tone: 'ok', text: t('system.devices.added', { name: name.trim() || trimmed }) })
      setHost('')
      setName('')
      return
    }
    setNotice({
      tone: 'error',
      text: t('system.devices.couldntAdd', { host: trimmed, error: result.error }),
      ...(result.problem ? { hint: probeFixHint(result.problem, trimmed) } : {}),
    })
  }

  return (
    <section className="settings-group" aria-labelledby={`${ids.host}-title`}>
      <h4 className="settings-group-title" id={`${ids.host}-title`}>
        {t('system.devices.addSsh')}
      </h4>
      <form className="settings-card" onSubmit={(event) => void submit(event)}>
        <div className="settings-row">
          <div className="settings-row-text">
            <label className="settings-row-label" htmlFor={ids.host}>
              {t('system.connection.sshHost')}
            </label>
            <span className="settings-row-description">
              {t('system.devices.sshHostDescription')}
            </span>
          </div>
          <div className="settings-row-control">
            <input
              id={ids.host}
              className="text-input"
              autoComplete="off"
              spellCheck={false}
              placeholder="build-box"
              value={host}
              aria-invalid={trimmed !== '' && !valid}
              onChange={(event) => setHost(event.target.value)}
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <label className="settings-row-label" htmlFor={ids.name}>
              {t('system.devices.name')}
            </label>
            <span className="settings-row-description">{t('system.devices.nameDescription')}</span>
          </div>
          <div className="settings-row-control">
            <input
              id={ids.name}
              className="text-input"
              autoComplete="off"
              maxLength={DEVICE_NAME_MAX}
              placeholder={trimmed || t('system.devices.namePlaceholder')}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
        </div>
        <div className="inline-controls devices-actions">
          <button
            type="submit"
            className="text-button"
            data-variant="primary"
            disabled={disabled || busy || !valid}
          >
            {busy ? t('system.connection.checking') : t('system.devices.addDevice')}
          </button>
        </div>
        {notice && <StatusLine notice={notice} />}
      </form>
    </section>
  )
}

type OldMainAsk = { action: OldMainAction; handover: MainDeviceHandover }

const OLD_MAIN_TEXT: Record<OldMainAction, { title: MessageKey; verb: MessageKey }> = {
  back: { title: 'system.devices.oldMain.backTitle', verb: 'system.devices.goBack' },
  forget: { title: 'system.devices.oldMain.forgetTitle', verb: 'system.devices.deleteCopy' },
}

function oldMainWarning(ask: OldMainAsk, current: string): string {
  const { name, at } = ask.handover
  return ask.action === 'back'
    ? t('system.devices.oldMain.backWarning', { name, day: isoDay(at), current })
    : t('system.devices.oldMain.forgetWarning', { name })
}

function OldMainDialog({
  ask,
  current,
  view,
  api,
  onClose,
}: {
  ask: OldMainAsk | null
  current: string
  view: MainDeviceView
  api: ServerDevicesApi
  onClose(): void
}) {
  const t = useT()
  const container = usePortalContainer()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<OldMainResult | null>(null)
  const way = oldMainWay(view.previous)
  const command = ask ? OLD_MAIN_COMMANDS[ask.action] : ''
  const manual = way.kind === 'manual' || result?.state === 'manual'
  const close = () => {
    setResult(null)
    onClose()
  }
  const run = async () => {
    if (!ask) return
    setBusy(true)
    const done = await api.oldMain(ask.action)
    setBusy(false)
    if (done.state === 'done') close()
    else setResult(done)
  }
  return (
    <Dialog.Root open={ask !== null} onOpenChange={(open) => !open && !busy && close()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="confirm-dialog old-main-dialog" role="alertdialog">
            <Dialog.Title className="confirm-dialog-title">
              <Icon name="alert" size={16} />
              {ask && t(OLD_MAIN_TEXT[ask.action].title, { name: ask.handover.name })}
            </Dialog.Title>
            <Dialog.Description className="confirm-dialog-description">
              {ask && oldMainWarning(ask, current)}
            </Dialog.Description>
            {manual ? (
              <p className="confirm-dialog-description">
                {withCode(
                  t('system.devices.oldMain.manual', {
                    name: ask?.handover.name ?? '',
                    command: MARKER,
                  }),
                  command,
                )}
              </p>
            ) : (
              <p className="confirm-dialog-description">
                {way.kind === 'ssh'
                  ? t('system.devices.oldMain.runsSsh', { command, host: way.host })
                  : t('system.devices.oldMain.runsLocal', { command })}
              </p>
            )}
            {result?.state === 'failed' && (
              <p className="confirm-dialog-description old-main-error" role="alert">
                {result.error}
                {result.command && (
                  <>
                    {' '}
                    {withCode(
                      t('system.devices.oldMain.finish', {
                        command: MARKER,
                        name: ask?.handover.name ?? '',
                      }),
                      result.command,
                    )}
                  </>
                )}
              </p>
            )}
            <div className="confirm-dialog-actions">
              <Dialog.Close asChild>
                <button type="button" className="text-button" disabled={busy}>
                  {manual ? t('common.close') : t('common.cancel')}
                </button>
              </Dialog.Close>
              {!manual && ask && (
                <button
                  type="button"
                  className="text-button"
                  data-variant="danger"
                  disabled={busy}
                  onClick={() => void run()}
                >
                  {busy ? t('system.devices.working') : t(OLD_MAIN_TEXT[ask.action].verb)}
                </button>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function DevicesSettings({
  api = serverDevicesApi(),
  connection = null,
  macApi = macServerApi(),
  onOpenSetup = () => requestOpenSettings('setup'),
}: {
  api?: ServerDevicesApi | null
  connection?: MaruServerApi | null
  macApi?: MacServerApi | null
  onOpenSetup?: () => void
}) {
  const t = useT()
  const snapshot = useServerDevices(api)
  const macView = useMacServer(macApi)
  const mac =
    macApi && macView.status.kind !== 'unsupported' ? { view: macView, api: macApi } : null
  const connectionView = useMaruServerView(connection)
  useRelayLimitNotice(connectionView)
  const path = connectionView?.path ?? null
  const machineListFeature = useServerFeature('machine.list')
  const stopDaemonFeature = useServerFeature('machine.daemon.stop')
  const [revoking, setRevoking] = useState<RevokeTarget | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [changing, setChanging] = useState(false)
  const [moving, setMoving] = useState<ServerDevice | null>(null)
  const [oldMain, setOldMain] = useState<OldMainAsk | null>(null)
  const now = useNow(true, 60_000)

  if (!api || snapshot.state === 'off') return null

  const devices =
    snapshot.state === 'ready' || snapshot.state === 'offline' ? snapshot.devices : null
  const machines =
    machineListFeature.kind === 'ready' &&
    (snapshot.state === 'ready' || snapshot.state === 'offline')
      ? (snapshot.machines ?? null)
      : null
  const main = snapshot.state === 'ready' || snapshot.state === 'offline' ? snapshot.main : null
  const offline = snapshot.state !== 'ready'
  const primaryName =
    machines?.find((machine) => machine.daemon?.kind === 'primary')?.name ??
    devices?.find((device) => device.kind === 'primary')?.name ??
    null
  const handover =
    main?.handover && Date.parse(main.handover.keepUntil) > now ? main.handover : null

  const rename = async (id: string, currentName: string, name: string) => {
    const result = await api.rename({ id, name })
    setNotice(result.ok ? null : failureText(result, 'system.devices.couldntRename', currentName))
    return result.ok
  }

  const revoke = async (target: RevokeTarget) => {
    setRevoking(null)
    const name = target.kind === 'machine' ? target.machine.name : target.device.name
    const result =
      target.kind === 'machine'
        ? await api.revokeMachine(target.machine.id)
        : await api.revoke(target.device.id)
    setNotice(
      result.ok
        ? { tone: 'ok', text: t('system.devices.revoked', { name }) }
        : failureText(result, 'system.devices.couldntRevoke', name),
    )
  }

  const stopDaemon = async (machine: ServerMachine) => {
    const result = await api.stopDaemon(machine.id)
    setNotice(
      result.ok
        ? { tone: 'ok', text: t('system.devices.stoppedWorkers', { name: machine.name }) }
        : failureText(result, 'system.devices.couldntStopWorkers', machine.name),
    )
    return result.ok
  }

  let body
  if (snapshot.state === 'loading')
    body = <p className="settings-empty">{t('system.devices.loading')}</p>
  else if (snapshot.state === 'failed') body = <p className="settings-empty">{snapshot.error}</p>
  else if (!devices) body = <p className="settings-empty">{t('system.devices.notConnected')}</p>
  else if (machines)
    body = machines.map((machine) => {
      const renameId = machineRenameTarget(machine)
      const matchedHandover =
        handover &&
        (handover.device === machine.daemon?.id ||
          handover.device === machine.app?.id ||
          handover.device === machine.id)
          ? handover
          : null
      return (
        <MachineRow
          key={machine.id}
          machine={machine}
          api={offline ? null : api}
          mac={machine.self ? mac : null}
          disabled={offline}
          canStopDaemon={stopDaemonFeature.kind === 'ready'}
          reach={main?.reach ?? null}
          path={path}
          handover={matchedHandover}
          onRename={(name) =>
            renameId ? rename(renameId, machine.name, name) : Promise.resolve(false)
          }
          onRevoke={() => setRevoking({ kind: 'machine', machine })}
          onStopDaemon={() => stopDaemon(machine)}
          onTurnOnWorkers={onOpenSetup}
          onChangeReach={connection && main?.reach ? () => setChanging(true) : null}
          onMakeMain={() => {
            const target =
              devices.find((device) => device.id === machine.daemon?.id) ??
              machineMoveDevice(machine)
            if (target) setMoving(target)
          }}
          onOldMain={(action) =>
            matchedHandover && setOldMain({ action, handover: matchedHandover })
          }
        />
      )
    })
  else
    body = devices.map((device) => (
      <DeviceRow
        key={device.id}
        device={device}
        api={offline ? null : api}
        disabled={offline}
        reach={main?.reach ?? null}
        path={path}
        handover={handover?.device === device.id ? handover : null}
        onRename={(name) => rename(device.id, device.name, name)}
        onRevoke={() => setRevoking({ kind: 'device', device })}
        onChangeReach={connection && main?.reach ? () => setChanging(true) : null}
        onMakeMain={() => setMoving(device)}
        onOldMain={(action) => handover && setOldMain({ action, handover })}
      />
    ))

  return (
    <>
      <p className="settings-lede">{t('system.devices.lede')}</p>
      <Group title={t('system.devices.title')}>
        {changing && connection && main?.reach ? (
          <ChangeReach api={connection} current={main.reach} onDone={() => setChanging(false)} />
        ) : (
          body
        )}
        {snapshot.state === 'offline' && devices && (
          <StatusLine
            notice={{
              tone: 'error',
              text: t('system.devices.offline'),
            }}
          />
        )}
        {notice && <StatusLine notice={notice} />}
      </Group>
      <AddSshDevice api={api} disabled={offline} />
      {moving && main && (
        <MainDeviceMove
          device={moving}
          api={api}
          move={main.move}
          moved={connectionView?.status.kind === 'moved'}
          onGoBack={() => {
            setMoving(null)
            if (handover) setOldMain({ action: 'back', handover })
          }}
          onClose={() => setMoving(null)}
        />
      )}
      {main && (
        <OldMainDialog
          ask={oldMain}
          current={primaryName ?? t('system.devices.newMainFallback')}
          view={main}
          api={api}
          onClose={() => setOldMain(null)}
        />
      )}
      <RevokeDialog
        target={revoking}
        onCancel={() => setRevoking(null)}
        onConfirm={(target) => void revoke(target)}
      />
    </>
  )
}
