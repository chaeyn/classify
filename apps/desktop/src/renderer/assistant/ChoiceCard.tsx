import { useContext, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { ChoiceCard as ChoiceCardData, ChoiceOption, Message } from '../../shared/assistant'
import { useAssistant } from './context'
import { Icon } from './icons'
import './choice-card.css'
import { useT } from '../i18n'
import { ThreadContext } from './thread-context'

const UNDO_MS = 3000

type Shown =
  | { state: 'open' }
  | { state: 'picked'; key: string; pending: boolean }
  | { state: 'text' }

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

function rowKeyOf(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null
  return target.closest<HTMLElement>('.choice-card-option')?.dataset.choiceKey ?? null
}

export function ChoiceCard({
  message,
  card,
}: {
  message: Message
  card: ChoiceCardData
}) {
  const t = useT()
  const { store } = useAssistant()
  const thread = useContext(ThreadContext)
  const [pending, setPending] = useState<ChoiceOption | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  const claimed = useRef(false)
  const pointerRow = useRef<string | null>(null)
  const pointerType = useRef('mouse')
  const shown = shownOf(card, pending?.key ?? null, sent)
  const open = shown.state === 'open'
  const pendingNow = shown.state === 'picked' && shown.pending
  const showActions = card.answer === null && thread.actions !== null && (open || pendingNow)

  useEffect(() => {
    if (!pending) return
    if (card.answer !== null) {
      setPending(null)
      return
    }
    const timer = window.setTimeout(() => {
      setPending(null)
      setSent(pending.key)
      void store.send(pending.label, [], undefined, {
        replyTo: { id: message.id, text: card.question, sender: null },
      })
    }, UNDO_MS)
    return () => window.clearTimeout(timer)
  }, [pending, card.answer, card.question, message.id, store])

  const pick = (option: ChoiceOption) => {
    if (!open || claimed.current) return
    claimed.current = true
    setPending(option)
    thread.announce(t('chat.choice.chosen', { label: option.label }))
  }

  const undo = () => {
    if (!pending) return
    claimed.current = false
    setPending(null)
    thread.announce(t('chat.choice.undone'))
  }

  const reply = () => {
    thread.actions?.reply(message)
  }

  const choose = (event: MouseEvent<HTMLButtonElement>, option: ChoiceOption) => {
    if (event.detail !== 0 && pointerType.current === 'mouse' && pointerRow.current !== option.key) {
      return
    }
    pick(option)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!open) return
    const option = choiceKeyFrom(event, card.options)
    if (!option) return
    event.preventDefault()
    pick(option)
  }

  return (
    <article
      className="choice-card"
      data-message-id={message.id}
      data-state={shown.state}
      aria-label={card.question}
      onKeyDown={onKeyDown}
      onPointerMove={(event) => {
        pointerRow.current = rowKeyOf(event.target)
      }}
      onPointerLeave={() => {
        pointerRow.current = null
      }}
      onPointerDown={(event) => {
        pointerType.current = event.pointerType
      }}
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
            >
              <Icon name="reply" size={12} />
              {t('chat.choice.reply')}
            </button>
            <button
              type="button"
              className="text-button choice-card-action"
              data-size="sm"
              data-variant="ghost"
              data-active={pendingNow || undefined}
              aria-hidden={!pendingNow || undefined}
              disabled={!pendingNow}
              onClick={undo}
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
