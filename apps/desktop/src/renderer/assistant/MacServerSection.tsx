import * as Switch from '@radix-ui/react-switch'
import { displayVersion } from '@chaeyn/classify-protocol'
import { useId, useState } from 'react'
import type {
  CliLink,
  MacServerApi,
  MacServerResult,
  MacServerStatus,
  MacServerView,
} from '../../shared/mac-server'
import { showToast } from './toasts'
import { useT, type T } from '../i18n'

function statusText(status: MacServerStatus, t: T): string {
  switch (status.kind) {
    case 'unsupported':
      return ''
    case 'off':
      return t('system.devices.mac.off')
    case 'failed':
      return status.reason
    case 'mismatch':
      return t('system.devices.mac.mismatch')
    case 'waiting':
      return t('system.devices.mac.waiting', {
        version: displayVersion(status.version),
        count: status.workers,
      })
    case 'working': {
      const version = displayVersion(status.version)
      switch (status.step) {
        case 'copy':
          return t('system.devices.mac.copy', { version })
        case 'swap':
          return t('system.devices.mac.swap', { version })
        case 'start':
          return t('system.devices.mac.start')
        case 'connect':
          return t('system.devices.mac.connect')
        case 'join':
          return t('system.devices.mac.join')
      }
      break
    }
    case 'ready': {
      const version = displayVersion(status.version)
      if (status.newer) return t('system.devices.mac.newer', { version })
      return t(`system.devices.mac.${status.role}`, { version })
    }
  }
  return ''
}

function cliText(cli: CliLink, t: T): string {
  switch (cli.kind) {
    case 'linked':
      return t('system.devices.mac.cli.linked')
    case 'missing':
      return t('system.devices.mac.cli.missing')
    case 'not-on-path':
      return t('system.devices.mac.cli.notOnPath', { path: cli.path })
    case 'shadowed':
      return t('system.devices.mac.cli.shadowed', { first: cli.first })
    case 'foreign':
      return t('system.devices.mac.cli.foreign', { path: cli.path })
  }
}

export function MacServerSection({
  view,
  api,
  isMain,
}: {
  view: MacServerView
  api: MacServerApi
  isMain: boolean
}) {
  const t = useT()
  const switchId = useId()
  const [busy, setBusy] = useState(false)
  const { status, cli } = view

  const act = async (action: () => Promise<MacServerResult>) => {
    setBusy(true)
    const result = await action()
    setBusy(false)
    if (!result.ok) showToast(result.error, undefined, { tone: 'error' })
  }

  const toggle = (on: boolean) => {
    if (!on && isMain) {
      showToast(t('system.devices.mac.mainRefusal'), undefined, { tone: 'error' })
      return
    }
    void act(() => api.setRun(on))
  }

  const cliAction =
    cli?.kind === 'missing'
      ? { label: t('system.devices.mac.cli.link'), run: () => api.linkCli() }
      : cli?.kind === 'not-on-path'
        ? { label: t('system.devices.mac.cli.addToPath'), run: () => api.addToPath() }
        : null

  return (
    <div className="devices-mac">
      <span className="settings-row-description devices-mac-status" data-state={status.kind}>
        {statusText(status, t)}
        {status.kind === 'failed' && (
          <button
            type="button"
            className="link-button devices-mac-action"
            onClick={() => void api.retry()}
          >
            {t('common.tryAgain')}
          </button>
        )}
        {status.kind === 'mismatch' && (
          <button
            type="button"
            className="link-button devices-mac-action"
            disabled={busy}
            onClick={() => void act(() => api.rejoin())}
          >
            {t('system.devices.mac.rejoin')}
          </button>
        )}
      </span>
      {cli && (
        <span className="settings-row-description devices-mac-cli" data-kind={cli.kind}>
          {cliText(cli, t)}
          {cliAction && (
            <button
              type="button"
              className="link-button devices-mac-action"
              disabled={busy}
              onClick={() => void act(cliAction.run)}
            >
              {cliAction.label}
            </button>
          )}
        </span>
      )}
      <div className="devices-workers-toggle">
        <label className="devices-workers-label" htmlFor={switchId}>
          {t('system.devices.mac.run')}
        </label>
        <Switch.Root
          id={switchId}
          className="switch"
          checked={view.run}
          disabled={busy}
          onCheckedChange={toggle}
          aria-label={t('system.devices.mac.run')}
        >
          <Switch.Thumb className="switch-thumb" />
        </Switch.Root>
      </div>
    </div>
  )
}
