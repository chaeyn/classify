import { Icon } from '../../assistant/icons'
import { useT } from '../../i18n'

export function CallIndicator({
  botName,
  rail = false,
  onReturn,
}: {
  botName?: string
  rail?: boolean
  onReturn(): void
}) {
  const t = useT()
  const name = botName?.trim() ?? ''
  const label = name
    ? t('voice.call.inProgressWith', { name })
    : t('voice.call.inProgress')
  return (
    <button
      type="button"
      className="sidebar-call"
      aria-label={label}
      title={label}
      onClick={onReturn}
    >
      {rail ? (
        <Icon name="phone" size={14} />
      ) : (
        <span className="sidebar-call-dot" aria-hidden="true" />
      )}
      {!rail && <span className="sidebar-call-text">{t('voice.call.inProgress')}</span>}
      {!rail && name !== '' && <span className="sidebar-call-name">{name}</span>}
    </button>
  )
}
