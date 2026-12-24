import { displayVersion } from '@chaeyn/classify-protocol'
import * as RadioGroup from '@radix-ui/react-radio-group'
import { useCallback, useEffect, useState } from 'react'
import {
  describeUpdateStatus,
  isBetaBuild,
  isUpdateChannel,
  type UpdateChannel,
  type UpdaterSettings,
  type UpdaterSnapshot,
} from '../../shared/updater'
import { useAssistant } from './context'
import { OptionalUpdateDialog } from './ReleaseUpdate'
import { assistantWorkRunning, installReadyUpdate } from './release-update'
import { Group, Row } from './ui'
import { t, useT, type MessageKey } from '../i18n'

async function workspaceRunning(): Promise<boolean> {
  try {
    const list = window.classify?.runs?.list
    if (!list) return false
    const listing = await list()
    return Boolean(listing?.runs.some((run) => run.state === 'running'))
  } catch {
    return false
  }
}

const CHANNELS: { id: UpdateChannel; label: MessageKey }[] = [
  { id: 'stable', label: 'system.updates.channel.stable' },
  { id: 'beta', label: 'system.updates.channel.beta' },
]

function channelDescription(channel: UpdateChannel): string {
  switch (channel) {
    case 'beta':
      return t('system.updates.channelDescription.beta')
    case 'stable':
      return t('system.updates.channelDescription.stable')
  }
}

export function UpdateSettings() {
  return <UpdaterGroup />
}

function UpdaterGroup() {
  const t = useT()
  const { store } = useAssistant()
  const [snapshot, setSnapshot] = useState<UpdaterSnapshot | null>(null)
  const [busy, setBusy] = useState<'check' | 'restart' | null>(null)
  const [dialog, setDialog] = useState(false)
  const [warning, setWarning] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    const api = window.classify?.updater
    if (!api) return
    let live = true
    void api.get().then((value) => {
      if (live) setSnapshot(value)
    })
    const stop = api.onChange((value) => {
      if (live) setSnapshot(value)
    })
    return () => {
      live = false
      stop()
    }
  }, [])

  const save = useCallback(
    async (patch: Partial<UpdaterSettings>) => {
      if (!snapshot || !window.classify?.updater) return
      const next = { ...snapshot.settings, ...patch }
      setSnapshot({ ...snapshot, settings: next })
      try {
        const settings = await window.classify.updater.saveSettings(next)
        setSnapshot((current) => (current ? { ...current, settings } : current))
      } catch {
        setSnapshot(await window.classify.updater.get())
      }
    },
    [snapshot],
  )

  const check = useCallback(async () => {
    if (!window.classify?.updater) return
    setBusy('check')
    try {
      setSnapshot(await window.classify.updater.check())
    } finally {
      setBusy(null)
    }
  }, [])

  const restart = useCallback(
    async (confirmed: boolean) => {
      const api = window.classify?.updater
      if (!api) return
      setBusy('restart')
      setDialog(false)
      setWarning(false)
      setProblem(null)
      try {
        const result = await installReadyUpdate({
          get: () => api.get(),
          check: () => api.check(),
          restart: () => api.restartToUpdate(),
          onChange: (listener) => api.onChange(listener),
          assistantRunning: assistantWorkRunning(store.getState()),
          workspaceRunning,
          confirmed,
        })
        if (result.kind === 'confirm') {
          setWarning(true)
          setDialog(true)
          setBusy(null)
          return
        }
        if (result.kind === 'failed') {
          setProblem(result.message)
          setDialog(true)
          setBusy(null)
          return
        }
      } catch (error) {
        setProblem(error instanceof Error ? error.message : t('sidebar.update.didNotStart'))
        setDialog(true)
        setBusy(null)
      }
    },
    [store, t],
  )

  if (!window.classify?.updater) {
    return (
      <Group title={t('system.updates.title')}>
        <Row label={t('system.updates.desktop')} description={t('system.updates.needsPackaged')}>
          <span className="settings-value">{t('system.updates.unavailable')}</span>
        </Row>
      </Group>
    )
  }

  if (!snapshot) {
    return (
      <Group title={t('system.updates.title')}>
        <p className="settings-value">{t('common.loading')}</p>
      </Group>
    )
  }

  const disabled = snapshot.status.kind === 'disabled'
  const ready = snapshot.status.kind === 'ready'
  const statusText = describeUpdateStatus(snapshot.status)
  const betaBuild = isBetaBuild(snapshot.currentVersion)

  return (
    <>
      <Group title={t('system.updates.title')}>
        <Row
          label={t('settings.version')}
          description={t(betaBuild ? 'settings.version.beta' : 'settings.version.installed')}
        >
          <span className="settings-value">
            {betaBuild
              ? t('settings.version.betaLabel', {
                  version: displayVersion(snapshot.currentVersion),
                })
              : displayVersion(snapshot.currentVersion)}
          </span>
        </Row>
        <Row
          label={t('system.updates.channel')}
          description={channelDescription(snapshot.settings.channel)}
        >
          <RadioGroup.Root
            className="segmented"
            aria-label={t('system.updates.channelAria')}
            orientation="horizontal"
            value={snapshot.settings.channel}
            onValueChange={(value) => {
              if (isUpdateChannel(value)) void save({ channel: value })
            }}
          >
            {CHANNELS.map((channel) => (
              <RadioGroup.Item
                key={channel.id}
                value={channel.id}
                className="segment"
                disabled={disabled}
              >
                {t(channel.label)}
              </RadioGroup.Item>
            ))}
          </RadioGroup.Root>
        </Row>
        <Row label={t('system.updates.manual')} description={t('system.updates.manualDescription')}>
          <div className="update-settings-actions">
            <button
              type="button"
              className="text-button"
              disabled={busy !== null || disabled}
              onClick={() => void (ready ? restart(false) : check())}
            >
              {t(ready ? 'sidebar.update.restartToUpdate' : 'system.updates.check')}
            </button>
            <p className="status-line" role="status">
              {busy === 'check' ? t('system.updates.status.checking') : statusText}
            </p>
          </div>
        </Row>
      </Group>
      {dialog ? (
        <OptionalUpdateDialog
          text={problem ?? t('sidebar.update.newerReady')}
          open
          busy={busy === 'restart'}
          warning={warning}
          problem={null}
          onLater={() => {
            setDialog(false)
            setWarning(false)
            setProblem(null)
            setBusy(null)
          }}
          onRestart={() => void restart(true)}
        />
      ) : null}
    </>
  )
}
