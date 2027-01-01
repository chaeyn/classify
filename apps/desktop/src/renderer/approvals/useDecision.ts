import { useState } from 'react'
import type {
  ApprovalDecision,
  ApprovalRequest,
  DraftDecision,
  ResolveResult,
} from '../../shared/approvals'
import { t, type MessageKey } from '../i18n'
import { useTerminalAppAllowed } from '../update/useServerFeature'
import { looksDestructive } from './destructive'

type Failure = Extract<ResolveResult, { ok: false }>

const FAILURE_TEXT: Record<Failure['reason'], MessageKey> = {
  'not-pending': 'approvals.failure.notPending',
  'already-resolved': 'approvals.failure.alreadyResolved',
  failed: 'approvals.failure.failed',
}

export function useDecision(request: ApprovalRequest) {
  const [sending, setSending] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const destructive = looksDestructive(request)
  const terminalAllowed = useTerminalAppAllowed()
  const terminalBlocked = request.target === 'terminal.new' && !terminalAllowed

  const decide = async (decision: ApprovalDecision | DraftDecision) => {
    if (decision === 'allow-once' && terminalBlocked) return
    if (decision === 'allow-once' && destructive && !confirming) {
      setConfirming(true)
      return
    }
    setConfirming(false)
    setSending(true)
    setError(null)
    const result = await window.classify.approvals
      .resolve(request.id, decision)
      .catch((cause: unknown): ResolveResult => ({
        ok: false,
        reason: 'failed',
        message: cause instanceof Error ? cause.message : undefined,
      }))
    setSending(false)
    if (!result.ok) {
      setError([t(FAILURE_TEXT[result.reason]), result.message].filter(Boolean).join(' '))
    }
  }

  return { sending, confirming, error, destructive, decide, terminalBlocked }
}
