import * as Collapsible from '@radix-ui/react-collapsible'
import { lazy, memo, Suspense, useLayoutEffect, useRef, useState } from 'react'
import type { RunStep } from '../../shared/assistant'
import { useAssistant, useNow } from './context'
import { formatDuration } from './format'
import { Icon } from './icons'
import { excerpt } from './messages'
import { presentStep, presentStepSummary } from './stepLabel'
import { stepInputView, stepOutputView } from './stepCode'
import { StepImages } from './StepImages'
import { StatusMark, SubagentList } from './Subagents'
import type { Work } from './timeline'
import {
  currentLiveStep,
  subagentGroupLabel,
  traceLiveStep,
  visibleSteps,
  workLabel,
  type LiveStepSummary,
} from './work'
import { activityGroups } from './workActivity'
import { t, useT } from '../i18n'
import { SearchSuggestions } from '../websearch/SearchSuggestions'

const HEADLINE_MAX = 200

const Markdown = lazy(() => import('./Markdown').then((module) => ({ default: module.Markdown })))

const STEP_STATUS_LABEL = {
  running: 'chat.step.statusRunning',
  done: 'chat.step.statusDone',
  error: 'chat.step.statusError',
  denied: 'chat.step.statusDenied',
} as const

function LiveSubagentButton({
  liveStep,
  sessionKey,
}: {
  liveStep: LiveStepSummary
  sessionKey: string
}) {
  const { store } = useAssistant()
  return (
    <button
      type="button"
      className="work-live-step"
      data-testid="work-live-step"
      onClick={() => store.dispatch({ type: 'select-subagent', sessionKey })}
    >
      <Icon name={liveStep.icon} size={14} />
      <span className="step-title">{liveStep.label}</span>
      <span className="work-live-detail" hidden={!liveStep.detail}>
        {liveStep.detail ?? ''}
      </span>
      <StatusMark status="running" />
    </button>
  )
}

function isThinkingStatus(value?: string | null): boolean {
  const normalized = value?.trim().toLowerCase()
  if (!normalized) return true
  const localized = t('chat.thread.thinking').trim().toLowerCase()
  return (
    normalized === localized ||
    normalized === 'thinking' ||
    normalized === 'thinking…' ||
    normalized === 'thinking...' ||
    normalized === '생각 중' ||
    normalized === '생각 중…' ||
    normalized === '생각 중...'
  )
}

function LiveStepLine({
  liveStep,
  status,
  elapsed,
}: {
  liveStep: LiveStepSummary | null
  status?: string
  elapsed?: string | null
}) {
  const t = useT()
  const pending = liveStep === null
  const thinking = pending && (!status?.trim() || isThinkingStatus(status))
  const combined = thinking && elapsed ? t('chat.thread.thinkingIn', { duration: elapsed }) : null
  return (
    <div
      className={thinking ? 'work-live-step work-live-thinking' : 'work-live-step'}
      data-testid={thinking ? 'work-live-thinking' : 'work-live-step'}
      data-pending={pending || undefined}
      data-status={liveStep ? 'running' : undefined}
    >
      {liveStep && <Icon name={liveStep.icon} size={14} />}
      <StatusMark status="running" />
      <span className="step-title">
        {liveStep
          ? liveStep.label
          : thinking
            ? (combined ?? (status?.trim() || t('chat.thread.thinking')))
            : (status ?? t('chat.thread.thinking'))}
      </span>
      {elapsed && !combined && (
        <span className="work-live-duration" aria-hidden="true">
          {elapsed}
        </span>
      )}
      {liveStep && <span className="sr-only">{t('chat.step.statusRunning')}</span>}
      <span className="work-live-detail" hidden={!liveStep?.detail}>
        {liveStep?.detail ?? ''}
      </span>
    </div>
  )
}

function StepCodePanel({ step }: { step: RunStep }) {
  const t = useT()
  const input = stepInputView(step)
  const output = stepOutputView(step)
  return (
    <div className="step-code">
      {input && input.lines.length > 0 && (
        <section className="step-code-section" data-section="input">
          <p className="step-code-caption">{t(input.caption)}</p>
          <pre className="step-code-block">
            <code>
              {input.lines.map((line, index) => (
                <span key={index} className="step-code-line" data-tone={line.tone}>
                  {line.text}
                </span>
              ))}
            </code>
          </pre>
        </section>
      )}
      {output && (
        <section
          className="step-code-section"
          data-section="output"
          data-error={output.error || undefined}
        >
          <p className="step-code-caption">{t(output.caption)}</p>
          <pre className="step-code-block" data-error={output.error || undefined}>
            <code>{output.text}</code>
          </pre>
        </section>
      )}
    </div>
  )
}

function rawStepId(step: RunStep, label: string): string | undefined {
  const raw = step.tool.startsWith('mcp__') ? step.tool : step.title.trim()
  return raw && raw !== label ? raw : undefined
}

function StepRowView({
  step,
  onExpand,
}: {
  step: RunStep
  onExpand?: (header: HTMLButtonElement) => void
}) {
  const t = useT()
  const header = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)
  const face = presentStep(step)
  const hasDetail = step.input !== null || (step.output !== null && step.status !== 'running')
  const hasImages = Boolean(step.images?.length)
  return (
    <Collapsible.Root
      asChild
      open={expanded}
      onOpenChange={(next) => {
        if (next && header.current) onExpand?.(header.current)
        setExpanded(next)
      }}
    >
      <li className="step" data-status={step.status}>
        <span className="step-rail" aria-hidden="true" />
        <Collapsible.Trigger
          ref={header}
          className="step-row"
          disabled={!hasDetail}
          aria-label={face.label}
          aria-description={t(STEP_STATUS_LABEL[step.status])}
        >
          <Icon name={face.icon} size={14} />
          <span className="step-title" title={rawStepId(step, face.label)}>
            {face.label}
          </span>
          {face.detail && <span className="step-detail-text">{face.detail}</span>}
          <span className="step-status">
            {step.status === 'running' && <StatusMark status="running" />}
            {step.status === 'error' && (
              <span
                className="step-pill"
                data-status="error"
                role="img"
                aria-label={t('chat.step.statusError')}
              >
                {t('chat.work.pillError')}
              </span>
            )}
            {step.status === 'denied' && (
              <span
                className="step-pill"
                data-status="denied"
                role="img"
                aria-label={t('chat.step.statusDenied')}
              >
                {t('chat.work.pillDenied')}
              </span>
            )}
          </span>
          {hasDetail && <Icon name="chevronRight" size={12} />}
        </Collapsible.Trigger>
        {hasImages && <StepImages images={step.images ?? []} />}
        <Collapsible.Content className="step-detail" inert={!expanded}>
          <div className="step-detail-content">
            <StepCodePanel step={step} />
          </div>
        </Collapsible.Content>
      </li>
    </Collapsible.Root>
  )
}

const StepRow = memo(
  StepRowView,
  ({ step: a, onExpand: expandA }, { step: b, onExpand: expandB }) =>
    expandA === expandB &&
    a.id === b.id &&
    a.tool === b.tool &&
    a.status === b.status &&
    a.title === b.title &&
    a.input === b.input &&
    a.output === b.output &&
    a.kind === b.kind &&
    a.purpose === b.purpose &&
    a.images === b.images,
)

type StepGroup = { kind: 'step-group'; id: string; steps: [RunStep, ...RunStep[]] }

function WorkStepGroup({
  steps,
  running,
  onExpand,
}: {
  steps: StepGroup['steps']
  running: boolean
  onExpand?: (header: HTMLButtonElement) => void
}) {
  const header = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)
  const active = running ? steps.findLast((step) => step.status === 'running') : undefined
  const face = presentStepSummary(active ?? steps.at(-1) ?? steps[0])
  return (
    <Collapsible.Root
      asChild
      open={expanded}
      onOpenChange={(next) => {
        if (next && header.current) onExpand?.(header.current)
        setExpanded(next)
      }}
    >
      <li className="work-step-group">
        <Collapsible.Trigger
          ref={header}
          className="work-step-group-toggle"
          data-running={!!active || undefined}
        >
          <Icon name={face.icon} size={14} />
          <span className="work-step-group-label" title={face.label}>
            {face.label}
          </span>
          <Icon name="chevronRight" size={12} />
        </Collapsible.Trigger>
        <Collapsible.Content className="work-step-group-detail" inert={!expanded}>
          <ul>
            {steps.map((step) => (
              <StepRow key={step.id} step={step} onExpand={onExpand} />
            ))}
          </ul>
        </Collapsible.Content>
      </li>
    </Collapsible.Root>
  )
}

function capitalizeFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function WorkActivitySummary({ steps }: { steps: readonly RunStep[] }) {
  const t = useT()
  const [showAll, setShowAll] = useState(false)
  const groups = activityGroups(steps)
  if (groups.length === 0) return null
  const remaining = groups.length - 3
  const visible = showAll ? groups : groups.slice(0, 3)
  return (
    <div className="work-activity" data-testid="work-activity">
      <span className="work-activity-list">
        {visible.map((group, index) => (
          <span key={group.kind} className="work-activity-entry">
            {index > 0 && <span className="work-activity-sep">, </span>}
            <span className="work-activity-item" data-kind={group.kind}>
              <Icon name={group.icon} size={12} />
              <span className="work-activity-label">
                {index === 0 ? capitalizeFirst(group.label) : group.label}
              </span>
            </span>
          </span>
        ))}
      </span>
      {remaining > 0 && (
        <button
          type="button"
          className="work-activity-more"
          aria-expanded={showAll}
          onClick={() => setShowAll((current) => !current)}
        >
          {t('chat.work.activity.more', { count: remaining })}
        </button>
      )}
    </div>
  )
}

export function WorkBody({
  work,
  now,
  onExpand,
  groupSteps = false,
}: {
  work: Work
  now: number
  onExpand?: (header: HTMLButtonElement) => void
  groupSteps?: boolean
}) {
  const t = useT()
  const steps = visibleSteps(work)
  const rows = [
    ...(work.progressNotes ?? []).map((note) => ({ kind: 'report' as const, ...note })),
    ...steps.map((step) => ({
      kind: 'step' as const,
      id: step.id,
      at: step.startedAt,
      seq: step.seq,
      step,
    })),
  ]
  if (work.progressNotes?.length) {
    rows.sort(
      (a, b) =>
        a.at - b.at || (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER),
    )
  }
  const entries: ((typeof rows)[number] | StepGroup)[] = []
  for (const row of rows) {
    if (groupSteps && row.kind === 'step') {
      const previous = entries.at(-1)
      if (previous?.kind === 'step-group') previous.steps.push(row.step)
      else entries.push({ kind: 'step-group', id: row.id, steps: [row.step] })
    } else {
      entries.push(row)
    }
  }
  return (
    <>
      {steps.length > 0 && <WorkActivitySummary steps={steps} />}
      {entries.length > 0 && (
        <ul className="step-list" aria-label={t('chat.work.steps')}>
          {entries.map((row) => {
            if (row.kind === 'step-group') {
              return (
                <WorkStepGroup
                  key={row.id}
                  steps={row.steps}
                  running={work.state === 'running'}
                  onExpand={onExpand}
                />
              )
            }
            if (row.kind === 'step')
              return <StepRow key={row.id} step={row.step} onExpand={onExpand} />
            return (
              <li key={row.id} className="work-report">
                <Suspense fallback={<p className="plain-text">{row.text}</p>}>
                  <Markdown text={row.text} breaks />
                </Suspense>
              </li>
            )
          })}
        </ul>
      )}
      {work.subagents.length > 0 && (
        <div className="subagent-group">
          <p className="subagent-group-title">
            <Icon name="subagents" size={14} />
            {subagentGroupLabel(work.subagents)}
          </p>
          <SubagentList
            subagents={work.subagents}
            now={now}
            label={t('chat.work.subagentsLabel')}
          />
        </div>
      )}
    </>
  )
}

export function WorkTrace({
  work,
  workKey,
  onExpand,
  compactLive = false,
}: {
  work: Work
  workKey?: string
  onExpand?: (header: HTMLButtonElement, automatic?: boolean) => void
  compactLive?: boolean
}) {
  const t = useT()
  const running = work.state === 'running'
  const writing = running && work.replyStarted === true
  const awaitingReply = compactLive && running && !work.replyStarted
  const live = running || work.subagents.some((subagent) => subagent.state === 'running')
  const working = compactLive ? awaitingReply : live
  const phase = working ? 'working' : compactLive && running ? 'writing' : 'finished'
  const now = useNow(live, 1000)
  const [override, setOverride] = useState<{ phase: typeof phase; expanded: boolean } | null>(null)
  if (override && override.phase !== phase) setOverride(null)
  const steps = visibleSteps(work)
  const hasReports = !!work.progressNotes?.length
  const hasBody = steps.length > 0 || work.subagents.length > 0 || hasReports
  const defaultExpanded = working && (!compactLive || steps.length > 0 || hasReports)
  const expanded = hasBody && (override?.phase === phase ? override.expanded : defaultExpanded)
  const header = useRef<HTMLButtonElement>(null)
  const wasExpanded = useRef(expanded)
  const automatic = override?.phase !== phase
  useLayoutEffect(() => {
    if (automatic && expanded && !wasExpanded.current && header.current) {
      onExpand?.(header.current, true)
    }
    wasExpanded.current = expanded
  }, [automatic, expanded, onExpand])
  const compactSummary = awaitingReply && hasBody && !expanded
  const currentStep = compactSummary ? currentLiveStep(work, 'summary') : null
  const latestReport = work.progressNotes?.at(-1)
  const reportText = latestReport?.text.trim()
  const summaryStep =
    latestReport && reportText && currentStep && latestReport.at >= currentStep.startedAt
      ? null
      : currentStep
  const summaryText = reportText || work.status?.trim()
  const thinking = compactSummary && !summaryStep && isThinkingStatus(summaryText)
  const headline =
    !expanded && work.state === 'done' && work.unanswered && reportText
      ? excerpt(reportText, HEADLINE_MAX)
      : ''
  const elapsed = awaitingReply
    ? formatDuration(Math.max(0, (work.endedAt ?? now) - work.startedAt))
    : null
  const combined =
    awaitingReply && elapsed !== null && (!compactSummary || thinking)
      ? t(compactSummary ? 'chat.thread.thinkingIn' : 'chat.thread.workingIn', {
          duration: elapsed,
        })
      : null
  const label =
    combined ??
    (awaitingReply
      ? compactSummary
        ? summaryStep?.label || summaryText || t('chat.thread.thinking')
        : t('chat.thread.working')
      : headline || workLabel(work, now))
  const ariaLabel =
    running && !compactLive
      ? t('chat.thread.working')
      : combined
        ? compactSummary
          ? t('chat.thread.thinking')
          : t('chat.thread.working')
        : label
  const showLive = live && !expanded && (!compactLive || !hasBody)
  const liveStep =
    showLive && (!work.status || work.replyStarted || work.progressNotes?.length)
      ? traceLiveStep(work)
      : null
  const dismissStatus = work.replyStarted === true && liveStep === null
  const subagentKey = liveStep?.subagentSessionKey ?? null
  return (
    <Collapsible.Root
      asChild
      open={expanded}
      onOpenChange={(expanded) => {
        if (expanded && header.current) onExpand?.(header.current)
        setOverride({ phase, expanded })
      }}
    >
      <section
        className="work"
        data-run={work.state}
        data-writing={writing || undefined}
        data-work-key={workKey}
      >
        {(!awaitingReply || hasBody) && (
          <Collapsible.Trigger
            ref={header}
            className="work-toggle"
            data-summary={compactSummary || undefined}
            data-thinking={thinking || undefined}
            disabled={!hasBody}
            aria-label={ariaLabel}
          >
            {summaryStep && (
              <span className="work-toggle-icon" aria-hidden="true">
                <Icon name={summaryStep.icon} size={14} />
              </span>
            )}
            <span className="work-toggle-label" aria-hidden="true">
              {label}
            </span>
            {elapsed && !combined && (
              <span className="work-toggle-duration" aria-hidden="true">
                {elapsed}
              </span>
            )}
            {hasBody && <Icon name="chevronRight" size={14} />}
          </Collapsible.Trigger>
        )}
        {showLive && subagentKey && liveStep ? (
          <LiveSubagentButton liveStep={liveStep} sessionKey={subagentKey} />
        ) : null}
        {showLive && !subagentKey ? (
          <div
            className="work-live-status"
            data-dismissed={dismissStatus || undefined}
            aria-hidden={dismissStatus || undefined}
          >
            <div>
              <LiveStepLine liveStep={liveStep} status={work.status} elapsed={elapsed} />
            </div>
          </div>
        ) : null}
        <Collapsible.Content className="work-body" inert={!expanded}>
          <div className="work-body-content">
            <WorkBody work={work} now={now} onExpand={onExpand} groupSteps={compactLive} />
          </div>
        </Collapsible.Content>
        <SearchSuggestions steps={work.steps} />
      </section>
    </Collapsible.Root>
  )
}
