import { useRef, useState } from 'react'
import type { Message, SecretCard as SecretCardData, SecretOutcome } from '../../shared/assistant'
import type { ClassifyBridge } from '../../shared/bridge'
import type { SecretAnswer } from '../../shared/secrets'
import { formatCountdown } from '../approvals/countdown'
import { StatusLine } from './connectorStatus'
import { useNow } from './context'
import { Icon } from './icons'
import { IconButton } from './ui'
import './secret-card.css'
import { useT, type MessageKey } from '../i18n'

type Shown = 'open' | SecretOutcome['by']

const STATE_LABEL: Record<Exclude<Shown, 'open'>, MessageKey> = {
  saved: 'chat.secret.saved',
  cancelled: 'chat.secret.cancelled',
  expired: 'chat.secret.expired',
}

const TARGET_LABEL = {
  open: 'chat.secret.savesTo',
  saved: 'chat.secret.storedIn',
  other: 'chat.secret.target',
} as const satisfies Record<string, MessageKey>

function secretsApi() {
  return (window as { classify?: Partial<ClassifyBridge> }).classify?.secrets
}

function shownOf(outcome: SecretOutcome | null, expiresAt: number, now: number): Shown {
  if (outcome) return outcome.by
  return expiresAt <= now ? 'expired' : 'open'
}

export function SecretCard({ message, card }: { message: Message; card: SecretCardData }) {
  const t = useT()
  const field = useRef<HTMLInputElement>(null)
  const once = useRef(false)
  const [answered, setAnswered] = useState<SecretOutcome | null>(null)
  const [sending, setSending] = useState<SecretAnswer['by'] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filled, setFilled] = useState(false)
  const [visible, setVisible] = useState(false)
  const outcome = card.outcome ?? answered
  const now = useNow(outcome === null)
  const shown = shownOf(outcome, card.expiresAt, now)
  const open = shown === 'open'

  const fail = (text: string) => {
    once.current = false
    setSending(null)
    setError(text)
  }

  const answer = (by: SecretAnswer['by']) => {
    const value = field.current?.value ?? ''
    if (!open || once.current || (by === 'save' && value === '')) return
    const api = secretsApi()
    if (!api) {
      setError(t('chat.secret.unavailable'))
      return
    }
    once.current = true
    setSending(by)
    setError(null)
    const request: SecretAnswer =
      by === 'save' ? { by, message: message.id, value } : { by, message: message.id }
    void api.answer(request).then(
      (result) => {
        if (!result.ok) return fail(result.message)
        if (field.current) field.current.value = ''
        once.current = false
        setFilled(false)
        setSending(null)
        setAnswered(result.outcome)
      },
      (cause: unknown) => fail(cause instanceof Error ? cause.message : t('chat.secret.failed')),
    )
  }

  return (
    <article
      className="secret-card"
      data-message-id={message.id}
      data-state={shown}
      aria-label={card.label}
    >
      <header className="secret-card-head">
        <span className="secret-card-icon" aria-hidden="true">
          <Icon name="providerApiKey" size={14} />
        </span>
        <span className="secret-card-title">{card.label}</span>
        <span className="secret-card-state">
          {open ? formatCountdown(card.expiresAt, now) : t(STATE_LABEL[shown])}
        </span>
      </header>
      <p className="secret-card-reason">{card.reason}</p>
      <p className="secret-card-target">
        <span>
          {t(TARGET_LABEL[shown === 'saved' ? 'saved' : shown === 'open' ? 'open' : 'other'])}
        </span>
        <code>{card.target}</code>
      </p>
      {open ? (
        <form
          className="secret-card-form"
          onSubmit={(event) => {
            event.preventDefault()
            answer('save')
          }}
        >
          <div className="secret-card-field">
            <input
              ref={field}
              className="text-input secret-card-input"
              type={visible ? 'text' : 'password'}
              aria-label={card.label}
              aria-invalid={error ? true : undefined}
              placeholder={t('chat.secret.placeholder')}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              disabled={sending !== null}
              onInput={(event) => setFilled(event.currentTarget.value !== '')}
            />
            <IconButton
              icon={visible ? 'eyeOff' : 'eye'}
              iconSize={14}
              size="sm"
              label={t('chat.secret.show')}
              aria-pressed={visible}
              onClick={() => setVisible((current) => !current)}
            />
          </div>
          <p className="secret-card-note">{t('chat.secret.note')}</p>
          <div className="secret-card-actions">
            <button
              type="button"
              className="text-button"
              disabled={sending !== null}
              onClick={() => answer('cancel')}
            >
              {sending === 'cancel' ? t('chat.secret.cancelling') : t('common.cancel')}
            </button>
            <button
              type="submit"
              className="text-button"
              data-variant="primary"
              disabled={sending !== null || !filled}
            >
              {sending === 'save' ? t('common.saving') : t('common.save')}
            </button>
          </div>
          {error ? (
            <p className="secret-card-error" role="alert">
              {error}
            </p>
          ) : null}
        </form>
      ) : null}
      {outcome?.by === 'saved' ? (
        <p className="secret-card-saved">
          <Icon name="check" size={12} />
          <code>{`••••${outcome.last4}`}</code>
        </p>
      ) : null}
      {shown === 'cancelled' || shown === 'expired' ? (
        <StatusLine notice={{ tone: 'muted', text: t(`chat.secret.outcome.${shown}`) }} />
      ) : null}
    </article>
  )
}
