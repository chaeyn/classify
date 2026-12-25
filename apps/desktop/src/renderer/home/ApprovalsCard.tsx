import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useMemo, useState } from 'react'
import type {
  ApprovalDecision,
  ApprovalRequest,
  DraftDecision,
  ResolveResult,
} from '../../shared/approvals'
import { toolDisplayName } from '../../shared/tool-name-words'
import { formatRelativeTime } from '../../shared/i18n'
import { AgentAvatar } from '../assistant/Avatar'
import { useAssistant, usePortalContainer, useSteadyAssistantState } from '../assistant/context'
import { Icon } from '../assistant/icons'
import { selectAgents } from '../assistant/store'
import { useApprovals, useNow } from '../approvals/useApprovals'
import { looksDestructive } from '../approvals/destructive'
import { revealChatPane } from '../workspace/workspaceStore'
import { useT, type MessageKey, type T } from '../i18n'
import { approvalActions } from './model'

type Outcome = 'approved' | 'rejected' | 'sent' | 'discarded'

const OUTCOME_KEY = {
  approved: 'home.approvals.approved',
  rejected: 'home.approvals.rejected',
  sent: 'home.approvals.sent',
  discarded: 'home.approvals.discarded',
} as const

const FAILURE_KEY: Record<Extract<ResolveResult, { ok: false }>['reason'], MessageKey> = {
  'not-pending': 'approvals.failure.notPending',
  'already-resolved': 'approvals.failure.alreadyResolved',
  failed: 'approvals.failure.failed',
}

type Recent = {
  readonly request: ApprovalRequest
  readonly outcome: Outcome
}

function relativeTime(ms: number, now: number, t: T): string {
  const diff = Math.max(0, now - ms)
  if (diff < 45_000) return t('home.approvals.justNow')
  if (diff < 3_600_000) return formatRelativeTime(-Math.max(1, Math.round(diff / 60_000)), 'minute')
  if (diff < 86_400_000)
    return formatRelativeTime(-Math.max(1, Math.round(diff / 3_600_000)), 'hour')
  return formatRelativeTime(-Math.max(1, Math.round(diff / 86_400_000)), 'day')
}

function ApprovalRow({
  request,
  now,
  canResolve,
  botName,
  agentId,
  outcome,
  onSettled,
  onView,
}: {
  readonly request: ApprovalRequest
  readonly now: number
  readonly canResolve: boolean
  readonly botName: string
  readonly agentId: string | null
  readonly outcome: Outcome | null
  readonly onSettled: (request: ApprovalRequest, outcome: Outcome) => void
  readonly onView: (request: ApprovalRequest) => void
}) {
  const t = useT()
  const [sending, setSending] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const actions = approvalActions(request.kind)
  const destructive = looksDestructive(request)
  const expired = request.expiresAtMs !== null && request.expiresAtMs <= now
  const disabled = sending || expired || !canResolve || outcome !== null
  const summary = request.detail ?? toolDisplayName(request.action)
  const title = [request.action, request.detail, request.target].filter(Boolean).join('\n')

  const decide = async (decision: ApprovalDecision | DraftDecision) => {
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
      setError([t(FAILURE_KEY[result.reason]), result.message].filter(Boolean).join(' '))
      return
    }
    const settled: Outcome =
      decision === 'allow-once'
        ? 'approved'
        : decision === 'deny'
          ? 'rejected'
          : decision === 'send'
            ? 'sent'
            : 'discarded'
    onSettled(request, settled)
  }

  return (
    <li className="home-approval-row" data-destructive={destructive || undefined}>
      <span className="home-approval-avatar" aria-hidden="true">
        <AgentAvatar id={agentId ?? 'unknown'} name={botName} size="xs" />
      </span>
      <span className="home-approval-main">
        <span className="home-approval-who">
          <span className="home-approval-name">{botName}</span>
          {request.createdAtMs !== null && (
            <span className="home-approval-time">{relativeTime(request.createdAtMs, now, t)}</span>
          )}
        </span>
        <span className="home-approval-what" title={title}>
          {summary}
        </span>
      </span>
      {outcome ? (
        <span className="home-approval-outcome" role="status">
          {t(OUTCOME_KEY[outcome])}
        </span>
      ) : (
        <span className="home-approval-actions">
          {(request.sessionKey !== null || request.agentId !== null) && (
            <button
              type="button"
              className="home-link-button home-approval-view"
              onClick={() => onView(request)}
            >
              {t('home.approvals.view')}
            </button>
          )}
          <button
            type="button"
            className="home-approval-button"
            disabled={disabled}
            onClick={() => void decide(actions.secondary)}
          >
            {actions.draft ? t('home.approvals.discard') : t('home.approvals.reject')}
          </button>
          <button
            type="button"
            className="home-approval-button"
            data-primary="true"
            disabled={disabled}
            onClick={() => void decide(actions.primary)}
          >
            {confirming
              ? t('approvals.approveAnyway')
              : actions.draft
                ? t('home.approvals.send')
                : t('home.approvals.approve')}
          </button>
        </span>
      )}
      {destructive && outcome === null && confirming && (
        <span className="home-approval-warning">{t('approvals.destructive')}</span>
      )}
      {error && (
        <span className="home-approval-error" role="alert">
          {error}
        </span>
      )}
    </li>
  )
}

export function ApprovalsCard() {
  const t = useT()
  const container = usePortalContainer()
  const { store } = useAssistant()
  const state = useSteadyAssistantState()
  const agents = useMemo(() => selectAgents(state), [state])
  const snapshot = useApprovals()
  const pending = snapshot?.pending ?? []
  const now = useNow(true, 1000)
  const [recent, setRecent] = useState<readonly Recent[]>([])
  const [sheetOpen, setSheetOpen] = useState(false)

  useEffect(() => {
    if (recent.length === 0) return
    const timers = recent.map((entry) =>
      window.setTimeout(() => {
        setRecent((current) => current.filter((item) => item.request.id !== entry.request.id))
      }, 1500),
    )
    return () => {
      for (const timer of timers) window.clearTimeout(timer)
    }
  }, [recent])

  const botName = (request: ApprovalRequest): string => {
    const agent = request.agentId
      ? agents.find((candidate) => candidate.id === request.agentId)
      : undefined
    return agent?.name ?? request.agentId ?? t('approvals.unknownBot')
  }

  const agentIdOf = (request: ApprovalRequest): string | null => {
    if (!request.agentId) return null
    const key = /^agent:([^:]+):/.exec(request.sessionKey ?? '')?.[1]
    return key ?? request.agentId
  }

  const openChat = (request: ApprovalRequest) => {
    if (request.sessionKey) {
      store.dispatch({ type: 'select-session', sessionKey: request.sessionKey })
    } else if (request.agentId) {
      store.dispatch({ type: 'select-agent', agentId: request.agentId })
    } else {
      return
    }
    revealChatPane()
  }

  const settled = (request: ApprovalRequest, outcome: Outcome) => {
    setRecent((current) => [
      ...current.filter((entry) => entry.request.id !== request.id),
      { request, outcome },
    ])
  }

  const recentById = new Map(recent.map((entry) => [entry.request.id, entry.outcome]))
  const extra = recent.filter(
    (entry) => !pending.some((request) => request.id === entry.request.id),
  )
  const visible = pending.slice(0, 3)
  const canResolve = snapshot?.state === 'connected'

  return (
    <section className="home-card home-card-approvals" aria-label={t('home.approvals.title')}>
      <header className="home-card-head">
        <h3 className="home-card-title">
          <Icon name="shield" size={14} />
          {t('home.approvals.title')}
        </h3>
        <span className="home-card-actions">
          {pending.length > 0 && (
            <span
              className="home-count-badge home-count-warn"
              aria-label={t('approvals.pendingCount', { count: pending.length })}
            >
              {pending.length}
            </span>
          )}
          {pending.length > 0 && (
            <button type="button" className="home-link-button" onClick={() => setSheetOpen(true)}>
              {t('home.approvals.showAll')}
            </button>
          )}
        </span>
      </header>

      {pending.length === 0 && extra.length === 0 ? (
        <p className="home-empty-text">{t('home.approvals.empty')}</p>
      ) : (
        <ul className="home-approval-list">
          {visible.map((request) => (
            <ApprovalRow
              key={request.id}
              request={request}
              now={now}
              canResolve={canResolve}
              botName={botName(request)}
              agentId={agentIdOf(request)}
              outcome={recentById.get(request.id) ?? null}
              onSettled={settled}
              onView={openChat}
            />
          ))}
          {extra.map((entry) => (
            <ApprovalRow
              key={`recent-${entry.request.id}`}
              request={entry.request}
              now={now}
              canResolve={false}
              botName={botName(entry.request)}
              agentId={agentIdOf(entry.request)}
              outcome={entry.outcome}
              onSettled={() => undefined}
              onView={openChat}
            />
          ))}
        </ul>
      )}
      {snapshot?.state === 'offline' && (
        <p className="home-card-notice" role="status">
          {t('approvals.offline')}
        </p>
      )}
      <p className="home-card-note">{t('home.approvals.hint')}</p>

      <Dialog.Root open={sheetOpen} onOpenChange={setSheetOpen}>
        <Dialog.Portal container={container}>
          <Dialog.Overlay className="scrim" data-align="center">
            <Dialog.Content className="home-sheet" aria-describedby={undefined}>
              <header className="home-sheet-head">
                <Dialog.Title className="home-sheet-title">
                  {t('home.approvals.sheetTitle')}
                </Dialog.Title>
                <Dialog.Close asChild>
                  <button
                    type="button"
                    className="home-icon-button"
                    aria-label={t('home.approvals.close')}
                    title={t('home.approvals.close')}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </Dialog.Close>
              </header>
              {pending.length === 0 ? (
                <p className="home-empty-text">{t('home.approvals.empty')}</p>
              ) : (
                <ul className="home-approval-list home-approval-sheet-list">
                  {pending.map((request) => (
                    <ApprovalRow
                      key={request.id}
                      request={request}
                      now={now}
                      canResolve={canResolve}
                      botName={botName(request)}
                      agentId={agentIdOf(request)}
                      outcome={recentById.get(request.id) ?? null}
                      onSettled={settled}
                      onView={openChat}
                    />
                  ))}
                </ul>
              )}
              <p className="home-card-note">{t('home.approvals.hint')}</p>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  )
}
