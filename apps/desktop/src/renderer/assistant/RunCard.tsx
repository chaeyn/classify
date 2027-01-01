import { lazy, Suspense, useRef, useState } from 'react'
import type { ApprovalDecision, ResolveResult } from '../../shared/approvals'
import type { RunCard as RunCardData, Message } from '../../shared/assistant'
import type { ClassifyBridge } from '../../shared/bridge'
import { deviceHasOnlineApp, deviceNameIn } from '../../shared/server-devices'
import './run-card.css'

const ServerWorkerTerminal = lazy(() =>
  import('./ServerWorkerTerminal').then((mod) => ({ default: mod.ServerWorkerTerminal })),
)
import { useT, type MessageKey } from '../i18n'
import { useTerminalAppAllowed } from '../update/useServerFeature'
import { serverDevicesApi, useServerDevices } from './useServerDevices'

const FAILURE: Record<Extract<ResolveResult, { ok: false }>['reason'], MessageKey> = {
  'not-pending': 'chat.run.failure.notPending',
  'already-resolved': 'chat.run.failure.alreadyResolved',
  failed: 'chat.run.failure.failed',
}

function approvalsApi() {
  return (window as { classify?: Partial<ClassifyBridge> }).classify?.approvals
}

function stateOf(card: RunCardData): 'open' | 'running' | 'ran' | 'failed' | 'dismissed' {
  if (card.outcome !== null) return card.outcome.by
  return card.exec ? 'running' : 'open'
}

export function RunCard({
  message,
  card,
  pending = false,
}: {
  message: Message
  card: RunCardData
  pending?: boolean
}) {
  const t = useT()
  const [sending, setSending] = useState<ApprovalDecision | null>(null)
  const [error, setError] = useState<string | null>(null)
  const once = useRef(false)
  const skipOnce = useRef(false)
  const [skipping, setSkipping] = useState(false)
  const devices = useServerDevices(card.device ? serverDevicesApi() : null)
  const deviceName = card.device ? deviceNameIn(devices, card.device) : null
  const onlineApp = card.device ? deviceHasOnlineApp(devices, card.device) : false
  const terminalAllowed = useTerminalAppAllowed()
  const state = stateOf(card)
  const open = state === 'open'
  const running = state === 'running' && card.exec !== null
  const finished = card.outcome?.by === 'ran' || card.outcome?.by === 'failed' ? card.outcome : null

  const decide = (decision: ApprovalDecision) => {
    if (!open || once.current) return
    if (decision === 'allow-once' && card.device !== null && !terminalAllowed) return
    const api = approvalsApi()
    if (!api) {
      setError(t('chat.draft.unavailable'))
      return
    }
    once.current = true
    setSending(decision)
    setError(null)
    void api
      .resolve(card.approval, decision)
      .then((result) => {
        if (result.ok) return
        once.current = false
        setSending(null)
        setError(result.message ?? t(FAILURE[result.reason]))
      })
      .catch((cause: unknown) => {
        once.current = false
        setSending(null)
        setError(cause instanceof Error ? cause.message : t(FAILURE.failed))
      })
  }

  const skip = () => {
    const api = (window as { classify?: Partial<ClassifyBridge> }).classify?.workers
    if (!card.exec || !api?.skipExec || skipOnce.current) return
    skipOnce.current = true
    setSkipping(true)
    setError(null)
    void api
      .skipExec(card.exec)
      .then((result) => {
        if (result.ok) return
        skipOnce.current = false
        setSkipping(false)
        setError(result.error)
      })
      .catch((cause: unknown) => {
        skipOnce.current = false
        setSkipping(false)
        setError(cause instanceof Error ? cause.message : t(FAILURE.failed))
      })
  }

  return (
    <article
      className="run-card"
      data-message-id={message.id}
      data-state={state}
      aria-label={card.reason}
    >
      <header className="run-card-head">
        <span className="run-card-title">{card.reason}</span>
        {finished?.by === 'ran' ? (
          <span className="run-card-state">{t('chat.run.done')}</span>
        ) : null}
        {finished?.by === 'failed' ? (
          <span className="run-card-state">{t('chat.run.exit', { code: finished.exitCode })}</span>
        ) : null}
        {card.outcome?.by === 'dismissed' ? (
          <span className="run-card-state">{t('chat.run.dismissed')}</span>
        ) : null}
        {running ? <span className="run-card-state">{t('chat.run.waiting')}</span> : null}
        {running ? (
          <button type="button" className="text-button" disabled={skipping} onClick={skip}>
            {skipping ? t('chat.run.skipping') : t('chat.run.skip')}
          </button>
        ) : null}
      </header>
      <pre className="run-card-command">{card.command}</pre>
      {finished?.output !== undefined ? (
        <pre className="run-card-output">{finished.output}</pre>
      ) : null}
      {finished && pending ? <p className="run-card-note">{t('chat.run.pending')}</p> : null}
      {running ? <p className="run-card-note">{t('chat.run.waitingHint')}</p> : null}
      {running && card.exec ? (
        <div className="run-card-terminal">
          <Suspense fallback={null}>
            <ServerWorkerTerminal
              agentId={message.senderId ?? ''}
              workerId={card.exec}
              execId={card.exec}
              label={t('chat.run.terminalFor', { name: card.reason })}
              screenLabel={t('chat.run.terminalFor', { name: card.command })}
              controlRequest="control"
              onControlChange={() => undefined}
              onError={setError}
            />
          </Suspense>
        </div>
      ) : null}
      {card.device && open ? (
        <p className="run-card-note">
          {!terminalAllowed
            ? t('chat.run.terminalAppOnly')
            : onlineApp && deviceName
              ? t('chat.run.deviceNoteApp', { device: deviceName })
              : deviceName
                ? t('chat.run.deviceNoteConnect', { device: deviceName })
                : t('chat.run.deviceNote')}
        </p>
      ) : null}
      {open ? (
        <div className="run-card-actions">
          <button
            type="button"
            className="text-button"
            disabled={sending !== null}
            onClick={() => decide('deny')}
          >
            {sending === 'deny' ? t('chat.run.dismissing') : t('chat.run.dismiss')}
          </button>
          <button
            type="button"
            className="text-button"
            data-variant="primary"
            disabled={sending !== null || (card.device !== null && !terminalAllowed)}
            onClick={() => decide('allow-once')}
          >
            {sending === 'allow-once'
              ? t('chat.run.running')
              : card.device
                ? t('chat.run.runInTerminal')
                : t('chat.run.run')}
          </button>
        </div>
      ) : null}
      {error ? (
        <p className="run-card-error" role="alert">
          {error}
        </p>
      ) : null}
    </article>
  )
}
