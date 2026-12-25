import type { DraftPreview as ProtocolDraftPreview } from '@chaeyn/classify-protocol'

type ApprovalKind = 'exec' | 'plugin' | 'ask' | 'run' | 'draft'

export interface ApprovalRequest {
  readonly id: string
  readonly kind: ApprovalKind
  readonly agentId: string | null
  readonly sessionKey: string | null
  readonly action: string
  readonly detail: string | null
  readonly target: string | null
  readonly severity: string | null
  readonly createdAtMs: number | null
  readonly expiresAtMs: number | null
}

export type ApprovalDecision = 'allow-once' | 'deny'

export type DraftDecision = 'send' | 'discard'

export type ServerApprovalsState = 'off' | 'connected' | 'offline'

export interface ApprovalsSnapshot {
  readonly state: ServerApprovalsState
  readonly pending: readonly ApprovalRequest[]
}

export type ResolveResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly reason: 'not-pending' | 'already-resolved' | 'failed'
      readonly message?: string
    }

export type DraftEditResult =
  | {
      readonly ok: true
      readonly arguments: Record<string, unknown>
      readonly observed: unknown
      readonly preview: ProtocolDraftPreview
      readonly recipientChanged: boolean
    }
  | {
      readonly ok: false
      readonly reason:
        | 'not_found'
        | 'invalid_params'
        | 'conflict'
        | 'forbidden'
        | 'unavailable'
        | 'unsupported'
        | 'failed'
      readonly message?: string
    }

export interface ApprovalsApi {
  snapshot(): Promise<ApprovalsSnapshot>
  onChange(listener: (snapshot: ApprovalsSnapshot) => void): () => void
  resolve(id: string, decision: ApprovalDecision | DraftDecision): Promise<ResolveResult>
  edit(id: string, args: Record<string, unknown>): Promise<DraftEditResult>
}

export const APPROVALS_CHANNELS = {
  snapshot: 'approvals:snapshot',
  resolve: 'approvals:resolve',
  edit: 'approvals:edit',
  changed: 'approvals:changed',
} as const
