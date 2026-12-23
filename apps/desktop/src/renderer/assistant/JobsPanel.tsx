import { useEffect, useMemo, useState } from 'react'
import * as Switch from '@radix-ui/react-switch'
import type { JobStatus, JobView } from '../../shared/jobs'
import type { SessionKey } from '../../shared/runs'
import { openSessionInPane } from '../workspace/workspaceStore'
import { NewTerminalButton } from '../runs/LaunchDialogs'
import { TerminalsSection } from '../runs/TerminalsSection'
import { botConnection, serverOfflineSummary } from './connection'
import { useAssistant } from './context'
import { formatDuration } from './format'
import { Icon } from './icons'
import { isRoutineWorker } from './jobEvents'
import { runOptimisticMutation } from './optimisticMutation'
import { StartWorkerDialog } from './StartWorkerDialog'
import { useJobs } from './useJobs'
import { WorkerDeviceChip } from './WorkerRows'
import { isLiveWorker, workerActivityLine, workerKindLabel } from './workerView'
import { useT, type MessageKey } from '../i18n'
import { selectCurrentAgent, type AssistantState } from './store'

type StatusFilter = 'all' | JobStatus

const STATUS_FILTERS: StatusFilter[] = [
  'all',
  'running',
  'waiting',
  'blocked',
  'queued',
  'stale',
  'done',
  'failed',
  'cancelled',
]

const FILTER_LABELS: Record<StatusFilter, MessageKey> = {
  all: 'work.filter.all',
  running: 'work.filter.running',
  waiting: 'work.filter.waiting',
  blocked: 'work.filter.blocked',
  queued: 'work.filter.queued',
  stale: 'work.filter.stale',
  done: 'work.filter.done',
  failed: 'work.filter.failed',
  cancelled: 'work.filter.cancelled',
}

function openInPane(key: SessionKey): void {
  openSessionInPane(key)
}

function JobRow({
  job,
  now,
  onDismiss,
}: {
  job: JobView
  now: number
  onDismiss(jobId: string): void
}) {
  const t = useT()
  const start = Date.parse(job.startedAt)
  const elapsed = Number.isFinite(start) ? formatDuration(Math.max(0, now - start)) : null
  const line = workerActivityLine(job)
  return (
    <li>
      <div className="runs-row activity-run-row" data-kind="job" data-status={job.status}>
        <span className="runs-row-head">
          <span className="run-state-dot" aria-hidden="true" data-status={job.status} />
          <span className="runs-row-name">{job.title}</span>
          {elapsed && (
            <span className="runs-row-elapsed" aria-hidden="true">
              {elapsed}
            </span>
          )}
        </span>
        <span className="runs-row-meta">
          {!job.deviceName && (
            <>
              <span>{job.where.label}</span>
              <span aria-hidden="true">·</span>
            </>
          )}
          <span>
            {job.stale || job.status === 'stale'
              ? t('work.jobs.unknownStale')
              : job.stopRequested && isLiveWorker(job)
                ? t('work.jobs.stopping')
                : t(FILTER_LABELS[job.status])}
          </span>
          <span aria-hidden="true">·</span>
          <span>{workerKindLabel(job.kind)}</span>
          {line && (
            <>
              <span aria-hidden="true">·</span>
              <span>{line}</span>
            </>
          )}
        </span>
        <WorkerDeviceChip worker={job} />
        <span className="job-row-actions">
          {job.links?.url && (
            <a className="link-button" href={job.links.url} target="_blank" rel="noreferrer">
              {t('common.open')}
            </a>
          )}
          {(job.seen === undefined
            ? job.stale || job.status === 'stale'
            : !job.seen && !isLiveWorker(job)) && (
            <button type="button" className="link-button" onClick={() => onDismiss(job.id)}>
              {t('work.dismiss')}
            </button>
          )}
        </span>
      </div>
    </li>
  )
}

export function JobsPanel({
  state,
  agentId,
  now,
}: {
  state: AssistantState
  agentId: string | null
  now: number
}) {
  const t = useT()
  const { workers: api } = useAssistant()
  const agent = selectCurrentAgent(state)
  const link = botConnection(state.index)
  const sessionKey = state.view?.session?.kind === 'existing' ? state.view.session.key : null
  const snapshot = useJobs(agentId, sessionKey)
  const serverNote = serverOfflineSummary(link.status)
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [showRoutines, setShowRoutines] = useState(false)
  const [starting, setStarting] = useState(false)

  const allRows = snapshot?.workers
  const hasRoutines = useMemo(() => (allRows ?? []).some(isRoutineWorker), [allRows])
  const jobs = useMemo(() => {
    const rows = (allRows ?? []).filter((job) => showRoutines || !isRoutineWorker(job))
    if (filter === 'all') return rows
    return rows.filter((job) => job.status === filter || (filter === 'stale' && job.stale))
  }, [allRows, filter, showRoutines])

  const gaps = snapshot?.gaps.join(', ')
  useEffect(() => {
    if (gaps) console.debug(`[workers] gaps: ${gaps}`)
  }, [gaps])

  if (!window.classify?.runs && !api) {
    return <p className="runs-note">{t('work.jobs.needsDesktop')}</p>
  }

  return (
    <div className="jobs-panel rail-cards">
      <div className="runs-toolbar">
        {api?.start && agentId ? (
          <button
            type="button"
            className="runs-button"
            disabled={Boolean(serverNote)}
            onClick={() => setStarting(true)}
          >
            {t('work.newWorker')}
          </button>
        ) : null}
        {window.classify?.runs && <NewTerminalButton />}
      </div>

      <section className="rail-card" aria-labelledby="rail-jobs">
        <h3 className="rail-card-title" id="rail-jobs">
          <Icon name="bolt" size={14} />
          {agent ? t('work.jobs.titleWithBot', { name: agent.name }) : t('work.workers')}
        </h3>
        <div className="job-filters" role="toolbar" aria-label={t('work.jobs.filterLabel')}>
          {STATUS_FILTERS.map((value) => (
            <button
              key={value}
              type="button"
              className="job-filter"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {t(FILTER_LABELS[value])}
            </button>
          ))}
        </div>
        {hasRoutines && (
          <div className="job-routines-toggle">
            <label htmlFor="jobs-show-routines">{t('work.jobs.showRoutines')}</label>
            <Switch.Root
              id="jobs-show-routines"
              className="switch"
              checked={showRoutines}
              onCheckedChange={setShowRoutines}
            >
              <Switch.Thumb className="switch-thumb" />
            </Switch.Root>
          </div>
        )}
        {serverNote ? (
          <p className="runs-note" role="status">
            {serverNote.text}
          </p>
        ) : jobs.length === 0 ? (
          <p className="runs-note">{t('work.jobs.empty')}</p>
        ) : (
          <ul className="rail-list">
            {jobs.map((job) => (
              <JobRow
                key={job.id}
                job={job}
                now={now}
                onDismiss={(jobId) => {
                  if (!agentId || !api) return
                  void runOptimisticMutation({
                    failureLabel: t('work.jobs.dismissFailed'),
                    apply() {
                      return jobId
                    },
                    rollback() {},
                    commit: () => api.dismiss({ agentId, workerId: jobId }),
                  })
                }}
              />
            ))}
          </ul>
        )}
      </section>

      {api?.start && agentId ? (
        <StartWorkerDialog
          agentId={agentId}
          agentName={agent?.name ?? agentId}
          open={starting}
          onOpenChange={setStarting}
        />
      ) : null}

      {window.classify?.runs && <TerminalsSection onOpen={openInPane} />}
    </div>
  )
}
