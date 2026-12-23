import { useEffect, useState } from 'react'
import type { MediaSizeResult } from '../../shared/media-size'
import { useT } from '../i18n'
import { readFakeMediaSize } from './fakeMediaSize'
import { formatBytes } from './formatBytes'

export function MediaSizeSettings() {
  const t = useT()
  const [result, setResult] = useState<MediaSizeResult | null>(() =>
    readFakeMediaSize(window.location.search),
  )

  useEffect(() => {
    if (readFakeMediaSize(window.location.search)) return
    const api = window.classify?.media
    if (!api) return
    let live = true
    void api.size().then(
      (next) => {
        if (live) setResult(next)
      },
      () => {
        if (live) setResult({ ok: false })
      },
    )
    return () => {
      live = false
    }
  }, [])

  if (!result) return null

  return (
    <section className="settings-group" aria-labelledby="cleanup-media-title">
      <h4 className="settings-group-title" id="cleanup-media-title">
        {t('system.cleanup.media.title')}
      </h4>
      <p className="settings-lede">{t('system.cleanup.media.lede')}</p>
      {result.ok ? (
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label">{t('system.cleanup.media.label')}</span>
          </div>
          <div className="settings-row-control">
            <span className="settings-value">
              {result.size.files === 0
                ? t('system.cleanup.media.none')
                : t('system.cleanup.media.value', {
                    count: result.size.files,
                    size: formatBytes(result.size.bytes),
                  })}
            </span>
          </div>
        </div>
      ) : (
        <div className="settings-row" role="status">
          <span className="settings-row-description">{t('system.cleanup.media.failed')}</span>
        </div>
      )}
    </section>
  )
}
