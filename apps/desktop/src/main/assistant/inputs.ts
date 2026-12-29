import {
  attachment,
  commentInput,
  MESSAGE_COMMENTS_MAX,
  parse,
  type Attachment,
  type CommentInput,
} from '@chaeyn/classify-protocol'
import type { MessageSearchInput, QueueAction, ReactInput, SendInput } from '../../shared/assistant'

type Raw = Record<string, unknown>

const MAX_EMOJI_LENGTH = 32
const CLIENT_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function isAttachment(value: unknown): value is Attachment {
  return parse(attachment, value).ok
}

function parseComments(raw: unknown): CommentInput[] | null {
  if (!Array.isArray(raw) || raw.length > MESSAGE_COMMENTS_MAX) return null
  const result: CommentInput[] = []
  for (const item of raw) {
    if (!isRecord(item)) return null
    if (item.comment !== undefined && typeof item.comment !== 'string') return null
    const quote = typeof item.quote === 'string' ? item.quote.trim() : ''
    const comment = typeof item.comment === 'string' ? item.comment.trim() : ''
    const parsed = parse(commentInput, {
      source: item.source,
      quote,
      ...(comment ? { comment } : {}),
      ...(item.occurrence === undefined ? {} : { occurrence: item.occurrence }),
    })
    if (!parsed.ok) return null
    result.push(parsed.value)
  }
  return result
}

export function parseSendInput(raw: unknown): SendInput | null {
  if (!isRecord(raw)) return null
  const sessionKey = str(raw.sessionKey)
  const { text, attachments } = raw
  if (!sessionKey || typeof text !== 'string' || !Array.isArray(attachments)) return null
  if (!attachments.every(isAttachment)) return null
  const replyToId = str(raw.replyToId)
  const replaceId = str(raw.replaceId)
  const clientKey =
    typeof raw.clientKey === 'string' && CLIENT_KEY.test(raw.clientKey) ? raw.clientKey : null
  const comments = raw.comments === undefined ? undefined : parseComments(raw.comments)
  if (comments === null) return null
  return {
    sessionKey,
    text,
    attachments,
    ...(replyToId ? { replyToId } : {}),
    ...(replaceId ? { replaceId } : {}),
    ...(clientKey ? { clientKey } : {}),
    ...(comments === undefined ? {} : { comments }),
  }
}

const MAX_SEARCH_QUERY = 1000

function time(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    !Number.isNaN(new Date(value).getTime())
    ? value
    : null
}

export function parseMessageSearchInput(raw: unknown): MessageSearchInput | null {
  if (!isRecord(raw) || typeof raw.query !== 'string') return null
  const query = raw.query.trim().slice(0, MAX_SEARCH_QUERY)
  if (query === '') return null
  const agentId = str(raw.agentId)
  const from = time(raw.from)
  const to = time(raw.to)
  return {
    query,
    ...(agentId ? { agentId } : {}),
    ...(from === null ? {} : { from }),
    ...(to === null ? {} : { to }),
  }
}

export function parseReactInput(raw: unknown): ReactInput | null {
  if (!isRecord(raw)) return null
  const sessionKey = str(raw.sessionKey)
  const messageId = str(raw.messageId)
  const emoji = str(raw.emoji)
  if (!sessionKey || !messageId || !emoji || emoji.length > MAX_EMOJI_LENGTH) return null
  if (typeof raw.remove !== 'boolean') return null
  return { sessionKey, messageId, emoji, remove: raw.remove }
}

export function parseQueueAction(raw: unknown): QueueAction | null {
  if (!isRecord(raw)) return null
  const turnId = str(raw.turnId)
  if (!turnId) return null
  switch (raw.kind) {
    case 'edit':
      return typeof raw.text === 'string' && raw.text.trim() !== ''
        ? { kind: 'edit', turnId, text: raw.text }
        : null
    case 'remove':
      return { kind: 'remove', turnId }
    case 'move':
      return Number.isInteger(raw.index) && (raw.index as number) >= 0
        ? { kind: 'move', turnId, index: raw.index as number }
        : null
    case 'send-now':
      return { kind: 'send-now', turnId }
    default:
      return null
  }
}
