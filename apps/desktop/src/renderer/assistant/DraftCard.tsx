import * as Collapsible from '@radix-ui/react-collapsible'
import { useState } from 'react'
import { splitDraftRows } from '@chaeyn/maru-protocol'
import type { DraftDecision, ResolveResult } from '../../shared/approvals'
import type { DraftCard as DraftCardData, DraftPreview, Message } from '../../shared/assistant'
import { formatCountdown } from '../approvals/countdown'
import type { MaruBridge } from '../../shared/bridge'
import { StatusLine } from './connectorStatus'
import type { Notice } from './connectorView'
import { useNow } from './context'
import { Icon, type IconName } from './icons'
import './draft-card.css'
import { t, useT, type MessageKey } from '../i18n'
import { toolDisplayName } from '../../shared/tool-name-words'

type Shown = 'pending' | 'sent' | 'preview' | 'discarded' | 'expired'

const STATE_LABEL: Record<Shown, MessageKey> = {
  pending: 'chat.draft.state.pending',
  sent: 'chat.draft.state.sent',
  preview: 'chat.draft.state.preview',
  discarded: 'chat.draft.state.discarded',
  expired: 'chat.draft.state.expired',
}

const STATE_ICON: Record<Shown, IconName> = {
  pending: 'share',
  sent: 'check',
  preview: 'eye',
  discarded: 'close',
  expired: 'clock',
}

const FAILURE_TEXT: Record<Extract<ResolveResult, { ok: false }>['reason'], MessageKey> = {
  'not-pending': 'chat.draft.failure.notPending',
  'already-resolved': 'chat.draft.failure.alreadyResolved',
  failed: 'chat.draft.failure.failed',
}

function shownState(card: DraftCardData, now: number): Shown {
  if (card.state === 'allowed') return card.previewOnly === true ? 'preview' : 'sent'
  if (card.state === 'denied') return 'discarded'
  if (card.state === 'expired' || card.expiresAt <= now) return 'expired'
  return 'pending'
}

function outcome(shown: Shown, address: string): Notice | null {
  if (shown === 'sent') return { tone: 'ok', text: t('chat.draft.outcome.sent', { address }) }
  if (shown === 'preview') return { tone: 'muted', text: t('chat.draft.outcome.preview') }
  if (shown === 'discarded') return { tone: 'muted', text: t('chat.draft.outcome.discarded') }
  if (shown === 'expired') return { tone: 'muted', text: t('chat.draft.outcome.expired') }
  return null
}

function titleOf(card: DraftCardData): string {
  if (card.preview.form === 'mapped' && card.preview.to)
    return t('chat.draft.titleTo', { to: card.preview.to })
  return card.tool ? t('chat.draft.titleFor', { tool: card.tool }) : t('chat.draft.state.pending')
}

function approvalsApi() {
  return (window as { maru?: Partial<MaruBridge> }).maru?.approvals
}

function MappedPreview({ preview }: { preview: Extract<DraftPreview, { form: 'mapped' }> }) {
  const t = useT()
  return (
    <>
      <dl className="draft-card-fields">
        <dt>{t('chat.draft.to')}</dt>
        <dd>{preview.to ?? '—'}</dd>
        {preview.subject !== null && (
          <>
            <dt>{t('chat.draft.subject')}</dt>
            <dd>{preview.subject}</dd>
          </>
        )}
      </dl>
      <div className="draft-card-body" aria-label={t('chat.draft.message')}>
        {preview.body ?? ''}
      </div>
      {preview.attachments.length > 0 && (
        <ul className="draft-card-attachments" aria-label={t('chat.attachments')}>
          {preview.attachments.map((name, index) => (
            <li key={`${String(index)}-${name}`}>
              <Icon name="paperclip" size={12} />
              <span>{name}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function ArgumentRows({
  rows,
  label,
}: {
  rows: readonly { readonly name: string; readonly value: string }[]
  label: string
}) {
  return (
    <table className="draft-card-table" aria-label={label}>
      <tbody>
        {rows.map((row) => (
          <tr key={row.name}>
            <th scope="row">
              <span className="draft-card-key">{row.name}</span>
            </th>
            <td>{row.value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function TablePreview({
  preview,
  tool,
}: {
  preview: Extract<DraftPreview, { form: 'table' }>
  tool: string | null
}) {
  const t = useT()
  const { visible, ids } = splitDraftRows(preview.rows)
  const observed = preview.observed?.trim()
  const recipient = observed || (ids.length > 0 && tool ? toolDisplayName(tool) : null)
  return (
    <div className="draft-card-table-preview">
      {recipient && (
        <dl className="draft-card-fields">
          <dt>{t('chat.draft.recipient')}</dt>
          <dd>{recipient}</dd>
        </dl>
      )}
      {visible.length > 0 && <ArgumentRows rows={visible} label={t('chat.draft.arguments')} />}
      {ids.length > 0 && (
        <Collapsible.Root className="draft-card-details">
          <Collapsible.Trigger className="draft-card-details-toggle">
            {t('chat.draft.details')}
            <Icon name="chevronRight" size={12} />
          </Collapsible.Trigger>
          <Collapsible.Content className="draft-card-details-body">
            <ArgumentRows rows={ids} label={t('chat.draft.details')} />
          </Collapsible.Content>
        </Collapsible.Root>
      )}
    </div>
  )
}

export function DraftCard({ message, card }: { message: Message; card: DraftCardData }) {
  const t = useT()
  const now = useNow(card.state === 'pending')
  const [sending, setSending] = useState<DraftDecision | null>(null)
  const [error, setError] = useState<string | null>(null)
  const shown = shownState(card, now)
  const done = outcome(shown, card.address)

  const decide = async (decision: DraftDecision) => {
    const api = approvalsApi()
    if (!api) {
      setError(t('chat.draft.unavailable'))
      return
    }
    setSending(decision)
    setError(null)
    const result = await api
      .resolve(card.approval, decision)
      .catch((cause: unknown): ResolveResult => ({
        ok: false,
        reason: 'failed',
        message: cause instanceof Error ? cause.message : undefined,
      }))
    setSending(null)
    if (!result.ok)
      setError([t(FAILURE_TEXT[result.reason]), result.message].filter(Boolean).join(' '))
  }

  return (
    <article
      className="draft-card"
      data-message-id={message.id}
      data-state={shown}
      aria-label={titleOf(card)}
    >
      <header className="draft-card-head">
        <span className="draft-card-icon" data-state={shown} aria-hidden="true">
          <Icon name={STATE_ICON[shown]} size={14} />
        </span>
        <span className="draft-card-title">{titleOf(card)}</span>
        <span className="draft-card-state">
          {shown === 'pending' ? formatCountdown(card.expiresAt, now) : t(STATE_LABEL[shown])}
        </span>
      </header>
      <p className="draft-card-from">
        <span>{t('chat.draft.from')}</span>
        <code>{card.address}</code>
        {card.tool && <span className="draft-card-tool">{card.tool}</span>}
      </p>
      {card.preview.form === 'mapped' ? (
        <MappedPreview preview={card.preview} />
      ) : (
        <TablePreview preview={card.preview} tool={card.tool} />
      )}
      {card.review && (
        <p className="draft-card-review">{t('chat.draft.review', { review: card.review })}</p>
      )}
      {shown === 'pending' ? (
        <>
          <div className="draft-card-actions">
            <span className="draft-card-hint">{t('chat.draft.hint')}</span>
            <button
              type="button"
              className="text-button"
              disabled={sending !== null}
              onClick={() => void decide('discard')}
            >
              {sending === 'discard' ? t('chat.draft.discarding') : t('chat.draft.discard')}
            </button>
            <button
              type="button"
              className="text-button"
              data-variant="primary"
              disabled={sending !== null}
              onClick={() => void decide('send')}
            >
              {sending === 'send' ? t('chat.draft.sending') : t('chat.draft.send')}
            </button>
          </div>
          {error && <StatusLine notice={{ tone: 'error', text: error }} />}
        </>
      ) : (
        done && <StatusLine notice={done} />
      )}
    </article>
  )
}
