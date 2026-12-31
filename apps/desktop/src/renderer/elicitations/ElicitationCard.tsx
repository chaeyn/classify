import { useMemo, useState } from 'react'
import type {
  ElicitationAction,
  ElicitationAnswerResult,
  ElicitationRequest,
} from '../../shared/elicitations'
import type { T } from '../i18n'
import { useT } from '../i18n'
import { toolDisplayName } from '../../shared/tool-name-words'
import { formatCountdown } from '../approvals/countdown'
import {
  initialElicitationValues,
  parseElicitationSchema,
  validateElicitationValues,
  type ElicitationField,
  type ElicitationFieldError,
  type ElicitationFormValues,
} from './schema'
import { OUTCOME_KEYS, outcomeOfAction, type ElicitationOutcome } from './outcomes'
import { elicitationsSource } from './elicitationsSource'

type Failure = Extract<ElicitationAnswerResult, { ok: false }>

const EMPTY_FIELDS: readonly ElicitationField[] = []

function failureText(t: T, result: Failure): string {
  switch (result.reason) {
    case 'invalid_params':
      return result.message ?? t('elicitations.failure.invalid')
    case 'unsupported':
      return result.message ?? t('elicitations.failure.unsupported')
    case 'already-resolved':
      return t('elicitations.failure.alreadyResolved')
    case 'not-pending':
      return t('elicitations.failure.notPending')
    case 'failed':
      return [t('elicitations.failure.failed'), result.message].filter(Boolean).join(' ')
  }
  return t('elicitations.failure.failed')
}

function fieldErrorText(t: T, error: ElicitationFieldError): string {
  switch (error.code) {
    case 'required':
      return t('elicitations.error.required', { field: error.field })
    case 'number':
      return t('elicitations.error.number', { field: error.field })
    case 'integer':
      return t('elicitations.error.integer', { field: error.field })
    case 'minimum':
      return t('elicitations.error.minimum', { field: error.field, min: error.min })
    case 'maximum':
      return t('elicitations.error.maximum', { field: error.field, max: error.max })
    case 'minLength':
      return t('elicitations.error.minLength', { field: error.field, min: error.min })
    case 'maxLength':
      return t('elicitations.error.maxLength', { field: error.field, max: error.max })
  }
}

export function ElicitationCard({
  item,
  now,
  canAnswer,
  botName,
  onOutcome,
}: {
  readonly item: ElicitationRequest
  readonly now: number
  readonly canAnswer: boolean
  readonly botName: string | null
  readonly onOutcome: (item: ElicitationRequest, outcome: ElicitationOutcome) => void
}) {
  const t = useT()
  const form = useMemo(() => parseElicitationSchema(item.requestedSchema), [item.requestedSchema])
  const fields = form.ok ? form.fields : EMPTY_FIELDS
  const [values, setValues] = useState<ElicitationFormValues>(() =>
    initialElicitationValues(fields),
  )
  const [attempted, setAttempted] = useState(false)
  const [sending, setSending] = useState<ElicitationAction | null>(null)
  const [error, setError] = useState<string | null>(null)
  const expired = item.expiresAtMs <= now
  const disabled = sending !== null || expired || !canAnswer
  const validation = form.ok ? validateElicitationValues(fields, values) : null
  const errors = attempted && validation !== null ? validation.errors : {}

  const change = (key: string, next: string | boolean) => {
    setValues((current) => ({ ...current, [key]: next }))
  }

  const submit = async (action: ElicitationAction, content?: Record<string, unknown>) => {
    const api = elicitationsSource()
    if (api === undefined) {
      setError(t('elicitations.failure.failed'))
      return
    }
    setSending(action)
    setError(null)
    const result = await api
      .answer(item.id, action, content)
      .catch((cause: unknown): ElicitationAnswerResult => ({
        ok: false,
        reason: 'failed',
        message: cause instanceof Error ? cause.message : undefined,
      }))
    setSending(null)
    if (result.ok) {
      onOutcome(item, outcomeOfAction(action))
      return
    }
    if (result.reason === 'already-resolved' || result.reason === 'not-pending') {
      onOutcome(item, 'already-answered')
      return
    }
    setError(failureText(t, result))
  }

  const accept = () => {
    if (validation === null) return
    setAttempted(true)
    if (Object.keys(validation.errors).length > 0) return
    void submit('accept', validation.content)
  }

  return (
    <section className="elicitation-prompt" data-elicitation-id={item.id}>
      <header className="elicitation-prompt-head">
        <span className="elicitation-prompt-title">
          {botName ? t('elicitations.botWaiting', { name: botName }) : t('elicitations.waiting')}
        </span>
        <span className="elicitation-countdown">{formatCountdown(item.expiresAtMs, now)}</span>
      </header>
      <div className="elicitation-prompt-meta">
        <span className="elicitation-prompt-connection" title={item.address}>
          {item.label || item.address}
        </span>
        <span className="elicitation-prompt-tool" title={item.tool}>
          {toolDisplayName(item.tool)}
        </span>
      </div>
      <p className="elicitation-prompt-message">{item.message}</p>
      <form
        className="elicitation-form"
        aria-label={t('elicitations.form')}
        onSubmit={(event) => {
          event.preventDefault()
          accept()
        }}
      >
        {form.ok ? (
          fields.map((field, index) => (
            <FieldRow
              key={field.key}
              itemId={item.id}
              index={index}
              field={field}
              value={values[field.key]}
              error={errors[field.key]}
              disabled={disabled}
              t={t}
              onChange={(next) => change(field.key, next)}
            />
          ))
        ) : (
          <p className="elicitation-form-note" role="alert">
            {t('elicitations.unsupportedForm')}
          </p>
        )}
        {sending !== null && (
          <p className="elicitation-status" role="status">
            {t('elicitations.sending')}
          </p>
        )}
        {sending === null && !canAnswer && !expired && (
          <p className="elicitation-status" role="status">
            {t('elicitations.offline')}
          </p>
        )}
        <div className="elicitation-actions">
          <button
            type="button"
            className="text-button"
            disabled={disabled}
            onClick={() => void submit('decline')}
          >
            {t('elicitations.decline')}
          </button>
          <button
            type="button"
            className="text-button"
            data-variant="ghost"
            disabled={disabled}
            onClick={() => void submit('cancel')}
          >
            {t('elicitations.cancel')}
          </button>
          <button
            type="submit"
            className="text-button"
            data-variant="primary"
            disabled={disabled || !form.ok}
          >
            {t('elicitations.accept')}
          </button>
        </div>
        {error && (
          <p className="elicitation-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </section>
  )
}

function FieldRow({
  itemId,
  index,
  field,
  value,
  error,
  disabled,
  t,
  onChange,
}: {
  readonly itemId: string
  readonly index: number
  readonly field: ElicitationField
  readonly value: string | boolean | undefined
  readonly error: ElicitationFieldError | undefined
  readonly disabled: boolean
  readonly t: T
  readonly onChange: (next: string | boolean) => void
}) {
  const id = `elicitation-${itemId}-${index}`
  const descriptionId = `${id}-description`
  const errorId = `${id}-error`
  const describedBy =
    [field.description !== null ? descriptionId : null, error !== undefined ? errorId : null]
      .filter((entry): entry is string => entry !== null)
      .join(' ') || undefined
  const label = field.title ?? field.key
  const required = field.required ? (
    <span className="elicitation-required">{t('elicitations.required')}</span>
  ) : null
  const errorNode =
    error !== undefined ? (
      <p id={errorId} className="elicitation-field-error" role="alert">
        {fieldErrorText(t, error)}
      </p>
    ) : null

  if (field.kind === 'boolean') {
    return (
      <div className="elicitation-field">
        <label className="elicitation-checkbox" htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            disabled={disabled}
            aria-invalid={error !== undefined || undefined}
            aria-describedby={describedBy}
            onChange={(event) => onChange(event.target.checked)}
          />
          <span className="elicitation-field-title">{label}</span>
          {required}
        </label>
        {field.description !== null && (
          <p id={descriptionId} className="elicitation-field-description">
            {field.description}
          </p>
        )}
        {errorNode}
      </div>
    )
  }

  return (
    <div className="elicitation-field">
      <label className="elicitation-field-title" htmlFor={id}>
        {label}
        {required}
      </label>
      {field.description !== null && (
        <p id={descriptionId} className="elicitation-field-description">
          {field.description}
        </p>
      )}
      {field.kind === 'select' ? (
        <select
          id={id}
          className="elicitation-input"
          value={typeof value === 'string' ? value : ''}
          disabled={disabled}
          aria-invalid={error !== undefined || undefined}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">{t('elicitations.selectPlaceholder')}</option>
          {field.options.map((option, optionIndex) => (
            <option key={optionIndex} value={String(optionIndex)}>
              {option.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          id={id}
          className="elicitation-input"
          type={field.kind === 'number' ? 'number' : 'text'}
          inputMode={field.kind === 'number' ? (field.integer ? 'numeric' : 'decimal') : undefined}
          value={typeof value === 'string' ? value : ''}
          disabled={disabled}
          aria-invalid={error !== undefined || undefined}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {errorNode}
    </div>
  )
}

export function ElicitationResolvedCard({
  item,
  outcome,
  botName,
}: {
  readonly item: ElicitationRequest
  readonly outcome: ElicitationOutcome
  readonly botName: string | null
}) {
  const t = useT()
  return (
    <section
      className="elicitation-prompt elicitation-resolved"
      data-elicitation-id={item.id}
      data-outcome={outcome}
    >
      <header className="elicitation-prompt-head">
        <span className="elicitation-prompt-title">
          {botName ? t('elicitations.requestedBy', { name: botName }) : t('elicitations.title')}
        </span>
        <span className="elicitation-resolved-state" role="status">
          {t(OUTCOME_KEYS[outcome])}
        </span>
      </header>
      <div className="elicitation-prompt-meta">
        <span className="elicitation-prompt-connection" title={item.address}>
          {item.label || item.address}
        </span>
        <span className="elicitation-prompt-tool" title={item.tool}>
          {toolDisplayName(item.tool)}
        </span>
      </div>
      <p className="elicitation-prompt-message">{item.message}</p>
      <div className="elicitation-actions">
        <button type="button" className="text-button" disabled>
          {t('elicitations.decline')}
        </button>
        <button type="button" className="text-button" data-variant="ghost" disabled>
          {t('elicitations.cancel')}
        </button>
        <button type="button" className="text-button" data-variant="primary" disabled>
          {t('elicitations.accept')}
        </button>
      </div>
    </section>
  )
}
