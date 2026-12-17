import { useContext, useSyncExternalStore } from 'react'
import type { TeamPostRef } from '../../shared/assistant'
import { Icon } from './icons'
import { loadBotTeams, subscribeBotTeams } from './teams'
import { ThreadContext } from './thread-context'
import { useT } from '../i18n'

export function TeamAnswerRow({ team, forTeam }: { team: TeamPostRef; forTeam?: boolean }) {
  const t = useT()
  const { openMention } = useContext(ThreadContext)
  const teams = useSyncExternalStore(subscribeBotTeams, loadBotTeams, loadBotTeams)
  const name = teams.find((group) => group.id === team.conversation)?.name ?? t('chat.event.team')
  return (
    <div className="system-event" data-team-answer={team.post}>
      <button
        type="button"
        className="system-event-toggle"
        disabled={!openMention}
        onClick={() => openMention?.({ kind: 'team', id: team.conversation })}
      >
        <Icon name="chat" size={14} />
        <span className="system-event-label">
          {t(forTeam ? 'chat.event.answeredForTeam' : 'chat.event.answeredInTeam', { name })}
        </span>
      </button>
    </div>
  )
}
