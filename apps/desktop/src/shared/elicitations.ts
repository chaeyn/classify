import type { ElicitationAction, ElicitationState } from '@chaeyn/classify-protocol'

export type { ElicitationAction, ElicitationState } from '@chaeyn/classify-protocol'

export type ServerElicitationsState = 'off' | 'connected' | 'offline'

export interface ElicitationRequest {
  readonly id: string
  readonly agentId: string | null
  readonly conversationId: string
  readonly sessionKey: string | null
  readonly connectionId: string
  readonly connector: string
  readonly label: string
  readonly address: string
  readonly tool: string
  readonly message: string
  readonly requestedSchema: Record<string, unknown>
  readonly state: ElicitationState
  readonly createdAtMs: number
  readonly expiresAtMs: number
  readonly decidedBy: string | null
  readonly decidedAtMs: number | null
}

export interface ElicitationsSnapshot {
  readonly state: ServerElicitationsState
  readonly pending: readonly ElicitationRequest[]
  readonly resolved: readonly ElicitationRequest[]
}

export type ElicitationAnswerResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly reason:
        'already-resolved' | 'not-pending' | 'invalid_params' | 'unsupported' | 'failed'
      readonly message?: string
    }

export interface ElicitationsApi {
  snapshot(): Promise<ElicitationsSnapshot>
  onChange(listener: (snapshot: ElicitationsSnapshot) => void): () => void
  answer(
    id: string,
    action: ElicitationAction,
    content?: Record<string, unknown>,
  ): Promise<ElicitationAnswerResult>
}

export const ELICITATIONS_CHANNELS = {
  snapshot: 'elicitations:snapshot',
  answer: 'elicitations:answer',
  changed: 'elicitations:changed',
} as const
