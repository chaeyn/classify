import type { ApprovalRequest } from '../../shared/approvals'
import { toolDisplayName } from '../../shared/tool-name-words'
import { useT, type MessageKey } from '../i18n'
import { formatCountdown } from './countdown'
import { useDecision } from './useDecision'

const TARGET_LABEL: Record<ApprovalRequest['kind'], MessageKey> = {
  exec: 'approvals.target.exec',
  plugin: 'approvals.target.plugin',
  ask: 'approvals.target.ask',
  run: 'approvals.target.run',
  draft: 'approvals.target.draft',
}

interface ApprovalCardProps {
  readonly request: ApprovalRequest
  readonly now: number
  readonly canResolve: boolean
}

export function ApprovalCard({ request, now, canResolve }: ApprovalCardProps) {
  const t = useT()
  const { sending, confirming, error, destructive, decide, terminalBlocked } = useDecision(request)
  const expired = request.expiresAtMs !== null && request.expiresAtMs <= now
  const disabled = sending || expired || !canResolve

  return (
    <li className="approval-card" data-destructive={destructive || undefined}>
      <header className="approval-header">
        <span>
          <span className="approval-agent">{request.agentId ?? t('approvals.unknownBot')}</span>
          {request.sessionKey && <span className="approval-session"> {request.sessionKey}</span>}
        </span>
        {request.expiresAtMs !== null && (
          <span className="approval-countdown">{formatCountdown(request.expiresAtMs, now)}</span>
        )}
      </header>
      <pre className="approval-action">
        <code title={request.action}>{toolDisplayName(request.action)}</code>
      </pre>
      {request.detail && <p className="approval-detail">{request.detail}</p>}
      {terminalBlocked && <p className="approval-guidance">{t('approvals.terminalAppOnly')}</p>}
      <dl className="approval-meta">
        {request.target && (
          <>
            <dt>{t(TARGET_LABEL[request.kind])}</dt>
            <dd>
              <code title={request.target}>{toolDisplayName(request.target)}</code>
            </dd>
          </>
        )}
        {request.severity && (
          <>
            <dt>{t('approvals.severity')}</dt>
            <dd>{request.severity}</dd>
          </>
        )}
      </dl>
      {destructive && <p className="approval-warning">{t('approvals.destructive')}</p>}
      <div className="approval-buttons">
        <button
          type="button"
          disabled={disabled || terminalBlocked}
          onClick={() => void decide('allow-once')}
        >
          {confirming ? t('approvals.approveAnyway') : t('approvals.approveOnce')}
        </button>
        <button type="button" disabled={disabled} onClick={() => void decide('deny')}>
          {t('approvals.deny')}
        </button>
      </div>
      {error && (
        <p className="approval-error" role="alert">
          {error}
        </p>
      )}
    </li>
  )
}
