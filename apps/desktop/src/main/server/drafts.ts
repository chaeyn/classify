import type { Approval } from '@chaeyn/maru-protocol'
import type { DraftCard, DraftPreview, Message } from '../../shared/assistant'

export type DraftApproval = Extract<Approval, { kind: 'draft' }>

function draftMessageId(approval: string): string {
  return `draft:${approval}`
}

function splitSummary(
  summary: string,
  address: string,
): { tool: string | null; review: string | null } {
  const marker = `${address} `
  const at = summary.lastIndexOf(marker)
  if (at < 0) return { tool: null, review: summary.trim() || null }
  return {
    tool: summary.slice(at + marker.length).trim() || null,
    review: summary.slice(0, at).trim() || null,
  }
}

function toPreview(preview: DraftApproval['preview']): DraftPreview {
  if (preview.form === 'table') {
    return {
      form: 'table',
      rows: preview.rows.map((row) => ({ name: row.name, value: row.value })),
      ...(preview.observed === undefined ? {} : { observed: preview.observed }),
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

export function toDraftCard(approval: DraftApproval): DraftCard {
  return {
    approval: approval.id,
    state: approval.state,
    address: approval.preview.address,
    ...splitSummary(approval.summary, approval.preview.address),
    expiresAt: Date.parse(approval.expiresAt),
    preview: toPreview(approval.preview),
    ...(approval.previewOnly === true ? { previewOnly: true } : {}),
  }
}

export function toDraftMessage(approval: DraftApproval): Message {
  return {
    id: draftMessageId(approval.id),
    role: 'system',
    text: '',
    timestamp: Date.parse(approval.createdAt),
    attachments: [],
    error: false,
    tool: null,
    draft: toDraftCard(approval),
  }
}
