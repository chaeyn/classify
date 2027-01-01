import { toolDisplayName } from '../../shared/tool-name-words'
import type { ApprovalRequest } from '../../shared/approvals'
import { useT } from '../i18n'
import { formatCountdown } from './countdown'
import { useApprovals, useNow } from './useApprovals'
import { useDecision } from './useDecision'

export function ApprovalDock({
  sessionKeys,
  botName,
  botNames,
}: {
  readonly sessionKeys: readonly string[]
  readonly botName: string | null
  readonly botNames?: Readonly<Record<string, string>>
}) {
  const t = useT()
  const snapshot = useApprovals()
  const pending = (snapshot?.pending ?? []).filter(
    (request) => request.sessionKey !== null && sessionKeys.includes(request.sessionKey),
  )
  const now = useNow(pending.length > 0)
  if (pending.length === 0) return null

  return (
    <div className="approval-dock" role="group" aria-label={t('approvals.waiting')}>
      {pending.map((request) => (
        <ApprovalPrompt
          key={request.id}
          request={request}
          now={now}
          canResolve={snapshot?.state === 'connected'}
          botName={(request.agentId ? botNames?.[request.agentId] : undefined) ?? botName}
        />
      ))}
    </div>
  )
}

function ApprovalPrompt({
  request,
  now,
  canResolve,
  botName,
}: {
  readonly request: ApprovalRequest
  readonly now: number
  readonly canResolve: boolean
  readonly botName: string | null
}) {
  const t = useT()
  const { sending, confirming, error, destructive, decide, terminalBlocked } = useDecision(request)
  const expired = request.expiresAtMs !== null && request.expiresAtMs <= now
  const disabled = sending || expired || !canResolve

  return (
    <section className="approval-prompt" data-destructive={destructive || undefined}>
      <header className="approval-prompt-head">
        <span className="approval-prompt-title">
          {botName ? t('approvals.botWaiting', { name: botName }) : t('approvals.waiting')}
        </span>
        {request.expiresAtMs !== null && (
          <span className="approval-countdown">{formatCountdown(request.expiresAtMs, now)}</span>
        )}
      </header>
      <pre className="approval-action approval-prompt-action">
        <code title={request.action}>{request.detail ?? toolDisplayName(request.action)}</code>
      </pre>
      {destructive && <p className="approval-warning">{t('approvals.destructive')}</p>}
      {terminalBlocked && <p className="approval-guidance">{t('approvals.terminalAppOnly')}</p>}
      <div className="approval-prompt-actions">
        <button
          type="button"
          className="text-button"
          disabled={disabled}
          onClick={() => void decide('deny')}
        >
          {t('approvals.deny')}
        </button>
        <button
          type="button"
          className="text-button"
          data-variant="primary"
          disabled={disabled || terminalBlocked}
          onClick={() => void decide('allow-once')}
        >
          {confirming ? t('approvals.approveAnyway') : t('approvals.approveOnce')}
        </button>
      </div>
      {error && (
        <p className="approval-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
