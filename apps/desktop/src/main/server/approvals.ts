import { randomUUID } from 'node:crypto'
import {
  FeatureMissingError,
  TERMINAL_APP_ONLY_FEATURE,
  type Approval,
  type EventFrame,
} from '@chaeyn/classify-protocol'
import { mainSessionKey } from '../../shared/assistant'
import { t } from '../../shared/i18n'
import type {
  ApprovalDecision,
  ApprovalRequest,
  DraftDecision,
  DraftEditResult,
  ResolveResult,
  ServerApprovalsState,
} from '../../shared/approvals'
import type { ServerAccountSource } from './accounts'
import { ClassifyServerCallError } from './client'

export type ServerApprovalsSource = Pick<
  ServerAccountSource,
  'url' | 'isConnected' | 'supports' | 'call' | 'onEvent' | 'onStatusChange'
>

type ServerApprovalsSnapshot = {
  state: ServerApprovalsState
  pending: readonly ApprovalRequest[]
}

export type ServerApprovalsService = {
  snapshot(): ServerApprovalsSnapshot
  has(id: string): boolean
  resolve(id: string, decision: ApprovalDecision | DraftDecision): Promise<ResolveResult>
  edit(id: string, args: Record<string, unknown>): Promise<DraftEditResult>
  onChange(listener: (snapshot: ServerApprovalsSnapshot) => void): () => void
  stop(): void
}

type ServerApprovalsServiceDeps = {
  source: ServerApprovalsSource
  sessionKeyOf?: (conversationId: string) => string | null
  notify?: (request: ApprovalRequest) => void
  newId?: () => string
  log?: (message: string) => void
}

type Ask = Extract<Approval, { kind: 'ask' }>

export function toApprovalRequest(
  approval: Ask,
  sessionKeyOf?: (conversationId: string) => string | null,
): ApprovalRequest {
  return {
    id: approval.id,
    kind: 'plugin',
    agentId: approval.bot,
    sessionKey: approval.conversation
      ? (sessionKeyOf?.(approval.conversation) ?? mainSessionKey(approval.bot))
      : null,
    action: approval.summary || approval.tool,
    detail: approval.detail || null,
    target: approval.tool,
    severity: null,
    createdAtMs: null,
    expiresAtMs: Date.parse(approval.expiresAt),
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type DraftEditFailureReason = Extract<DraftEditResult, { ok: false }>['reason']

const EDIT_ERROR_REASONS = new Map<string, DraftEditFailureReason>([
  ['not_found', 'not_found'],
  ['invalid_params', 'invalid_params'],
  ['conflict', 'conflict'],
  ['forbidden', 'forbidden'],
  ['unavailable', 'unavailable'],
])

export function createServerApprovalsService(
  deps: ServerApprovalsServiceDeps,
): ServerApprovalsService {
  const { source } = deps
  const newKey = deps.newId ?? randomUUID
  const listeners = new Set<(snapshot: ServerApprovalsSnapshot) => void>()
  const pending = new Map<string, Ask>()
  const drafts = new Set<string>()
  let generation = 0
  let connected = false

  const snapshot = (): ServerApprovalsSnapshot => {
    const state: ServerApprovalsState =
      source.url() === null ? 'off' : source.isConnected() ? 'connected' : 'offline'
    return {
      state,
      pending: [...pending.values()].map((approval) =>
        toApprovalRequest(approval, deps.sessionKeyOf),
      ),
    }
  }

  const emit = () => {
    const next = snapshot()
    for (const listener of listeners) listener(next)
  }

  const apply = (approval: Approval, announce: boolean) => {
    if (approval.kind === 'draft' || approval.kind === 'run') {
      if (approval.state === 'pending') drafts.add(approval.id)
      else drafts.delete(approval.id)
      return
    }
    const known = pending.has(approval.id)
    if (approval.state === 'pending') pending.set(approval.id, approval)
    else pending.delete(approval.id)
    if (announce && !known && approval.state === 'pending') {
      deps.notify?.(toApprovalRequest(approval, deps.sessionKeyOf))
    }
  }

  const hydrate = async () => {
    generation += 1
    const run = generation
    try {
      const result = await source.call('approval.list', {})
      if (run !== generation) return
      pending.clear()
      drafts.clear()
      for (const approval of result.approvals) apply(approval, false)
      emit()
    } catch (failure) {
      deps.log?.(`approval.list failed: ${errorText(failure)}`)
    }
  }

  const handleStatus = () => {
    if (source.url() === null) {
      generation += 1
      pending.clear()
      drafts.clear()
      connected = false
      emit()
      return
    }
    const now = source.isConnected()
    if (now && !connected) void hydrate()
    connected = now
    emit()
  }

  const handleEvent = (frame: EventFrame) => {
    if (frame.event === 'approval') {
      apply(frame.data, true)
      emit()
    } else if (frame.event === 'reset' && source.isConnected()) void hydrate()
  }

  const forget = (id: string) => {
    pending.delete(id)
    drafts.delete(id)
  }
  const has = (id: string) => pending.has(id) || drafts.has(id)

  const offEvent = source.onEvent(handleEvent)
  const offStatus = source.onStatusChange(handleStatus)
  connected = source.isConnected()
  if (connected) void hydrate()

  return {
    snapshot,
    has,
    async resolve(id, decision) {
      if (!has(id)) return { ok: false, reason: 'not-pending' }
      const approval = pending.get(id)
      if (
        approval?.tool === 'terminal.new' &&
        decision === 'allow-once' &&
        source.supports?.(TERMINAL_APP_ONLY_FEATURE) !== true
      ) {
        return { ok: false, reason: 'failed', message: t('approvals.terminalAppOnly') }
      }
      try {
        const approval = await source.call('approval.resolve', { id, decision, key: newKey() })
        apply(approval, false)
        emit()
        return { ok: true }
      } catch (failure) {
        if (failure instanceof ClassifyServerCallError && failure.code === 'conflict') {
          forget(id)
          emit()
          return { ok: false, reason: 'already-resolved' }
        }
        if (failure instanceof ClassifyServerCallError && failure.code === 'not_found') {
          forget(id)
          emit()
          return { ok: false, reason: 'not-pending' }
        }
        return { ok: false, reason: 'failed', message: errorText(failure) }
      }
    },
    async edit(id, arguments_) {
      if (!has(id)) return { ok: false, reason: 'not_found' }
      try {
        const result = await source.call('approval.edit', {
          id,
          arguments: arguments_,
          key: newKey(),
        })
        return { ok: true, ...result }
      } catch (failure) {
        if (failure instanceof FeatureMissingError) return { ok: false, reason: 'unsupported' }
        if (failure instanceof ClassifyServerCallError) {
          const reason = EDIT_ERROR_REASONS.get(failure.code)
          if (reason !== undefined) {
            if (reason === 'conflict' || reason === 'not_found') {
              forget(id)
              emit()
            }
            return { ok: false, reason, message: errorText(failure) }
          }
        }
        return { ok: false, reason: 'failed', message: errorText(failure) }
      }
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    stop() {
      offEvent()
      offStatus()
      listeners.clear()
    },
  }
}
