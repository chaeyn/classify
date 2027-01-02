import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  lazy,
  memo,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type RefObject,
  type ReactNode,
} from 'react'
import { isOwnerUserTurn, userBubbleName, type Message } from '../../shared/assistant'
import { useBotAccentStyle, useResolvedAppearance } from './botAppearance'
import { MESSAGE_COMMENTS_FEATURE } from '@chaeyn/classify-protocol'
import { isPreviewable } from './attachmentModel'
import { AttachmentList } from './Attachments'
import { AgentAvatar } from './Avatar'
import { formatFullDate, LoadedContext, MESSAGE_SHORTCUTS, ThreadContext } from './thread-context'
import { commentExcerpt } from './commentSelection'
import { useServerFeature } from '../update/useServerFeature'
import { useAssistantSelector, usePortalContainer } from './context'
import { PointerMenuAnchor } from './PointerMenuAnchor'
import { markSendLatencyRendered } from './sendLatency'
import { Icon } from './icons'
import { MentionText } from './MentionText'
import { excerpt, markdownToPlain, reactionName, REACTIONS } from './messages'
import { exchangeRecipientMention } from './teamExchangeMention'
import type { ReactionView } from './reactions'
import { formatTime, isFileOnly, type Delivery } from './timeline'
import { writeClipboardText } from '../clipboard'
import { showToast } from './toasts'
import { Hint, IconButton } from './ui'
import { t, useT } from '../i18n'
import { TeamPlanCard } from './TeamPlanCard'
import { TeamRerouteMenuItem } from './TeamRerouteMenu'
import { useTeamReroute } from './useTeamReroute'
import { ReadAloudButton } from '../voice/ReadAloudButton'
import './direct-message-actions.css'

const Markdown = lazy(() => import('./Markdown').then((mod) => ({ default: mod.Markdown })))

function JumpToQuoteItem({
  replyId,
  onSelect,
  children,
}: {
  replyId: string
  onSelect(): void
  children: ReactNode
}) {
  const has = useContext(LoadedContext)
  return (
    <DropdownMenu.Item className="menu-item" disabled={!has(replyId)} onSelect={onSelect}>
      {children}
    </DropdownMenu.Item>
  )
}

function ReplyQuote({ message }: { message: Message }) {
  const t = useT()
  const thread = useContext(ThreadContext)
  const has = useContext(LoadedContext)
  const reply = message.replyTo
  if (!reply) return null
  const loaded = has(reply.id)
  const sender = reply.sender ?? t('chat.message.earlierSender')
  const text = excerpt(reply.text) || t('chat.message.earlierMessage')
  return (
    <button
      type="button"
      className="reply-quote"
      tabIndex={-1}
      disabled={!loaded}
      aria-label={
        loaded
          ? t('chat.message.jumpToQuoteFrom', { sender, text })
          : t('chat.message.replyingToUnloaded', { sender, text })
      }
      onClick={() => thread.jumpTo(reply.id)}
    >
      <Icon name="reply" size={12} />
      {reply.sender && <span className="reply-quote-sender">{reply.sender}</span>}
      <span className="reply-quote-text">{text}</span>
    </button>
  )
}

function SentCommentChips({ message }: { message: Message }) {
  const t = useT()
  const thread = useContext(ThreadContext)
  const has = useContext(LoadedContext)
  const commentsEnabled = useServerFeature(MESSAGE_COMMENTS_FEATURE).kind === 'ready'
  const comments = message.comments
  if (!commentsEnabled || !comments || comments.length === 0) return null
  return (
    <div
      className="comment-chip-list sent-comment-chips"
      role="group"
      aria-label={t('chat.comments.sentGroupLabel')}
    >
      {comments.map((comment, index) => {
        const loaded = has(comment.source)
        const sender =
          comment.sender ?? thread.sourceSender?.(comment.source) ?? t('chat.message.earlierSender')
        const quote = commentExcerpt(comment.quote)
        const commentText = comment.comment?.trim()
        const label = loaded
          ? t('chat.comments.jumpLabel', { sender, quote })
          : t('chat.comments.unloadedLabel', { sender, quote })
        return (
          <button
            key={`${comment.source}:${String(comment.occurrence)}:${String(index)}`}
            type="button"
            className="comment-chip sent-comment-chip"
            disabled={!loaded}
            aria-label={label}
            onClick={() =>
              thread.jumpTo(comment.source, {
                quote: comment.quote,
                occurrence: comment.occurrence,
              })
            }
          >
            <span className="comment-chip-sender">{sender}</span>
            <span className="comment-chip-quote">{quote}</span>
            <span className="comment-chip-text" data-empty={commentText ? undefined : true}>
              {commentText || t('chat.comments.quoteOnly')}
            </span>
          </button>
        )
      })}
    </div>
  )
}

function ReactionBar({ message, views }: { message: Message; views: ReactionView[] }) {
  const t = useT()
  const { actions } = useContext(ThreadContext)
  if (!views.length || !actions) return null
  const localOnly = views.find((view) => view.localOnly !== null)
  return (
    <div className="reactions">
      <ul className="reaction-list" aria-label={t('chat.message.reactions')}>
        {views.map((view) => {
          const name = reactionName(view.emoji)
          const label = view.mine
            ? t('chat.message.reactionMine', { name, count: view.count })
            : t('chat.message.reactionOthers', { name, count: view.count })
          return (
            <li key={view.emoji}>
              <Hint
                label={
                  view.localOnly ?? (view.mine ? t('chat.message.youReacted', { name }) : name)
                }
              >
                <button
                  type="button"
                  className="reaction-chip"
                  aria-pressed={view.mine}
                  aria-label={view.localOnly ? `${label} ${view.localOnly}` : label}
                  data-local={view.localOnly !== null || undefined}
                  onClick={() => actions.react(message, view.emoji)}
                >
                  <span className="reaction-emoji" aria-hidden="true">
                    {view.emoji}
                  </span>
                  <span aria-hidden="true">{view.count}</span>
                </button>
              </Hint>
            </li>
          )
        })}
      </ul>
      {localOnly && <span className="reaction-note">{t('chat.message.onlyOnDevice')}</span>}
    </div>
  )
}

type ToolbarItem = {
  key: string
  render(props: { tabIndex: number; onFocus(): void }): ReactElement
}

function Toolbar({ items }: { items: ToolbarItem[] }) {
  const t = useT()
  const [current, setCurrent] = useState(0)
  const index = Math.min(current, items.length - 1)
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[data-toolbar-item]'),
    )
    const at = buttons.indexOf(event.target as HTMLElement)
    if (at < 0) return
    let next: number | null = null
    if (event.key === 'ArrowRight') next = (at + 1) % buttons.length
    else if (event.key === 'ArrowLeft') next = (at - 1 + buttons.length) % buttons.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = buttons.length - 1
    else if (event.key === 'Escape') {
      event.preventDefault()
      event.currentTarget.closest<HTMLElement>('[data-message-id]')?.focus()
      return
    }
    if (next === null) return
    event.preventDefault()
    event.stopPropagation()
    setCurrent(next)
    buttons[next]?.focus()
  }
  return (
    <div
      className="message-toolbar"
      role="toolbar"
      aria-label={t('chat.message.actions')}
      aria-orientation="horizontal"
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      {items.map((item, position) => (
        <span key={item.key} className="toolbar-slot">
          {item.render({
            tabIndex: position === index ? 0 : -1,
            onFocus: () => setCurrent(position),
          })}
        </span>
      ))}
    </div>
  )
}

function useActionsInCorner(
  element: RefObject<HTMLElement | null>,
  enabled: boolean,
  ready: boolean,
) {
  const [corner, setCorner] = useState(false)
  useLayoutEffect(() => {
    const message = element.current
    const thread = message?.parentElement
    if (!enabled || !ready || !message || !thread) return
    const measure = () => {
      const row = message.querySelector<HTMLElement>(':scope > .message-actions')
      const bubble = message.querySelector<HTMLElement>(':scope > .bubble')
      const occupied =
        message.dataset.role === 'user' && bubble ? bubble.offsetWidth : message.offsetWidth
      const style = getComputedStyle(thread)
      const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
      const room = thread.clientWidth - padding - occupied
      setCorner(room < (row?.offsetWidth ?? 0))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(message)
    observer.observe(thread)
    return () => observer.disconnect()
  }, [element, enabled, ready])
  return enabled && corner
}

type CopyFormat = 'markdown' | 'plain'

function useCopy(announce: (text: string) => void) {
  const [copied, setCopied] = useState<CopyFormat | null>(null)
  const reset = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(reset.current), [])
  const copy = (text: string, what: CopyFormat) => {
    void writeClipboardText(text)
      .then(() => {
        setCopied(what)
        announce(
          what === 'markdown' ? t('chat.message.copiedMarkdown') : t('chat.message.copiedPlain'),
        )
        window.clearTimeout(reset.current)
        reset.current = window.setTimeout(() => setCopied(null), 1200)
      })
      .catch(() => {
        showToast(t('chat.message.copyFailed'))
      })
  }
  return { copied, copy }
}

export const Bubble = memo(function Bubble({
  message,
  delivery,
  active,
  recent = true,
  persistentActions,
  onActivate,
  speakerAgentId: speakerFromItem,
  continued,
}: {
  message: Message
  delivery: Delivery
  active: boolean
  recent?: boolean
  persistentActions?: boolean
  onActivate(id: string): void
  speakerAgentId?: string
  continued?: boolean
}) {
  const t = useT()
  const thread = useContext(ThreadContext)
  const { actions, compactDirectActions, teamThread, mentionMembers, mentionTeams } = thread
  const marks = mentionMembers.length > 0 || mentionTeams.length > 0
  const container = usePortalContainer()
  const role = message.role === 'user' ? 'user' : 'assistant'
  const ownerTurn = isOwnerUserTurn(message)
  const compactSent = compactDirectActions && ownerTurn
  const messageElement = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (
      message.role !== 'assistant' ||
      message.serverTurnId === undefined ||
      message.progressNote ||
      message.failure ||
      message.error ||
      message.text.trim().length === 0
    ) {
      return
    }
    const element = messageElement.current
    if (!element || (element.textContent ?? '').trim().length === 0) return
    markSendLatencyRendered(message.serverTurnId)
  }, [
    message.role,
    message.serverTurnId,
    message.progressNote,
    message.failure,
    message.error,
    message.text,
  ])
  const { copied, copy } = useCopy(thread.announce)
  const [reactOpen, setReactOpen] = useState(false)
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null)
  const openMessageMenu = thread.openMessageMenu
  const closeMessageMenu = thread.closeMessageMenu
  useLayoutEffect(() => {
    if (menuAnchor === null || !openMessageMenu || !closeMessageMenu) return
    openMessageMenu(message.id)
    return () => closeMessageMenu(message.id)
  }, [menuAnchor, message.id, openMessageMenu, closeMessageMenu])
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  const [actionsMounted, setActionsMounted] = useState(() =>
    Boolean(recent || active || persistentActions),
  )
  if (!actionsMounted && (recent || active || persistentActions)) setActionsMounted(true)
  const teamReroute = useTeamReroute(message.id, message.teamRoute)
  const delivered = delivery.state === 'delivered'
  const retrying = delivery.state === 'sending' ? delivery.retrying : undefined
  const failedActions = delivery.state === 'failed' || retrying !== undefined
  const failedError = delivery.state === 'failed' ? delivery.error : (retrying?.error ?? null)
  const editable = delivered && actions?.targets.editable === message.id
  const regenerable = delivered && actions?.targets.regenerable === message.id
  const speakerAgentId = speakerFromItem ?? actions?.speakerAgentId?.(message) ?? null
  const statusLine = message.progressNote === true && speakerAgentId === null
  const speakerName = useAssistantSelector((state) =>
    speakerAgentId
      ? state.index.agents.find((agent) => agent.id === speakerAgentId)?.name
      : undefined,
  )
  const speakerAppearance = useResolvedAppearance(
    speakerAgentId ?? '',
    speakerName ?? speakerAgentId ?? '',
  )
  const speakerAccent = useBotAccentStyle(role === 'assistant' ? speakerAgentId : null, speakerName)
  const namedForeign = role === 'user' && !ownerTurn
  const sender =
    speakerAgentId && role === 'assistant'
      ? message.senderName?.trim() || speakerAppearance.displayName || speakerAgentId
      : (actions?.senderName(message) ??
        (role === 'user' ? userBubbleName(message) : t('chat.message.assistant')))
  const actionsAside = Boolean(
    (speakerAgentId && role === 'assistant' && !compactDirectActions && !persistentActions) ||
    (teamThread && role === 'user' && delivered && !persistentActions),
  )
  const showActions = actionsMounted || recent || active || Boolean(persistentActions)
  const actionsInCorner = useActionsInCorner(messageElement, actionsAside, showActions)
  const views = actions?.reactions[message.id] ?? []
  const copyMarkdown = () => copy(message.text, 'markdown')
  const copyPlain = () =>
    copy(role === 'user' ? message.text : markdownToPlain(message.text), 'plain')

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) {
      return
    }
    const key = event.key.toLowerCase()
    let handled = true
    if (event.key === 'Enter') {
      if (statusLine) return
      event.currentTarget.querySelector<HTMLElement>('[data-toolbar-item][tabindex="0"]')?.focus()
    } else if (key === 'c') {
      if (event.shiftKey) copyPlain()
      else copyMarkdown()
    } else if (key === 'r' && actions && delivered) actions.reply(message, sender)
    else if (key === 'e' && actions && editable) actions.edit(message)
    else if (key === 'g' && actions && regenerable) actions.regenerate(message)
    else if (key === 'j' && message.replyTo) thread.jumpTo(message.replyTo.id)
    else if ((event.key === '+' || event.key === '=') && actions && delivered) setReactOpen(true)
    else handled = false
    if (handled) event.preventDefault()
  }

  const items: ToolbarItem[] = []
  const button = (
    key: string,
    label: string,
    icon: Parameters<typeof Icon>[0]['name'],
    onClick: () => void,
  ) =>
    items.push({
      key,
      render: (props) => (
        <IconButton
          label={label}
          icon={icon}
          iconSize={14}
          size="sm"
          hintSide="top"
          data-toolbar-item=""
          onClick={onClick}
          {...props}
        />
      ),
    })

  if (!compactSent && delivered && actions)
    button('reply', t('chat.message.replyShortcut'), 'reply', () => actions.reply(message, sender))
  button(
    'copy',
    copied ? t('common.copied') : t('chat.message.copyShortcut'),
    copied ? 'check' : 'copy',
    copyMarkdown,
  )
  const { readAloud } = thread
  if (
    readAloud &&
    role === 'assistant' &&
    delivered &&
    !message.error &&
    !message.progressNote &&
    message.text.trim() !== ''
  ) {
    items.push({
      key: 'read-aloud',
      render: (props) => (
        <ReadAloudButton reader={readAloud} reply={message.id} text={message.text} {...props} />
      ),
    })
  }
  const reactionMenu = (trigger: ReactElement) => (
    <DropdownMenu.Root open={reactOpen} onOpenChange={setReactOpen}>
      {trigger}
      <DropdownMenu.Portal container={container}>
        <DropdownMenu.Content
          className="menu reaction-menu"
          side="top"
          align="start"
          sideOffset={4}
          aria-label={t('chat.message.reactions')}
          onCloseAutoFocus={
            compactSent
              ? (event) => {
                  event.preventDefault()
                  messageElement.current?.focus()
                }
              : undefined
          }
        >
          {REACTIONS.map((reaction) => {
            const mine = views.some((view) => view.emoji === reaction.emoji && view.mine)
            return (
              <DropdownMenu.Item
                key={reaction.emoji}
                className="reaction-option"
                aria-label={
                  mine
                    ? t('chat.message.removeReaction', { name: t(reaction.name) })
                    : t(reaction.name)
                }
                data-mine={mine || undefined}
                onSelect={() => actions?.react(message, reaction.emoji)}
              >
                {reaction.emoji}
              </DropdownMenu.Item>
            )
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
  if (!compactSent && delivered && actions) {
    items.push({
      key: 'react',
      render: (props) =>
        reactionMenu(
          <Hint label={t('chat.message.addReactionShortcut')} side="top">
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className="icon-button"
                data-size="sm"
                aria-label={t('chat.message.addReaction')}
                data-toolbar-item=""
                {...props}
              >
                <Icon name="smile" size={14} />
              </button>
            </DropdownMenu.Trigger>
          </Hint>,
        ),
    })
  }
  if (!compactSent && editable && actions)
    button('edit', t('chat.message.editShortcut'), 'edit', () => actions.edit(message))
  if (!compactSent && regenerable && actions) {
    button('regenerate', t('chat.message.regenerateShortcut'), 'retry', () =>
      actions.regenerate(message),
    )
  }
  const time = formatFullDate(message.timestamp)
  const timestamp = (
    <Hint label={time} side="top">
      <time className="message-time" dateTime={new Date(message.timestamp).toISOString()}>
        {formatTime(message.timestamp)}
      </time>
    </Hint>
  )
  const images = message.attachments.filter(isPreviewable)
  const files = message.attachments.filter((attachment) => !isPreviewable(attachment))
  const hasText = message.text.trim().length > 0
  const exchangeMention = hasText
    ? exchangeRecipientMention({
        teamThread,
        message,
        speakerAgentId,
        members: mentionMembers,
        teams: mentionTeams,
      })
    : null
  const showRetry =
    actions?.resend !== undefined &&
    (delivery.state === 'failed' ? delivery.retryable === true : retrying !== undefined)
  const failedSendActions =
    role === 'user' && failedActions && (showRetry || actions?.discardFailed) ? (
      <div
        className="failed-send-actions"
        role="group"
        aria-label={t('chat.message.failedSendActions')}
      >
        {showRetry && actions?.resend && (
          <Hint label={t('chat.message.retrySend')} side="left">
            <button
              type="button"
              className="failed-send-action failed-send-retry"
              aria-label={t('chat.message.retrySend')}
              aria-busy={retrying !== undefined || undefined}
              disabled={retrying !== undefined}
              onClick={() => actions.resend?.(message)}
            >
              <Icon name="retry" size={16} />
            </button>
          </Hint>
        )}
        {actions?.discardFailed && (
          <Hint label={t('chat.message.discardSend')} side="left">
            <button
              type="button"
              className="failed-send-action"
              aria-label={t('chat.message.discardSend')}
              disabled={retrying !== undefined}
              onClick={() => actions.discardFailed?.(message)}
            >
              <Icon name="close" size={16} />
            </button>
          </Hint>
        )}
      </div>
    ) : null
  const bubbleContent = hasText ? (
    <div className="bubble">
      {exchangeMention && (
        <div className="message-addressee">
          <MentionText text={exchangeMention.token} members={mentionMembers} teams={mentionTeams} />
        </div>
      )}
      {role === 'user' ? (
        <p className="plain-text">
          {marks ? (
            <MentionText text={message.text} members={mentionMembers} teams={mentionTeams} />
          ) : (
            message.text
          )}
        </p>
      ) : (
        <Suspense fallback={<p className="plain-text">{message.text}</p>}>
          <Markdown
            text={message.text}
            breaks
            mentionMembers={marks ? mentionMembers : undefined}
            mentionTeams={marks ? mentionTeams : undefined}
          />
        </Suspense>
      )}
      {files.length > 0 && <AttachmentList attachments={files} label={t('chat.attachments')} />}
    </div>
  ) : null
  const fileAttachments =
    !hasText && files.length > 0 ? (
      <AttachmentList attachments={files} label={t('chat.attachments')} />
    ) : null

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <article
      ref={messageElement}
      data-direct-actions={
        delivered && compactDirectActions
          ? compactSent
            ? 'sent'
            : role === 'assistant' && !message.error
              ? 'reply'
              : undefined
          : undefined
      }
      className="message"
      style={speakerAccent}
      data-bot-accent={speakerAccent ? '' : undefined}
      data-role={role}
      data-owner-turn={ownerTurn || undefined}
      data-continued={continued || undefined}
      data-file-only={isFileOnly(message) || undefined}
      data-message-id={message.id}
      data-actions-aside={actionsAside ? (actionsInCorner ? 'corner' : '') : undefined}
      data-delivery={delivery.state}
      data-failed-send={failedActions || undefined}
      data-error={message.error || undefined}
      data-progress-note={message.progressNote}
      data-active={active || undefined}
      data-toolbar-keyboard={keyboardFocus || undefined}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={active ? 0 : -1}
      aria-label={`${sender}, ${time}`}
      aria-keyshortcuts={delivered ? MESSAGE_SHORTCUTS : undefined}
      onPointerEnter={() => setActionsMounted(true)}
      onPointerDownCapture={() => {
        setKeyboardFocus(false)
        setActionsMounted(true)
      }}
      onTouchStart={() => setActionsMounted(true)}
      onFocusCapture={(event) => {
        setActionsMounted(true)
        const { currentTarget, target } = event
        setKeyboardFocus(
          (target === currentTarget ||
            (currentTarget.contains(target) && target.closest('.message-actions') !== null)) &&
            target.matches(':focus-visible'),
        )
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setKeyboardFocus(false)
      }}
      onFocus={(event) => {
        if (event.target === event.currentTarget) onActivate(message.id)
      }}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => {
        setActionsMounted(true)
        if (!delivered || statusLine) return
        const target = event.target as HTMLElement
        if (target.closest('a, button, input, textarea, .message-actions')) return
        event.preventDefault()
        const box = event.currentTarget.getBoundingClientRect()
        const keyboard = event.clientX === 0 && event.clientY === 0
        setMenuAnchor({
          x: keyboard ? box.left : event.clientX,
          y: keyboard ? box.top : event.clientY,
        })
      }}
    >
      {showActions && (
        <DropdownMenu.Root
          open={menuAnchor !== null}
          onOpenChange={(open) => {
            if (!open) setMenuAnchor(null)
          }}
        >
          <DropdownMenu.Trigger asChild>
            <PointerMenuAnchor
              className="message-menu-anchor"
              x={menuAnchor?.x}
              y={menuAnchor?.y}
            />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal container={container}>
            <DropdownMenu.Content
              className="menu"
              side="bottom"
              align="start"
              sideOffset={4}
              aria-label={t('chat.message.actions')}
              onCloseAutoFocus={(event) => {
                event.preventDefault()
                messageElement.current?.focus()
              }}
            >
              <DropdownMenu.Item className="menu-item" onSelect={copyMarkdown}>
                <Icon name="copy" />
                <span className="menu-item-title">{t('chat.message.copyMarkdown')}</span>
                <span className="menu-item-detail">C</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item className="menu-item" onSelect={copyPlain}>
                <Icon name="file" />
                <span className="menu-item-title">{t('chat.message.copyPlain')}</span>
                <span className="menu-item-detail">Shift+C</span>
              </DropdownMenu.Item>
              {message.replyTo && (
                <JumpToQuoteItem
                  replyId={message.replyTo.id}
                  onSelect={() => message.replyTo && thread.jumpTo(message.replyTo.id)}
                >
                  <Icon name="reply" />
                  <span className="menu-item-title">{t('chat.message.jumpToQuote')}</span>
                  <span className="menu-item-detail">J</span>
                </JumpToQuoteItem>
              )}
              {teamReroute.route && (
                <TeamRerouteMenuItem
                  route={teamReroute.route}
                  busy={teamReroute.busy}
                  onSelect={(bot) => void teamReroute.reroute(bot)}
                />
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
      {((speakerAgentId && role === 'assistant') || namedForeign) && (
        <div className={continued ? 'sr-only' : 'message-speaker'}>
          {!continued && speakerAgentId && role === 'assistant' && (
            <AgentAvatar id={speakerAgentId} name={speakerName ?? speakerAgentId} size="xs" />
          )}
          <span className={continued ? undefined : 'message-speaker-name'}>{sender}</span>
        </div>
      )}
      {message.routineLabel && (
        <div className="message-routine">
          <Icon name="clock" size={12} />
          <span className="message-routine-name">
            {t('chat.message.routine', { name: message.routineLabel })}
          </span>
        </div>
      )}
      <ReplyQuote message={message} />
      {role === 'user' && <SentCommentChips message={message} />}
      {images.length > 0 && (
        <AttachmentList
          attachments={images}
          label={t('chat.message.images')}
          placement="above-bubble"
        />
      )}
      {failedActions && role === 'user' ? (
        <div className="failed-send-row">
          {failedSendActions}
          {bubbleContent}
          {fileAttachments}
        </div>
      ) : (
        <>
          {fileAttachments}
          {bubbleContent}
        </>
      )}
      {message.teamPlan && message.team && (
        <TeamPlanCard plan={message.teamPlan} teamId={message.team.conversation} />
      )}
      <ReactionBar message={message} views={views} />
      <div
        className="message-actions"
        data-persistent={persistentActions || undefined}
        hidden={statusLine}
      >
        {failedError !== null ? (
          <span className="message-note" role="status">
            {t('chat.message.notSent', { error: failedError })}
          </span>
        ) : delivery.state === 'unconfirmed' ? (
          <span className="message-note" role="status">
            {t('chat.message.unconfirmed')}
          </span>
        ) : delivered && showActions ? (
          <>
            {compactSent && timestamp}
            <Toolbar items={items} />
            {!compactSent && timestamp}
            {compactSent &&
              actions &&
              reactionMenu(
                <DropdownMenu.Trigger
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden="true"
                  disabled
                />,
              )}
          </>
        ) : null}
      </div>
    </article>
  )
})
