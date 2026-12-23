import { useState } from 'react'
import type { FeatureMissing } from '@chaeyn/classify-protocol'
import { useT } from '../i18n'
import './update-needed.css'

export function UpdateNeeded({
  missing,
  onUpdated,
}: {
  missing: FeatureMissing
  onUpdated?(): void
}) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const updater = window.classify?.updater
  const text =
    missing.side === 'device'
      ? t('system.updateNeeded.device', { device: missing.deviceName })
      : t(missing.side === 'server' ? 'system.updateNeeded.server' : 'system.updateNeeded.app')
  const updateServer = async () => {
    if (!updater) return
    setBusy(true)
    setProblem(null)
    const outcome = await updater.updateServer()
    setBusy(false)
    if (outcome.ok) onUpdated?.()
    else setProblem(outcome.message)
  }
  return (
    <div className="update-needed" role="status">
      <p className="update-needed-text">{text}</p>
      {missing.side === 'server' && updater && (
        <div className="inline-controls">
          <button
            type="button"
            className="text-button"
            data-variant="primary"
            disabled={busy}
            onClick={() => void updateServer()}
          >
            {busy ? t('system.updateNeeded.updating') : t('system.updateNeeded.updateServer')}
          </button>
        </div>
      )}
      {problem && (
        <p className="status-line" data-tone="error" role="alert">
          <span className="status-line-dot" aria-hidden="true" />
          <span>{problem}</span>
        </p>
      )}
    </div>
  )
}
