import type { MemoryHistoryRun } from '@chaeyn/classify-protocol'
import { useEffect, useState } from 'react'
import type { MemoryConsolidateStatus, MemoryManagementApi } from '../../shared/memoryManagement'
import { useT, type MessageKey } from '../i18n'
import { useAssistantState } from './context'
import { Icon } from './icons'
import {
  formatDayLabel,
  formatRunDuration,
  formatTimeOfDay,
  historyRunTitle,
} from './memoryManagementText'
import { MemoryConfirmDialog } from './memoryManagementUi'
import { formatRecordDate } from './memorySettingsText'

type Load<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: T }
  | { readonly kind: 'error'; readonly message: string }

type Notice = { readonly text: string; readonly failed: boolean }

type HistoryPage = {
  readonly today: string
  readonly runs: readonly MemoryHistoryRun[]
  readonly hasMore: boolean
  readonly nextCursor: string | undefined
}

const STATUS_ICON = {
  completed: 'check',
  skipped: 'info',
  failed: 'alert',
} as const

function changeParts(run: MemoryHistoryRun): { key: MessageKey; count: number }[] {
  const parts: { key: MessageKey; count: number }[] = []
  if (run.changes.added > 0) {
    parts.push({ key: 'memory.management.history.added', count: run.changes.added })
  }
  if (run.changes.changed > 0) {
    parts.push({ key: 'memory.management.history.changed', count: run.changes.changed })
  }
  if (run.changes.retired > 0) {
    parts.push({ key: 'memory.management.history.retired', count: run.changes.retired })
  }
  if (run.changes.pending > 0) {
    parts.push({ key: 'memory.management.history.pending', count: run.changes.pending })
  }
  return parts
}

export function MemoryHistory({ api, onBack }: { api: MemoryManagementApi; onBack(): void }) {
  const t = useT()
  const agents = useAssistantState().index.agents
  const [statusState, setStatusState] = useState<Load<MemoryConsolidateStatus>>({
    kind: 'loading',
  })
  const [historyState, setHistoryState] = useState<Load<HistoryPage>>({ kind: 'loading' })
  const [reloadKey, setReloadKey] = useState(0)
  const [runBusy, setRunBusy] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const [runNotice, setRunNotice] = useState<
    { readonly kind: 'finished' } | { readonly kind: 'failed'; readonly error: string } | null
  >(null)
  const [actionNotice, setActionNotice] = useState<Notice | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [logs, setLogs] = useState<Record<string, Load<string>>>({})
  const [openLogs, setOpenLogs] = useState<Set<string>>(new Set())
  const [undoTarget, setUndoTarget] = useState<MemoryHistoryRun | null>(null)
  const [undoBusy, setUndoBusy] = useState(false)

  useEffect(() => {
    let live = true
    void api.consolidateStatus().then((result) => {
      if (!live) return
      if (!result.ok) {
        setStatusState({
          kind: 'error',
          message: t('memory.management.history.statusFailed', { reason: result.error }),
        })
        return
      }
      setStatusState({ kind: 'ready', value: result.value })
    })
    void api.history({ limit: 30 }).then((result) => {
      if (!live) return
      if (!result.ok) {
        setHistoryState({
          kind: 'error',
          message: t('memory.management.history.loadFailed', { reason: result.error }),
        })
        return
      }
      setHistoryState({
        kind: 'ready',
        value: {
          today: result.value.today,
          runs: result.value.runs,
          hasMore: result.value.hasMore,
          nextCursor: result.value.nextCursor,
        },
      })
    })
    return () => {
      live = false
    }
  }, [api, reloadKey, t])

  const reload = () => setReloadKey((key) => key + 1)

  const runCleanup = async () => {
    if (runBusy) return
    setRunBusy(true)
    setRunError(null)
    setRunNotice(null)
    const result = await api.consolidateRun()
    setRunBusy(false)
    if (!result.ok) {
      setRunError(result.error)
      return
    }
    const run = result.value.run
    if (run !== null && run.status === 'failed') {
      setRunNotice({ kind: 'failed', error: run.error ?? '' })
    } else {
      setRunNotice({ kind: 'finished' })
    }
    reload()
  }

  const loadMore = async () => {
    if (historyState.kind !== 'ready' || loadingMore) return
    const page = historyState.value
    if (!page.hasMore || page.nextCursor === undefined) return
    setLoadingMore(true)
    const result = await api.history({ limit: 30, cursor: page.nextCursor })
    setLoadingMore(false)
    if (!result.ok) {
      setActionNotice({
        text: t('memory.management.history.loadFailed', { reason: result.error }),
        failed: true,
      })
      return
    }
    const known = new Set(page.runs.map((run) => run.id))
    setHistoryState({
      kind: 'ready',
      value: {
        today: result.value.today,
        runs: [...page.runs, ...result.value.runs.filter((run) => !known.has(run.id))],
        hasMore: result.value.hasMore,
        nextCursor: result.value.nextCursor,
      },
    })
  }

  const toggleExpanded = (run: MemoryHistoryRun) => {
    if (run.kind !== 'consolidation') return
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(run.id)) next.delete(run.id)
      else next.add(run.id)
      return next
    })
  }

  const toggleLog = (id: string) => {
    const closing = openLogs.has(id)
    setOpenLogs((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    if (closing || logs[id] !== undefined) return
    setLogs((current) => ({ ...current, [id]: { kind: 'loading' } }))
    void api.consolidateLog({ runId: id }).then((result) => {
      setLogs((current) => ({
        ...current,
        [id]: result.ok
          ? { kind: 'ready', value: result.value.text }
          : {
              kind: 'error',
              message: t('memory.management.history.logFailed', { reason: result.error }),
            },
      }))
    })
  }

  const confirmUndo = async () => {
    if (!undoTarget || undoBusy) return
    setUndoBusy(true)
    const result = await api.consolidateUndo(undoTarget.id)
    setUndoBusy(false)
    setUndoTarget(null)
    if (!result.ok) {
      setActionNotice({
        text: t('memory.management.history.undoFailed', { reason: result.error }),
        failed: true,
      })
      return
    }
    setActionNotice({
      text: t('memory.management.history.undone', {
        reversed: result.value.reversed,
        skipped: result.value.skipped,
      }),
      failed: false,
    })
    reload()
  }

  const botNameOf = (botId: string): string =>
    agents.find((agent) => agent.id === botId)?.name ?? botId

  const page = historyState.kind === 'ready' ? historyState.value : null
  const status = statusState.kind === 'ready' ? statusState.value : null
  const groups: {
    readonly localDate: string
    readonly label: string
    readonly runs: MemoryHistoryRun[]
  }[] = []
  if (page !== null) {
    for (const run of page.runs) {
      const existing = groups.find((group) => group.localDate === run.localDate)
      if (existing) existing.runs.push(run)
      else {
        groups.push({
          localDate: run.localDate,
          label: formatDayLabel(run.localDate, page.today),
          runs: [run],
        })
      }
    }
  }

  const running = status?.running === true
  const busy = runBusy || running

  return (
    <div className="memory-history">
      <div className="memory-screen-header">
        <button
          type="button"
          className="icon-button"
          aria-label={t('common.back')}
          onClick={onBack}
        >
          <Icon name="chevronLeft" size={16} />
        </button>
        <h3 className="memory-screen-title">{t('memory.management.history.title')}</h3>
        <button
          type="button"
          className="text-button"
          data-variant="primary"
          disabled={busy}
          aria-busy={runBusy || undefined}
          onClick={() => void runCleanup()}
        >
          {busy ? t('memory.management.history.running') : t('memory.management.history.runNow')}
        </button>
      </div>

      {statusState.kind === 'loading' && (
        <p className="settings-card-note">{t('common.loading')}</p>
      )}
      {statusState.kind === 'error' && (
        <p className="settings-card-note" data-tone="danger" role="alert">
          {statusState.message}
        </p>
      )}
      {status !== null && (
        <div className="memory-history-info">
          {running && <span>{t('memory.management.history.statusLine.running')}</span>}
          {!status.enabled && <span>{t('memory.management.history.statusLine.autoOff')}</span>}
          {status.enabled && status.nextScheduledAt !== null && (
            <span>
              {t('memory.management.history.statusLine.nextRun', {
                time: formatRecordDate(status.nextScheduledAt, true),
              })}
            </span>
          )}
          {!status.fastModelConfigured && (
            <span className="memory-history-warning" role="alert">
              {t('memory.management.history.statusLine.noFastModel')}
            </span>
          )}
        </div>
      )}

      {runError !== null && (
        <p className="settings-card-note" data-tone="danger" role="alert">
          {runError}
        </p>
      )}
      {runNotice !== null && (
        <p
          className="settings-card-note"
          data-tone={runNotice.kind === 'failed' ? 'danger' : undefined}
          role={runNotice.kind === 'failed' ? 'alert' : 'status'}
        >
          {runNotice.kind === 'failed'
            ? t('memory.management.history.runFailed', {
                error:
                  runNotice.error === ''
                    ? t('memory.management.history.unknownError')
                    : runNotice.error,
              })
            : t('memory.management.history.runFinished')}
        </p>
      )}
      {actionNotice !== null && (
        <p
          className="settings-card-note"
          data-tone={actionNotice.failed ? 'danger' : undefined}
          role={actionNotice.failed ? 'alert' : 'status'}
        >
          {actionNotice.text}
        </p>
      )}

      {historyState.kind === 'loading' && (
        <p className="settings-card-note">{t('common.loading')}</p>
      )}
      {historyState.kind === 'error' && (
        <p className="settings-card-note" data-tone="danger" role="alert">
          {historyState.message}
        </p>
      )}
      {page !== null && page.runs.length === 0 && (
        <p className="settings-empty memory-history-empty">
          {t('memory.management.history.empty')}
        </p>
      )}
      {page !== null && page.runs.length > 0 && (
        <div className="memory-history-groups">
          {groups.map((group) => (
            <section
              key={group.localDate}
              className="memory-history-group"
              aria-label={group.label}
            >
              <h4 className="memory-history-day">{group.label}</h4>
              <ul className="memory-history-list">
                {group.runs.map((run) => {
                  const expandable = run.kind === 'consolidation'
                  const isOpen = expandable && expanded.has(run.id)
                  const logOpen = openLogs.has(run.id)
                  const log = logs[run.id]
                  const total =
                    run.changes.added +
                    run.changes.changed +
                    run.changes.retired +
                    run.changes.pending
                  const duration = formatRunDuration(run.durationMs)
                  return (
                    <li
                      key={run.id}
                      className="memory-history-entry"
                      data-expanded={isOpen || undefined}
                    >
                      <button
                        type="button"
                        className="memory-history-entry-head"
                        aria-expanded={expandable ? isOpen : undefined}
                        disabled={!expandable}
                        onClick={() => toggleExpanded(run)}
                      >
                        <span
                          className="memory-history-status-icon"
                          data-status={run.status}
                          aria-hidden="true"
                        >
                          <Icon name={STATUS_ICON[run.status]} size={14} />
                        </span>
                        <span className="memory-history-entry-body">
                          <span className="memory-history-entry-title">
                            {historyRunTitle(run)}
                            {run.undoneAt !== null && (
                              <span className="memory-history-badge">
                                {t('memory.management.history.undoneBadge')}
                              </span>
                            )}
                          </span>
                          <span className="memory-record-meta">
                            {total === 0 ? (
                              <span>{t('memory.management.history.noChanges')}</span>
                            ) : (
                              <>
                                <span>
                                  {t('memory.management.history.changeTotal', {
                                    count: total,
                                  })}
                                </span>
                                {changeParts(run).map((part) => (
                                  <span key={part.key}>{t(part.key, { count: part.count })}</span>
                                ))}
                              </>
                            )}
                            {duration !== null && <span>{duration}</span>}
                            <span>{formatTimeOfDay(run.startedAt)}</span>
                            {run.kind === 'extraction' && run.botId !== null && (
                              <span>
                                {t('memory.management.history.botName', {
                                  name: botNameOf(run.botId),
                                })}
                              </span>
                            )}
                          </span>
                          {run.note !== null && (
                            <span className="memory-history-entry-note">{run.note}</span>
                          )}
                          {run.error !== null && (
                            <span className="memory-history-entry-error">{run.error}</span>
                          )}
                        </span>
                        {expandable && (
                          <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={16} />
                        )}
                      </button>
                      {isOpen && (
                        <div className="memory-history-details">
                          <dl className="memory-record-facts">
                            <dt>{t('memory.management.history.startedAt')}</dt>
                            <dd>{formatRecordDate(run.startedAt, true)}</dd>
                            <dt>{t('memory.management.history.finishedAt')}</dt>
                            <dd>
                              {run.finishedAt === null
                                ? t('memory.management.history.notFinished')
                                : formatRecordDate(run.finishedAt, true)}
                            </dd>
                            {duration !== null && (
                              <>
                                <dt>{t('memory.management.history.duration')}</dt>
                                <dd>{duration}</dd>
                              </>
                            )}
                            <dt>{t('memory.management.history.changes')}</dt>
                            <dd className="memory-history-change-parts">
                              {t('memory.management.history.added', {
                                count: run.changes.added,
                              })}
                              {t('memory.management.history.changed', {
                                count: run.changes.changed,
                              })}
                              {t('memory.management.history.retired', {
                                count: run.changes.retired,
                              })}
                              {t('memory.management.history.pending', {
                                count: run.changes.pending,
                              })}
                            </dd>
                          </dl>
                          {logOpen && (
                            <div className="memory-history-log-block">
                              {log === undefined || log.kind === 'loading' ? (
                                <p className="settings-card-note">{t('common.loading')}</p>
                              ) : log.kind === 'error' ? (
                                <p className="settings-card-note" data-tone="danger" role="alert">
                                  {log.message}
                                </p>
                              ) : (
                                <pre className="memory-history-log">{log.value}</pre>
                              )}
                            </div>
                          )}
                          <div className="memory-history-actions">
                            <button
                              type="button"
                              className="text-button"
                              data-size="sm"
                              aria-expanded={logOpen}
                              onClick={() => toggleLog(run.id)}
                            >
                              {logOpen
                                ? t('memory.management.history.hideLog')
                                : t('memory.management.history.viewLog')}
                            </button>
                            {run.undoable && run.undoneAt === null && (
                              <button
                                type="button"
                                className="text-button"
                                data-variant="danger"
                                data-size="sm"
                                onClick={() => setUndoTarget(run)}
                              >
                                {t('memory.management.history.undo')}
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
      {page !== null && page.hasMore && (
        <div className="memory-record-more">
          <button
            type="button"
            className="text-button"
            disabled={loadingMore}
            onClick={() => void loadMore()}
          >
            {loadingMore ? t('common.loading') : t('memory.management.history.loadMore')}
          </button>
        </div>
      )}

      {undoTarget !== null && (
        <MemoryConfirmDialog
          title={t('memory.management.history.undoTitle')}
          description={t('memory.management.history.undoDescription')}
          confirmLabel={t('memory.management.history.undo')}
          tone="danger"
          busy={undoBusy}
          onCancel={() => setUndoTarget(null)}
          onConfirm={() => void confirmUndo()}
        />
      )}
    </div>
  )
}
