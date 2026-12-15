import type { ServerApprovalsState } from '../../shared/approvals'
import { t as translate, useT } from '../i18n'
import { ApprovalCard } from './ApprovalCard'
import { useApprovals, useNow } from './useApprovals'

function statusText(state: ServerApprovalsState | undefined): string | null {
  return state === 'offline' ? translate('approvals.offline') : null
}

export function ApprovalsSection() {
  const t = useT()
  const snapshot = useApprovals()
  const pending = snapshot?.pending ?? []
  const now = useNow(pending.length > 0)
  const status = statusText(snapshot?.state)

  return (
    <section id="approvals" className="approvals" aria-label={t('approvals.title')}>
      <h2>{t('approvals.title')}</h2>
      {status && (
        <p className="approvals-status" role="status">
          {status}
        </p>
      )}
      {pending.length === 0 ? (
        <p className="approvals-empty">{t('approvals.empty')}</p>
      ) : (
        <ul className="approvals-list">
          {pending.map((request) => (
            <ApprovalCard
              key={request.id}
              request={request}
              now={now}
              canResolve={snapshot?.state === 'connected'}
            />
          ))}
        </ul>
      )}
    </section>
  )
}
