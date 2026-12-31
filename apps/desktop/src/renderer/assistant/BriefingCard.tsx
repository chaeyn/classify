import { lazy, Suspense } from 'react'
import { AttachmentList } from './Attachments'
import type { BriefingRun } from './briefingFeed'
import { formatFullDate } from './thread-context'
import { formatTime, type Work } from './timeline'
import { Hint } from './ui'
import { WorkTrace } from './WorkTrace'
import { useT } from '../i18n'

const Markdown = lazy(() => import('./Markdown').then((mod) => ({ default: mod.Markdown })))

function cardWork(run: BriefingRun): Work | null {
  const steps = run.steps ?? []
  const first = steps[0]
  if (!first) return null
  return {
    state: run.error ? 'error' : 'done',
    startedAt: first.startedAt,
    endedAt: steps.reduce((end, step) => Math.max(end, step.endedAt ?? step.startedAt), 0),
    steps,
    subagents: [],
  }
}

export function BriefingCard({ run }: { run: BriefingRun }) {
  const t = useT()
  const { output } = run
  const full = formatFullDate(run.at)
  const work = cardWork(run)

  return (
    <article
      className="briefing-card"
      data-message-id={run.id}
      data-state={run.error ? 'error' : undefined}
      aria-label={
        run.error
          ? t('chat.briefing.failedLabel', { name: run.routineName, date: full })
          : t('chat.briefing.label', { name: run.routineName, date: full })
      }
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- matches MessageBubble articles
      tabIndex={0}
    >
      <header className="briefing-card-head">
        <Hint label={full}>
          <time className="briefing-card-time" dateTime={new Date(run.at).toISOString()}>
            {formatTime(run.at)}
          </time>
        </Hint>
        <span className="briefing-card-routine">{run.routineName}</span>
        {run.error && <span className="briefing-card-failed">{t('chat.briefing.failed')}</span>}
      </header>
      <div className="briefing-card-body">
        {work && <WorkTrace work={work} />}
        {run.error ? (
          <p className="briefing-card-error">{output.text || t('chat.briefing.runFailed')}</p>
        ) : (
          <Suspense fallback={<p className="plain-text">{output.text}</p>}>
            <Markdown text={output.text} />
          </Suspense>
        )}
        {output.attachments.length > 0 && (
          <AttachmentList attachments={output.attachments} label={t('chat.attachments')} />
        )}
      </div>
    </article>
  )
}
