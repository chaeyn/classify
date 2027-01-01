import type { ServerCatalogPlugin } from '../../shared/server-connectors'
import { useT } from '../i18n'
import { AppMark } from './app-marks'
import { cardLine } from './connect-app-line'

export function ConnectAppCard({
  plugin,
  connected,
  attention = null,
  legacy = false,
  onOpen,
  onConnect,
}: {
  plugin: ServerCatalogPlugin
  connected: boolean
  attention?: string | null
  legacy?: boolean
  onOpen(): void
  onConnect?: () => void
}) {
  const t = useT()
  return (
    <article className="connect-app-card">
      <button type="button" className="connect-app-open" aria-label={plugin.title} onClick={onOpen}>
        <AppMark id={plugin.icon} image={plugin.image} />
        <span className="connect-app-copy">
          <span className="connect-app-name">{plugin.title}</span>
          <span className="connect-app-line">{cardLine(plugin.summary)}</span>
        </span>
      </button>
      {onConnect ? (
        <button
          type="button"
          className="text-button connect-app-connect"
          data-variant="primary"
          disabled={connected}
          onClick={onConnect}
        >
          {connected ? t('connectors.apps.checkConnected') : t('common.connect')}
        </button>
      ) : attention !== null ? (
        <p className="connect-app-state connect-app-attention" role="status">
          <span className="connect-app-dot" aria-hidden="true" />
          {attention}
        </p>
      ) : legacy && !connected ? (
        <p className="connect-app-state">{t('connectors.apps.legacyOnly')}</p>
      ) : (
        <p className="connect-app-state">{t('connectors.apps.checkConnected')}</p>
      )}
    </article>
  )
}
