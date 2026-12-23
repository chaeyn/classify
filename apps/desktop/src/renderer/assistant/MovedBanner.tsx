import { useState } from 'react'
import {
  classifyServerMovedText,
  type ClassifyServerApi,
  type ClassifyServerMoved,
} from '../../shared/connection'
import { useT } from '../i18n'

export function MovedBanner({
  moved,
  api,
  onChooseReach,
}: {
  moved: ClassifyServerMoved
  api: ClassifyServerApi | null
  onChooseReach(): void
}) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const address = moved.address
  const switchTo = async (url: string) => {
    if (!api) return
    setBusy(true)
    setError(null)
    const result = await api.move({ kind: 'address', url })
    setBusy(false)
    if (!result.ok) setError(result.error)
  }
  return (
    <div className="connection-banner moved-banner" role="status" data-kind="moved">
      <span className="connection-dot" aria-hidden="true" />
      <span className="connection-text" title={classifyServerMovedText(moved)}>
        {classifyServerMovedText(moved)}
        {error && <span className="connection-action"> {error}</span>}
      </span>
      {address && api ? (
        <button
          type="button"
          className="link-button connection-link"
          disabled={busy}
          title={t('sidebar.moved.switchTitle', { address })}
          onClick={() => void switchTo(address)}
        >
          {busy ? t('sidebar.moved.checking') : t('sidebar.moved.switch')}
        </button>
      ) : (
        <button type="button" className="link-button connection-link" onClick={onChooseReach}>
          {t('sidebar.moved.chooseReach')}
        </button>
      )}
    </div>
  )
}
