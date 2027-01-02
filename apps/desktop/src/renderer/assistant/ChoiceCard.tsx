import { useContext, useEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react'
import type { ChoiceCard as ChoiceCardData, ChoiceOption, Message } from '../../shared/assistant'
import { Icon } from './icons'
import './choice-card.css'
import { useT } from '../i18n'
import { ThreadContext } from './thread-context'
import { useChoiceCardPicks } from './choiceCardPicksContext'

type Shown =
  { state: 'open' } | { state: 'picked'; key: string; pending: boolean } | { state: 'text' }

type FocusIntent = { kind: 'undo' } | { kind: 'row'; key: string }

function shownOf(card: ChoiceCardData, pending: string | null, sent: string | null): Shown {
  if (card.answer?.by === 'option') return { state: 'picked', key: card.answer.key, pending: false }
  if (card.answer?.by === 'text') return { state: 'text' }
  if (pending !== null) return { state: 'picked', key: pending, pending: true }
  if (sent !== null) return { state: 'picked', key: sent, pending: false }
  return { state: 'open' }
}

function choiceKeyFrom(
  event: KeyboardEvent<HTMLElement>,
  options: readonly ChoiceOption[],
): ChoiceOption | null {
  if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return null
  const key = event.key.toUpperCase()
  return options.find((option) => option.key === key) ?? null
}

export function ChoiceCard({ message, card }: { message: Message; card: ChoiceCardData }) {
  const t = useT()
  const thread = useContext(ThreadContext)
  const picks = useChoiceCardPicks()
  const cardRef = useRef<HTMLElement>(null)
  const undoButton = useRef<HTMLButtonElement>(null)
  const pointerRow = useRef<string | null>(null)
  const pointerType = useRef('mouse')
  const focusIntent = useRef<FocusIntent | null>(null)
  const shown = shownOf(card, picks.pendingOptionKey(message.id), picks.sentOptionKey(message.id))
  const open = shown.state === 'open'
  const pendingNow = shown.state === 'picked' && shown.pending
  const showActions = card.answer === null && thread.actions !== null && (open || pendingNow)

  useEffect(() => {
    const intent = focusIntent.current
    if (!intent) return
    if (intent.kind === 'undo') {
      if (!pendingNow || !undoButton.current) return
      undoButton.current.focus({ preventScroll: true })
      focusIntent.current = null
      return
    }
    if (shown.state !== 'open') return
    const row = cardRef.current?.querySelector<HTMLButtonElement>(
      `[data-choice-key="${intent.key}"]`,
    )
    if (!row) return
    row.focus({ preventScroll: true })
    focusIntent.current = null
  }, [pendingNow, shown])

  const pick = (option: ChoiceOption, keyboard: boolean) => {
    if (!open) return
    const focusInside = cardRef.current?.contains(document.activeElement) ?? false
    if (keyboard && focusInside) focusIntent.current = { kind: 'undo' }
    if (!picks.pick(message, card, option)) {
      focusIntent.current = null
      return
    }
    thread.announce(t('chat.choice.chosen', { label: option.label }))
  }

  const undo = () => {
    const chosenKey = shown.state === 'picked' ? shown.key : null
    const focusInside = cardRef.current?.contains(document.activeElement) ?? false
    if (focusInside && chosenKey !== null) focusIntent.current = { kind: 'row', key: chosenKey }
    if (!picks.undo(message.id)) {
      focusIntent.current = null
      return
    }
    thread.announce(t('chat.choice.undone'))
  }

  const reply = () => {
    thread.actions?.reply(message, message.senderName?.trim() || undefined)
  }

  const choose = (event: MouseEvent<HTMLButtonElement>, option: ChoiceOption) => {
    if (
      event.detail !== 0 &&
      pointerType.current === 'mouse' &&
      pointerRow.current !== option.key
    ) {
      return
    }
    pick(option, event.detail === 0)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!open) return
    const option = choiceKeyFrom(event, card.options)
    if (!option) return
    event.preventDefault()
    pick(option, true)
  }

  return (
    <article
      ref={cardRef}
      className="choice-card"
      data-message-id={message.id}
      data-state={shown.state}
      aria-label={card.question}
    >
      <header className="choice-card-head">
        <span className="choice-card-title">{card.question}</span>
        {shown.state === 'text' && (
          <span className="choice-card-state">{t('chat.choice.answeredInChat')}</span>
        )}
        {showActions && (
          <span className="choice-card-actions">
            <button
              type="button"
              className="text-button choice-card-action"
              data-size="sm"
              data-variant="ghost"
              data-active={open || undefined}
              aria-hidden={!open || undefined}
              disabled={!open}
              onClick={reply}
              onKeyDown={onKeyDown}
            >
              <Icon name="reply" size={12} />
              {t('chat.choice.reply')}
            </button>
            <button
              ref={undoButton}
              type="button"
              className="text-button choice-card-action"
              data-size="sm"
              data-variant="ghost"
              data-active={pendingNow || undefined}
              aria-hidden={!pendingNow || undefined}
              disabled={!pendingNow}
              onClick={undo}
              onKeyDown={onKeyDown}
            >
              {t('chat.choice.undo')}
            </button>
          </span>
        )}
      </header>
      <ul className="choice-card-options">
        {card.options.map((option) => {
          const chosen = shown.state === 'picked' && shown.key === option.key
          return (
            <li key={option.key}>
              <button
                type="button"
                className="choice-card-option"
                data-choice-key={option.key}
                data-chosen={chosen || undefined}
                disabled={!open}
                aria-pressed={open ? undefined : chosen}
                aria-keyshortcuts={open ? option.key : undefined}
                onKeyDown={onKeyDown}
                onPointerMove={() => {
                  pointerRow.current = option.key
                }}
                onPointerLeave={() => {
                  if (pointerRow.current === option.key) pointerRow.current = null
                }}
                onPointerDown={(event) => {
                  pointerType.current = event.pointerType
                }}
                onClick={(event) => choose(event, option)}
              >
                <span className="choice-card-key" aria-hidden="true">
                  {chosen ? <Icon name="check" size={12} /> : option.key}
                </span>
                <span className="choice-card-text">
                  <span className="choice-card-label">{option.label}</span>
                  {option.description && (
                    <span className="choice-card-description">{option.description}</span>
                  )}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </article>
  )
}
