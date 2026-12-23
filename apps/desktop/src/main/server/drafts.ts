import { isPlainObject, type Approval } from '@chaeyn/classify-protocol'
import type { DraftCard, Message } from '../../shared/assistant'
import { observedText, toDraftPreview } from '../../shared/draft'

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

function parseArguments(detail: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(detail)
    return isPlainObject(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

export function toDraftCard(approval: DraftApproval): DraftCard {
  const arguments_ = parseArguments(approval.detail)
  return {
    approval: approval.id,
    state: approval.state,
    address: approval.preview.address,
    ...splitSummary(approval.summary, approval.preview.address),
    expiresAt: Date.parse(approval.expiresAt),
    preview: toDraftPreview(approval.preview, observedText(approval.observed)),
    ...(approval.previewOnly === true ? { previewOnly: true } : {}),
    ...(approval.edited === true ? { edited: true } : {}),
    ...(arguments_ === undefined ? {} : { arguments: arguments_ }),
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
