import * as Collapsible from '@radix-ui/react-collapsible'
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { readableBotName } from '../../shared/botDisplayName'
import { useAssistantSelector } from './context'
import type { AssistantState } from './store'
import { AgentAvatar } from './Avatar'
import { useResolvedAppearance } from './botAppearance'
import { getBotTeam, getBotTeamBySessionKey, loadBotTeams, subscribeBotTeams } from './teams'
import { Icon } from './icons'
import type { SystemEvent as SystemEventModel, SystemEventAction } from './sysEvents'
import { messageFromName, systemEventIcon } from './sysEvents'
import { formatTime, type Work } from './timeline'
import { formatFullDate } from './thread-context'
import { WorkTrace } from './WorkTrace'
import { useT } from '../i18n'

type SystemEventActionHandler = (action: SystemEventAction, event: SystemEventModel) => void

const selectIndexAgents = (state: AssistantState) => state.index.agents

export function SystemEvent({
  event,
  work,
  onAction,
  at,
  teamBotMessage = false,
}: {
  event: SystemEventModel
  work?: Work
  onAction?: SystemEventActionHandler
  at?: number
  teamBotMessage?: boolean
}) {
  const t = useT()
  const agents = useAssistantSelector(selectIndexAgents)
  useSyncExternalStore(subscribeBotTeams, loadBotTeams, loadBotTeams)
  const sourceAgentId = event.sourceAgentId
  const sourceAgent = sourceAgentId ? agents.find((agent) => agent.id === sourceAgentId) : undefined
  const rosterName = readableBotName(sourceAgent?.name) ?? ''
  const appearance = useResolvedAppearance(sourceAgentId ?? '', rosterName)
  const group =
    event.kind === 'group-message'
      ? ((event.groupId ? getBotTeam(event.groupId) : undefined) ??
        (event.sourceSessionKey ? getBotTeamBySessionKey(event.sourceSessionKey) : undefined))
      : undefined
  const showAvatar =
    (event.kind === 'inter-session' || event.kind === 'group-message') && !!sourceAgentId
  const fromName =
    event.kind === 'inter-session'
      ? messageFromName({
          senderName: event.senderName ?? '',
          sourceAgentId,
          appearanceName: appearance.displayName,
        })
      : null
  const label =
    event.kind === 'group-message'
      ? t('chat.event.fromTeam', {
          name: event.groupName ?? group?.name ?? event.teamName ?? t('chat.event.team'),
        })
      : fromName !== null
        ? t('chat.event.messageFrom', { name: fromName })
        : event.label
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return null

  const handleAction = (action: SystemEventAction) => {
    if (action.id === 'dismiss') {
      setDismissed(true)
      return
    }
    onAction?.(action, event)
  }

  const waitText =
    event.queuePosition === undefined
      ? null
      : t('chat.event.waiting', { position: event.queuePosition })
  const waiting = waitText === null ? null : <span className="system-event-wait">{waitText}</span>
  const rawText = event.rawText.trim()
  const actions = event.actions ?? []
  const delivered = teamBotMessage
    ? event.kind === 'inter-session' || event.kind === 'group-message'
    : event.kind === 'inter-session'
  const time =
    teamBotMessage && at !== undefined ? (
      <time
        className="system-event-time"
        dateTime={new Date(at).toISOString()}
        title={formatFullDate(at)}
      >
        {formatTime(at)}
      </time>
    ) : null
  const lead =
    showAvatar && sourceAgentId ? (
      <AgentAvatar id={sourceAgentId} name={rosterName || t('chat.event.anotherBot')} size="xs" />
    ) : (
      <Icon name={systemEventIcon(event.kind)} size={14} />
    )

  if (delivered && rawText) {
    return (
      <DeliveredMessage
        lead={lead}
        label={label}
        waiting={waiting}
        time={time}
        text={rawText}
        actions={actions}
        onAction={handleAction}
      />
    )
  }

  if (!rawText && !work && actions.length === 0) {
    return (
      <div className="system-event">
        <div className="system-event-toggle" data-static="">
          {lead}
          <span className="system-event-label">{label}</span>
          {waiting}
          {time}
        </div>
      </div>
    )
  }

  return (
    <Collapsible.Root className="system-event">
      <Collapsible.Trigger
        className="system-event-toggle"
        aria-label={t('chat.event.showDetails', {
          label: waitText === null ? label : `${label}, ${waitText}`,
        })}
      >
        {lead}
        <span className="system-event-label">{label}</span>
        {waiting}
        <Icon name="chevronDown" size={12} />
      </Collapsible.Trigger>
      <Collapsible.Content className="system-event-detail">
        {rawText && <pre className="system-event-raw">{event.rawText}</pre>}
        {work && (
          <div className="system-event-work">
            <WorkTrace work={work} />
          </div>
        )}
        {actions.length > 0 && (
          <div className="system-event-actions inline-controls">
            {actions.map((action) => (
              <button
                key={action.id}
                type="button"
                className="text-button"
                data-variant={action.id === 'dismiss' ? undefined : 'primary'}
                onClick={() => handleAction(action)}
              >
                {action.label}
              </button>
            ))}
          </div>
        )}
      </Collapsible.Content>
    </Collapsible.Root>
  )
}

const CLAMP_CHARS = 200
const CLAMP_LINES = 4

function DeliveredMessage({
  lead,
  label,
  waiting,
  time,
  text,
  actions,
  onAction,
}: {
  lead: ReactNode
  label: string
  waiting: ReactNode
  time: ReactNode
  text: string
  actions: readonly SystemEventAction[]
  onAction: (action: SystemEventAction) => void
}) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const body = useRef<HTMLParagraphElement>(null)
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const node = body.current
    if (node && !expanded) setOverflows(node.scrollHeight > node.clientHeight + 1)
  }, [text, expanded])
  const long = overflows || text.length > CLAMP_CHARS || text.split('\n').length > CLAMP_LINES
  return (
    <div className="system-event system-event-delivered">
      <div className="system-event-toggle" data-static="">
        {lead}
        <span className="system-event-label">{label}</span>
        {waiting}
        {time}
      </div>
      <p ref={body} className="system-event-body" data-clamped={long && !expanded ? '' : undefined}>
        {text}
      </p>
      {long && (
        <button
          type="button"
          className="system-event-more"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? t('chat.event.showLess') : t('chat.event.showMore')}
        </button>
      )}
      {actions.length > 0 && (
        <div className="system-event-actions inline-controls">
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              className="text-button"
              data-variant={action.id === 'dismiss' ? undefined : 'primary'}
              onClick={() => onAction(action)}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
