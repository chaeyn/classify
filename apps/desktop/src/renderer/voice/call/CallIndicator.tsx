import { Icon } from '../../assistant/icons'
import { useT } from '../../i18n'

export function CallIndicator({
  botName,
  teamName,
  rail = false,
  onReturn,
}: {
  botName?: string
  teamName?: string
  rail?: boolean
  onReturn(): void
}) {
  const t = useT()
  const name = botName?.trim() ?? ''
  const team = teamName?.trim() ?? ''
  const label =
    name && team
      ? t('voice.call.inProgressInTeam', { name, team })
      : name
        ? t('voice.call.inProgressWith', { name })
        : t('voice.call.inProgress')
  const subject = name && team ? `${name} · ${team}` : name || team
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
      {!rail && subject !== '' && <span className="sidebar-call-name">{subject}</span>}
    </button>
  )
}
