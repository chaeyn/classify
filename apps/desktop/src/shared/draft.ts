import type { DraftPreview as ProtocolDraftPreview } from '@chaeyn/classify-protocol'
import type { DraftPreview } from './assistant'

const OBSERVED_KEYS = ['recipient', 'name', 'displayName', 'title'] as const

export function observedText(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') {
    const text = value.trim()
    return text === '' ? null : text
  }
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => observedText(item))
      .filter((item): item is string => item !== null)
    return parts.length === 0 ? null : parts.join(', ')
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of OBSERVED_KEYS) {
      const field = record[key]
      if (typeof field !== 'string') continue
      const text = field.trim()
      if (text !== '') return text
    }
    try {
      return JSON.stringify(value) ?? null
    } catch {
      return null
    }
  }
  return String(value)
}

export function toDraftPreview(
  preview: ProtocolDraftPreview,
  observed?: string | null,
): DraftPreview {
  if (preview.form === 'table') {
    const name = preview.observed ?? observed
    return {
      form: 'table',
      rows: preview.rows.map((row) => ({ name: row.name, value: row.value })),
      ...(name === undefined || name === null ? {} : { observed: name }),
    }
  }
  return {
    form: 'mapped',
    to: preview.to,
    subject: preview.subject,
    body: preview.body,
    attachments: [...preview.attachments],
  }
}
