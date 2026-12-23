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
import { Group, Row } from './ui'
import { t, useT, type MessageKey } from '../i18n'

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
  const [snapshot, setSnapshot] = useState<UpdaterSnapshot | null>(null)
  const [busy, setBusy] = useState(false)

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
    setBusy(true)
    try {
      setSnapshot(await window.classify.updater.check())
    } finally {
      setBusy(false)
    }
  }, [])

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
  const statusText = describeUpdateStatus(snapshot.status)
  const betaBuild = isBetaBuild(snapshot.currentVersion)

  return (
    <Group title={t('system.updates.title')}>
      <Row
        label={t('settings.version')}
        description={t(betaBuild ? 'settings.version.beta' : 'settings.version.installed')}
      >
        <span className="settings-value">
          {betaBuild
            ? t('settings.version.betaLabel', { version: displayVersion(snapshot.currentVersion) })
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
            disabled={busy || disabled}
            onClick={() => void check()}
          >
            {t('system.updates.check')}
          </button>
          <p className="status-line" role="status">
            {busy ? t('system.updates.status.checking') : statusText}
          </p>
        </div>
      </Row>
    </Group>
  )
}
