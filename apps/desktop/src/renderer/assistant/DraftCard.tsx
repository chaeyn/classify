import * as Collapsible from '@radix-ui/react-collapsible'
import { useState } from 'react'
import { splitDraftRows } from '@chaeyn/classify-protocol'
import type { DraftDecision, DraftEditResult, ResolveResult } from '../../shared/approvals'
import type { DraftCard as DraftCardData, DraftPreview, Message } from '../../shared/assistant'
import { observedText, toDraftPreview } from '../../shared/draft'
import { formatCountdown } from '../approvals/countdown'
import type { ClassifyBridge } from '../../shared/bridge'
import { useServerFeature } from '../update/useServerFeature'
import { StatusLine } from './connectorStatus'
import type { Notice } from './connectorView'
import { useNow } from './context'
import {
  changedFields,
  draftEditFields,
  editArguments,
  fieldSignature,
  fieldValues,
  type DraftEditField,
} from './draftEdit'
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

const EDIT_FAILURE_TEXT: Record<
  Exclude<Extract<DraftEditResult, { ok: false }>['reason'], 'unsupported'>,
  MessageKey
> = {
  not_found: 'chat.draft.editError.notFound',
  invalid_params: 'chat.draft.editError.invalidParams',
  conflict: 'chat.draft.editError.conflict',
  forbidden: 'chat.draft.editError.forbidden',
  unavailable: 'chat.draft.editError.unavailable',
  failed: 'chat.draft.editError.failed',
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
  return (window as { classify?: Partial<ClassifyBridge> }).classify?.approvals
}

type EditorProps = {
  readonly fields: readonly DraftEditField[]
  readonly values: Readonly<Record<string, string>>
  readonly disabled: boolean
  readonly onChange: (name: string, value: string) => void
}

function fieldValue(field: DraftEditField, values: Readonly<Record<string, string>>): string {
  return values[field.name] ?? field.value
}

function FromValue({ address, tool }: { address: string; tool: string | null }) {
  return (
    <>
      <code>{address}</code>
      {tool && <span className="draft-card-tool">{tool}</span>}
    </>
  )
}

function MappedPreview({
  preview,
  address,
  tool,
  fields,
  values,
  disabled,
  onChange,
}: {
  preview: Extract<DraftPreview, { form: 'mapped' }>
  address: string
  tool: string | null
} & EditorProps) {
  const t = useT()
  const subject = fields.find((field) => field.kind === 'subject')
  const body = fields.find((field) => field.kind === 'body')
  return (
    <>
      <dl className="draft-card-fields">
        <dt>{t('chat.draft.from')}</dt>
        <dd className="draft-card-from">
          <FromValue address={address} tool={tool} />
        </dd>
        <dt>{t('chat.draft.to')}</dt>
        <dd>{preview.to ?? '—'}</dd>
        {preview.subject !== null && (
          <>
            <dt>{t('chat.draft.subject')}</dt>
            <dd>
              {subject ? (
                <input
                  type="text"
                  className="draft-card-edit-input"
                  aria-label={t('chat.draft.subject')}
                  value={fieldValue(subject, values)}
                  disabled={disabled}
                  onChange={(event) => onChange(subject.name, event.target.value)}
                />
              ) : (
                preview.subject
              )}
            </dd>
          </>
        )}
      </dl>
      {body ? (
        <textarea
          className="draft-card-body draft-card-edit-area"
          aria-label={t('chat.draft.message')}
          value={fieldValue(body, values)}
          disabled={disabled}
          onChange={(event) => onChange(body.name, event.target.value)}
        />
      ) : (
        <div className="draft-card-body" aria-label={t('chat.draft.message')}>
          {preview.body ?? ''}
        </div>
      )}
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

type RowEditor = Pick<EditorProps, 'values' | 'disabled' | 'onChange'> & {
  readonly fields: ReadonlyMap<string, DraftEditField>
}

function ArgumentRows({
  rows,
  label,
  editor,
}: {
  rows: readonly { readonly name: string; readonly value: string }[]
  label: string
  editor?: RowEditor
}) {
  return (
    <table className="draft-card-table" aria-label={label}>
      <tbody>
        {rows.map((row) => {
          const field = editor?.fields.get(row.name)
          return (
            <tr key={row.name}>
              <th scope="row">
                <span className="draft-card-key">{row.name}</span>
              </th>
              <td>
                {field && editor ? (
                  <input
                    type="text"
                    className="draft-card-edit-input"
                    aria-label={row.name}
                    value={fieldValue(field, editor.values)}
                    disabled={editor.disabled}
                    onChange={(event) => editor.onChange(field.name, event.target.value)}
                  />
                ) : (
                  row.value
                )}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function TablePreview({
  preview,
  tool,
  fields,
  values,
  disabled,
  onChange,
}: { preview: Extract<DraftPreview, { form: 'table' }>; tool: string | null } & EditorProps) {
  const t = useT()
  const { visible, ids } = splitDraftRows(preview.rows)
  const observed = preview.observed?.trim()
  const recipient = observed || (ids.length > 0 && tool ? toolDisplayName(tool) : null)
  const rowFields = new Map(
    fields.filter((field) => field.kind === 'row').map((field) => [field.name, field]),
  )
  return (
    <div className="draft-card-table-preview">
      {recipient && (
        <dl className="draft-card-fields">
          <dt>{t('chat.draft.recipient')}</dt>
          <dd>{recipient}</dd>
        </dl>
      )}
      {visible.length > 0 && (
        <ArgumentRows
          rows={visible}
          label={t('chat.draft.arguments')}
          editor={{ fields: rowFields, values, disabled, onChange }}
        />
      )}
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
  const feature = useServerFeature('approval.edit')
  const [sending, setSending] = useState<DraftDecision | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [unsupported, setUnsupported] = useState(false)
  const [refreshed, setRefreshed] = useState<{
    base: DraftCardData
    card: DraftCardData
  } | null>(null)
  const shownCard = refreshed?.base === card ? refreshed.card : card
  const now = useNow(shownCard.state === 'pending')
  const shown = shownState(shownCard, now)
  const done = outcome(shown, shownCard.address)
  const api = approvalsApi()
  const editReady =
    shown === 'pending' &&
    !unsupported &&
    feature.kind === 'ready' &&
    api !== undefined &&
    typeof api.edit === 'function'
  const fields = editReady ? draftEditFields(shownCard) : []
  const signature = fieldSignature(fields)
  const baseline = fieldValues(fields)
  const [editState, setEditState] = useState<{
    signature: string
    values: Record<string, string>
  }>(() => ({ signature, values: baseline }))
  if (editState.signature !== signature) setEditState({ signature, values: baseline })
  const values = editState.signature === signature ? editState.values : baseline
  const onChange = (name: string, value: string) => {
    setEditState((previous) => ({
      signature,
      values: {
        ...(previous.signature === signature ? previous.values : baseline),
        [name]: value,
      },
    }))
  }

  const decide = async (decision: DraftDecision) => {
    const currentApi = approvalsApi()
    if (!currentApi) {
      setError(t('chat.draft.unavailable'))
      return
    }
    if (decision === 'send') {
      const changed = editReady ? changedFields(fields, values) : {}
      if (Object.keys(changed).length > 0) {
        if (typeof currentApi.edit !== 'function') {
          setUnsupported(true)
          return
        }
        setSending('send')
        setError(null)
        const editResult = await currentApi
          .edit(shownCard.approval, editArguments(shownCard.arguments, changed))
          .catch((cause: unknown): DraftEditResult => ({
            ok: false,
            reason: 'failed',
            message: cause instanceof Error ? cause.message : undefined,
          }))
        if (!editResult.ok) {
          setSending(null)
          if (editResult.reason === 'unsupported') {
            setUnsupported(true)
            return
          }
          setError(
            [t(EDIT_FAILURE_TEXT[editResult.reason]), editResult.message].filter(Boolean).join(' '),
          )
          return
        }
        if (editResult.recipientChanged) {
          setSending(null)
          setRefreshed({
            base: card,
            card: {
              ...shownCard,
              preview: toDraftPreview(editResult.preview, observedText(editResult.observed)),
              arguments: editResult.arguments,
              edited: true,
            },
          })
          return
        }
      }
    }
    setSending(decision)
    setError(null)
    const result = await currentApi
      .resolve(shownCard.approval, decision)
      .catch((cause: unknown): ResolveResult => ({
        ok: false,
        reason: 'failed',
        message: cause instanceof Error ? cause.message : undefined,
      }))
    setSending(null)
    if (!result.ok)
      setError([t(FAILURE_TEXT[result.reason]), result.message].filter(Boolean).join(' '))
  }

  const editor: EditorProps = {
    fields,
    values,
    disabled: sending !== null,
    onChange,
  }

  return (
    <article
      className="draft-card"
      data-message-id={message.id}
      data-state={shown}
      aria-label={titleOf(shownCard)}
    >
      <header className="draft-card-head">
        <span className="draft-card-icon" data-state={shown} aria-hidden="true">
          <Icon name={STATE_ICON[shown]} size={14} />
        </span>
        <span className="draft-card-title">{titleOf(shownCard)}</span>
        {shownCard.edited === true && (
          <span className="draft-card-edited">{t('chat.draft.edited')}</span>
        )}
        <span className="draft-card-state">
          {shown === 'pending' ? formatCountdown(shownCard.expiresAt, now) : t(STATE_LABEL[shown])}
        </span>
      </header>
      {shownCard.preview.form === 'mapped' ? (
        <MappedPreview
          preview={shownCard.preview}
          address={shownCard.address}
          tool={shownCard.tool}
          {...editor}
        />
      ) : (
        <>
          <p className="draft-card-from">
            <span>{t('chat.draft.from')}</span>
            <FromValue address={shownCard.address} tool={shownCard.tool} />
          </p>
          <TablePreview preview={shownCard.preview} tool={shownCard.tool} {...editor} />
        </>
      )}
      {shownCard.review && (
        <p className="draft-card-review">{t('chat.draft.review', { review: shownCard.review })}</p>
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
