import { isIdArgument, splitDraftRows } from '@chaeyn/classify-protocol'
import type { DraftCard } from '../../shared/assistant'

const BODY_ARGUMENTS = new Set([
  'contents',
  'content',
  'text',
  'body',
  'message',
  'subject',
  'title',
  'description',
  'comment',
  'caption',
  'note',
  'prompt',
])

const RECIPIENT_ARGUMENTS = new Set([
  'to',
  'cc',
  'bcc',
  'recipient',
  'recipients',
  'attendee',
  'attendees',
  'member',
  'members',
  'user',
  'users',
  'email',
  'emails',
])

const FIELD_PREFERENCES: Record<'subject' | 'body', readonly string[]> = {
  subject: ['subject', 'title', 'description'],
  body: ['body', 'message', 'contents', 'content', 'text'],
}

function isTokenArgument(name: string): boolean {
  return /^(?:confirm|confirmation|approve|approval)?token$/i.test(name.replace(/[-_]/g, ''))
}

function isSafeArgument(name: string): boolean {
  return !isTokenArgument(name) && !isIdArgument(name) && !RECIPIENT_ARGUMENTS.has(name)
}

export function isEditableArgument(name: string): boolean {
  return isSafeArgument(name) && BODY_ARGUMENTS.has(name)
}

export type DraftEditField = {
  readonly name: string
  readonly value: string
  readonly kind: 'subject' | 'body' | 'row'
}

export function resolveMappedArgument(
  field: 'subject' | 'body',
  value: string,
  arguments_: Readonly<Record<string, unknown>> | undefined,
): string | null {
  if (arguments_ === undefined) return null
  const matching = Object.entries(arguments_)
    .filter(
      ([name, argument]) =>
        isSafeArgument(name) && typeof argument === 'string' && argument === value,
    )
    .map(([name]) => name)
  const bodyLike = matching.filter((name) => BODY_ARGUMENTS.has(name))
  const preferred = FIELD_PREFERENCES[field].find((name) => bodyLike.includes(name))
  if (preferred !== undefined) return preferred
  if (bodyLike.length === 1) return bodyLike[0] ?? null
  if (bodyLike.length > 1) return null
  return matching.length === 1 ? (matching[0] ?? null) : null
}

export function draftEditFields(card: Pick<DraftCard, 'preview' | 'arguments'>): DraftEditField[] {
  if (card.preview.form === 'mapped') {
    const fields: DraftEditField[] = []
    if (card.preview.subject !== null) {
      const name = resolveMappedArgument('subject', card.preview.subject, card.arguments)
      if (name !== null) {
        fields.push({ kind: 'subject', name, value: card.preview.subject })
      }
    }
    if (card.preview.body !== null) {
      const name = resolveMappedArgument('body', card.preview.body, card.arguments)
      if (name !== null && !fields.some((field) => field.name === name)) {
        fields.push({ kind: 'body', name, value: card.preview.body })
      }
    }
    return fields
  }
  const { visible } = splitDraftRows(card.preview.rows)
  return visible.flatMap((row) => {
    if (!isEditableArgument(row.name)) return []
    if (card.arguments !== undefined && typeof card.arguments[row.name] !== 'string') return []
    return [{ kind: 'row' as const, name: row.name, value: row.value }]
  })
}

export function fieldSignature(fields: readonly DraftEditField[]): string {
  return fields
    .map((field) => `${field.kind}\u0000${field.name}\u0000${field.value}`)
    .join('\u0001')
}

export function fieldValues(fields: readonly DraftEditField[]): Record<string, string> {
  return Object.fromEntries(fields.map((field) => [field.name, field.value]))
}

export function changedFields(
  fields: readonly DraftEditField[],
  values: Readonly<Record<string, string>>,
): Record<string, string> {
  const changed: Record<string, string> = {}
  for (const field of fields) {
    const value = values[field.name]
    if (value !== undefined && value !== field.value) changed[field.name] = value
  }
  return changed
}

export function editArguments(
  base: Readonly<Record<string, unknown>> | undefined,
  changed: Readonly<Record<string, string>>,
): Record<string, unknown> {
  return base === undefined ? { ...changed } : { ...base, ...changed }
}
