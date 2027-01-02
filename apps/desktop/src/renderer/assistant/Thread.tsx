import * as Collapsible from '@radix-ui/react-collapsible'
import {
  createContext,
  lazy,
  memo,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { flushSync } from 'react-dom'
import {
  userBubbleName,
  type CommentRef,
  type Run,
  type RunAttempt,
  type RunFailure,
  type VoiceCallRecapTeam,
} from '../../shared/assistant'
import { resolveBotAppearance } from '../../shared/bot-appearance'
import type { TeamMemberName } from '../../shared/teamRouting'
import { useBotAccentStyle, useBotAppearanceMap, useResolvedAppearance } from './botAppearance'
import { artifactVersionsOf, reuseVersions } from './artifactVersions'
import { AgentAvatar } from './Avatar'
import { AvatarStack } from './AvatarStack'
import { BriefingCard } from './BriefingCard'
import { ChoiceCard } from './ChoiceCard'
const DesignCard = lazy(() =>
  import('./DesignCard').then((module) => ({ default: module.DesignCard })),
)
import { ConnectCard } from './ConnectCard'
import { DraftCard } from './DraftCard'
import { RunCard } from './RunCard'
import { SecretCard } from './SecretCard'
import { ExchangeRow } from './ExchangeRow'
import { HandoffReplyCard } from './HandoffReplyCard'
const VoiceCallRecapCard = lazy(() =>
  import('../voice/call/CallRecap').then((module) => ({ default: module.VoiceCallRecapCard })),
)
import { useAssistant, useAssistantSelector, useNow } from './context'
import type { BriefingFeedItem } from './briefingFeed'
import { Icon } from './icons'
import { ChatFindBar } from './ChatFindBar'
import {
  FIND_WINDOW_SIZE,
  FIND_WINDOW_STEP,
  buildFindMatches,
  collectFindEntries,
  findWindowMessages,
  matchFindShortcut,
  type FindMatch,
} from './chatFind'
import { applyChatFindHighlights, nextChatFindOwner, supportsHighlights } from './chatFindHighlight'
import { applyCommentQuoteHighlight, nextCommentQuoteOwner } from './commentQuoteHighlight'
import { CommentSelectionPopover } from './CommentSelectionPopover'
import { hasBlockingOverlay, isImeComposing, isNonComposerInput } from './escapeStop'
import { systemLineText } from './messages'
import { providerMarkId } from './provider-mark-paths'
import { ProviderMark } from './provider-marks'
import { Bubble } from './MessageBubble'
import { SystemEvent } from './SystemEvent'
import { SoulChangeRow } from './SoulChangeRow'
import { TeamMemoryRow } from './TeamMemoryRow'
import { TeamRoutingRow } from './TeamRoutingRow'
import { TeamAnswerRow } from './TeamAnswerRow'
import { HandoffRouteRow } from './HandoffRouteRow'
import {
  EMPTY_MENTION_MEMBERS,
  LoadedContext,
  ThreadContext,
  type JumpHighlight,
  type MentionTarget,
  type MessageActions,
  type ThreadServices,
} from './thread-context'
import type { ModelChange, TimelineItem, TypingGroup, TypingRow } from './timeline'
import {
  isAtTrueBottom,
  isPastJumpDistance,
  PANE_SHOWN_EVENT,
  reduceStick,
  resumesFollowing,
  STICK_THRESHOLD_PX,
  trailingUserSendId,
  type StickEvent,
  type StickState,
} from './stickToBottom'
import {
  cancelProgrammaticScroll,
  clearProgrammaticCancel,
  createProgrammaticScroll,
  keyboardScrollIntent,
  pointerOnScrollbar,
  setProgrammaticCancel,
  touchScrollIntent,
  wheelScrollIntent,
  type ProgrammaticScroll,
} from './streamScrollHold'
import {
  initialWindow,
  MAX_MOUNTED_ROWS,
  mountedRange,
  newerWindow,
  nextChunkRows,
  olderWindow,
  oldestWindow,
  tailWindow,
  windowForRow,
  type MountWindow,
} from './progressiveRows'
import {
  captureAnchor,
  chunkWaitMs,
  correctionFor,
  measureRow,
  type RowAnchor,
} from './scrollAnchor'
import { NEAR_TOP_PX, type OlderStatus } from './olderHistory'
import { reuseItems, reuseList, reuseValue } from './stableItems'
import { currentLiveStep, visibleSteps } from './work'
import { WorkBody, WorkTrace } from './WorkTrace'
import { t, useT } from '../i18n'
import { useServerFeature } from '../update/useServerFeature'
import { useAutoReadAloud } from '../voice/autoReadAloud'
import { sharedReadAloud } from '../voice/sharedReadAloud'
import { usageLimitText } from './usageLimit'
import { runErrorTitle } from './runError'
import { usePacedText } from './usePacedText'
import { markSendLatencyRendered } from './sendLatency'
import { ChoiceCardPicksProvider } from './choiceCardPicks'

export type ThreadItem = TimelineItem | BriefingFeedItem

const StreamingMarkdown = lazy(() =>
  import('./StreamingMarkdown').then((mod) => ({ default: mod.StreamingMarkdown })),
)

const initialStick: StickState = { following: true, hasNew: false, unseen: [] }
const THREAD_EDGE_FADE_SCROLL_DISTANCE = 36
const COMMENT_HIGHLIGHT_MS = 2000
const COMMENT_HIGHLIGHT_ATTEMPTS = 30
const NO_COMMENT_COUNT = () => 0
const HoldUpdatesContext = createContext(false)

function StreamingRun({
  run,
  statusInWork,
  findId,
}: {
  run: Run
  statusInWork?: true
  findId?: string
}) {
  const t = useT()
  const { mentionMembers, mentionTeams } = useContext(ThreadContext)
  const holdUpdates = useContext(HoldUpdatesContext)
  const marks = mentionMembers.length > 0 || mentionTeams.length > 0
  const hasDraft = run.draft.trim() !== ''
  const draft = usePacedText({ runId: run.runId, fallback: run.draft }, holdUpdates)
  const bubble = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = bubble.current
    if (!element || draft.trim().length === 0) return
    if ((element.textContent ?? '').trim().length === 0) return
    markSendLatencyRendered(run.runId)
  }, [draft, run.runId])
  return (
    <div className="message" data-role="assistant" data-find-id={findId}>
      {!statusInWork && !hasDraft && (
        <p className="run-progress">{run.progress ?? t('chat.thread.thinking')}</p>
      )}
      {hasDraft && (
        <div ref={bubble} className="bubble" data-streaming="true">
          <Suspense fallback={<p className="plain-text">{draft}</p>}>
            <StreamingMarkdown
              text={draft}
              breaks
              mentionMembers={marks ? mentionMembers : undefined}
              mentionTeams={marks ? mentionTeams : undefined}
            />
          </Suspense>
        </div>
      )}
    </div>
  )
}

type RowActivity = {
  hasWorkBody: boolean
  thinking: boolean
  live: string | null
  label: string
}

function rowActivity({
  work,
  progress,
  classifying,
}: Omit<TypingRow, 'kind' | 'key' | 'agentId'>): RowActivity {
  if (classifying) {
    const label = t('chat.thread.classifying')
    return { hasWorkBody: false, thinking: false, live: label, label }
  }
  const steps = work ? visibleSteps(work) : []
  const hasWorkBody = Boolean(
    work && (steps.length > 0 || work.subagents.length > 0 || work.progressNotes?.length),
  )
  const status = progress?.trim()
  const fallback =
    status &&
    /^(?:Retrying \d+\/\d+|Switching to \S+)$/.test(status) &&
    !steps.some((step) => step.status === 'running')
  const live = fallback ? status : (work ? currentLiveStep(work) : null)?.label.trim() || null
  const thinking = !hasWorkBody && !live
  const label = live || t(thinking ? 'chat.thread.thinking' : 'chat.thread.working')
  return { hasWorkBody, thinking, live, label }
}

function TeamActivityRow({
  agentId,
  work,
  progress,
  classifying,
}: Omit<TypingRow, 'kind' | 'key'>) {
  const t = useT()
  const agents = useAssistantSelector((state) => state.index.agents)
  const agent = agents.find((candidate) => candidate.id === agentId)
  const appearance = useResolvedAppearance(agentId, agent?.name ?? agentId)
  const accentStyle = useBotAccentStyle(agentId, agent?.name ?? agentId)
  const name = appearance.displayName || agentId
  const [expanded, setExpanded] = useState(false)
  const { hasWorkBody, thinking, live, label } = rowActivity({ work, progress, classifying })
  const hasSubagents = Boolean(work && work.subagents.length > 0)
  const now = useNow(expanded && hasSubagents, 1000)
  const accessibleName = t('chat.thread.activity', { name, step: label })

  return (
    <Collapsible.Root asChild open={expanded && hasWorkBody} onOpenChange={setExpanded}>
      <div className="typing-row" data-agent-id={agentId} data-bot-accent="" style={accentStyle}>
        <Collapsible.Trigger
          type="button"
          className="typing-row-toggle"
          aria-label={accessibleName}
          disabled={!hasWorkBody}
        >
          <AgentAvatar
            id={agentId}
            name={agent?.name ?? agentId}
            size="xs"
            variant="animated-character"
          />
          <span
            className="typing-row-label"
            data-thinking={thinking || undefined}
            data-running={live ? '' : undefined}
          >
            {label}
          </span>
        </Collapsible.Trigger>
        <Collapsible.Content className="typing-row-body">
          {hasWorkBody && work && <WorkBody work={work} now={now} />}
        </Collapsible.Content>
      </div>
    </Collapsible.Root>
  )
}

type GroupBot = { name: string; activity: RowActivity }

function groupLabel(bots: readonly [GroupBot, GroupBot, ...GroupBot[]]): string {
  const [first, second] = bots
  if (bots.every(({ activity }) => activity.thinking)) {
    return bots.length === 2
      ? t('chat.thread.pairThinking', { first: first.name, second: second.name })
      : t('chat.thread.groupThinking', { first: first.name, count: bots.length - 1 })
  }
  return first.activity.live ?? t('chat.thread.groupWorking', { count: bots.length })
}

function TeamActivityGroup({ rows }: { rows: TypingGroup['rows'] }) {
  const t = useT()
  const agents = useAssistantSelector((state) => state.index.agents)
  const appearances = useBotAppearanceMap()
  const [expanded, setExpanded] = useState(false)
  const nameOf = (agentId: string) =>
    agents.find((candidate) => candidate.id === agentId)?.name ?? agentId
  const members = rows.map(({ agentId }) => ({ id: agentId, name: nameOf(agentId) }))
  const bot = (row: TypingRow): GroupBot => ({
    name:
      resolveBotAppearance(row.agentId, nameOf(row.agentId), appearances[row.agentId])
        .displayName || row.agentId,
    activity: rowActivity(row),
  })
  const [first, second, ...rest] = rows
  const bots: [GroupBot, GroupBot, ...GroupBot[]] = [bot(first), bot(second), ...rest.map(bot)]
  const accessibleName = bots
    .map(({ name, activity }) => t('chat.thread.activity', { name, step: activity.label }))
    .join(', ')
  const thinking = bots.every(({ activity }) => activity.thinking)
  const running = bots.some(({ activity }) => activity.live)

  return (
    <Collapsible.Root asChild open={expanded} onOpenChange={setExpanded}>
      <div className="typing-group">
        <Collapsible.Trigger
          type="button"
          className="typing-row-toggle"
          aria-label={accessibleName}
        >
          <AvatarStack members={members} size="xs" max={4} animated />
          <span
            className="typing-row-label"
            data-thinking={thinking || undefined}
            data-running={running ? '' : undefined}
          >
            {groupLabel(bots)}
          </span>
        </Collapsible.Trigger>
        <Collapsible.Content className="typing-group-rows">
          {rows.map((row) => (
            <TeamActivityRow
              key={row.key}
              agentId={row.agentId}
              work={row.work}
              progress={row.progress}
              classifying={row.classifying}
            />
          ))}
        </Collapsible.Content>
      </div>
    </Collapsible.Root>
  )
}

function attemptOutcome(attempt: RunAttempt): string {
  if (attempt.outcome === 'answered') return t('chat.runError.answered')
  return (
    usageLimitText(attempt.error) ??
    attempt.error ??
    (attempt.outcome === 'skipped' ? t('chat.runError.skipped') : t('chat.briefing.failed'))
  )
}

function RunErrorRow({ failure, retry }: { failure: RunFailure; retry: boolean }) {
  const t = useT()
  const { actions } = useContext(ThreadContext)
  const retryFailed = retry ? actions?.retryFailed : undefined
  const attempts = failure.attempts ?? []
  const title = runErrorTitle(failure)
  const detail = usageLimitText(failure.error) === null ? failure.error.trim() : ''
  const hasDetails = attempts.length > 0 || detail !== ''
  const press = useRef<{ x: number; y: number; dragged: boolean } | null>(null)
  return (
    <Collapsible.Root className="run-error" role="group" aria-label={title}>
      <div className="run-error-header">
        <Collapsible.Trigger
          className="run-error-toggle"
          disabled={!hasDetails}
          onPointerDown={(event) => {
            press.current = { x: event.clientX, y: event.clientY, dragged: false }
          }}
          onPointerMove={(event) => {
            const start = press.current
            if (
              start &&
              (Math.abs(event.clientX - start.x) > 3 || Math.abs(event.clientY - start.y) > 3)
            ) {
              start.dragged = true
            }
          }}
          onClick={(event) => {
            if (event.detail === 0) return
            if (press.current?.dragged) {
              event.preventDefault()
              press.current.dragged = false
            }
          }}
        >
          <Icon name="alert" size={14} />
          <span className="run-error-title">{title}</span>
          {hasDetails && <Icon name="chevronRight" size={12} />}
        </Collapsible.Trigger>
        {retryFailed && (
          <div className="run-error-actions">
            <button type="button" className="text-button" onClick={() => retryFailed(failure)}>
              {t('common.retry')}
            </button>
          </div>
        )}
      </div>
      <Collapsible.Content className="run-error-details">
        {attempts.length > 0 ? (
          <ol className="run-error-attempts" aria-label={t('chat.runError.modelsTried')}>
            {attempts.map((attempt, index) => (
              <li key={`${attempt.account}/${attempt.model}/${String(index)}`}>
                <span className="run-error-model">
                  {attempt.accountLabel} · {attempt.model}
                </span>
                <span className="run-error-detail">{attemptOutcome(attempt)}</span>
              </li>
            ))}
          </ol>
        ) : detail ? (
          <p className="run-error-detail">{detail}</p>
        ) : null}
      </Collapsible.Content>
    </Collapsible.Root>
  )
}

const Item = memo(function Item({
  item,
  persistentActions,
  active,
  recent,
  onActivate,
  onExpandWork,
  compactWorkTrace,
}: {
  item: ThreadItem
  persistentActions: boolean
  active: boolean
  recent: boolean
  onActivate(id: string): void
  onExpandWork(header: HTMLButtonElement, automatic?: boolean): void
  compactWorkTrace: boolean
}) {
  const t = useT()
  const { recapTeam } = useContext(ThreadContext)
  switch (item.kind) {
    case 'day-stamp':
      return <div className="day-stamp">{item.label}</div>
    case 'new-divider':
      return (
        <div
          className="new-divider"
          role="separator"
          aria-label={t('chat.thread.newMessages')}
          data-divider="new"
        >
          <span>{t('chat.thread.new')}</span>
        </div>
      )
    case 'system-line':
      if (item.message.soul) return <SoulChangeRow event={item.message.soul} />
      if (item.message.teamMemory)
        return (
          <TeamMemoryRow
            id={item.message.id}
            text={item.message.text}
            event={item.message.teamMemory}
          />
        )
      if (item.message.teamRouting)
        return (
          <TeamRoutingRow
            id={item.message.id}
            text={item.message.text}
            event={item.message.teamRouting}
          />
        )
      if (item.message.teamAnswer)
        return <TeamAnswerRow team={item.message.teamAnswer} forTeam={item.message.teamAnswerFor} />
      if (item.message.route)
        return <HandoffRouteRow id={item.message.id} route={item.message.route} />
      return item.modelChange ? (
        <p className="system-line system-line-model-change">
          <span>
            {item.modelChange === true ? (
              item.message.text
            ) : (
              <ModelChangeText change={item.modelChange} />
            )}
          </span>
        </p>
      ) : (
        <p className="system-line">{systemLineText(item.message)}</p>
      )
    case 'system-event':
      return (
        <SystemEvent
          event={item.event}
          work={item.work}
          at={item.teamBotMessage ? item.message.timestamp : undefined}
          teamBotMessage={item.teamBotMessage}
        />
      )
    case 'routine-quiet':
      return <RoutineQuietLine item={item} />
    case 'no-reply':
      return (
        <p className="no-reply-line" data-message-id={item.message.id}>
          {t('chat.thread.noReply')}
        </p>
      )
    case 'bubble':
      return (
        <Bubble
          message={item.message}
          delivery={item.delivery}
          persistentActions={persistentActions}
          active={active}
          recent={recent}
          onActivate={onActivate}
          speakerAgentId={'speakerAgentId' in item ? item.speakerAgentId : undefined}
          continued={item.continued}
        />
      )
    case 'work':
      return (
        <WorkTrace
          work={item.work}
          workKey={item.key}
          onExpand={onExpandWork}
          compactLive={compactWorkTrace}
        />
      )
    case 'streaming-run':
      return <StreamingRun run={item.run} statusInWork={item.statusInWork} findId={item.key} />
    case 'typing':
      return (
        <TeamActivityRow
          agentId={item.agentId}
          work={item.work}
          progress={item.progress}
          classifying={item.classifying}
        />
      )
    case 'typing-group':
      return <TeamActivityGroup rows={item.rows} />
    case 'run-error':
      return <RunErrorRow failure={item.failure} retry={item.retry} />
    case 'briefing-card':
      return <BriefingCard run={item.run} />
    case 'connect-card':
      return <ConnectCard message={item.message} card={item.card} />
    case 'draft-card':
      return <DraftCard message={item.message} card={item.card} />
    case 'choice-card':
      return <ChoiceCard message={item.message} card={item.card} />
    case 'design-card':
      return (
        <Suspense fallback={null}>
          <DesignCard message={item.message} card={item.card} />
        </Suspense>
      )
    case 'run-card':
      return <RunCard message={item.message} card={item.card} pending={item.pending} />
    case 'secret-card':
      return <SecretCard message={item.message} card={item.card} />
    case 'handoff-card':
      return <HandoffReplyCard message={item.message} />
    case 'voice-call-recap':
      return (
        <Suspense fallback={null}>
          <VoiceCallRecapCard message={item.message} team={recapTeam} />
        </Suspense>
      )
    case 'exchange':
      return <ExchangeRow item={item} />
  }
})

function isLiveThreadItem(item: ThreadItem): boolean {
  if (item.kind === 'streaming-run') return true
  if (item.kind === 'typing' || item.kind === 'typing-group') return true
  if (item.kind === 'work') {
    return (
      item.work.state === 'running' ||
      item.work.subagents.some((subagent) => subagent.state === 'running')
    )
  }
  return false
}

type FinishedRowsProps = {
  rows: ThreadItem[]
  latestReply: ThreadItem | undefined
  activeKey: string | null
  recentKeys: ReadonlySet<string>
  onActivate(id: string): void
  onExpandWork(header: HTMLButtonElement, automatic?: boolean): void
  compactWorkTrace: boolean
}

const FinishedRows = memo(function FinishedRows({
  rows,
  latestReply,
  activeKey,
  recentKeys,
  onActivate,
  onExpandWork,
  compactWorkTrace,
}: FinishedRowsProps) {
  return (
    <>
      {rows.map((item) => (
        <Item
          key={item.key}
          item={item}
          persistentActions={item === latestReply}
          active={focusableId(item) === activeKey}
          recent={recentKeys.has(item.key)}
          onActivate={onActivate}
          onExpandWork={onExpandWork}
          compactWorkTrace={compactWorkTrace}
        />
      ))}
    </>
  )
})

function ModelChangeText({ change }: { change: ModelChange }) {
  const t = useT()
  const template = t(change.before ? 'chat.settings.modelChanged' : 'chat.settings.modelSet')
  return (
    <>
      {template.split(/(\{(?:before|after|model)\})/g).map((part) => {
        const model =
          part === '{before}'
            ? change.before
            : part === '{after}' || part === '{model}'
              ? change.after
              : null
        if (!model) return part
        return (
          <span className="system-line-model-name" key={part}>
            {model.provider && <ProviderMark id={providerMarkId(model.provider)} size={12} />}
            {model.name}
          </span>
        )
      })}
      .
    </>
  )
}

function typingRows(item: ThreadItem): TypingRow[] {
  if (item.kind === 'typing') return [item]
  if (item.kind === 'typing-group') return item.rows
  return []
}

function tailSignature(items: ThreadItem[]): string {
  const last = items.at(-1)
  const incoming = items.findLast((item) => incomingId(item) !== null)
  const work = items.findLast((item) => item.kind === 'work')
  const draft = last?.kind === 'streaming-run' ? last.run.draft.length : 0
  const steps =
    work?.kind === 'work'
      ? work.work.steps.length + work.work.subagents.length + (work.work.progressNotes?.length ?? 0)
      : 0
  const card = last?.kind === 'briefing-card' ? last.run.output.text.length : 0
  const reply = last?.kind === 'handoff-card' ? last.message.text.length : 0
  const typing = items
    .flatMap(typingRows)
    .map(
      (row) =>
        `${row.key}:${row.work ? row.work.steps.length + row.work.subagents.length : 0}:${row.progress ?? ''}:${row.classifying === true ? 'c' : ''}`,
    )
    .join(',')
  return `${last?.key}:${draft}:${steps}:${card}:${reply}:${incoming?.key}:${typing}`
}

function focusableId(item: ThreadItem): string | null {
  if (item.kind === 'bubble') return item.message.id
  if (item.kind === 'briefing-card') return item.run.id
  if (item.kind === 'handoff-card') return item.message.id
  return null
}

function incomingId(item: ThreadItem): string | null {
  if (item.kind === 'bubble' && item.message.role === 'user') return null
  return focusableId(item)
}

function incomingIds(items: ThreadItem[]): string[] {
  return items.flatMap((item) => {
    const id = incomingId(item)
    return id ? [id] : []
  })
}

type ScrollCue = {
  label: string
  count: number | null
  dot: boolean
}

function scrollCue(unseen: number, hasNew: boolean, typing: boolean): ScrollCue {
  if (typing) return { label: t('chat.thread.scrollToBottom'), count: null, dot: hasNew }
  if (unseen > 0) {
    return {
      label: t('chat.thread.scrollToBottomCount', { count: unseen }),
      count: unseen,
      dot: false,
    }
  }
  if (hasNew) return { label: t('chat.thread.scrollToBottomNew'), count: null, dot: true }
  return { label: t('chat.thread.scrollToBottom'), count: null, dot: false }
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

const NON_CHAT_SURFACE_SELECTOR = [
  '.workspace-pane[data-kind]:not([data-kind="chat"])',
  '.file-pdf',
  '.file-pane',
  '.runs-terminal',
  '.session-terminal',
  '.browser-view',
  '.artifact-pane',
].join(', ')

function chatPaneOwnsShortcut(root: HTMLElement, doc: Document): boolean {
  const active = doc.activeElement instanceof Element ? doc.activeElement : null
  if (active?.closest(NON_CHAT_SURFACE_SELECTOR)) return false
  if (active && isNonComposerInput(active) && !root.contains(active)) return false
  const pane = root.closest<HTMLElement>('.workspace-pane')
  if (pane) {
    const activePane = active?.closest('.workspace-pane') ?? null
    if (activePane && activePane !== pane) return false
    if (active && pane.contains(active)) return true
    return pane.dataset.focused !== undefined
  }
  if (active && root.contains(active)) return true
  return !active || active === doc.body || active === doc.documentElement
}

function escapedSelectorValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value)
  return value.replace(/["\\]/g, '\\$&')
}

const FLASH_MS = 1600

function maxScrollTop(element: HTMLElement): number {
  return Math.max(0, element.scrollHeight - element.clientHeight)
}

function edgeFadeOpacity(distance: number): string {
  const progress = Math.min(1, Math.max(0, distance / THREAD_EDGE_FADE_SCROLL_DISTANCE))
  return String(progress * progress * (3 - 2 * progress))
}

function updateThreadEdgeFades(element: HTMLElement): void {
  const frame = element.parentElement
  if (!frame) return
  const top = element.scrollTop
  const topFade = edgeFadeOpacity(top)
  if (frame.style.getPropertyValue('--thread-top-fade-opacity') !== topFade)
    frame.style.setProperty('--thread-top-fade-opacity', topFade)
  const bottomFade = edgeFadeOpacity(maxScrollTop(element) - top)
  if (frame.style.getPropertyValue('--thread-bottom-fade-opacity') !== bottomFade)
    frame.style.setProperty('--thread-bottom-fade-opacity', bottomFade)
}

function useStable<T>(next: T, reuse: (previous: T, value: T) => T): T {
  const [state, setState] = useState<{ prev: T; value: T }>(() => ({ prev: next, value: next }))
  if (state.prev !== next) {
    const value = reuse(state.value, next)
    setState({ prev: next, value })
    return value
  }
  return state.value
}

function isAtBottom(element: HTMLElement): boolean {
  return isAtTrueBottom({
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  })
}

function pastJumpDistance(element: HTMLElement): boolean {
  return isPastJumpDistance({
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  })
}

function isScrollerVisible(element: HTMLElement): boolean {
  if (!element.isConnected) return false
  if (typeof element.checkVisibility === 'function') {
    if (
      !element.checkVisibility({
        contentVisibilityAuto: true,
        visibilityProperty: true,
        opacityProperty: false,
      })
    )
      return false
    return element.clientHeight > 0 && element.clientWidth > 0
  }
  if (element.clientHeight <= 0 || element.scrollHeight <= 0) return false
  let current: HTMLElement | null = element
  while (current) {
    if (
      current.hidden ||
      current.dataset.concealed !== undefined ||
      current.dataset.tabHidden !== undefined
    )
      return false
    const style = getComputedStyle(current)
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.contentVisibility === 'hidden'
    ) {
      return false
    }
    current = current.parentElement
  }
  return true
}

const FIRST_CHUNK_ROWS = 16

function messageElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-message-id]'))
}

type ScrollTopTracker = { current: number }

const SCROLL_SETTLE_RETRIES = 4
const SCROLL_SETTLE_FALLBACKS = 1
const SCROLL_SETTLE_FALLBACK_MS = 120

function scrollToBottom(
  element: HTMLElement,
  programmatic: ProgrammaticScroll,
  behavior: ScrollBehavior = 'auto',
  lastScrollTop?: ScrollTopTracker,
) {
  if (programmatic.animatingToBottom) return
  cancelProgrammaticScroll(programmatic)
  const generation = ++programmatic.generation
  programmatic.ignore = true
  const write = (top: number) => {
    element.scrollTop = top
    if (lastScrollTop) lastScrollTop.current = top
  }

  if (behavior !== 'smooth') {
    let frame = 0
    let timer = 0
    const cleanup = () => {
      if (frame) cancelAnimationFrame(frame)
      if (timer) window.clearTimeout(timer)
      frame = 0
      timer = 0
    }
    setProgrammaticCancel(programmatic, cleanup)
    const finish = () => {
      cleanup()
      clearProgrammaticCancel(programmatic, cleanup)
      if (programmatic.generation === generation) programmatic.ignore = false
    }
    let lastMax = maxScrollTop(element)
    let retries = SCROLL_SETTLE_RETRIES
    let fallbacks = SCROLL_SETTLE_FALLBACKS
    const settle = () => {
      frame = 0
      if (programmatic.generation !== generation) return
      const target = maxScrollTop(element)
      if (!isAtBottom(element) || target !== lastMax) {
        lastMax = target
        write(target)
      }
      frame = requestAnimationFrame(release)
    }
    const startAttempt = () => {
      retries = SCROLL_SETTLE_RETRIES
      lastMax = maxScrollTop(element)
      write(lastMax)
      frame = requestAnimationFrame(settle)
    }
    const release = () => {
      frame = 0
      if (programmatic.generation !== generation) return
      const target = maxScrollTop(element)
      if (isAtBottom(element) && target === lastMax) {
        finish()
        return
      }
      if (retries > 0) {
        retries -= 1
        settle()
        return
      }
      if (!isAtBottom(element) && fallbacks > 0 && element.isConnected) {
        fallbacks -= 1
        timer = window.setTimeout(() => {
          timer = 0
          if (programmatic.generation !== generation) return
          if (element.isConnected && !isAtBottom(element)) {
            startAttempt()
            return
          }
          finish()
        }, SCROLL_SETTLE_FALLBACK_MS)
        return
      }
      finish()
    }
    startAttempt()
    return
  }

  programmatic.animatingToBottom = true
  let frame = 0
  const cleanup = () => {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
  }
  setProgrammaticCancel(programmatic, cleanup)
  let position = element.scrollTop
  let previousTime: number | null = null
  let startedAt: number | null = null
  const advance = (time: number) => {
    frame = 0
    if (programmatic.generation !== generation) return
    if (!element.isConnected) {
      clearProgrammaticCancel(programmatic, cleanup)
      cancelProgrammaticScroll(programmatic)
      return
    }
    const target = maxScrollTop(element)
    if (target - position <= 1) {
      write(target)
      clearProgrammaticCancel(programmatic, cleanup)
      cancelProgrammaticScroll(programmatic)
      return
    }
    startedAt ??= time - 16
    const elapsed = Math.min(32, time - (previousTime ?? startedAt))
    const ramp = Math.min(1, (time - startedAt) / 64)
    previousTime = time
    position += (target - position) * (1 - Math.exp((-elapsed * ramp) / 78))
    write(position)
    frame = requestAnimationFrame(advance)
  }
  frame = requestAnimationFrame(advance)
}

function isTallRunningWork(element: HTMLElement): boolean {
  const last = element.querySelector('.thread')?.lastElementChild
  if (!(last instanceof HTMLElement) || !last.classList.contains('work')) return false
  if (last.dataset.run !== 'running') return false
  const rect = last.getBoundingClientRect()
  const height = rect.height > 0 ? rect.height : last.offsetHeight
  return height > 0 && height >= element.clientHeight
}

function keepLatestRowVisible(
  element: HTMLElement,
  programmatic: ProgrammaticScroll,
  lastScrollTop: ScrollTopTracker,
  hold: { current: boolean },
): boolean {
  const last = element.querySelector('.thread')?.lastElementChild
  if (!(last instanceof HTMLElement)) {
    hold.current = false
    if (!isAtBottom(element)) scrollToBottom(element, programmatic, 'auto', lastScrollTop)
    return false
  }
  const scrollerBox = element.getBoundingClientRect()
  const rect = last.getBoundingClientRect()
  const measured = rect.height > 0
  const height = measured ? rect.height : last.offsetHeight
  if (height <= 0) {
    hold.current = false
    if (!isAtBottom(element)) scrollToBottom(element, programmatic, 'auto', lastScrollTop)
    return false
  }
  const top = measured ? rect.top - scrollerBox.top + element.scrollTop : last.offsetTop
  const bottom = top + height
  const current = element.scrollTop
  const max = maxScrollTop(element)
  let target = Math.max(current, bottom - element.clientHeight)
  if (top >= current) target = Math.min(target, top)
  if (top >= max) target = Math.max(target, max)
  target = Math.min(target, max)
  if (target <= current) {
    hold.current = false
    return false
  }

  cancelProgrammaticScroll(programmatic)
  const generation = ++programmatic.generation
  programmatic.ignore = true
  hold.current = true
  let timer = window.setTimeout(release, 120)
  const onScroll = () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(release, 60)
  }
  const cleanup = () => {
    window.clearTimeout(timer)
    element.removeEventListener('scroll', onScroll)
    hold.current = false
  }
  setProgrammaticCancel(programmatic, cleanup)
  function release() {
    window.clearTimeout(timer)
    element.removeEventListener('scroll', onScroll)
    if (programmatic.generation !== generation) return
    programmatic.ignore = false
    clearProgrammaticCancel(programmatic, cleanup)
    if (element.isConnected) {
      keepLatestRowVisible(element, programmatic, lastScrollTop, hold)
    } else {
      hold.current = false
    }
  }
  element.addEventListener('scroll', onScroll)
  element.scrollTop = target
  lastScrollTop.current = target
  return true
}

function scrollAfterCommit(
  programmatic: ProgrammaticScroll,
  commit: () => HTMLElement | null,
  behavior: ScrollBehavior,
  lastScrollTop: ScrollTopTracker,
) {
  cancelProgrammaticScroll(programmatic)
  programmatic.ignore = true
  const element = commit()
  if (!element) {
    programmatic.ignore = false
    return
  }
  scrollToBottom(element, programmatic, behavior, lastScrollTop)
}

function focusMessage(
  element: HTMLElement,
  options: { preventScroll?: boolean; keyboard: boolean },
): void {
  element.focus({
    preventScroll: options.preventScroll ?? false,
    focusVisible: options.keyboard,
  })
}

export function Thread({
  items: latestItems,
  pinLatestReplyActions = false,
  label,
  actions = null,
  compactDirectActions = false,
  teamThread = false,
  compactWorkTrace = false,
  recapTeam,
  mentionMembers = EMPTY_MENTION_MEMBERS,
  mentionTeams = EMPTY_MENTION_MEMBERS,
  onOpenMention,
  onFollowingChange,
  older = 'hidden',
  onLoadOlder,
  visible = true,
  header = null,
  footer = null,
  reveal = null,
  revealHighlight = null,
  onRevealed,
  chatFind = false,
  conversationKey,
  commentsEnabled = false,
  onAddComment,
  commentCount,
}: {
  items: ThreadItem[]
  pinLatestReplyActions?: boolean
  label: string
  actions?: MessageActions | null
  compactDirectActions?: boolean
  teamThread?: boolean
  compactWorkTrace?: boolean
  recapTeam?: VoiceCallRecapTeam
  mentionMembers?: readonly TeamMemberName[]
  mentionTeams?: readonly TeamMemberName[]
  onOpenMention?(target: MentionTarget): void
  onFollowingChange?(following: boolean): void
  older?: OlderStatus
  onLoadOlder?(): void
  visible?: boolean
  header?: ReactNode
  footer?: ReactNode
  reveal?: string | null
  revealHighlight?: JumpHighlight | null
  onRevealed?(id: string): void
  chatFind?: boolean
  conversationKey?: string
  commentsEnabled?: boolean
  onAddComment?: (comment: CommentRef) => void
  commentCount?(): number
}) {
  useT()
  const { platform } = useAssistant()
  const [heldItems, setHeldItems] = useState<ThreadItem[] | null>(null)
  const items = useStable(heldItems ?? latestItems, reuseItems)
  const latestReply = useMemo(
    () =>
      pinLatestReplyActions
        ? items.findLast(
            (item) =>
              item.kind === 'bubble' &&
              item.delivery.state === 'delivered' &&
              (item.message.role === 'assistant' || (teamThread && item.message.role === 'user')) &&
              !item.message.progressNote &&
              !item.message.error &&
              !item.message.failure &&
              (item.message.text.trim() !== '' ||
                item.message.attachments.length > 0 ||
                (item.message.comments?.length ?? 0) > 0),
          )
        : undefined,
    [items, pinLatestReplyActions, teamThread],
  )
  const itemsRef = useRef<ThreadItem[]>(items)
  const scroller = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef<StickState>(initialStick)
  const aliveRef = useRef(true)
  const latestConversationKey = useRef(conversationKey)
  const menuHold = useRef({
    owners: new Set<string>(),
    resume: false,
    conversation: conversationKey,
    pendingResume: null as string | null | undefined,
    pendingWindow: null as ReturnType<typeof tailWindow> | null,
    scrollTop: 0,
    padding: 0,
  })
  const programmaticScroll = useRef<ProgrammaticScroll>(createProgrammaticScroll())
  const lastScrollTopRef = useRef(0)
  const lastScrollerHeightRef = useRef(0)
  const lastScrollHeightRef = useRef(0)
  const workHoldRef = useRef(false)
  const placedRef = useRef(false)
  const wasVisibleRef = useRef(false)
  const scrollerVisibleRef = useRef(false)
  const visibleRef = useRef(visible)
  const topEdge = useRef({
    first: null as string | null,
    last: null as string | null,
    scrollHeight: 0,
    scrollTop: 0,
  })
  const anchorRef = useRef<RowAnchor | null>(null)
  const pointerY = useRef<number | null>(null)
  const lastUserScroll = useRef(0)
  const olderLock = useRef(false)
  const olderBurst = useRef(0)
  const findOpenRef = useRef(false)
  const olderRef = useRef(older)
  const onLoadOlderRef = useRef(onLoadOlder)
  const [mountWindow, setMountWindow] = useState<MountWindow | null>(() =>
    latestItems.length > 0 ? initialWindow(latestItems) : null,
  )
  const windowRef = useRef(mountWindow)
  const range = useMemo(() => mountedRange(items, mountWindow), [items, mountWindow])
  const rangeRef = useRef(range)
  const rows = useMemo(() => items.slice(range.start, range.end), [items, range.start, range.end])
  const recentKeys = useMemo(() => {
    const keys = new Set<string>()
    let count = 0
    for (let at = rows.length - 1; at >= 0 && count < 24; at -= 1) {
      const item = rows[at]
      if (item?.kind !== 'bubble') continue
      keys.add(item.key)
      count += 1
    }
    return keys
  }, [rows])
  const rowsRef = useRef(rows)
  const anchorStale = useRef(false)
  const rememberAnchor = useCallback((element: HTMLElement, row?: HTMLElement) => {
    if (!row && stickRef.current.following) {
      anchorStale.current = true
      return
    }
    topEdge.current.scrollTop = element.scrollTop
    topEdge.current.scrollHeight = element.scrollHeight
    const next = row ? measureRow(element, row) : captureAnchor(element, pointerY.current)
    if (next) anchorRef.current = next
    anchorStale.current = false
  }, [])
  const holdReadingPosition = useCallback(
    (element: HTMLElement, allowGrowthFallback: boolean) => {
      const programmatic = programmaticScroll.current
      cancelProgrammaticScroll(programmatic)
      programmatic.ignore = true
      const generation = programmatic.generation
      workHoldRef.current = false
      const next = correctionFor(element, topEdge.current, anchorRef.current, allowGrowthFallback)
      if (next !== null) {
        element.scrollTop = next
        lastScrollTopRef.current = next
      }
      rememberAnchor(element)
      let frame = 0
      const cleanup = () => {
        if (frame) cancelAnimationFrame(frame)
        frame = 0
      }
      setProgrammaticCancel(programmatic, cleanup)
      frame = requestAnimationFrame(() => {
        frame = 0
        clearProgrammaticCancel(programmatic, cleanup)
        if (programmatic.generation === generation) {
          programmatic.ignore = false
        }
      })
    },
    [rememberAnchor],
  )
  const chunkRows = useRef(FIRST_CHUNK_ROWS)
  const commitWindow = useCallback((next: MountWindow) => {
    windowRef.current = next
    flushSync(() => setMountWindow(next))
  }, [])
  const scrollThreadToBottom = useCallback(
    (element: HTMLElement, behavior: ScrollBehavior = 'auto') => {
      workHoldRef.current = false
      scrollToBottom(element, programmaticScroll.current, behavior, lastScrollTopRef)
    },
    [],
  )
  const mountAtEdge = useCallback((): boolean => {
    const element = scroller.current
    if (!element || !visibleRef.current || !scrollerVisibleRef.current) return false
    const all = itemsRef.current
    if (all.length === 0) return false
    const current = mountedRange(all, windowRef.current)
    const following = stickRef.current.following
    const nearTop = element.scrollTop <= Math.max(NEAR_TOP_PX, element.clientHeight)
    if (current.start > 0 && nearTop) {
      if (following) {
        const room = MAX_MOUNTED_ROWS - (current.end - current.start)
        if (room <= 0) return false
        const mounting = Math.min(chunkRows.current, room)
        const started = performance.now()
        const nextStart = Math.max(0, current.start - mounting)
        const next: MountWindow = {
          startKey: nextStart > 0 ? (all[nextStart]?.key ?? null) : null,
          endKey: null,
        }
        commitWindow(next)
        chunkRows.current = nextChunkRows(mounting, performance.now() - started)
        scrollThreadToBottom(element)
        return true
      }
      const started = performance.now()
      const mounting = chunkRows.current
      commitWindow(olderWindow(all, windowRef.current, mounting))
      chunkRows.current = nextChunkRows(mounting, performance.now() - started)
      return true
    }
    const nearBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight <=
      Math.max(STICK_THRESHOLD_PX, element.clientHeight)
    if (current.end < all.length && nearBottom) {
      const started = performance.now()
      const mounting = chunkRows.current
      commitWindow(newerWindow(all, windowRef.current, mounting))
      chunkRows.current = nextChunkRows(mounting, performance.now() - started)
      return true
    }
    return false
  }, [commitWindow, scrollThreadToBottom])
  const touchStartY = useRef<number | null>(null)
  const lastUserId = useRef<string | null>(null)
  const lastTailRef = useRef<string | null>(null)
  const seenIds = useRef(new Set<string>())
  const [stick, setStick] = useState(initialStick)
  const [menuPinned, setMenuPinned] = useState(false)
  const [menuResumeTick, setMenuResumeTick] = useState(0)
  const [pastJump, setPastJump] = useState(false)
  const [edgeTick, setEdgeTick] = useState(0)
  const edgeWanted = useRef(false)
  const pendingSendScroll = useRef(false)
  const completeMarked = useRef(false)
  const noteJumpDistance = useCallback((element: HTMLElement) => {
    const past = pastJumpDistance(element)
    setPastJump((current) => (current === past ? current : past))
  }, [])
  const applyStick = useCallback(
    (event: StickEvent) => {
      const next = reduceStick(stickRef.current, event)
      const prev = stickRef.current
      if (
        next.following === prev.following &&
        next.hasNew === prev.hasNew &&
        next.unseen === prev.unseen
      ) {
        return
      }
      stickRef.current = next
      if (prev.following && !next.following && anchorStale.current && scroller.current) {
        rememberAnchor(scroller.current)
      }
      setStick(next)
    },
    [rememberAnchor],
  )
  const holdWorkExpansion = useCallback(
    (header: HTMLButtonElement, automatic = false) => {
      if (automatic && stickRef.current.following) return
      const element = scroller.current
      const row = header.closest<HTMLElement>('.work')
      if (!element || !row || !visibleRef.current) return
      const viewport = element.getBoundingClientRect()
      const bounds = header.getBoundingClientRect()
      const top = Math.max(viewport.top, bounds.top)
      const bottom = Math.min(viewport.bottom, bounds.bottom)
      if (top >= bottom) return
      cancelProgrammaticScroll(programmaticScroll.current)
      workHoldRef.current = false
      pointerY.current = (top + bottom) / 2
      rememberAnchor(element, row)
      applyStick({ type: 'user-scroll-away' })
    },
    [applyStick, rememberAnchor],
  )
  const openMessageMenu = useCallback(
    (messageId: string) => {
      const hold = menuHold.current
      if (hold.owners.has(messageId)) return
      hold.owners.add(messageId)
      if (hold.owners.size > 1) return
      hold.conversation = latestConversationKey.current
      hold.pendingResume = null
      hold.pendingWindow = null
      hold.scrollTop = scroller.current?.scrollTop ?? 0
      hold.padding = 0
      hold.resume = stickRef.current.following
      if (hold.resume) {
        cancelProgrammaticScroll(programmaticScroll.current)
        applyStick({ type: 'user-scroll-away' })
      }
      setMenuPinned(true)
    },
    [applyStick],
  )
  const closeMessageMenu = useCallback((messageId: string) => {
    const hold = menuHold.current
    if (!hold.owners.delete(messageId)) return
    if (hold.owners.size > 0) return
    const resume = hold.resume
    hold.resume = false
    if (!aliveRef.current) return
    setMenuPinned(false)
    if (!resume) return
    hold.pendingResume = hold.conversation
    setMenuResumeTick((tick) => tick + 1)
  }, [])
  const keepMenuHoldScroll = useCallback((element: HTMLElement) => {
    const hold = menuHold.current
    if (hold.owners.size === 0 || !hold.resume) return false
    const content = contentRef.current
    if (!content) return false
    const baseHeight = element.scrollHeight - hold.padding
    const needed = Math.max(0, Math.ceil(hold.scrollTop + element.clientHeight - baseHeight))
    if (needed !== hold.padding) {
      hold.padding = needed
      content.style.paddingBottom = needed > 0 ? `calc(var(--space-8) + ${needed}px)` : ''
    }
    if (Math.abs(element.scrollTop - hold.scrollTop) < 1) return true
    if (maxScrollTop(element) < hold.scrollTop) return true
    const programmatic = programmaticScroll.current
    const generation = programmatic.generation
    programmatic.ignore = true
    element.scrollTop = hold.scrollTop
    lastScrollTopRef.current = hold.scrollTop
    let frame = 0
    const cleanup = () => {
      if (frame) cancelAnimationFrame(frame)
      frame = 0
    }
    setProgrammaticCancel(programmatic, cleanup)
    frame = requestAnimationFrame(() => {
      frame = 0
      clearProgrammaticCancel(programmatic, cleanup)
      if (programmatic.generation === generation) {
        programmatic.ignore = false
      }
    })
    return true
  }, [])
  useLayoutEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])
  useLayoutEffect(() => {
    const element = scroller.current
    const content = contentRef.current
    const hold = menuHold.current
    if (!element || !content) return
    if (!menuPinned) {
      content.style.marginTop = ''
      content.style.paddingBottom = ''
      hold.padding = 0
      return
    }
    const offset =
      content.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop
    content.style.marginTop = `${offset}px`
    content.style.paddingBottom = ''
    hold.padding = 0
    return () => {
      content.style.marginTop = ''
      content.style.paddingBottom = ''
      hold.padding = 0
    }
  }, [menuPinned])
  useLayoutEffect(() => {
    const previous = latestConversationKey.current
    latestConversationKey.current = conversationKey
    if (previous === conversationKey) return
    const hold = menuHold.current
    if (hold.owners.size === 0 && hold.pendingResume === null) return
    const resume = hold.resume || hold.pendingResume !== null
    const next = tailWindow(items)
    hold.owners.clear()
    hold.resume = false
    hold.pendingResume = null
    hold.pendingWindow = null
    setMenuPinned(false)
    if (!resume) return
    windowRef.current = next
    hold.pendingWindow = next
    hold.pendingResume = conversationKey
    setMountWindow(next)
    setMenuResumeTick((tick) => tick + 1)
  }, [conversationKey, items])
  useLayoutEffect(() => {
    if (menuResumeTick === 0) return
    const hold = menuHold.current
    if (hold.pendingResume === null) return
    const resumeConversation = hold.pendingResume
    hold.pendingResume = null
    if (resumeConversation !== conversationKey) return
    const element = scroller.current
    if (!element || !element.isConnected) return
    if (!visibleRef.current || !scrollerVisibleRef.current) return
    const next = hold.pendingWindow ?? tailWindow(itemsRef.current)
    hold.pendingWindow = null
    windowRef.current = next
    setMountWindow(next)
    applyStick({ type: 'jump-to-latest' })
    workHoldRef.current = false
    scrollThreadToBottom(element)
  }, [menuResumeTick, conversationKey, applyStick, scrollThreadToBottom])
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element || !placedRef.current) return
    keepMenuHoldScroll(element)
  })
  const requestOlder = useCallback(() => {
    if (findOpenRef.current) return
    if (!placedRef.current || !visibleRef.current || !scrollerVisibleRef.current) return
    if (olderRef.current !== 'more' || rangeRef.current.start > 0) return
    if (olderLock.current || olderBurst.current >= 8 || !onLoadOlderRef.current) return
    const element = scroller.current
    if (!element) return
    if (element.scrollTop > NEAR_TOP_PX) {
      olderBurst.current = 0
      olderLock.current = false
      return
    }
    olderLock.current = true
    olderBurst.current += 1
    onLoadOlderRef.current()
  }, [])

  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findActiveKey, setFindActiveKey] = useState<string | null>(null)
  const [findWindow, setFindWindow] = useState(FIND_WINDOW_SIZE)
  const [findFocusTick, setFindFocusTick] = useState(0)
  const [findOwner] = useState(nextChatFindOwner)
  const findResumeFollow = useRef(false)
  const findPreviousFocus = useRef<HTMLElement | null>(null)
  const findLastJump = useRef<string | null>(null)
  const findPendingScroll = useRef<string | null>(null)
  const findEntries = useMemo(() => collectFindEntries(items), [items])
  const findMessages = useMemo(
    () => findWindowMessages(findEntries, findWindow),
    [findEntries, findWindow],
  )
  const findMatches = useMemo(
    () => (findQuery ? buildFindMatches(findMessages, findQuery) : []),
    [findMessages, findQuery],
  )
  const findActiveIndex =
    findMatches.length === 0
      ? -1
      : findActiveKey === null
        ? 0
        : Math.max(
            0,
            findMatches.findIndex((match) => match.key === findActiveKey),
          )
  const findActiveMatch = findActiveIndex >= 0 ? (findMatches[findActiveIndex] ?? null) : null
  const findActiveKeyResolved = findActiveMatch?.key ?? null
  const findHasOlder = older === 'more' || older === 'loading' || findEntries.length > findWindow
  const findAtHistoryStart = older === 'start' && findWindow >= findEntries.length
  const findStatus = !findQuery
    ? ''
    : findMatches.length === 0
      ? findAtHistoryStart
        ? t('chat.find.noMatchesConversation')
        : t('chat.find.noMatches')
      : findMatches.length === 1
        ? t('chat.find.oneMatch')
        : t('chat.find.position', {
            current: findActiveIndex + 1,
            total: findMatches.length,
          })

  const openFind = useCallback(() => {
    if (!findOpenRef.current) {
      workHoldRef.current = false
      cancelProgrammaticScroll(programmaticScroll.current)
      findResumeFollow.current = stickRef.current.following
      findPreviousFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null
      findOpenRef.current = true
      findLastJump.current = null
      setFindWindow(FIND_WINDOW_SIZE)
      setFindQuery('')
      setFindActiveKey(null)
      setFindOpen(true)
      applyStick({ type: 'user-scroll-away' })
    }
    setFindFocusTick((tick) => tick + 1)
  }, [applyStick])
  const closeFind = useCallback(
    (restoreFocus: boolean) => {
      if (!findOpenRef.current) {
        if (!restoreFocus) findPreviousFocus.current = null
        return
      }
      findOpenRef.current = false
      setFindOpen(false)
      setFindQuery('')
      setFindActiveKey(null)
      setFindWindow(FIND_WINDOW_SIZE)
      findLastJump.current = null
      if (findResumeFollow.current) {
        findResumeFollow.current = false
        const next = tailWindow(itemsRef.current)
        windowRef.current = next
        const element = scroller.current
        flushSync(() => {
          setMountWindow(next)
          applyStick({ type: 'jump-to-latest' })
        })
        if (element && visibleRef.current && scrollerVisibleRef.current) {
          scrollThreadToBottom(element)
        }
      }
      if (restoreFocus) {
        const previous = findPreviousFocus.current
        findPreviousFocus.current = null
        if (previous?.isConnected) previous.focus({ preventScroll: true })
      } else {
        findPreviousFocus.current = null
      }
    },
    [applyStick, scrollThreadToBottom],
  )
  const changeFindQuery = useCallback(
    (query: string) => {
      setFindQuery(query)
      const nextMatches = query ? buildFindMatches(findMessages, query) : []
      setFindActiveKey(nextMatches[0]?.key ?? null)
      findLastJump.current = null
    },
    [findMessages],
  )
  const stepFind = useCallback(
    (step: 1 | -1) => {
      if (findMatches.length === 0) return
      const current = findActiveIndex < 0 ? 0 : findActiveIndex
      const next = (current + step + findMatches.length) % findMatches.length
      const match = findMatches[next]
      if (match) setFindActiveKey(match.key)
    },
    [findActiveIndex, findMatches],
  )
  const searchOlder = useCallback(() => {
    setFindWindow((value) => value + FIND_WINDOW_STEP)
    if (olderRef.current === 'more') onLoadOlderRef.current?.()
  }, [])
  const scrollToFindElement = useCallback((match: FindMatch): boolean => {
    const messageId = escapedSelectorValue(match.messageId)
    const itemKey = escapedSelectorValue(match.itemKey)
    const target = scroller.current?.querySelector<HTMLElement>(
      `[data-message-id="${messageId}"], [data-find-id="${itemKey}"]`,
    )
    if (!target) return false
    const reduce = prefersReducedMotion()
    target.scrollIntoView?.({ block: 'center', behavior: reduce ? 'auto' : 'smooth' })
    return true
  }, [])

  useEffect(() => {
    if (!chatFind || !findOpen || !findActiveMatch) return
    const jump = `${findQuery}\u0000${findActiveMatch.key}`
    if (findLastJump.current === jump) return
    findLastJump.current = jump
    applyStick({ type: 'user-scroll-away' })
    const all = itemsRef.current
    const index = all.findIndex((item) => item.key === findActiveMatch.itemKey)
    const current = mountedRange(all, windowRef.current)
    if (index >= 0 && (index < current.start || index >= current.end)) {
      const next = windowForRow(all, findActiveMatch.itemKey)
      if (next) {
        findPendingScroll.current = jump
        windowRef.current = next
        setMountWindow(next)
        return
      }
    }
    findPendingScroll.current = null
    scrollToFindElement(findActiveMatch)
  }, [chatFind, findOpen, findActiveMatch, findQuery, applyStick, scrollToFindElement])

  useEffect(() => {
    if (!chatFind || !findOpen || !findActiveMatch) return
    const pending = findPendingScroll.current
    if (pending === null) return
    if (pending !== `${findQuery}\u0000${findActiveMatch.key}`) return
    if (!scrollToFindElement(findActiveMatch)) return
    findPendingScroll.current = null
  }, [chatFind, findOpen, rows, findActiveMatch, findQuery, scrollToFindElement])

  useLayoutEffect(() => {
    if (!chatFind || !findOpen || !findQuery) return
    const root = scroller.current
    if (!root) return
    return applyChatFindHighlights({
      owner: findOwner,
      doc: document,
      root,
      query: findQuery,
      matches: findMatches,
      activeKey: findActiveKeyResolved,
    })
  }, [chatFind, findOpen, findQuery, findMatches, findActiveKeyResolved, rows, findOwner])

  useEffect(() => {
    if (!chatFind) return
    const doc = document
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposing(event)) return
      const root = scroller.current?.closest<HTMLElement>('.conversation') ?? scroller.current
      if (!root) return
      if (
        findOpenRef.current &&
        event.key === 'Escape' &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        if (hasBlockingOverlay(doc)) return
        const active = doc.activeElement
        const targetInChat =
          !(event.target instanceof Node) ||
          event.target === doc.body ||
          event.target === doc.documentElement ||
          root.contains(event.target)
        const activeInChat =
          !(active instanceof Node) || active === doc.body || root.contains(active)
        if (!targetInChat && !activeInChat) return
        closeFind(true)
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }
      if (!matchFindShortcut(event, platform)) return
      if (hasBlockingOverlay(doc)) return
      if (!chatPaneOwnsShortcut(root, doc)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      openFind()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [chatFind, platform, openFind, closeFind])

  const conversationKeyRef = useRef(conversationKey)
  useLayoutEffect(() => {
    if (conversationKeyRef.current === conversationKey) return
    workHoldRef.current = false
    cancelProgrammaticScroll(programmaticScroll.current)
  }, [conversationKey])
  useEffect(() => {
    if (conversationKeyRef.current === conversationKey) return
    conversationKeyRef.current = conversationKey
    if (!findOpenRef.current) return
    findOpenRef.current = false
    findResumeFollow.current = false
    findPreviousFocus.current = null
    findLastJump.current = null
    setFindOpen(false)
    setFindQuery('')
    setFindActiveKey(null)
    setFindWindow(FIND_WINDOW_SIZE)
  }, [conversationKey])

  const liveAt = rows.findIndex(isLiveThreadItem)
  const finishedRows = useStable(
    useMemo(() => (liveAt === -1 ? rows : rows.slice(0, liveAt)), [rows, liveAt]),
    reuseList,
  )
  const liveRows = liveAt === -1 ? [] : rows.slice(liveAt)
  const answeredChoiceIds = useMemo(() => {
    const ids = new Set<string>()
    for (const item of items) {
      if (item.kind === 'choice-card' && item.card.answer !== null) ids.add(item.message.id)
    }
    return ids
  }, [items])

  const tail = tailSignature(items)
  const tailRef = useRef(tail)
  const userMessageId = trailingUserSendId(items)
  const placeOnShow = useCallback(
    (element: HTMLElement) => {
      cancelProgrammaticScroll(programmaticScroll.current)
      lastScrollerHeightRef.current = element.clientHeight
      lastScrollHeightRef.current = element.scrollHeight
      if (rangeRef.current.end < itemsRef.current.length) {
        const next = tailWindow(itemsRef.current)
        windowRef.current = next
        setMountWindow(next)
        pendingSendScroll.current = true
      }
      scrollThreadToBottom(element)
      applyStick({ type: 'opened' })
      lastUserId.current = trailingUserSendId(itemsRef.current)
      seenIds.current = new Set(incomingIds(itemsRef.current))
      lastTailRef.current = tailRef.current
      topEdge.current.first = rowsRef.current[0]?.key ?? null
      topEdge.current.last = rowsRef.current.at(-1)?.key ?? null
      rememberAnchor(element)
      updateThreadEdgeFades(element)
      requestOlder()
    },
    [applyStick, rememberAnchor, requestOlder, scrollThreadToBottom],
  )
  const syncVisibility = useCallback(
    (force = false) => {
      const element = scroller.current
      if (!element) return
      const showing = visibleRef.current && isScrollerVisible(element)
      scrollerVisibleRef.current = showing
      if (!showing) {
        wasVisibleRef.current = false
        workHoldRef.current = false
        cancelProgrammaticScroll(programmaticScroll.current)
        return
      }
      if (rowsRef.current.length === 0) return
      if (!placedRef.current || !wasVisibleRef.current || force) {
        placedRef.current = true
        wasVisibleRef.current = true
        placeOnShow(element)
      }
    },
    [placeOnShow],
  )
  const [activeId, setActiveId] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const nextIds = useMemo(
    () =>
      items.flatMap((item) => {
        const id = focusableId(item)
        return id ? [id] : []
      }),
    [items],
  )
  const ids = useStable(nextIds, reuseList)
  const idsRef = useRef(ids)
  useLayoutEffect(() => {
    idsRef.current = ids
  }, [ids])
  const has = useMemo(() => {
    const known = new Set(ids)
    return (id: string) => known.has(id)
  }, [ids])
  const tabStop = activeId && ids.includes(activeId) ? activeId : (ids.at(-1) ?? null)

  const bubbleMessages = useStable(
    useMemo(() => items.flatMap((item) => (item.kind === 'bubble' ? [item.message] : [])), [items]),
    reuseList,
  )
  const stableMentionMembers = useStable(mentionMembers, reuseValue)
  const stableMentionTeams = useStable(mentionTeams, reuseValue)
  const artifactVersions = useStable(
    useMemo(() => artifactVersionsOf(bubbleMessages), [bubbleMessages]),
    reuseVersions,
  )

  const [commentOwner] = useState(nextCommentQuoteOwner)
  const commentHighlightCleanup = useRef<(() => void) | null>(null)
  const commentHighlightTimer = useRef<number | undefined>(undefined)
  const commentHighlightFrame = useRef<number | undefined>(undefined)
  const clearCommentHighlight = useCallback(() => {
    if (commentHighlightTimer.current !== undefined) {
      window.clearTimeout(commentHighlightTimer.current)
      commentHighlightTimer.current = undefined
    }
    if (commentHighlightFrame.current !== undefined) {
      window.cancelAnimationFrame(commentHighlightFrame.current)
      commentHighlightFrame.current = undefined
    }
    commentHighlightCleanup.current?.()
    commentHighlightCleanup.current = null
  }, [])
  useEffect(() => () => clearCommentHighlight(), [clearCommentHighlight])
  const scheduleCommentHighlight = useCallback(
    (messageId: string, highlight: JumpHighlight) => {
      if (!supportsHighlights()) return
      const selector = `[data-message-id="${CSS.escape(messageId)}"]`
      let attempts = 0
      const tryApply = () => {
        commentHighlightFrame.current = undefined
        const target = scroller.current?.querySelector<HTMLElement>(selector) ?? null
        if (target?.isConnected) {
          const bubble = target.querySelector<HTMLElement>('.bubble') ?? target
          const ready =
            target.dataset.role !== 'assistant' || bubble.querySelector('.markdown') !== null
          if (ready) {
            const cleanup = applyCommentQuoteHighlight({
              owner: commentOwner,
              doc: document,
              element: target,
              quote: highlight.quote,
              occurrence: highlight.occurrence,
            })
            if (cleanup) {
              commentHighlightCleanup.current = cleanup
              commentHighlightTimer.current = window.setTimeout(
                clearCommentHighlight,
                COMMENT_HIGHLIGHT_MS,
              )
              return
            }
          }
        }
        attempts += 1
        if (attempts < COMMENT_HIGHLIGHT_ATTEMPTS) {
          commentHighlightFrame.current = window.requestAnimationFrame(tryApply)
        }
      }
      tryApply()
    },
    [commentOwner, clearCommentHighlight],
  )
  const senderFor = useCallback(
    (id: string): string | null => {
      const item = itemsRef.current.find(
        (entry) => entry.kind === 'bubble' && entry.message.id === id,
      )
      if (!item || item.kind !== 'bubble') return null
      const message = item.message
      const name = message.senderName?.trim()
      if (name) return name
      if (actions) return actions.senderName(message)
      return message.role === 'user' ? userBubbleName(message) : null
    },
    [actions],
  )

  const speech = useServerFeature('voice.tts.open')
  const readAloud = speech.kind === 'ready' ? sharedReadAloud() : null
  useAutoReadAloud(items, readAloud, visible)

  const services = useMemo<ThreadServices>(() => {
    return {
      actions,
      compactDirectActions,
      teamThread,
      recapTeam,
      mentionMembers: stableMentionMembers,
      mentionTeams: stableMentionTeams,
      openMention: onOpenMention,
      artifactVersions,
      visible,
      readAloud,
      announce: setAnnouncement,
      sourceSender: senderFor,
      openMessageMenu,
      closeMessageMenu,
      jumpTo(id, highlight, behavior = 'smooth') {
        clearCommentHighlight()
        workHoldRef.current = false
        cancelProgrammaticScroll(programmaticScroll.current)
        if (
          idsRef.current.includes(id) &&
          !rowsRef.current.some((row) => focusableId(row) === id)
        ) {
          applyStick({ type: 'user-scroll-away' })
          const target = itemsRef.current.find((item) => focusableId(item) === id)
          const next = target ? windowForRow(itemsRef.current, target.key) : null
          if (next) commitWindow(next)
        }
        const element = scroller.current?.querySelector<HTMLElement>(
          `[data-message-id="${CSS.escape(id)}"]`,
        )
        if (!element) {
          setAnnouncement(t('chat.thread.quoteNotLoaded'))
          return
        }
        applyStick({ type: 'user-scroll-away' })
        const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        const instant = reduce || behavior === 'instant'
        element.scrollIntoView?.({ block: 'center', behavior: instant ? 'instant' : behavior })
        if (instant && scroller.current) {
          lastScrollTopRef.current = scroller.current.scrollTop
          rememberAnchor(scroller.current, element)
        }
        setActiveId(id)
        focusMessage(element, { preventScroll: true, keyboard: false })
        element.dataset.flash = 'true'
        window.setTimeout(() => delete element.dataset.flash, FLASH_MS)
        if (highlight) scheduleCommentHighlight(id, highlight)
      },
    }
  }, [
    actions,
    compactDirectActions,
    teamThread,
    recapTeam,
    stableMentionMembers,
    stableMentionTeams,
    onOpenMention,
    artifactVersions,
    visible,
    readAloud,
    commitWindow,
    applyStick,
    rememberAnchor,
    senderFor,
    clearCommentHighlight,
    scheduleCommentHighlight,
    openMessageMenu,
    closeMessageMenu,
  ])

  useEffect(() => {
    if (!visible || !reveal || !ids.includes(reveal)) return
    if (!rows.some((row) => focusableId(row) === reveal)) {
      const target = itemsRef.current.find((item) => focusableId(item) === reveal)
      const next = target && windowForRow(itemsRef.current, target.key)
      if (next) {
        applyStick({ type: 'user-scroll-away' })
        windowRef.current = next
        setMountWindow(next)
      }
      return
    }
    services.jumpTo(reveal, revealHighlight ?? undefined, 'instant')
    onRevealed?.(reveal)
  }, [visible, reveal, revealHighlight, ids, rows, applyStick, services, onRevealed])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (!target.dataset.messageId || event.altKey || event.ctrlKey || event.metaKey) return
    let all = messageElements(event.currentTarget)
    let at = all.indexOf(target)
    if (event.key === 'Home') {
      commitWindow(oldestWindow(itemsRef.current))
      all = messageElements(event.currentTarget)
      at = all.indexOf(target)
    } else if (event.key === 'End') {
      commitWindow(tailWindow(itemsRef.current))
      all = messageElements(event.currentTarget)
      at = all.indexOf(target)
    } else if (event.key === 'ArrowUp' && at === 0) {
      const allItems = itemsRef.current
      if (mountedRange(allItems, windowRef.current).start > 0) {
        commitWindow(olderWindow(allItems, windowRef.current, chunkRows.current))
        all = messageElements(event.currentTarget)
        at = all.indexOf(target)
      }
    }
    let next: HTMLElement | undefined
    if (event.key === 'ArrowDown') next = all[at + 1]
    else if (event.key === 'ArrowUp') next = all[at - 1]
    else if (event.key === 'Home') next = all[0]
    else if (event.key === 'End') next = all.at(-1)
    else return
    event.preventDefault()
    if (!next) return
    if (event.key === 'ArrowUp' || event.key === 'Home') {
      applyStick({ type: 'user-scroll-away' })
    }
    setActiveId(next.dataset.messageId ?? null)
    focusMessage(next, { keyboard: true })
    next.scrollIntoView?.({ block: 'nearest' })
  }

  useLayoutEffect(() => {
    itemsRef.current = items
    visibleRef.current = visible
    olderRef.current = older
    onLoadOlderRef.current = onLoadOlder
    rowsRef.current = rows
    tailRef.current = tail
    rangeRef.current = range
    windowRef.current = mountWindow
  })

  useLayoutEffect(() => {
    performance.mark('classify:thread-ready')
  }, [])

  useLayoutEffect(() => {
    const thread = scroller.current?.querySelector<HTMLElement>('.thread')
    if (!thread) return
    let child = thread.firstElementChild
    if (child?.classList.contains('history-older')) child = child.nextElementSibling
    for (const item of rows) {
      if (!(child instanceof HTMLElement)) break
      if (child.dataset.threadKey !== item.key) child.dataset.threadKey = item.key
      child = child.nextElementSibling
    }
  }, [rows])

  const hasRows = rows.length > 0
  useLayoutEffect(() => {
    if (!hasRows) {
      placedRef.current = false
      return
    }
    syncVisibility()
    if (placedRef.current && !completeMarked.current) {
      completeMarked.current = true
      performance.mark('classify:thread-complete')
    }
  }, [hasRows, visible, syncVisibility])

  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return

    const onVisibilityChange = () => {
      syncVisibility()
    }

    let mutationObserver: MutationObserver | null = null
    const observeAncestors = () => {
      mutationObserver?.disconnect()
      if (typeof MutationObserver !== 'function') return
      mutationObserver = new MutationObserver(onVisibilityChange)
      let current: HTMLElement | null = element
      while (current && current !== document.documentElement) {
        mutationObserver.observe(current, {
          attributes: true,
          attributeFilter: [
            'style',
            'class',
            'hidden',
            'data-concealed',
            'data-tab-hidden',
            'data-maximized',
            'data-focused',
            'data-too-small',
          ],
        })
        current = current.parentElement
      }
    }
    observeAncestors()

    let resizeObserver: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver((entries) => {
        const showing = visibleRef.current && scrollerVisibleRef.current
        if (!showing) {
          wasVisibleRef.current = false
          return
        }
        if (!placedRef.current || !wasVisibleRef.current) {
          syncVisibility()
          return
        }
        if (findOpenRef.current) {
          updateThreadEdgeFades(element)
          return
        }
        const previousHeight = lastScrollerHeightRef.current
        const previousScrollHeight = lastScrollHeightRef.current
        const height = element.clientHeight
        const scrollHeight = element.scrollHeight
        lastScrollerHeightRef.current = height
        lastScrollHeightRef.current = scrollHeight
        const scrollerResized = entries.some((entry) => entry.target === element)
        const shrank = previousHeight > 0 && height < previousHeight
        const contentGrew = previousScrollHeight > 0 && scrollHeight > previousScrollHeight
        if (stickRef.current.following) {
          if (
            scrollerResized &&
            shrank &&
            !contentGrew &&
            isTallRunningWork(element) &&
            !programmaticScroll.current.animatingToBottom
          ) {
            keepLatestRowVisible(element, programmaticScroll.current, lastScrollTopRef, workHoldRef)
          } else {
            workHoldRef.current = false
            if (!programmaticScroll.current.animatingToBottom && !isAtBottom(element)) {
              scrollToBottom(element, programmaticScroll.current, 'auto', lastScrollTopRef)
            }
          }
        } else if (
          menuHold.current.owners.size > 0 &&
          menuHold.current.resume &&
          !programmaticScroll.current.animatingToBottom
        ) {
          keepMenuHoldScroll(element)
          noteJumpDistance(element)
        } else if (!programmaticScroll.current.ignore) {
          holdReadingPosition(element, false)
          noteJumpDistance(element)
        }
        updateThreadEdgeFades(element)
      })
      resizeObserver.observe(element)
      if (contentRef.current) resizeObserver.observe(contentRef.current)
    }

    let intersectionObserver: IntersectionObserver | null = null
    if (typeof IntersectionObserver === 'function') {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries.at(-1)
          if (!entry) return
          if (entry.isIntersecting) {
            syncVisibility()
          } else if (!isScrollerVisible(element)) {
            scrollerVisibleRef.current = false
            wasVisibleRef.current = false
          }
        },
        { threshold: 0 },
      )
      intersectionObserver.observe(element)
    }

    const host = element.closest('.workspace-slot-host')
    const onPaneShown = () => {
      observeAncestors()
      if (
        placedRef.current &&
        wasVisibleRef.current &&
        !stickRef.current.following &&
        isScrollerVisible(element)
      ) {
        element.scrollTop = topEdge.current.scrollTop
        holdReadingPosition(element, false)
        noteJumpDistance(element)
        updateThreadEdgeFades(element)
        return
      }
      syncVisibility(true)
    }
    host?.addEventListener(PANE_SHOWN_EVENT, onPaneShown)

    return () => {
      mutationObserver?.disconnect()
      resizeObserver?.disconnect()
      intersectionObserver?.disconnect()
      host?.removeEventListener(PANE_SHOWN_EVENT, onPaneShown)
    }
  }, [holdReadingPosition, keepMenuHoldScroll, noteJumpDistance, syncVisibility])

  useLayoutEffect(() => {
    if (!placedRef.current) return
    if (userMessageId && userMessageId !== lastUserId.current) {
      cancelProgrammaticScroll(programmaticScroll.current)
      lastUserId.current = userMessageId
      applyStick({ type: 'user-sent' })
      const element = scroller.current
      if (rangeRef.current.end < itemsRef.current.length) {
        const next = tailWindow(itemsRef.current)
        windowRef.current = next
        setMountWindow(next)
        pendingSendScroll.current = true
      } else if (element && visibleRef.current && scrollerVisibleRef.current) {
        scrollThreadToBottom(element)
      }
      return
    }
    lastUserId.current = userMessageId
  }, [userMessageId, applyStick, scrollThreadToBottom])

  useLayoutEffect(() => {
    const element = scroller.current
    if (!element || !placedRef.current) return
    if (lastTailRef.current === tail) return
    lastTailRef.current = tail
    const newIds = incomingIds(itemsRef.current).filter((id) => !seenIds.current.has(id))
    for (const id of newIds) seenIds.current.add(id)
    if (!visibleRef.current || !scrollerVisibleRef.current) return
    if (findOpenRef.current) return
    if (stickRef.current.following) {
      scrollThreadToBottom(element)
    } else {
      applyStick({ type: 'content-grew', newIds })
    }
  }, [tail, applyStick, scrollThreadToBottom])

  useLayoutEffect(() => {
    const element = scroller.current
    if (!element || !visibleRef.current || !scrollerVisibleRef.current) return
    const first = rows[0]?.key ?? null
    const last = rows.at(-1)?.key ?? null
    const before = topEdge.current
    const prepended =
      before.first !== null && first !== null && first !== before.first && last === before.last
    if (prepended) olderBurst.current = 0
    const following = stickRef.current.following
    if (!following) holdReadingPosition(element, prepended)
    else rememberAnchor(element)
    topEdge.current.first = first
    topEdge.current.last = last
    if (placedRef.current && !findOpenRef.current && following) {
      if (rangeRef.current.end < itemsRef.current.length) {
        const next = tailWindow(itemsRef.current)
        windowRef.current = next
        setMountWindow(next)
        pendingSendScroll.current = true
      } else if (pendingSendScroll.current || !isAtBottom(element)) {
        pendingSendScroll.current = false
        scrollThreadToBottom(element)
      } else {
        lastScrollTopRef.current = Math.min(lastScrollTopRef.current, maxScrollTop(element))
      }
    } else if (
      pendingSendScroll.current &&
      following &&
      rangeRef.current.end >= itemsRef.current.length
    ) {
      pendingSendScroll.current = false
      scrollThreadToBottom(element)
    }
  }, [holdReadingPosition, rememberAnchor, rows, scrollThreadToBottom])

  useEffect(() => {
    const programmatic = programmaticScroll.current
    return () => {
      workHoldRef.current = false
      cancelProgrammaticScroll(programmatic)
    }
  }, [])

  useEffect(() => {
    onFollowingChange?.(stick.following)
  }, [onFollowingChange, stick.following])

  useEffect(() => {
    if (!hasRows) return
    let timer = 0
    let frame = 0
    let cancelled = false
    const mount = () => {
      if (cancelled) return
      const wait = chunkWaitMs(
        performance.now() - lastUserScroll.current,
        stickRef.current.following,
      )
      if (wait > 0) {
        timer = window.setTimeout(mount, wait)
        return
      }
      if (!mountAtEdge()) {
        edgeWanted.current = false
        return
      }
      frame = requestAnimationFrame(() => {
        if (cancelled) return
        timer = window.setTimeout(mount, 0)
      })
    }
    frame = requestAnimationFrame(() => {
      if (cancelled) return
      timer = window.setTimeout(mount, 0)
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [hasRows, mountWindow, items.length, older, edgeTick, mountAtEdge])

  useEffect(() => {
    const element = scroller.current
    if (!element) return

    const pauseAway = () => applyStick({ type: 'user-scroll-away' })
    const claimScroll = (away: boolean) => {
      cancelProgrammaticScroll(programmaticScroll.current)
      workHoldRef.current = false
      menuHold.current.resume = false
      lastUserScroll.current = performance.now()
      if (away) pauseAway()
      noteJumpDistance(element)
    }
    let draggingScrollbar = false

    const onWheel = (event: WheelEvent) => {
      pointerY.current = event.clientY
      const intent = wheelScrollIntent(event.deltaY, event.ctrlKey)
      if (!intent) return
      claimScroll(intent.away)
    }
    const onTouchStart = (event: TouchEvent) => {
      touchStartY.current = event.touches[0]?.clientY ?? null
    }
    const onTouchMove = (event: TouchEvent) => {
      const start = touchStartY.current
      const current = event.touches[0]?.clientY
      if (current != null) pointerY.current = current
      const intent = touchScrollIntent(start == null || current == null ? null : current - start)
      if (!intent) return
      claimScroll(intent.away)
    }
    const onTouchEnd = () => {
      touchStartY.current = null
    }
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!element.contains(event.target as Node)) return
      const intent = keyboardScrollIntent(event.key, event.altKey || event.ctrlKey || event.metaKey)
      if (!intent) return
      claimScroll(intent.away)
    }
    let stopHold: (() => void) | null = null
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      if (pointerOnScrollbar(element, event.clientX, event.clientY)) {
        draggingScrollbar = true
        claimScroll(true)
        return
      }
      if (stopHold !== null || event.pointerType === 'touch') return
      const target = event.target
      if (!(target instanceof Element) || target.closest('.thread') === null) return
      const snapshot = itemsRef.current
      const startX = event.clientX
      const startY = event.clientY
      let followPaused = false
      cancelProgrammaticScroll(programmaticScroll.current)
      setHeldItems(snapshot)
      const onHoldMove = (move: PointerEvent) => {
        if (move.pointerId !== event.pointerId || followPaused) return
        if (Math.abs(move.clientX - startX) < 3 && Math.abs(move.clientY - startY) < 3) return
        followPaused = true
        cancelProgrammaticScroll(programmaticScroll.current)
        menuHold.current.resume = false
        lastUserScroll.current = performance.now()
        pointerY.current = move.clientY
        applyStick({ type: 'user-scroll-away' })
        noteJumpDistance(element)
      }
      function finishHold() {
        stopHold = null
        removeHoldListeners()
        setHeldItems(null)
      }
      function removeHoldListeners() {
        window.removeEventListener('pointermove', onHoldMove)
        window.removeEventListener('pointerup', finishHold)
        window.removeEventListener('pointercancel', finishHold)
        window.removeEventListener('blur', finishHold)
      }
      stopHold = removeHoldListeners
      window.addEventListener('pointermove', onHoldMove)
      window.addEventListener('pointerup', finishHold)
      window.addEventListener('pointercancel', finishHold)
      window.addEventListener('blur', finishHold)
    }
    const onPointerUp = () => {
      if (!draggingScrollbar) return
      draggingScrollbar = false
      const current = mountedRange(itemsRef.current, windowRef.current)
      if (
        current.end >= itemsRef.current.length &&
        resumesFollowing({
          scrollTop: element.scrollTop,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
        })
      ) {
        applyStick({ type: 'near-bottom-changed', near: true })
      }
    }

    element.addEventListener('wheel', onWheel, { passive: true })
    element.addEventListener('touchstart', onTouchStart, { passive: true })
    element.addEventListener('touchmove', onTouchMove, { passive: true })
    element.addEventListener('touchend', onTouchEnd)
    element.addEventListener('keydown', onKey)
    element.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointerup', onPointerUp)
    return () => {
      element.removeEventListener('wheel', onWheel)
      element.removeEventListener('touchstart', onTouchStart)
      element.removeEventListener('touchmove', onTouchMove)
      element.removeEventListener('touchend', onTouchEnd)
      element.removeEventListener('keydown', onKey)
      element.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      stopHold?.()
    }
  }, [applyStick, noteJumpDistance])

  useEffect(() => {
    if (older === 'loading') olderLock.current = false
    requestOlder()
  }, [older, range.start, requestOlder])

  const onScroll = () => {
    const element = scroller.current
    if (!element) return
    updateThreadEdgeFades(element)
    if (findOpenRef.current) {
      lastScrollTopRef.current = element.scrollTop
      noteJumpDistance(element)
      return
    }
    if (programmaticScroll.current.ignore) {
      lastScrollTopRef.current = element.scrollTop
      rememberAnchor(element)
      noteJumpDistance(element)
      return
    }
    if (!visibleRef.current || !scrollerVisibleRef.current) {
      wasVisibleRef.current = false
      lastScrollTopRef.current = element.scrollTop
      return
    }
    const all = itemsRef.current
    const current = mountedRange(all, windowRef.current)
    const atTail = current.end >= all.length
    const atBottom = resumesFollowing({
      scrollTop: element.scrollTop,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    })
    if (stickRef.current.following) {
      const currentMax = maxScrollTop(element)
      const scrolledUp = element.scrollTop < Math.min(lastScrollTopRef.current, currentMax) - 2
      lastScrollTopRef.current = element.scrollTop
      if (scrolledUp && !atBottom) {
        workHoldRef.current = false
        lastUserScroll.current = performance.now()
        rememberAnchor(element)
        applyStick({ type: 'user-scroll-away' })
      } else if (!atBottom) {
        if (!programmaticScroll.current.animatingToBottom && !workHoldRef.current) {
          scrollToBottom(element, programmaticScroll.current, 'auto', lastScrollTopRef)
        }
      } else {
        workHoldRef.current = false
      }
    } else {
      workHoldRef.current = false
      lastScrollTopRef.current = element.scrollTop
      lastUserScroll.current = performance.now()
      rememberAnchor(element)
      if (!(menuHold.current.owners.size > 0 && menuHold.current.resume)) {
        applyStick({
          type: 'near-bottom-changed',
          near: atTail && atBottom,
        })
      }
    }
    const nearTop =
      current.start > 0 && element.scrollTop <= Math.max(NEAR_TOP_PX, element.clientHeight)
    const nearBottom =
      current.end < all.length &&
      element.scrollHeight - element.scrollTop - element.clientHeight <=
        Math.max(STICK_THRESHOLD_PX, element.clientHeight)
    const edge = nearTop || nearBottom
    if (edge && !edgeWanted.current) {
      edgeWanted.current = true
      setEdgeTick((tick) => tick + 1)
    } else if (!edge) {
      edgeWanted.current = false
    }
    noteJumpDistance(element)
    requestOlder()
  }

  const jumpToLatest = () => {
    workHoldRef.current = false
    scrollAfterCommit(
      programmaticScroll.current,
      () => {
        const next = tailWindow(itemsRef.current)
        windowRef.current = next
        flushSync(() => {
          setMountWindow(next)
          applyStick({ type: 'jump-to-latest' })
        })
        return scroller.current
      },
      prefersReducedMotion() ? 'auto' : 'smooth',
      lastScrollTopRef,
    )
  }

  const typing = items.some((item) => typingRows(item).length > 0)
  const cue = scrollCue(stick.unseen.length, stick.hasNew, typing)
  const showScrollButton = !stick.following && (pastJump || cue.count !== null || cue.dot)
  const showActivity = useMemo(
    () =>
      typing ||
      items.some((item) => {
        if (item.kind === 'streaming-run') return item.run.state === 'running'
        return (
          item.kind === 'work' &&
          (item.work.state === 'running' ||
            item.work.subagents.some((subagent) => subagent.state === 'running'))
        )
      }),
    [items, typing],
  )

  return (
    <ChoiceCardPicksProvider conversationKey={conversationKey} answered={answeredChoiceIds}>
      <ThreadContext.Provider value={services}>
        <HoldUpdatesContext.Provider value={heldItems !== null}>
          <LoadedContext.Provider value={has}>
            {commentsEnabled && onAddComment && (
              <CommentSelectionPopover
                rootRef={contentRef}
                enabled
                commentCount={commentCount ?? NO_COMMENT_COUNT}
                resolveSender={senderFor}
                onAdd={onAddComment}
              />
            )}
            {header}
            {chatFind && findOpen && (
              <ChatFindBar
                query={findQuery}
                status={findStatus}
                scope={t('chat.find.scope', { count: findWindow })}
                canSearchOlder={findHasOlder}
                searchingOlder={older === 'loading'}
                canNavigate={findMatches.length > 0}
                focusTick={findFocusTick}
                onQueryChange={changeFindQuery}
                onNext={() => stepFind(1)}
                onPrevious={() => stepFind(-1)}
                onSearchOlder={searchOlder}
                onClose={() => closeFind(true)}
              />
            )}
            <div className="thread-frame">
              <div className="thread-scroll" ref={scroller} onScroll={onScroll}>
                {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
                <div
                  ref={contentRef}
                  className="thread"
                  role="log"
                  aria-label={label}
                  aria-live="polite"
                  onKeyDown={onKeyDown}
                >
                  {range.start === 0 && older === 'loading' && (
                    <p className="history-older">{t('chat.thread.loadingOlder')}</p>
                  )}
                  {finishedRows.length > 0 && (
                    <FinishedRows
                      rows={finishedRows}
                      latestReply={latestReply}
                      activeKey={tabStop}
                      recentKeys={recentKeys}
                      onActivate={setActiveId}
                      onExpandWork={holdWorkExpansion}
                      compactWorkTrace={compactWorkTrace}
                    />
                  )}
                  {liveRows.map((item) => (
                    <Item
                      key={item.key}
                      item={item}
                      persistentActions={item === latestReply}
                      active={focusableId(item) === tabStop}
                      recent={recentKeys.has(item.key)}
                      onActivate={setActiveId}
                      onExpandWork={holdWorkExpansion}
                      compactWorkTrace={compactWorkTrace}
                    />
                  ))}
                  {footer}
                </div>
                <p className="sr-only" role="status">
                  {announcement}
                </p>
              </div>
              <div className="scroll-to-bottom-bar">
                <button
                  type="button"
                  className="scroll-to-bottom"
                  data-visible={showScrollButton || undefined}
                  data-count={cue.count !== null || undefined}
                  aria-label={cue.label}
                  aria-hidden={!showScrollButton || undefined}
                  inert={!showScrollButton}
                  onClick={showScrollButton ? jumpToLatest : undefined}
                >
                  {showScrollButton && showActivity ? (
                    <span className="scroll-to-bottom-activity" aria-hidden="true">
                      <span />
                      <span />
                      <span />
                    </span>
                  ) : (
                    <Icon name="arrowDown" size={16} />
                  )}
                  {cue.count !== null && (
                    <span className="scroll-to-bottom-count" aria-hidden="true">
                      {cue.count}
                    </span>
                  )}
                  {cue.dot && <span className="scroll-to-bottom-dot" aria-hidden="true" />}
                </button>
              </div>
            </div>
          </LoadedContext.Provider>
        </HoldUpdatesContext.Provider>
      </ThreadContext.Provider>
    </ChoiceCardPicksProvider>
  )
}

function RoutineQuietLine({ item }: { item: Extract<TimelineItem, { kind: 'routine-quiet' }> }) {
  const t = useT()
  const parts = [t('chat.routine.quiet'), item.name, item.stamp]
  if (item.runs > 1) parts.push(t('chat.routine.quietRuns', { count: item.runs }))
  return (
    <p className="routine-quiet-line" data-routine={item.routine}>
      <Icon name="clock" size={12} />
      <span>{parts.join(' · ')}</span>
    </p>
  )
}
