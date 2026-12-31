import type {
  ElicitationRequest,
  ElicitationsApi,
  ElicitationsSnapshot,
} from '../../shared/elicitations'
import { RELEASE_DESK_SEAT } from './fake'

const REQUESTED_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    confirm: {
      type: 'boolean',
      title: 'Post the reply',
      description: 'Google Drive posts this reply in the comment thread.',
    },
    note: {
      type: 'string',
      title: 'Reply text',
      description: 'Shown under the comment.',
      minLength: 1,
      maxLength: 300,
    },
    visibility: {
      type: 'string',
      title: 'Visibility',
      description: 'Who can see the reply.',
      oneOf: [
        { const: 'everyone', title: 'Everyone in the thread' },
        { const: 'mentioned', title: 'Only mentioned people' },
      ],
    },
    count: {
      type: 'integer',
      title: 'Extra replies',
      description: 'Optional number of follow-up replies.',
      minimum: 1,
      maximum: 5,
    },
  },
  required: ['confirm', 'note', 'visibility'],
}

function seatElicitation(
  state: ElicitationRequest['state'],
  now: number,
  expiresAtMs: number,
  decidedAtMs: number | null,
): ElicitationRequest {
  return {
    id: 'fake-seat-elicitation',
    agentId: 'trends',
    conversationId: RELEASE_DESK_SEAT,
    sessionKey: RELEASE_DESK_SEAT,
    connectionId: 'drive-work',
    connector: 'drive-mcp',
    label: 'work',
    address: 'drive-mcp/work',
    tool: 'add_comment_reply',
    message: 'Google Drive asks you to confirm this reply.',
    requestedSchema: REQUESTED_SCHEMA,
    state,
    createdAtMs: now,
    expiresAtMs,
    decidedBy: decidedAtMs === null ? null : 'device',
    decidedAtMs,
  }
}

export function fakeSeatElicitations(kind: string): ElicitationsApi {
  const now = Date.now()
  const snapshot: ElicitationsSnapshot =
    kind === 'resolved'
      ? {
          state: 'connected',
          pending: [],
          resolved: [seatElicitation('accepted', now, now + 9 * 60_000, now)],
        }
      : kind === 'expired'
        ? {
            state: 'connected',
            pending: [],
            resolved: [seatElicitation('expired', now - 10 * 60_000, now - 1000, now - 1000)],
          }
        : {
            state: 'connected',
            pending: [seatElicitation('pending', now, now + 9 * 60_000, null)],
            resolved: [],
          }
  return {
    snapshot: () => Promise.resolve(snapshot),
    onChange: () => () => undefined,
    answer: () => Promise.resolve({ ok: true }),
  }
}
