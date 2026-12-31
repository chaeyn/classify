import { firstGetStartedBot } from '../../shared/get-started'
import type { CommentInput } from '@chaeyn/classify-protocol'
import {
  NO_NEW_BOT_MODELS,
  type ModelChainsView,
  type NewBotModels,
  type SaveModelChainInput,
  type SaveModelChainResult,
} from '../../shared/model-chains'
import type { BotModelsLoad, ModelApplyInput, ModelApplyResult } from '../../shared/bot-models'
import {
  type MessageSearchInput,
  type MessageSearchResult,
  firstUnreadAfterSeq,
  isServerMessageId,
  isHistoricalClassifyChat,
  isSilentAssistantText,
  mainSessionKey,
  type Agent,
  type AssistantApi,
  type AssistantIndex,
  type AssistantPush,
  type CreateAgentInput,
  type CreateAgentResult,
  type DeleteAgentResult,
  type DesignBotsResult,
  type DesignerApplyInput,
  type DesignerApplyResult,
  type DesignerDismissInput,
  type DesignerDismissResult,
  type DesignerRecommendInput,
  type DesignerRecommendResult,
  type DesignerSourcesResult,
  type DesignerWeeklyResult,
  type CommentRef,
  type Message,
  type OpenRoutineResult,
  type QueueAction,
  type QueuedMessage,
  type ReplyRef,
  type Routine,
  type RoutineActionResult,
  type RoutineDraftInput,
  type RoutineEditInput,
  type RoutineScheduleInput,
  type Run,
  type RunFailure,
  type SendInput,
  type SendResult,
  type Session,
  type SessionHistory,
  type Subagent,
  type TeamRerouteResult,
  type TeamRoutingStatus,
} from '../../shared/assistant'
import { asSessionHistory, prependOlderMessages } from './olderHistory'
import {
  hasLeadingMidTurnReplies,
  mergeLocalTeamThread,
  readDirectTeamMarker,
  stripTeamPreamble,
} from '../../shared/teamRouting'
import { isTeamSessionKey, parseTeamSessionKey, type BotTeam } from '../../shared/teamModel'
import { shownModelRef } from '../../shared/chat-default'
import { botAppearanceStore } from './botAppearance'
import { showToast } from './toasts'
import { runErrorTitle } from './runError'
import { usageLimitText } from './usageLimit'
import {
  followServerTeams,
  getBotTeam,
  loadBotTeams,
  getBotTeamBySessionKey,
  subscribeBotTeams,
} from './teams'
import {
  hasSeats,
  isServerTeam,
  mergeTeamThread,
  teamChatKeys,
  teamMemberKey,
  teamMemberKeys,
  teamTurnIds,
  withoutTeamTurns,
  type SaveTeamInput,
  type TeamResult,
} from '../../shared/teams'
import type {
  BotModelPatch,
  ControlsTarget,
  ControlsView,
  PatchResult,
  SettingsPatch,
} from '../../shared/session-settings'
import { modelName, PERMISSION_COPY } from '../../shared/session-settings'
import { t } from '../i18n'
import type { MediaUploadApi } from '../../shared/media-upload'
import { isImageFile, type UploadedFile } from './attachmentModel'
import { lastPrompt, messageTargets, promptFor, quoteMarkdown, truncateAt } from './messages'
import { applyQueueAction } from './messageQueueModel'
import { waitingOnTerminal } from './terminalWait'
import {
  createLocalReactionStore,
  LOCAL_ONLY_REASON,
  localEmojis,
  markLocalOnly,
  mergeReactions,
  toggleReaction,
  type LocalReactionStore,
  type ReactionView,
  type SessionReactions,
} from './reactions'
import {
  agentRoutineSessions,
  mergeConversationFeed,
  routineRunsFromSession,
  settingsChangeEvent,
  type ConversationItem,
  type LocalSystemEvent,
  type SettingsChangeNotice,
} from './conversationFeed'
import { exchangeNames, foldExchanges } from './exchangeFold'
import {
  buildTimeline,
  firstUnreadId,
  type Delivery,
  type TeamThread,
  type ModelChangeName,
  type TimelineEntry,
  type TimelineItem,
} from './timeline'
import { clearBotOrder, loadBotOrder, saveBotOrder } from './botOrder'
import { clearHiddenBot, isHidden, hideBot } from './hiddenBots'
import { runOptimisticMutation } from './optimisticMutation'
import {
  addPlaceholder,
  addRemovedAgent,
  clearPlaceholder,
  emptyOptimistic,
  isPending,
  makePlaceholderAgent,
  pendingAgentKey,
  pendingPlaceholderKey,
  pendingRoutineKey,
  projectIndex,
  reconcileOverlay,
  setRoutineOptimistic,
  type OptimisticOverlay,
} from './optimisticOverlay'
import { clearPinnedBot, isPinned, pinBot } from './pinnedBots'
import { lastChatSelect, restoreReadiness, type LastChat, type LastChatStore } from './lastChat'
import {
  beginSendLatencyTrace,
  leaveSendLatencySession,
  noteSendLatencyDispatch,
  noteSendLatencyPush,
  noteSendLatencyResult,
  noteSendLatencyServer,
  sendLatencyEnabled,
  takeComposerSend,
} from './sendLatency'

type UnreadMark =
  | { kind: 'none' }
  | { kind: 'pending'; lastReadAt: number | null; readSeq?: number }
  | { kind: 'at'; messageId: string; readSeq?: number }

type OpenSession =
  { kind: 'existing'; key: string; unread: UnreadMark } | { kind: 'draft'; key: string }

type View =
  | { kind: 'agent'; agentId: string; session: OpenSession | null }
  | { kind: 'group'; groupId: string; coordinatorId: string; session: OpenSession }
  | { kind: 'home'; session?: undefined }

type RailTab = 'workers' | 'jobs' | 'memory' | 'activity' | 'runs'

function normalizeRailTab(tab: string): RailTab {
  if (tab === 'activity' || tab === 'runs' || tab === 'jobs' || tab === 'workers') return 'workers'
  if (tab === 'memory') return 'memory'
  return 'workers'
}

type Rail = { open: boolean; tab: RailTab; child: string | null }

export type Transcript =
  | { status: 'loading' }
  | { status: 'ready'; messages: Message[] }
  | { status: 'failed'; error: string }

export type ComposeIntent =
  | { kind: 'reply'; sessionKey: string; reply: ReplyRef }
  | { kind: 'edit'; sessionKey: string; message: Message }

type PendingQueueItem = QueuedMessage & {
  settled?: true
}

export type AssistantState = {
  index: AssistantIndex
  runs: Record<string, Run>
  teamRouting: TeamRoutingStatus[]
  streaming: Record<string, string>
  stopping: Record<string, string | true>
  subagents: Record<string, Subagent>
  transcripts: Record<string, Transcript>
  transcriptOrder: string[]
  serverDataId?: string
  historyReads: Record<string, { pending: number; live: Message[] }>
  historyPaging: Record<string, { older: 'more' | 'start' | 'loading'; epoch: number }>
  memberMarkerSearch: Record<string, boolean>
  reveal: {
    sessionKey: string
    messageId: string
    highlight?: { quote: string; occurrence: number }
  } | null
  outbox: Record<string, TimelineEntry[]>
  view: View | null
  rail: Rail
  reactions: Record<string, SessionReactions>
  compose: ComposeIntent | null
  localEvents: LocalSystemEvent[]
  localEventSeq: number
  optimistic: OptimisticOverlay
  rosterOrder: string[]
  chatActivity: Record<string, number>
  queues: Record<string, QueuedMessage[]>
  pendingQueues: Record<string, PendingQueueItem[]>
  synced: boolean
}

export type SteadyAssistantState = Omit<AssistantState, 'runs'>

type LocalEvent =
  | {
      type: 'snapshot'
      index: AssistantIndex
      runs: Run[]
      subagents?: Subagent[]
      routing?: TeamRoutingStatus[]
    }
  | { type: 'select-agent'; agentId: string }
  | { type: 'select-home' }
  | { type: 'select-group'; groupId: string; coordinatorId: string; sessionKey: string }
  | { type: 'select-session'; sessionKey: string }
  | {
      type: 'reveal-message'
      sessionKey: string
      messageId: string
      highlight?: { quote: string; occurrence: number }
    }
  | { type: 'reveal-done'; sessionKey: string; messageId: string }
  | { type: 'rail-open'; open: boolean }
  | { type: 'rail-tab'; tab: RailTab }
  | { type: 'select-subagent'; sessionKey: string | null }
  | { type: 'transcript'; sessionKey: string; transcript: Transcript; hasMore?: boolean }
  | { type: 'history-requested'; sessionKey: string }
  | { type: 'history-stale'; sessionKey: string }
  | { type: 'history-forget'; sessionKey: string }
  | {
      type: 'history'
      sessionKey: string
      transcript: Transcript
      hasMore?: boolean
      keepNewerLive?: boolean
      keepOlder?: boolean
    }
  | { type: 'member-marker-search'; sessionKey: string; active: boolean }
  | { type: 'history-older-requested'; sessionKey: string }
  | {
      type: 'history-older'
      sessionKey: string
      messages: Message[]
      hasMore: boolean
      replace?: boolean
    }
  | { type: 'history-older-failed'; sessionKey: string }
  | { type: 'outbox-add'; sessionKey: string; message: Message; clientKey?: string }
  | { type: 'outbox-move-to-queue'; sessionKey: string; messageId: string; item: PendingQueueItem }
  | { type: 'queue'; sessionKey: string; items: QueuedMessage[] }
  | { type: 'queue-optimistic'; sessionKey: string; items: QueuedMessage[] }
  | { type: 'pending-queue-add'; sessionKey: string; item: PendingQueueItem }
  | { type: 'pending-queue-update'; sessionKey: string; items: PendingQueueItem[] }
  | {
      type: 'pending-queue-settled'
      sessionKey: string
      message: Message
      clientKey: string
      delivery: Delivery
      runId?: string
    }
  | { type: 'outbox-settled'; sessionKey: string; messageId: string; delivery: Delivery }
  | { type: 'outbox-discard'; sessionKey: string; messageId: string }
  | { type: 'reactions-loaded'; sessionKey: string; reactions: SessionReactions }
  | { type: 'reactions-set'; sessionKey: string; messageId: string; views: ReactionView[] }
  | { type: 'compose'; intent: ComposeIntent | null }
  | { type: 'truncate'; sessionKey: string; messageId: string }
  | { type: 'local-events'; events: LocalSystemEvent[] }
  | { type: 'optimistic'; optimistic: OptimisticOverlay }
  | { type: 'stopping'; sessionKey: string; runId: string | true | null }

export type StoreEvent = AssistantPush | LocalEvent

const MAX_FINISHED_RUNS = 50
const MAX_LOCAL_EVENTS = 200
const MAX_MEMBER_OLDER_PAGES = 3
const OLDER_LOAD_TIMEOUT_MS = 20_000
const LIVE_DUPLICATE_WINDOW_MS = 10_000
export const MAX_CACHED_TRANSCRIPTS = 12
export const MAX_CACHED_MESSAGES = 4000

export const initialState: AssistantState = {
  index: { agents: [], sessions: [], routines: [] },
  runs: {},
  teamRouting: [],
  streaming: {},
  stopping: {},
  subagents: {},
  transcripts: {},
  transcriptOrder: [],
  historyReads: {},
  historyPaging: {},
  memberMarkerSearch: {},
  reveal: null,
  outbox: {},
  view: null,
  rail: { open: true, tab: 'workers', child: null },
  reactions: {},
  compose: null,
  localEvents: [],
  localEventSeq: 0,
  optimistic: emptyOptimistic,
  rosterOrder: [],
  chatActivity: {},
  queues: {},
  pendingQueues: {},
  synced: false,
}

function byNewest(a: Session, b: Session): number {
  return b.updatedAt - a.updatedAt
}

function omit<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record
  return Object.fromEntries(Object.entries(record).filter(([candidate]) => candidate !== key))
}

function upsertMessages(existing: Message[], incoming: Message[]): Message[] {
  const byId = new Map(existing.map((message) => [message.id, message]))
  for (const message of incoming) {
    const callId = message.delivery?.toolCallId
    if (callId) {
      for (const [id, prior] of byId) {
        if (prior.delivery?.toolCallId === callId) byId.delete(id)
      }
    }
    byId.set(message.id, message)
  }
  return [...byId.values()].sort((a, b) => a.timestamp - b.timestamp)
}

function withLiveRows(state: AssistantState, sessionKey: string, rows: Message[]): AssistantState {
  const reads = state.historyReads[sessionKey]
  if (!reads) return state
  return {
    ...state,
    historyReads: {
      ...state.historyReads,
      [sessionKey]: { ...reads, live: [...reads.live, ...rows] },
    },
  }
}

function withOlderPage(
  state: AssistantState,
  sessionKey: string,
  hasMore: boolean | undefined,
): AssistantState {
  if (hasMore === undefined) return state
  const current = state.historyPaging[sessionKey]
  return {
    ...state,
    historyPaging: {
      ...state.historyPaging,
      [sessionKey]: { older: hasMore ? 'more' : 'start', epoch: (current?.epoch ?? 0) + 1 },
    },
  }
}

function settleOlderPage(
  state: AssistantState,
  sessionKey: string,
  hasMore: boolean,
): AssistantState {
  const current = state.historyPaging[sessionKey]
  if (!current) return state
  return {
    ...state,
    historyPaging: {
      ...state.historyPaging,
      [sessionKey]: { older: hasMore ? 'more' : 'start', epoch: current.epoch },
    },
  }
}

function dropMatchedOutbox(
  outbox: AssistantState['outbox'],
  sessionKey: string,
  userTexts: readonly string[],
): AssistantState['outbox'] {
  if (userTexts.length === 0) return outbox
  const pending = outbox[sessionKey]
  if (!pending?.length) return outbox
  const remaining = [...pending]
  for (const text of userTexts) {
    const match = remaining.findIndex(
      (entry) =>
        entry.delivery.state !== 'failed' && stripTeamPreamble(entry.message.text) === text,
    )
    if (match >= 0) remaining.splice(match, 1)
  }
  if (remaining.length === pending.length) return outbox
  return remaining.length ? { ...outbox, [sessionKey]: remaining } : omit(outbox, sessionKey)
}

function dropKeyedOutbox(
  outbox: AssistantState['outbox'],
  ids: ReadonlySet<string>,
): AssistantState['outbox'] {
  let next = outbox
  for (const [outboxKey, pending] of Object.entries(outbox)) {
    const remaining = pending.filter((entry) => !entry.clientKey || !ids.has(entry.clientKey))
    if (remaining.length === pending.length) continue
    next = remaining.length ? { ...next, [outboxKey]: remaining } : omit(next, outboxKey)
  }
  return next
}

function settleChecked(
  outbox: AssistantState['outbox'],
  sessionKey: string,
  clientKey: string,
  stored: boolean,
): AssistantState['outbox'] {
  const pending = outbox[sessionKey]
  if (!pending?.some((entry) => entry.clientKey === clientKey)) return outbox
  return {
    ...outbox,
    [sessionKey]: pending.map((entry): TimelineEntry => {
      if (entry.clientKey !== clientKey || entry.delivery.state !== 'unconfirmed') return entry
      return {
        ...entry,
        delivery: stored
          ? { state: 'delivered' }
          : { state: 'failed', error: entry.delivery.error, retryable: true },
      }
    }),
  }
}

function reconcileOutbox(
  outbox: AssistantState['outbox'],
  sessionKey: string,
  incoming: Message[],
  options: { crossSession?: boolean; previousIds?: ReadonlySet<string> } = {},
): AssistantState['outbox'] {
  const userMessages = incoming.filter((message) => message.role === 'user')
  if (userMessages.length === 0) return outbox

  let next = dropMatchedOutbox(
    dropKeyedOutbox(outbox, new Set(userMessages.map((message) => message.id))),
    sessionKey,
    userMessages.map((message) => stripTeamPreamble(message.text)),
  )

  if (options.crossSession === false) return next

  const fresh = userMessages
    .filter((message) => !options.previousIds?.has(message.id))
    .map((message) => message.text)
  for (const outboxKey of Object.keys(next)) {
    const team = getBotTeamBySessionKey(outboxKey)
    if (!isServerTeam(team) || !teamMemberKeys(team).includes(sessionKey)) {
      continue
    }
    next = dropMatchedOutbox(next, outboxKey, fresh)
  }

  const bySlug = new Map<string, string[]>()
  for (const message of userMessages) {
    if (options.previousIds?.has(message.id)) continue
    const marker = readDirectTeamMarker(message.text)
    if (!marker) continue
    const list = bySlug.get(marker.slug)
    if (list) list.push(marker.userText)
    else bySlug.set(marker.slug, [marker.userText])
  }
  if (bySlug.size === 0) return next

  for (const outboxKey of Object.keys(next)) {
    if (outboxKey === sessionKey) continue
    const slug = parseTeamSessionKey(outboxKey)?.slug
    if (!slug) continue
    const texts = bySlug.get(slug)
    if (texts) next = dropMatchedOutbox(next, outboxKey, texts)
  }
  return next
}

function mergeNewerLiveMessages(
  previous: readonly Message[],
  fetched: readonly Message[],
): Message[] {
  if (previous.length === 0) return [...fetched]
  const maxFetched = fetched.reduce(
    (max, message) => Math.max(max, message.timestamp),
    Number.NEGATIVE_INFINITY,
  )
  const kept = previous.filter(
    (message) =>
      message.timestamp > maxFetched &&
      !fetched.some(
        (candidate) =>
          candidate.id === message.id ||
          (candidate.role === message.role &&
            candidate.text === message.text &&
            Math.abs(candidate.timestamp - message.timestamp) <= LIVE_DUPLICATE_WINDOW_MS),
      ),
  )
  return kept.length > 0 ? upsertMessages([...fetched], kept) : [...fetched]
}

function pruneRuns(runs: Record<string, Run>): Record<string, Run> {
  const finished = Object.values(runs).filter((run) => run.state !== 'running')
  if (finished.length <= MAX_FINISHED_RUNS) return runs
  const stale = new Set(
    finished
      .sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt))
      .slice(MAX_FINISHED_RUNS)
      .map((run) => run.runId),
  )
  return Object.fromEntries(Object.entries(runs).filter(([runId]) => !stale.has(runId)))
}

function pendingTurnId(clientKey: string): string {
  return `pending:${clientKey}`
}

function setPendingQueue(
  pendingQueues: AssistantState['pendingQueues'],
  sessionKey: string,
  items: PendingQueueItem[],
): AssistantState['pendingQueues'] {
  return items.length ? { ...pendingQueues, [sessionKey]: items } : omit(pendingQueues, sessionKey)
}

function reconcilePendingQueues(
  pendingQueues: AssistantState['pendingQueues'],
  sessionKey: string,
  serverItems: readonly QueuedMessage[],
): AssistantState['pendingQueues'] {
  if (Object.keys(pendingQueues).length === 0) return pendingQueues
  const confirmedMessages = new Set(serverItems.map((item) => item.messageId))
  const confirmedTurns = new Set(serverItems.map((item) => item.turnId))
  let next = pendingQueues
  for (const [key, pending] of Object.entries(pendingQueues)) {
    const remaining = pending.filter((item) => {
      if (confirmedMessages.has(item.messageId)) return false
      if (item.settled && confirmedTurns.has(item.turnId)) return false
      if (key === sessionKey && item.settled) return false
      return true
    })
    if (remaining.length !== pending.length) next = setPendingQueue(next, key, remaining)
  }
  return next
}

function reconcilePendingTeamPosts(
  pendingQueues: AssistantState['pendingQueues'],
  sessionKey: string,
  messages: readonly Message[],
): AssistantState['pendingQueues'] {
  const pending = pendingQueues[sessionKey]
  if (!pending?.length) return pendingQueues
  const stored = new Set(
    messages.flatMap((message) =>
      message.team !== undefined && message.team.post === message.id && message.team.turn === null
        ? [message.id]
        : [],
    ),
  )
  if (stored.size === 0) return pendingQueues
  const remaining = pending.filter((item) => !stored.has(item.messageId))
  return remaining.length === pending.length
    ? pendingQueues
    : setPendingQueue(pendingQueues, sessionKey, remaining)
}

function dropPendingForRun(
  pendingQueues: AssistantState['pendingQueues'],
  run: Run,
  stillWorking: boolean,
): AssistantState['pendingQueues'] {
  if (Object.keys(pendingQueues).length === 0) return pendingQueues
  let next = pendingQueues
  for (const [key, pending] of Object.entries(pendingQueues)) {
    const remaining = pending.filter((item) => {
      if (item.turnId === run.runId) return false
      if (key === run.sessionKey && run.state !== 'running' && !stillWorking && item.settled) {
        return false
      }
      return true
    })
    if (remaining.length !== pending.length) next = setPendingQueue(next, key, remaining)
  }
  return next
}

function applyRun(state: AssistantState, run: Run): AssistantState {
  const runs = pruneRuns({ ...state.runs, [run.runId]: run })
  let streaming = state.streaming
  if (run.state === 'running') {
    if (streaming[run.sessionKey] !== run.runId) {
      streaming = { ...streaming, [run.sessionKey]: run.runId }
    }
  } else if (streaming[run.sessionKey] === run.runId) streaming = omit(streaming, run.sessionKey)
  const stillRunning = Object.values(runs).some(
    (candidate) =>
      candidate.sessionKey === run.sessionKey &&
      candidate.state === 'running' &&
      !candidate.routine,
  )
  let stopping = state.stopping
  const currentStopping = stopping[run.sessionKey]
  if (currentStopping !== undefined) {
    if (run.state !== 'running') {
      if (!stillRunning || currentStopping === run.runId) {
        stopping = omit(stopping, run.sessionKey)
      }
    } else if (currentStopping !== true && currentStopping !== run.runId) {
      stopping = omit(stopping, run.sessionKey)
    }
  }
  const pendingQueues = dropPendingForRun(state.pendingQueues, run, stillRunning)
  return { ...state, runs, streaming, stopping, pendingQueues }
}

function applySubagent(state: AssistantState, subagent: Subagent): AssistantState {
  return { ...state, subagents: { ...state.subagents, [subagent.sessionKey]: subagent } }
}

function resolveMark(mark: UnreadMark, transcript: Transcript | undefined): UnreadMark {
  if (mark.kind !== 'pending' || transcript?.status !== 'ready') return mark
  const messageId =
    mark.readSeq === undefined
      ? firstUnreadId(transcript.messages, mark.lastReadAt)
      : firstUnreadAfterSeq(transcript.messages, mark.readSeq)
  if (!messageId) return { kind: 'none' }
  return mark.readSeq === undefined
    ? { kind: 'at', messageId }
    : { kind: 'at', messageId, readSeq: mark.readSeq }
}

function openExisting(state: AssistantState, session: Session): OpenSession {
  const mark: UnreadMark = !session.unread
    ? { kind: 'none' }
    : session.readSeq === undefined
      ? { kind: 'pending', lastReadAt: session.readThrough }
      : { kind: 'pending', lastReadAt: null, readSeq: session.readSeq }
  return {
    kind: 'existing',
    key: session.key,
    unread: resolveMark(mark, state.transcripts[session.key]),
  }
}

function openKnownSession(state: AssistantState, key: string): OpenSession {
  const session = state.index.sessions.find((candidate) => candidate.key === key)
  if (session) return openExisting(state, session)
  return { kind: 'existing', key, unread: { kind: 'none' } }
}

function agentView(state: AssistantState, agentId: string): View {
  return { kind: 'agent', agentId, session: openKnownSession(state, mainSessionKey(agentId)) }
}

function defaultView(state: AssistantState): View | null {
  const agents = state.index.agents
  const agent =
    agents.find((candidate) => candidate.isDefault) ?? firstGetStartedBot(agents) ?? agents[0]
  return agent ? agentView(state, agent.id) : null
}

function agentIdFromKey(sessionKey: string): string | null {
  return /^agent:([^:]+):/.exec(sessionKey)?.[1] ?? null
}

function groupView(
  state: AssistantState,
  groupId: string,
  coordinatorId: string,
  sessionKey: string,
): View {
  const session = state.index.sessions.find((candidate) => candidate.key === sessionKey)
  return {
    kind: 'group',
    groupId,
    coordinatorId,
    session: session
      ? openExisting(state, session)
      : { kind: 'existing', key: sessionKey, unread: { kind: 'none' } },
  }
}

function sessionView(state: AssistantState, sessionKey: string): View | null {
  const team = state.index.serverTeams?.find((candidate) => candidate.sessionKey === sessionKey)
  if (team) return groupView(state, team.id, team.coordinatorId, sessionKey)
  const session = state.index.sessions.find((candidate) => candidate.key === sessionKey)
  if (session?.briefing) return agentView(state, session.agentId)
  if (session) {
    return { kind: 'agent', agentId: session.agentId, session: openExisting(state, session) }
  }
  const agentId = agentIdFromKey(sessionKey)
  if (!agentId) return state.view
  return {
    kind: 'agent',
    agentId,
    session: { kind: 'existing', key: sessionKey, unread: { kind: 'none' } },
  }
}

function appendLocalEvents(
  state: AssistantState,
  events: readonly LocalSystemEvent[],
): AssistantState {
  if (events.length === 0) return state
  const localEvents = [...state.localEvents, ...events].slice(-MAX_LOCAL_EVENTS)
  return { ...state, localEvents }
}

function nextRosterOrder(previous: readonly string[], agents: readonly { id: string }[]): string[] {
  if (previous.length === 0) return agents.map((agent) => agent.id)
  const incoming = new Set(agents.map((agent) => agent.id))
  const kept = previous.filter((id) => incoming.has(id))
  const seen = new Set(kept)
  for (const agent of agents) {
    if (seen.has(agent.id)) continue
    kept.push(agent.id)
    seen.add(agent.id)
  }
  return kept
}

function isSidebarChat(message: Message): boolean {
  if (message.display === false) return false
  if (message.provenance?.kind === 'internal_system') return false
  if (message.role === 'user') return true
  if (message.role !== 'assistant') return false
  if (message.attachments.length > 0) return true
  return !isSilentAssistantText(message.text)
}

function noteChatActivity(
  state: AssistantState,
  sessionKey: string,
  message: Message,
): AssistantState {
  const agentId = agentIdFromKey(sessionKey)
  if (!agentId || sessionKey !== mainSessionKey(agentId) || !isSidebarChat(message)) return state
  const activity = state.chatActivity ?? {}
  const previous = activity[agentId] ?? 0
  if (message.timestamp <= previous) return state
  return { ...state, chatActivity: { ...activity, [agentId]: message.timestamp } }
}

function withRoutineDiffs(state: AssistantState, nextIndex: AssistantIndex): AssistantState {
  return { ...state, index: nextIndex }
}

function withLoading(
  transcripts: AssistantState['transcripts'],
  sessionKey: string,
): AssistantState['transcripts'] {
  return transcripts[sessionKey]
    ? transcripts
    : { ...transcripts, [sessionKey]: { status: 'loading' } }
}

function touchTranscriptOrder(order: readonly string[], sessionKey: string): string[] {
  if (order.at(-1) === sessionKey) return order as string[]
  return [...order.filter((key) => key !== sessionKey), sessionKey]
}

function dropTranscriptOrder(order: readonly string[], sessionKey: string): string[] {
  return order.includes(sessionKey)
    ? order.filter((key) => key !== sessionKey)
    : (order as string[])
}

function newestSeq(messages: readonly Message[]): number | undefined {
  let newest: number | undefined
  for (const message of messages) {
    if (typeof message.seq !== 'number') continue
    if (newest === undefined || message.seq > newest) newest = message.seq
  }
  return newest
}

function protectedTranscriptKeys(state: AssistantState): Set<string> {
  const keys = new Set<string>()
  const session = state.view?.session
  if (session?.kind === 'existing') keys.add(session.key)
  if (state.view?.kind === 'group') {
    for (const key of teamMemberKeys(getBotTeam(state.view.groupId))) keys.add(key)
  }
  if (state.rail.child) keys.add(state.rail.child)
  return keys
}

function pruneTranscripts(state: AssistantState): AssistantState {
  const ready = Object.entries(state.transcripts).flatMap(([key, transcript]) =>
    transcript.status === 'ready' ? [[key, transcript.messages.length] as const] : [],
  )
  let count = ready.length
  let messages = ready.reduce((sum, [, size]) => sum + size, 0)
  if (count <= MAX_CACHED_TRANSCRIPTS && messages <= MAX_CACHED_MESSAGES) return state
  const present = new Set(ready.map(([key]) => key))
  const ordered = [
    ...state.transcriptOrder.filter((key) => present.has(key)),
    ...ready.map(([key]) => key).filter((key) => !state.transcriptOrder.includes(key)),
  ]
  const protectedKeys = protectedTranscriptKeys(state)
  const evict: string[] = []
  for (const key of ordered) {
    if (count <= MAX_CACHED_TRANSCRIPTS && messages <= MAX_CACHED_MESSAGES) break
    if (protectedKeys.has(key)) continue
    const transcript = state.transcripts[key]
    if (transcript?.status !== 'ready') continue
    if ((state.historyReads[key]?.pending ?? 0) > 0) continue
    evict.push(key)
    count -= 1
    messages -= transcript.messages.length
  }
  if (evict.length === 0) return state
  const removed = new Set(evict)
  return {
    ...state,
    transcripts: Object.fromEntries(
      Object.entries(state.transcripts).filter(([key]) => !removed.has(key)),
    ),
    historyPaging: Object.fromEntries(
      Object.entries(state.historyPaging).filter(([key]) => !removed.has(key)),
    ),
    transcriptOrder: state.transcriptOrder.filter((key) => !removed.has(key)),
  }
}

function withView(state: AssistantState, view: View | null): AssistantState {
  let { transcripts, rail, transcriptOrder } = state
  const entering = view?.session
  if (entering?.kind === 'draft' && !transcripts[entering.key]) {
    transcripts = { ...transcripts, [entering.key]: { status: 'ready', messages: [] } }
    transcriptOrder = touchTranscriptOrder(transcriptOrder, entering.key)
  } else if (entering) {
    transcripts = withLoading(transcripts, entering.key)
    if (transcripts[entering.key]?.status === 'ready') {
      transcriptOrder = touchTranscriptOrder(transcriptOrder, entering.key)
    }
  }
  const child = rail.child ? state.subagents[rail.child] : undefined
  if (rail.child && child?.parentSessionKey !== entering?.key) rail = { ...rail, child: null }
  const compose = state.compose?.sessionKey === entering?.key ? state.compose : null
  return { ...state, view, transcripts, rail, compose, transcriptOrder }
}

function selectSubagent(state: AssistantState, sessionKey: string | null): AssistantState {
  const rail: Rail = { open: true, tab: 'workers', child: sessionKey }
  const parent = sessionKey ? state.subagents[sessionKey]?.parentSessionKey : undefined
  const viewed =
    parent && parent !== openSessionKey(state) ? withView(state, sessionView(state, parent)) : state
  return {
    ...viewed,
    rail,
    transcripts: sessionKey ? withLoading(viewed.transcripts, sessionKey) : viewed.transcripts,
  }
}

function mapViewSession(
  view: View | null,
  map: (session: OpenSession) => OpenSession,
): View | null {
  if (!view?.session) return view
  const session = map(view.session)
  return session === view.session ? view : { ...view, session }
}

function selectIndex(state: SteadyAssistantState): AssistantIndex {
  return projectIndex(state.index, state.optimistic ?? emptyOptimistic)
}

function viewAgentId(view: View | null): string | null {
  if (!view) return null
  if (view.kind === 'agent') return view.agentId
  if (view.kind === 'group') return view.coordinatorId
  return null
}

function withOptimisticView(state: AssistantState, optimistic: OptimisticOverlay): AssistantState {
  const next = { ...state, optimistic }
  const projected = projectIndex(state.index, optimistic)
  const agentId = viewAgentId(next.view)
  const stale =
    next.view !== null &&
    next.view.kind !== 'home' &&
    (projected.agents.length === 0 ||
      (agentId !== null &&
        !projected.agents.some((agent) => agent.id === agentId) &&
        !agentId.startsWith('pending:')))
  if (next.view && !stale) return next
  const fallback = {
    ...next,
    index: state.index,
    optimistic,
  }
  return withView(fallback, defaultView({ ...fallback, index: projected }))
}

function reducePush(state: AssistantState, event: StoreEvent): AssistantState {
  switch (event.type) {
    case 'send-latency':
      return state
    case 'index': {
      const lastDataId = state.serverDataId ?? state.index.serverDataId
      const incomingDataId = event.index.serverDataId
      const serverDataId = incomingDataId ?? lastDataId
      const resetCache =
        incomingDataId !== undefined && lastDataId !== undefined && incomingDataId !== lastDataId
      const base = resetCache
        ? {
            ...state,
            transcripts: {},
            transcriptOrder: [],
            historyPaging: {},
            historyReads: {},
            reactions: {},
            queues: {},
            pendingQueues: {},
          }
        : state
      const optimistic = reconcileOverlay(base.optimistic, event.index)
      const rosterOrder = nextRosterOrder(base.rosterOrder ?? [], event.index.agents)
      const view = mapViewSession(base.view, (session) =>
        session.kind === 'existing' &&
        session.unread.kind !== 'none' &&
        event.index.sessions.some((row) => row.key === session.key && !row.unread)
          ? { ...session, unread: { kind: 'none' } }
          : session,
      )
      const next = withRoutineDiffs(
        { ...base, optimistic, rosterOrder, view, serverDataId },
        event.index,
      )
      const projected = projectIndex(event.index, optimistic)
      const agentId = viewAgentId(next.view)
      const stale =
        next.view !== null &&
        (projected.agents.length === 0 ||
          (agentId !== null && !projected.agents.some((agent) => agent.id === agentId)))
      return next.view && !stale ? next : withView(next, defaultView({ ...next, index: projected }))
    }
    case 'optimistic':
      return withOptimisticView(state, event.optimistic)
    case 'stopping':
      return {
        ...state,
        stopping:
          event.runId === null
            ? omit(state.stopping, event.sessionKey)
            : { ...state.stopping, [event.sessionKey]: event.runId },
      }
    case 'snapshot': {
      const indexed = reducePush({ ...state, synced: true }, { type: 'index', index: event.index })
      const applied = (event.subagents ?? []).reduce(
        applySubagent,
        event.runs.reduce(applyRun, indexed),
      )
      const activeRuns = new Set(
        event.runs
          .filter((run) => run.state === 'running' && !run.routine)
          .map((run) => run.sessionKey),
      )
      const stopping = Object.fromEntries(
        Object.entries(applied.stopping).filter(([sessionKey]) => activeRuns.has(sessionKey)),
      )
      return { ...applied, stopping, teamRouting: event.routing ?? [] }
    }
    case 'run':
      return applyRun(state, event.run)
    case 'team-routing': {
      const same =
        state.teamRouting.length === event.routing.length &&
        state.teamRouting.every((item, index) => {
          const next = event.routing[index]
          return (
            next !== undefined &&
            item.sessionKey === next.sessionKey &&
            item.post === next.post &&
            item.bot === next.bot
          )
        })
      return same ? state : { ...state, teamRouting: event.routing }
    }
    case 'draft': {
      const run = state.runs[event.runId]
      if (run?.state !== 'running') return state
      return {
        ...state,
        runs: { ...state.runs, [run.runId]: { ...run, draft: run.draft + event.text } },
      }
    }
    case 'subagent':
      return applySubagent(state, event.subagent)
    case 'message': {
      const noted = noteChatActivity(state, event.sessionKey, event.message)
      const transcript = noted.transcripts[event.sessionKey]
      const transcripts =
        transcript?.status === 'ready'
          ? {
              ...noted.transcripts,
              [event.sessionKey]: {
                status: 'ready' as const,
                messages: upsertMessages(transcript.messages, [event.message]),
              },
            }
          : noted.transcripts
      return {
        ...withLiveRows(noted, event.sessionKey, [event.message]),
        transcripts,
        pendingQueues: reconcilePendingTeamPosts(state.pendingQueues, event.sessionKey, [
          event.message,
        ]),
        outbox: reconcileOutbox(noted.outbox, event.sessionKey, [event.message], {
          crossSession: transcript?.status === 'ready',
        }),
        streaming:
          event.message.role === 'assistant'
            ? omit(noted.streaming, event.sessionKey)
            : noted.streaming,
      }
    }
    case 'backfill': {
      const transcript = state.transcripts[event.sessionKey]
      const base = withLiveRows(state, event.sessionKey, event.messages)
      if (transcript?.status !== 'ready') {
        return withOlderPage(base, event.sessionKey, event.hasMore)
      }
      const previousIds = new Set(transcript.messages.map((message) => message.id))
      const reads = base.historyReads[event.sessionKey]
      const messages = event.keepOlder
        ? (() => {
            const merged = upsertMessages(transcript.messages, event.messages)
            return reads ? upsertMessages(merged, reads.live) : merged
          })()
        : event.replace
          ? upsertMessages(event.messages, reads?.live ?? [])
          : upsertMessages(transcript.messages, event.messages)
      const next = {
        ...base,
        transcripts: {
          ...state.transcripts,
          [event.sessionKey]: { status: 'ready' as const, messages },
        },
        pendingQueues: reconcilePendingTeamPosts(
          state.pendingQueues,
          event.sessionKey,
          event.messages,
        ),
        outbox: reconcileOutbox(state.outbox, event.sessionKey, event.messages, { previousIds }),
      }
      return event.keepOlder ? next : withOlderPage(next, event.sessionKey, event.hasMore)
    }
    case 'open-session':
    case 'select-session':
      return withView(state, sessionView(state, event.sessionKey))
    case 'reveal-message':
      return {
        ...state,
        reveal: {
          sessionKey: event.sessionKey,
          messageId: event.messageId,
          ...(event.highlight ? { highlight: event.highlight } : {}),
        },
      }
    case 'reveal-done':
      return state.reveal?.sessionKey === event.sessionKey &&
        state.reveal.messageId === event.messageId
        ? { ...state, reveal: null }
        : state
    case 'select-agent':
      return withView(state, agentView(state, event.agentId))
    case 'select-home':
      return withView(state, { kind: 'home' })
    case 'select-group':
      return withView(state, groupView(state, event.groupId, event.coordinatorId, event.sessionKey))
    case 'local-events':
      return appendLocalEvents(
        { ...state, localEventSeq: state.localEventSeq + event.events.length },
        event.events,
      )
    case 'rail-open':
      return { ...state, rail: { ...state.rail, open: event.open } }
    case 'rail-tab':
      return { ...state, rail: { ...state.rail, open: true, tab: normalizeRailTab(event.tab) } }
    case 'select-subagent':
      return selectSubagent(state, event.sessionKey)
    case 'history-requested': {
      const reads = state.historyReads[event.sessionKey] ?? { pending: 0, live: [] }
      return {
        ...state,
        historyReads: {
          ...state.historyReads,
          [event.sessionKey]: { ...reads, pending: reads.pending + 1 },
        },
      }
    }
    case 'history-stale': {
      const reads = state.historyReads[event.sessionKey]
      if (!reads) return state
      const historyReads =
        reads.pending > 1
          ? { ...state.historyReads, [event.sessionKey]: { ...reads, pending: reads.pending - 1 } }
          : omit(state.historyReads, event.sessionKey)
      return { ...state, historyReads }
    }
    case 'history-forget': {
      if (!state.transcripts[event.sessionKey] && !state.historyPaging[event.sessionKey]) {
        return state
      }
      return {
        ...state,
        transcripts: omit(state.transcripts, event.sessionKey),
        transcriptOrder: dropTranscriptOrder(state.transcriptOrder, event.sessionKey),
        historyPaging: omit(state.historyPaging, event.sessionKey),
        historyReads: omit(state.historyReads, event.sessionKey),
      }
    }
    case 'history': {
      const reads = state.historyReads[event.sessionKey]
      const historyReads =
        reads && reads.pending > 1
          ? { ...state.historyReads, [event.sessionKey]: { ...reads, pending: reads.pending - 1 } }
          : omit(state.historyReads, event.sessionKey)
      const previous = state.transcripts[event.sessionKey]
      let transcript: Transcript = event.transcript
      if (event.transcript.status === 'ready') {
        let messages = reads
          ? upsertMessages(event.transcript.messages, reads.live)
          : event.transcript.messages
        if (previous?.status === 'ready' && event.keepOlder) {
          messages = upsertMessages(previous.messages, messages)
        } else if (event.keepNewerLive && previous?.status === 'ready') {
          messages = mergeNewerLiveMessages(previous.messages, messages)
        }
        transcript = { status: 'ready', messages }
      }
      const next = reducePush(
        { ...state, historyReads },
        { type: 'transcript', sessionKey: event.sessionKey, transcript },
      )
      return previous?.status === 'ready' && event.keepOlder && event.transcript.status === 'ready'
        ? next
        : withOlderPage(next, event.sessionKey, event.hasMore)
    }
    case 'member-marker-search': {
      const current = state.memberMarkerSearch[event.sessionKey] === true
      if (current === event.active) return state
      return {
        ...state,
        memberMarkerSearch: event.active
          ? { ...state.memberMarkerSearch, [event.sessionKey]: true }
          : omit(state.memberMarkerSearch, event.sessionKey),
      }
    }
    case 'history-older-requested': {
      const paging = state.historyPaging[event.sessionKey]
      if (paging?.older !== 'more') return state
      return {
        ...state,
        historyPaging: {
          ...state.historyPaging,
          [event.sessionKey]: { ...paging, older: 'loading' },
        },
      }
    }
    case 'history-older': {
      const paging = state.historyPaging[event.sessionKey]
      if (paging?.older !== 'loading') return state
      const transcript = state.transcripts[event.sessionKey]
      let next = state
      if (transcript?.status === 'ready') {
        const reads = state.historyReads[event.sessionKey]
        const messages = event.replace
          ? upsertMessages(event.messages, reads?.live ?? [])
          : prependOlderMessages(transcript.messages, event.messages)
        if (messages !== transcript.messages) {
          next = {
            ...state,
            transcripts: {
              ...state.transcripts,
              [event.sessionKey]: { status: 'ready', messages },
            },
          }
        }
      }
      return settleOlderPage(next, event.sessionKey, event.hasMore)
    }
    case 'history-older-failed': {
      const paging = state.historyPaging[event.sessionKey]
      if (paging?.older !== 'loading') return state
      return {
        ...state,
        historyPaging: {
          ...state.historyPaging,
          [event.sessionKey]: { ...paging, older: 'more' },
        },
      }
    }
    case 'transcript': {
      const previous = state.transcripts[event.sessionKey]
      const previousIds =
        previous?.status === 'ready'
          ? new Set(previous.messages.map((message) => message.id))
          : undefined
      const transcript =
        event.transcript.status === 'failed' && previous?.status === 'ready'
          ? previous
          : event.transcript
      const transcripts = { ...state.transcripts, [event.sessionKey]: transcript }
      const transcriptOrder =
        event.transcript.status === 'ready'
          ? touchTranscriptOrder(state.transcriptOrder, event.sessionKey)
          : state.transcriptOrder
      const view = mapViewSession(state.view, (session) =>
        session.kind === 'existing' && session.key === event.sessionKey
          ? { ...session, unread: resolveMark(session.unread, transcript) }
          : session,
      )
      const outbox =
        transcript.status === 'ready'
          ? reconcileOutbox(state.outbox, event.sessionKey, transcript.messages, { previousIds })
          : state.outbox
      const pendingQueues =
        transcript.status === 'ready'
          ? reconcilePendingTeamPosts(state.pendingQueues, event.sessionKey, transcript.messages)
          : state.pendingQueues
      return withOlderPage(
        { ...state, transcripts, transcriptOrder, view, pendingQueues, outbox },
        event.sessionKey,
        event.hasMore,
      )
    }
    case 'queue':
      return {
        ...state,
        queues: event.items.length
          ? { ...state.queues, [event.sessionKey]: event.items }
          : omit(state.queues, event.sessionKey),
        pendingQueues: reconcilePendingQueues(state.pendingQueues, event.sessionKey, event.items),
      }
    case 'queue-optimistic':
      return {
        ...state,
        queues: event.items.length
          ? { ...state.queues, [event.sessionKey]: event.items }
          : omit(state.queues, event.sessionKey),
      }
    case 'pending-queue-add': {
      const existing = state.pendingQueues[event.sessionKey] ?? []
      if (existing.some((item) => item.messageId === event.item.messageId)) return state
      return {
        ...state,
        pendingQueues: setPendingQueue(state.pendingQueues, event.sessionKey, [
          ...existing,
          event.item,
        ]),
      }
    }
    case 'pending-queue-update':
      return {
        ...state,
        pendingQueues: setPendingQueue(state.pendingQueues, event.sessionKey, event.items),
      }
    case 'outbox-move-to-queue': {
      const currentOutbox = state.outbox[event.sessionKey] ?? []
      const remainingOutbox = currentOutbox.filter((entry) => entry.message.id !== event.messageId)
      const outbox = remainingOutbox.length
        ? { ...state.outbox, [event.sessionKey]: remainingOutbox }
        : omit(state.outbox, event.sessionKey)
      const existing = state.pendingQueues[event.sessionKey] ?? []
      const pendingQueues = existing.some((item) => item.messageId === event.item.messageId)
        ? state.pendingQueues
        : setPendingQueue(state.pendingQueues, event.sessionKey, [...existing, event.item])
      return { ...state, outbox, pendingQueues }
    }
    case 'pending-queue-settled': {
      const current = state.pendingQueues[event.sessionKey] ?? []
      const pendingItem = current.find((item) => item.messageId === event.clientKey)
      const view =
        event.delivery.state === 'delivered'
          ? mapViewSession(state.view, (session) =>
              session.key === event.sessionKey &&
              (session.kind === 'draft' || session.unread.kind !== 'none')
                ? { kind: 'existing', key: session.key, unread: { kind: 'none' } }
                : session,
            )
          : state.view
      if (event.delivery.state !== 'delivered') {
        const pendingQueues = setPendingQueue(
          state.pendingQueues,
          event.sessionKey,
          current.filter((item) => item.messageId !== event.clientKey),
        )
        const entry: TimelineEntry = {
          message: event.message,
          delivery: event.delivery,
          clientKey: event.clientKey,
        }
        const outbox = {
          ...state.outbox,
          [event.sessionKey]: [...(state.outbox[event.sessionKey] ?? []), entry],
        }
        return { ...state, pendingQueues, outbox, view }
      }
      if (!pendingItem) return view === state.view ? state : { ...state, view }
      const runId = event.runId
      const inServerQueue = Object.values(state.queues).some((items) =>
        items.some(
          (item) =>
            item.messageId === event.clientKey || (runId !== undefined && item.turnId === runId),
        ),
      )
      const started = runId !== undefined && runId in state.runs
      if (inServerQueue || started || !selectWorking(state, event.sessionKey)) {
        const pendingQueues = setPendingQueue(
          state.pendingQueues,
          event.sessionKey,
          current.filter((item) => item.messageId !== event.clientKey),
        )
        const transcript = state.transcripts[event.sessionKey]
        const inTranscript =
          transcript?.status === 'ready' &&
          transcript.messages.some((message) => message.id === event.clientKey)
        const outbox =
          !inServerQueue && !inTranscript
            ? {
                ...state.outbox,
                [event.sessionKey]: [
                  ...(state.outbox[event.sessionKey] ?? []),
                  {
                    message: event.message,
                    delivery: { state: 'delivered' as const },
                    clientKey: event.clientKey,
                  },
                ],
              }
            : state.outbox
        return { ...state, pendingQueues, outbox, view }
      }
      const pendingQueues = setPendingQueue(
        state.pendingQueues,
        event.sessionKey,
        current.map((item) =>
          item.messageId === event.clientKey
            ? { ...item, ...(runId ? { turnId: runId } : {}), settled: true as const }
            : item,
        ),
      )
      return { ...state, pendingQueues, view }
    }
    case 'send-checked':
      return {
        ...state,
        outbox: settleChecked(state.outbox, event.sessionKey, event.clientKey, event.stored),
      }
    case 'outbox-add': {
      const entry: TimelineEntry = {
        message: event.message,
        delivery: { state: 'sending' },
        ...(event.clientKey ? { clientKey: event.clientKey } : {}),
      }
      const outbox = {
        ...state.outbox,
        [event.sessionKey]: [...(state.outbox[event.sessionKey] ?? []), entry],
      }
      const view =
        state.view?.kind === 'agent' &&
        state.view.session === null &&
        agentIdFromKey(event.sessionKey) === state.view.agentId
          ? { ...state.view, session: { kind: 'draft' as const, key: event.sessionKey } }
          : state.view
      return withView({ ...state, outbox }, view)
    }
    case 'reactions': {
      const previous = state.reactions[event.sessionKey]?.[event.messageId] ?? []
      return reducePush(state, {
        type: 'reactions-set',
        sessionKey: event.sessionKey,
        messageId: event.messageId,
        views: mergeReactions(
          event.reactions,
          previous,
          localEmojis(previous),
          t('chat.reaction.savedLocally'),
        ),
      })
    }
    case 'reactions-loaded':
      return { ...state, reactions: { ...state.reactions, [event.sessionKey]: event.reactions } }
    case 'reactions-set': {
      const others = omit(state.reactions[event.sessionKey] ?? {}, event.messageId)
      const session = event.views.length ? { ...others, [event.messageId]: event.views } : others
      return { ...state, reactions: { ...state.reactions, [event.sessionKey]: session } }
    }
    case 'compose':
      return { ...state, compose: event.intent }
    case 'truncate': {
      const transcript = state.transcripts[event.sessionKey]
      if (transcript?.status !== 'ready') return state
      const messages = truncateAt(transcript.messages, event.messageId)
      if (messages === transcript.messages) return state
      const removedTurns = new Set(
        transcript.messages
          .slice(messages.length)
          .map((row) => row.serverTurnId ?? row.workTurn?.id),
      )
      const runs = Object.fromEntries(
        Object.entries(state.runs).filter(
          ([, run]) =>
            run.sessionKey !== event.sessionKey ||
            run.state !== 'aborted' ||
            !removedTurns.has(run.runId),
        ),
      )
      return {
        ...state,
        runs,
        transcripts: {
          ...state.transcripts,
          [event.sessionKey]: { status: 'ready', messages },
        },
        transcriptOrder: touchTranscriptOrder(state.transcriptOrder, event.sessionKey),
      }
    }
    case 'outbox-settled': {
      const pending = state.outbox[event.sessionKey]
      const outbox = pending
        ? {
            ...state.outbox,
            [event.sessionKey]: pending.map((entry) =>
              entry.message.id === event.messageId ? { ...entry, delivery: event.delivery } : entry,
            ),
          }
        : state.outbox
      const view =
        event.delivery.state === 'delivered'
          ? mapViewSession(state.view, (session) =>
              session.key === event.sessionKey &&
              (session.kind === 'draft' || session.unread.kind !== 'none')
                ? { kind: 'existing', key: session.key, unread: { kind: 'none' } }
                : session,
            )
          : state.view
      return { ...state, outbox, view }
    }
    case 'outbox-discard': {
      const pending = state.outbox[event.sessionKey]
      if (!pending) return state
      const entry = pending.find((row) => row.message.id === event.messageId)
      if (!entry || entry.delivery.state !== 'failed') return state
      const remaining = pending.filter((row) => row.message.id !== event.messageId)
      return {
        ...state,
        outbox: remaining.length
          ? { ...state.outbox, [event.sessionKey]: remaining }
          : omit(state.outbox, event.sessionKey),
      }
    }
  }
}

export function applyPush(state: AssistantState, event: StoreEvent): AssistantState {
  const next = reducePush(state, event)
  return next.transcripts === state.transcripts && next.view === state.view
    ? next
    : pruneTranscripts(next)
}

export function openSessionKey(state: SteadyAssistantState): string | null {
  return state.view?.session?.key ?? null
}

function openMainAgent(state: SteadyAssistantState): string | null {
  const view = state.view
  return view?.kind === 'agent' && view.session?.key === mainSessionKey(view.agentId)
    ? view.agentId
    : null
}

function unreadShown(state: SteadyAssistantState, sessions: readonly Session[]): number {
  const open = openSessionKey(state)
  const mainAgent = openMainAgent(state)
  const shown = (session: Session) =>
    session.key === open || (session.briefing && session.agentId === mainAgent)
  return sessions.reduce((sum, session) => sum + (shown(session) ? 0 : session.unreadCount), 0)
}

export function selectAgents(state: SteadyAssistantState): Agent[] {
  const index = selectIndex(state)
  const activity = state.chatActivity ?? {}
  const order = state.rosterOrder ?? []
  const rank = new Map(order.map((id, index) => [id, index]))
  const placed = (id: string) => rank.get(id) ?? (order.length === 0 ? 0 : order.length)
  const agents = index.agents.map((agent) => ({
    ...agent,
    unread: unreadShown(
      state,
      index.sessions.filter(
        (session) =>
          session.agentId === agent.id &&
          !isHistoricalClassifyChat(session.key) &&
          !isTeamSessionKey(session.key),
      ),
    ),
  }))
  return agents.sort((a, b) => {
    const byActivity = (activity[b.id] ?? 0) - (activity[a.id] ?? 0)
    if (byActivity !== 0) return byActivity
    const byDefault = Number(b.isDefault) - Number(a.isDefault)
    if (byDefault !== 0) return byDefault
    return placed(a.id) - placed(b.id)
  })
}

export function selectAgentPending(state: SteadyAssistantState, agentId: string): boolean {
  const overlay = state.optimistic ?? emptyOptimistic
  return (
    isPending(overlay, pendingAgentKey(agentId)) ||
    isPending(overlay, pendingPlaceholderKey(agentId))
  )
}

export function selectRoutinePending(state: AssistantState, routineId: string): boolean {
  return isPending(state.optimistic ?? emptyOptimistic, pendingRoutineKey(routineId))
}

export function selectAgentSessions(state: AssistantState, agentId: string): Session[] {
  return selectIndex(state)
    .sessions.filter(
      (session) =>
        session.agentId === agentId && !session.briefing && !isHistoricalClassifyChat(session.key),
    )
    .sort(byNewest)
}

export function selectCurrentAgent(state: SteadyAssistantState): Agent | null {
  const view = state.view
  if (!view) return null
  const agentId =
    view.kind === 'group' ? view.coordinatorId : view.kind === 'agent' ? view.agentId : null
  if (!agentId) return null
  return selectIndex(state).agents.find((agent) => agent.id === agentId) ?? null
}

export function selectRoutines(state: AssistantState): Routine[] {
  return selectIndex(state).routines
}

const NO_QUEUE: QueuedMessage[] = []

function queueOf(
  queues: AssistantState['queues'],
  pendingQueues: AssistantState['pendingQueues'],
  sessionKey: string,
): QueuedMessage[] {
  const confirmed = queues[sessionKey] ?? NO_QUEUE
  const pending = pendingQueues[sessionKey]
  if (!pending?.length) return confirmed
  const seen = new Set(confirmed.map((item) => item.messageId))
  const extra = pending.filter((item) => !seen.has(item.messageId))
  if (extra.length === 0) return confirmed
  return confirmed.length === 0 ? extra : [...confirmed, ...extra]
}

export function selectQueue(state: AssistantState, sessionKey: string | null): QueuedMessage[] {
  if (!sessionKey) return NO_QUEUE
  return queueOf(state.queues, state.pendingQueues, sessionKey)
}

export type KeyedQueueItem = { sessionKey: string; item: QueuedMessage }

export function selectKeyedQueueFrom(
  queues: AssistantState['queues'],
  pendingQueues: AssistantState['pendingQueues'],
  sessionKeys: readonly string[],
): KeyedQueueItem[] {
  return sessionKeys.flatMap((sessionKey) =>
    queueOf(queues, pendingQueues, sessionKey).map((item) => ({ sessionKey, item })),
  )
}

export function selectTeamKeyedQueue(
  queues: AssistantState['queues'],
  pendingQueues: AssistantState['pendingQueues'],
  team: BotTeam | null | undefined,
  transcripts: AssistantState['transcripts'],
): KeyedQueueItem[] {
  const entries = selectKeyedQueueFrom(queues, pendingQueues, teamChatKeys(team))
  if (!team || !hasSeats(team)) return entries
  const teamTranscript = transcripts[team.sessionKey]
  if (teamTranscript?.status !== 'ready') return entries
  const storedPosts = new Map(
    teamTranscript.messages.flatMap((message) =>
      message.team?.conversation === team.id &&
      message.team.post === message.id &&
      message.team.turn === null
        ? [[message.id, message] as const]
        : [],
    ),
  )
  if (storedPosts.size === 0) return entries
  const pendingTexts = new Map<string, string[]>()
  for (const post of storedPosts.values()) {
    const route = post.teamRoute
    if (!route || post.text.length === 0) continue
    for (const role of route.roles) {
      if (role.role === 'work' || route.done.includes(role.bot)) continue
      const texts = pendingTexts.get(role.bot) ?? []
      texts.push(post.text)
      pendingTexts.set(role.bot, texts)
    }
  }
  const memberBySeat = new Map(
    Object.entries(team.seatKeys).map(([memberId, seatKey]) => [seatKey, memberId] as const),
  )
  return entries.filter(({ sessionKey, item }) => {
    const memberId = memberBySeat.get(sessionKey)
    if (!memberId || item.waitingFor !== undefined) return true
    const transcript = transcripts[sessionKey]
    const message =
      transcript?.status === 'ready'
        ? transcript.messages.find((row) => row.id === item.messageId)
        : undefined
    if (message) {
      const tag = message.team
      if (message.planStep || !tag || tag.role === 'work') return true
      return !(tag.conversation === team.id && storedPosts.has(tag.post))
    }
    const texts = pendingTexts.get(memberId) ?? []
    return !texts.some((text) => item.text === text || item.text.endsWith(text))
  })
}

export function keyedQueueAction(
  entries: readonly KeyedQueueItem[],
  action: QueueAction,
): { sessionKey: string; action: QueueAction } | null {
  const entry = entries.find((candidate) => candidate.item.turnId === action.turnId)
  if (!entry) return null
  if (action.kind !== 'move') return { sessionKey: entry.sessionKey, action }
  const before = entries.filter((candidate) => candidate !== entry).slice(0, action.index)
  const index = before.filter((candidate) => candidate.sessionKey === entry.sessionKey).length
  return { sessionKey: entry.sessionKey, action: { ...action, index } }
}

export function selectRowSessionKeys(
  transcripts: AssistantState['transcripts'],
  sessionKeys: readonly string[],
): ReadonlyMap<string, string> {
  const keys = new Map<string, string>()
  for (const sessionKey of sessionKeys) {
    const transcript = transcripts[sessionKey]
    if (transcript?.status !== 'ready') continue
    for (const message of transcript.messages) keys.set(message.id, sessionKey)
  }
  return keys
}

export function selectTeamRegenerable(
  state: SteadyAssistantState,
  team: BotTeam | null | undefined,
  running: boolean,
): { messageId: string; sessionKey: string } | null {
  if (running || !hasSeats(team)) return null
  let best: { messageId: string; sessionKey: string; at: number } | null = null
  for (const sessionKey of Object.values(team.seatKeys)) {
    const transcript = state.transcripts[sessionKey]
    if (transcript?.status !== 'ready') continue
    const reply = messageTargets(transcript.messages, false).regenerable
    const message = reply ? transcript.messages.find((candidate) => candidate.id === reply) : null
    if (message && (!best || message.timestamp > best.at)) {
      best = { messageId: message.id, sessionKey, at: message.timestamp }
    }
  }
  return best ? { messageId: best.messageId, sessionKey: best.sessionKey } : null
}

export function selectWorking(state: AssistantState, sessionKey: string | null): boolean {
  if (!sessionKey) return false
  return Object.values(state.runs).some(
    (run) => run.sessionKey === sessionKey && run.state === 'running' && !run.routine,
  )
}

function willQueueOnSend(state: AssistantState, sessionKey: string, replaceId?: string): boolean {
  if (replaceId) return false
  if (!selectWorking(state, sessionKey)) return false
  const transcript = state.transcripts[sessionKey]
  if (transcript?.status === 'ready' && waitingOnTerminal(transcript.messages)) return false
  return true
}

export function selectStopping(state: AssistantState, sessionKey: string | null): boolean {
  if (!sessionKey) return false
  return Boolean(state.stopping[sessionKey])
}

function withoutQueued(entries: TimelineEntry[], queue: readonly QueuedMessage[]): TimelineEntry[] {
  const ids = new Set(queue.flatMap((item) => (item.waitingFor ? [] : [item.messageId])))
  if (ids.size === 0) return entries
  return entries.filter(
    (entry) => !ids.has(entry.message.id) && !(entry.clientKey && ids.has(entry.clientKey)),
  )
}

export function selectActiveRun(state: AssistantState, sessionKey: string | null): Run | null {
  if (!sessionKey) return null
  const runId = state.streaming[sessionKey]
  return runId ? (state.runs[runId] ?? null) : null
}

function selectSessionRuns(state: AssistantState, sessionKey: string): Run[] {
  return Object.values(state.runs).filter((run) => run.sessionKey === sessionKey)
}

export function selectSubagents(state: SteadyAssistantState, parentKey: string | null): Subagent[] {
  if (!parentKey) return []
  return Object.values(state.subagents)
    .filter((subagent) => subagent.parentSessionKey === parentKey)
    .sort((a, b) => a.startedAt - b.startedAt)
}

export function selectRecentSubagents(
  state: Pick<AssistantState, 'subagents'>,
  agentId: string | null,
): Subagent[] {
  return Object.values(state.subagents)
    .filter((subagent) => agentId === null || agentIdFromKey(subagent.parentSessionKey) === agentId)
    .sort(
      (a, b) =>
        Number(b.state === 'running') - Number(a.state === 'running') || b.startedAt - a.startedAt,
    )
}

export function selectOpenSubagent(state: SteadyAssistantState): Subagent | null {
  const key = state.rail.child
  return key ? (state.subagents[key] ?? null) : null
}

export function selectRunningSubagentCount(
  state: SteadyAssistantState,
  parentKey: string | null,
): number {
  return selectSubagents(state, parentKey).filter((subagent) => subagent.state === 'running').length
}

export function selectTranscript(state: SteadyAssistantState): Transcript | null {
  const key = openSessionKey(state)
  return key ? (state.transcripts[key] ?? null) : null
}

function runsForGroup(state: AssistantState, sessionKey: string, team: BotTeam | undefined): Run[] {
  const sessionRuns = selectSessionRuns(state, sessionKey)
  const memberKeys = new Set(teamMemberKeys(team))
  if (memberKeys.size === 0) return sessionRuns
  const seen = new Set(sessionRuns.map((run) => run.runId))
  const extra = Object.values(state.runs).filter(
    (run) => run.state === 'running' && !seen.has(run.runId) && memberKeys.has(run.sessionKey),
  )
  return extra.length === 0 ? sessionRuns : [...sessionRuns, ...extra]
}

function subagentsForGroup(
  state: AssistantState,
  sessionKey: string,
  team: BotTeam | undefined,
): Subagent[] {
  const parents = new Set([sessionKey, ...teamMemberKeys(team)])
  return Object.values(state.subagents)
    .filter((subagent) => parents.has(subagent.parentSessionKey))
    .sort((a, b) => a.startedAt - b.startedAt)
}

function groupTimelineFor(
  state: AssistantState,
  groupId: string,
  coordinatorId: string,
  sessionKey: string,
  unreadId: string | null,
  now: number,
  teamBotRecord = false,
): TimelineItem[] {
  const storedGroup = getBotTeam(groupId)
  const memberIds = storedGroup?.memberIds
  const groupTranscript = state.transcripts[sessionKey]
  const groupMessages = groupTranscript?.status === 'ready' ? groupTranscript.messages : []
  const memberMessages: Record<string, readonly Message[]> = {}
  const includeOrphanReplies = new Set<string>()
  for (const memberId of memberIds ?? []) {
    const memberKey = teamMemberKey(storedGroup, memberId)
    if (!memberKey) continue
    const transcript = state.transcripts[memberKey]
    if (transcript?.status === 'ready') memberMessages[memberId] = transcript.messages
    if (!state.memberMarkerSearch[memberKey]) includeOrphanReplies.add(memberId)
  }
  const merged = isServerTeam(storedGroup)
    ? mergeTeamThread({
        team: { id: groupId, sessionKey, coordinatorId, memberIds: memberIds ?? [] },
        members: state.index.agents.map((agent) => ({ id: agent.id, name: agent.name })),
        teamMessages: groupMessages,
        memberMessages,
        ...(hasSeats(storedGroup) ? { memberKeys: storedGroup.seatKeys } : {}),
        teamBotRecord,
      })
    : mergeLocalTeamThread({
        group: {
          id: groupId,
          sessionKey,
          coordinatorId,
          memberIds: memberIds ?? [],
        },
        groupMessages,
        memberMessages,
        includeOrphanReplies,
      })
  const loadedFrom =
    state.historyPaging[sessionKey]?.older === 'more' ? groupMessages[0]?.timestamp : undefined
  const shown =
    loadedFrom === undefined
      ? merged
      : merged.filter((entry) => entry.source === 'group' || entry.message.timestamp >= loadedFrom)
  const delivered: TimelineEntry[] = shown.map((entry) => ({
    message: entry.message,
    delivery: { state: 'delivered' },
    speakerAgentId: entry.speakerAgentId,
    source: entry.source,
    sessionKey: entry.sessionKey,
    ...(entry.postId ? { postId: entry.postId } : {}),
  }))
  const thread: TeamThread = { coordinatorId, coordinatorSessionKey: sessionKey }
  return buildTimeline({
    entries: withoutQueued(
      [...delivered, ...(state.outbox[sessionKey] ?? [])],
      selectQueue(state, sessionKey),
    ),
    firstUnreadId: unreadId,
    runs: runsForGroup(state, sessionKey, storedGroup),
    draft: selectActiveRun(state, sessionKey),
    subagents: subagentsForGroup(state, sessionKey, storedGroup),
    routing: state.teamRouting
      .filter((item) => item.sessionKey === sessionKey)
      .map((item) => ({ post: item.post, bot: item.bot })),
    now,
    group: thread,
  })
}

function timelineFor(
  state: AssistantState,
  sessionKey: string,
  unreadId: string | null,
  now: number,
  direct = false,
): TimelineItem[] {
  const transcript = state.transcripts[sessionKey]
  const messages = transcript?.status === 'ready' ? transcript.messages : []
  const teamTurns = teamTurnIds(messages)
  const delivered: TimelineEntry[] = withoutTeamTurns(messages).map((message) => ({
    message,
    delivery: { state: 'delivered' },
  }))
  const draft = selectActiveRun(state, sessionKey)
  return buildTimeline({
    entries: withoutQueued(
      [...delivered, ...(state.outbox[sessionKey] ?? [])],
      selectQueue(state, sessionKey),
    ),
    firstUnreadId: unreadId,
    runs: selectSessionRuns(state, sessionKey).filter((run) => !teamTurns.has(run.runId)),
    draft: draft && teamTurns.has(draft.runId) ? null : draft,
    subagents: selectSubagents(state, sessionKey),
    now,
    group: null,
    keepStepsOnly: sessionKey.startsWith('worker:'),
    direct,
  })
}

function collectRoutineRuns(state: AssistantState, agentId: string) {
  const sessions = agentRoutineSessions(state.index.sessions, agentId)
  return sessions.flatMap((session) => {
    const transcript = state.transcripts[session.key]
    if (transcript?.status !== 'ready') return []
    return routineRunsFromSession({
      messages: transcript.messages,
      routines: state.index.routines,
      sessionTitle: session.title,
    })
  })
}

export function selectSessionTimeline(
  state: AssistantState,
  sessionKey: string,
  now: number,
): TimelineItem[] {
  return timelineFor(state, sessionKey, null, now)
}

export function selectTimeline(
  state: AssistantState,
  now: number,
  teamBotRecord = false,
): ConversationItem[] {
  const view = state.view
  const session = view?.session
  if (!view || !session) return []
  const unreadId =
    session.kind === 'existing' && session.unread.kind === 'at' ? session.unread.messageId : null
  if (view.kind === 'group') {
    return groupTimelineFor(
      state,
      view.groupId,
      view.coordinatorId,
      session.key,
      unreadId,
      now,
      teamBotRecord,
    )
  }
  return foldExchanges(
    mergeConversationFeed({
      mainItems: timelineFor(state, session.key, unreadId, now, view.kind === 'agent'),
      routineRuns: openMainAgent(state) ? collectRoutineRuns(state, view.agentId) : [],
      localEvents: state.localEvents.filter((event) => event.agentId === view.agentId),
      now,
      atHistoryStart: state.historyPaging[session.key]?.older === 'start',
    }),
    exchangeNames(state.index.agents, view.agentId),
  )
}

const NO_TEAMS: TeamResult = {
  ok: false,
  get error() {
    return t('chat.store.teamsNeedDesktop')
  },
}

const NO_ROUTINES: RoutineActionResult = {
  ok: false,
  get error() {
    return t('chat.store.routinesNeedDesktop')
  },
}

export type AssistantStore = {
  getState(): AssistantState
  subscribe(listener: () => void): () => void
  dispatch(event: LocalEvent): void
  start(): () => void
  send(
    text: string,
    files: UploadedFile[],
    sessionKey?: string,
    options?: SendOptions,
  ): Promise<void>
  upload: MediaUploadApi['upload']
  cancelUpload(upload: string): void
  resend(sessionKey: string, messageId: string): Promise<void>
  discardFailed(sessionKey: string, messageId: string): void
  regenerate(messageId: string, sessionKey?: string): Promise<void>
  retryLastTurn(): Promise<void>
  retryTurn(turnId: string): Promise<void>
  react(messageId: string, emoji: string, sessionKey?: string): Promise<void>
  controls(target: ControlsTarget): Promise<ControlsView>
  patchSession(
    sessionKey: string,
    patch: SettingsPatch,
    previous?: ControlsView,
  ): Promise<PatchResult>
  updateBotModel(target: ControlsTarget, patch: BotModelPatch): Promise<PatchResult>
  abort(sessionKey?: string): Promise<void>
  queue(sessionKey: string, action: QueueAction): Promise<void>
  loadTranscript(sessionKey: string): void
  loadOlder(sessionKey: string): void
  searchMessages(input: MessageSearchInput): Promise<MessageSearchResult>
  revealMessage(
    sessionKey: string,
    messageId: string,
    highlight?: { quote: string; occurrence: number },
  ): void
  reading(sessionKey: string, atBottom: boolean): void
  setRoutineEnabled(id: string, enabled: boolean): Promise<RoutineActionResult>
  updateRoutineSchedule(id: string, schedule: RoutineScheduleInput): Promise<RoutineActionResult>
  runRoutine(id: string): Promise<RoutineActionResult>
  openRoutineSession(id: string): Promise<OpenRoutineResult>
  createRoutine(input: RoutineDraftInput): Promise<RoutineActionResult>
  editRoutine(input: RoutineEditInput): Promise<RoutineActionResult>
  deleteRoutine(id: string): Promise<RoutineActionResult>
  createAgent(input: CreateAgentInput): Promise<CreateAgentResult>
  designBots(): Promise<DesignBotsResult>
  designerSources(): Promise<DesignerSourcesResult>
  designerRecommend(input: DesignerRecommendInput): Promise<DesignerRecommendResult>
  designerApply(input: DesignerApplyInput): Promise<DesignerApplyResult>
  designerDismiss(input: DesignerDismissInput): Promise<DesignerDismissResult>
  designerWeeklyGet(): Promise<DesignerWeeklyResult>
  designerWeeklySet(enabled: boolean): Promise<DesignerWeeklyResult>
  newBotModels(): Promise<NewBotModels>
  deleteAgent(agentId: string): Promise<DeleteAgentResult>
  createTeam(input: SaveTeamInput): Promise<TeamResult>
  updateTeam(input: SaveTeamInput): Promise<TeamResult>
  deleteTeam(id: string): Promise<TeamResult>
  rerouteTeamPost(post: string, bot: string): Promise<TeamRerouteResult>
  cancelTeamPlan(post: string): Promise<TeamResult>
  modelChains(): Promise<ModelChainsView>
  saveModelChain(input: SaveModelChainInput): Promise<SaveModelChainResult>
  botModels(agentId: string, options?: { refresh?: boolean }): Promise<BotModelsLoad>
  applyModel(input: ModelApplyInput): Promise<ModelApplyResult>
}

export type SendOptions = {
  replyTo?: ReplyRef
  replaceId?: string
  attachments?: Message['attachments']
  comments?: CommentRef[]
  keepCompose?: boolean
  onDelivery?: (delivery: Delivery) => void
}

function browserStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
}

function wireComments(comments: readonly CommentRef[]): CommentInput[] {
  return comments.map((item) => ({
    source: item.source,
    quote: item.quote,
    ...(item.comment?.trim() ? { comment: item.comment.trim() } : {}),
    occurrence: item.occurrence,
  }))
}

function lastChatOf(state: AssistantState): LastChat | null {
  const view = state.view
  if (!view) return null
  const dataId = state.index.serverDataId ?? null
  if (view.kind === 'home') return null
  if (view.kind === 'group') return { dataId, target: { kind: 'group', groupId: view.groupId } }
  if (view.agentId.startsWith('pending:')) return null
  const session = view.session
  const sessionKey = session?.kind === 'existing' ? session.key : mainSessionKey(view.agentId)
  return { dataId, target: { kind: 'agent', agentId: view.agentId, sessionKey } }
}

function subscribedKey(state: AssistantState): string | null {
  const session = state.view?.session
  return session?.kind === 'existing' ? session.key : null
}

export function createAssistantStore(
  api: AssistantApi,
  localReactions: LocalReactionStore = createLocalReactionStore(browserStorage()),
  lastChat: LastChatStore | null = null,
): AssistantStore {
  let state = initialState
  let restoring = lastChat ? lastChat.read() : null
  let restoreSettled = !lastChat
  let localIds = 0
  const notifiedFailures = new Set<string>()
  const listeners = new Set<() => void>()

  function notifyRunFailure(sessionKey: string, id: string, failure: RunFailure): void {
    if (!state.synced || openSessionKey(state) !== sessionKey) return
    const key = `${sessionKey}:${failure.turnId ?? id}`
    if (notifiedFailures.has(key)) return
    notifiedFailures.add(key)
    const oldest = notifiedFailures.values().next().value
    if (notifiedFailures.size > MAX_FINISHED_RUNS && oldest) notifiedFailures.delete(oldest)

    const title = runErrorTitle(failure)
    const detail = usageLimitText(failure.error) ?? failure.error.trim()
    showToast(detail && detail !== title ? `${title}\n${detail}` : title, undefined, {
      placement: 'titlebar',
      icon: 'alert',
      tone: 'error',
    })
  }
  const unsent = new Map<string, SendInput>()
  const pendingSends = new Map<string, Promise<string | null>>()
  const pendingModelChanges = new Map<
    string,
    { previous: ControlsView | undefined; notice: SettingsChangeNotice }
  >()

  function recordSettingsNotice(
    notice: SettingsChangeNotice,
    beforeMessageIds?: readonly string[],
  ): void {
    const id = `settings-${String(state.localEventSeq + 1)}`
    dispatch({
      type: 'local-events',
      events: [
        {
          ...settingsChangeEvent(notice, Date.now(), id),
          ...(beforeMessageIds ? { beforeMessageIds } : {}),
        },
      ],
    })
  }

  async function deliver(
    sessionKey: string,
    messageId: string,
    prepare: () => Promise<SendInput>,
  ): Promise<Delivery> {
    let delivery: Delivery
    let clientKey: string | null = null
    try {
      const input = await prepare()
      clientKey = input.clientKey ?? null
      if (clientKey !== null) noteSendLatencyDispatch(clientKey)
      const result = await api.send(input)
      if (clientKey !== null)
        noteSendLatencyResult(clientKey, result.ok, result.ok ? result.runId : null)
      if (input.clientKey) {
        if (result.ok) unsent.delete(input.clientKey)
        else unsent.set(input.clientKey, input)
      }
      delivery = result.ok
        ? { state: 'delivered' }
        : result.unconfirmed
          ? { state: 'unconfirmed', error: result.error }
          : {
              state: 'failed',
              error: result.error,
              ...(input.clientKey ? { retryable: true as const } : {}),
            }
    } catch (error) {
      if (clientKey !== null) noteSendLatencyResult(clientKey, false, null)
      delivery = { state: 'failed', error: errorText(error) }
    }
    dispatch({ type: 'outbox-settled', sessionKey, messageId, delivery })
    return delivery
  }

  async function deliverQueued(
    sessionKey: string,
    message: Message,
    clientKey: string,
    prepare: () => Promise<SendInput>,
    onDelivery?: (delivery: Delivery) => void,
  ): Promise<string | null> {
    let delivery: Delivery
    let runId: string | undefined
    try {
      const input = await prepare()
      const result = await api.send(input)
      if (result.ok) {
        unsent.delete(clientKey)
        runId = result.runId
        delivery = { state: 'delivered' }
      } else {
        unsent.set(clientKey, input)
        delivery = result.unconfirmed
          ? { state: 'unconfirmed', error: result.error }
          : { state: 'failed', error: result.error, retryable: true as const }
      }
    } catch (error) {
      delivery = { state: 'failed', error: errorText(error) }
    }
    onDelivery?.(delivery)
    dispatch({
      type: 'pending-queue-settled',
      sessionKey,
      message,
      clientKey,
      delivery,
      ...(runId ? { runId } : {}),
    })
    return runId ?? null
  }

  function loadReactions(sessionKey: string): void {
    api.listReactions(sessionKey).then(
      (summaries) => {
        const local = localReactions.read(sessionKey)
        const previous = state.reactions[sessionKey] ?? {}
        const ids = new Set([...Object.keys(summaries), ...Object.keys(local)])
        const reactions: SessionReactions = {}
        for (const id of ids) {
          const views = mergeReactions(
            summaries[id] ?? [],
            previous[id] ?? [],
            local[id] ?? [],
            t('chat.reaction.savedLocally'),
          )
          if (views.length) reactions[id] = views
        }
        dispatch({ type: 'reactions-loaded', sessionKey, reactions })
      },
      () => undefined,
    )
  }

  function noteOpen(sessionKey: string | null, seq?: number): void {
    const request = sessionKey === null ? api.noteOpen?.(null) : api.noteOpen?.(sessionKey, seq)
    request?.catch(() => undefined)
  }

  function load(sessionKey: string | null, force = false): void {
    if (sessionKey && force) dispatch({ type: 'history-forget', sessionKey })
    if (sessionKey) dispatch({ type: 'history-requested', sessionKey })
    api.openSession(sessionKey).then(
      (result) => {
        if (!sessionKey) return
        const page = asSessionHistory(result)
        dispatch({
          type: 'history',
          sessionKey,
          transcript: { status: 'ready', messages: page.messages },
          ...(page.hasMore === undefined ? {} : { hasMore: page.hasMore }),
        })
        loadReactions(sessionKey)
      },
      (error: unknown) => {
        if (sessionKey) {
          const transcript: Transcript = { status: 'failed', error: errorText(error) }
          dispatch({ type: 'history', sessionKey, transcript })
        }
      },
    )
  }

  function loadChild(sessionKey: string): void {
    api.readSession(sessionKey).then(
      (result) => {
        const page = asSessionHistory(result)
        dispatch({
          type: 'transcript',
          sessionKey,
          transcript: { status: 'ready', messages: page.messages },
          ...(page.hasMore === undefined ? {} : { hasMore: page.hasMore }),
        })
      },
      (error: unknown) => {
        const transcript: Transcript = { status: 'failed', error: errorText(error) }
        dispatch({ type: 'transcript', sessionKey, transcript })
      },
    )
  }

  function loadOlder(sessionKey: string): void {
    if (!api.loadOlder) return
    const paging = state.historyPaging[sessionKey]
    if (paging?.older !== 'more') return
    const epoch = paging.epoch
    dispatch({ type: 'history-older-requested', sessionKey })
    const giveUp = setTimeout(() => {
      const current = state.historyPaging[sessionKey]
      if (!current || current.epoch !== epoch || current.older !== 'loading') return
      dispatch({ type: 'history-older-failed', sessionKey })
    }, OLDER_LOAD_TIMEOUT_MS)
    api.loadOlder(sessionKey).then(
      (result) => {
        clearTimeout(giveUp)
        const current = state.historyPaging[sessionKey]
        if (!current || current.epoch !== epoch || current.older !== 'loading') return
        const page = asSessionHistory(result)
        dispatch({
          type: 'history-older',
          sessionKey,
          messages: page.messages,
          hasMore: page.hasMore === true,
          ...(page.replace ? { replace: true } : {}),
        })
      },
      () => {
        clearTimeout(giveUp)
        const current = state.historyPaging[sessionKey]
        if (!current || current.epoch !== epoch || current.older !== 'loading') return
        dispatch({ type: 'history-older-failed', sessionKey })
      },
    )
  }

  function openGroupId(current: AssistantState): string | null {
    return current.view?.kind === 'group' ? current.view.groupId : null
  }

  function openGroupMemberKeys(current: AssistantState): string[] {
    if (current.view?.kind !== 'group') return []
    return teamMemberKeys(getBotTeam(current.view.groupId))
  }

  const memberReadSeq = new Map<string, number>()

  async function seekMemberMarker(sessionKey: string, epoch: number): Promise<void> {
    if (!api.loadOlder) return
    let pages = 0
    while (pages < MAX_MEMBER_OLDER_PAGES) {
      if (!openGroupMemberKeys(state).includes(sessionKey)) break
      const paging = state.historyPaging[sessionKey]
      const transcript = state.transcripts[sessionKey]
      if (!paging || paging.epoch !== epoch || paging.older !== 'more') break
      if (transcript?.status !== 'ready' || !hasLeadingMidTurnReplies(transcript.messages)) break
      const beforeCount = transcript.messages.length
      pages += 1
      dispatch({ type: 'history-older-requested', sessionKey })
      let result: SessionHistory
      try {
        result = await api.loadOlder(sessionKey)
      } catch {
        const current = state.historyPaging[sessionKey]
        if (current && current.epoch === epoch && current.older === 'loading') {
          dispatch({ type: 'history-older-failed', sessionKey })
        }
        break
      }
      const current = state.historyPaging[sessionKey]
      if (!current || current.epoch !== epoch || current.older !== 'loading') break
      const page = asSessionHistory(result)
      dispatch({
        type: 'history-older',
        sessionKey,
        messages: page.messages,
        hasMore: page.hasMore === true,
        ...(page.replace ? { replace: true } : {}),
      })
      if (page.replace) break
      const after = state.transcripts[sessionKey]
      const afterCount = after?.status === 'ready' ? after.messages.length : beforeCount
      if (afterCount <= beforeCount) break
    }
    if (state.memberMarkerSearch[sessionKey] && state.historyPaging[sessionKey]?.epoch === epoch) {
      dispatch({ type: 'member-marker-search', sessionKey, active: false })
    }
  }

  function loadMember(sessionKey: string): void {
    const seq = (memberReadSeq.get(sessionKey) ?? 0) + 1
    memberReadSeq.set(sessionKey, seq)
    const requestKeepOlder = state.transcripts[sessionKey]?.status === 'ready'
    dispatch({ type: 'history-requested', sessionKey })
    const request = requestKeepOlder
      ? api.readSession(sessionKey, { keepOlder: true })
      : api.readSession(sessionKey)
    request.then(
      (result) => {
        if (memberReadSeq.get(sessionKey) !== seq) {
          dispatch({ type: 'history-stale', sessionKey })
          return
        }
        const page = asSessionHistory(result)
        const reads = state.historyReads[sessionKey]
        const combined = reads ? upsertMessages(page.messages, reads.live) : page.messages
        const needsOlder =
          !!api.loadOlder &&
          page.hasMore === true &&
          openGroupMemberKeys(state).includes(sessionKey) &&
          hasLeadingMidTurnReplies(combined)
        if (needsOlder) {
          dispatch({ type: 'member-marker-search', sessionKey, active: true })
        } else if (state.memberMarkerSearch[sessionKey]) {
          dispatch({ type: 'member-marker-search', sessionKey, active: false })
        }
        dispatch({
          type: 'history',
          sessionKey,
          transcript: { status: 'ready', messages: page.messages },
          ...(page.hasMore === undefined ? {} : { hasMore: page.hasMore }),
          keepNewerLive: true,
          keepOlder: page.keepOlder,
        })
        if (needsOlder) {
          const epoch = state.historyPaging[sessionKey]?.epoch
          if (epoch !== undefined) void seekMemberMarker(sessionKey, epoch)
        }
      },
      (error: unknown) => {
        if (memberReadSeq.get(sessionKey) !== seq) {
          dispatch({ type: 'history-stale', sessionKey })
          return
        }
        if (state.memberMarkerSearch[sessionKey]) {
          dispatch({ type: 'member-marker-search', sessionKey, active: false })
        }
        const transcript: Transcript = { status: 'failed', error: errorText(error) }
        dispatch({ type: 'history', sessionKey, transcript })
      },
    )
  }

  function refreshTeamMembers(onlyMissing = false): void {
    for (const memberKey of openGroupMemberKeys(state)) {
      if (onlyMissing && state.transcripts[memberKey]) continue
      loadMember(memberKey)
    }
  }

  function ensureRoutineTranscripts(agentId: string): void {
    for (const session of agentRoutineSessions(state.index.sessions, agentId)) {
      if (state.transcripts[session.key]) continue
      loadChild(session.key)
    }
  }

  function isPlaceholderSession(current: AssistantState, sessionKey: string | null): boolean {
    if (!sessionKey) return false
    if (current.index.sessions.some((session) => session.key === sessionKey)) return false
    const agentId = agentIdFromKey(sessionKey)
    if (!agentId) return false
    return (
      !current.index.agents.some((agent) => agent.id === agentId) &&
      current.optimistic.placeholders.some((agent) => agent.id === agentId)
    )
  }

  function settleRestore(event: StoreEvent): void {
    if (restoreSettled) return
    const picked =
      event.type === 'select-agent' ||
      event.type === 'select-home' ||
      event.type === 'select-group' ||
      event.type === 'select-session' ||
      event.type === 'open-session'
    const readiness = picked ? 'skip' : restoreReadiness(state.index)
    if (readiness === 'wait') return
    restoreSettled = true
    const select =
      readiness === 'ready' && restoring
        ? lastChatSelect(restoring, selectIndex(state), loadBotTeams())
        : null
    restoring = null
    if (select) state = applyPush(state, select)
  }

  function dispatch(event: StoreEvent): void {
    if (event.type === 'send-checked' && event.stored) unsent.delete(event.clientKey)
    const previous = state
    const incomingIndex = event.type === 'index' || event.type === 'snapshot' ? event.index : null
    const cacheInvalidated =
      incomingIndex !== null &&
      incomingIndex.serverDataId !== undefined &&
      (previous.serverDataId ?? previous.index.serverDataId) !== undefined &&
      incomingIndex.serverDataId !== (previous.serverDataId ?? previous.index.serverDataId)
    state = applyPush(state, event)
    if (
      event.type === 'backfill' &&
      event.reset === true &&
      event.keepOlder === true &&
      state.transcripts[event.sessionKey]?.status === 'ready'
    ) {
      loadReactions(event.sessionKey)
    }
    if (state === previous) return
    if (state.index !== previous.index) followServerTeams(state.index.serverTeams ?? [])
    settleRestore(event)
    if (restoreSettled && lastChat && state.view !== previous.view) {
      const chat = lastChatOf(state)
      if (chat) lastChat.write(chat)
    }
    for (const listener of listeners) listener()
    if (state.view !== previous.view) leaveSendLatencySession(openSessionKey(state))
    const prevKey = subscribedKey(previous)
    const nextKey = subscribedKey(state)
    const nextPending = nextKey !== null && (state.historyReads[nextKey]?.pending ?? 0) > 0
    const placeholderNow = isPlaceholderSession(state, nextKey)
    const placeholderBefore = isPlaceholderSession(previous, prevKey)
    const rosterCached = state.index.rosterCached === true
    const rosterCachedBefore = previous.index.rosterCached === true
    if (nextKey !== prevKey) {
      if (!nextKey || placeholderNow) {
        noteOpen(null)
      } else if (!rosterCached) {
        const cached = cacheInvalidated ? undefined : previous.transcripts[nextKey]
        if (cached?.status === 'ready') noteOpen(nextKey, newestSeq(cached.messages))
        else if (cached?.status !== 'loading' || !nextPending) load(nextKey)
      }
    } else if (nextKey && placeholderBefore && !placeholderNow) {
      if (!rosterCached) load(nextKey)
    } else if (
      nextKey &&
      rosterCachedBefore &&
      !rosterCached &&
      !placeholderNow &&
      state.transcripts[nextKey]?.status !== 'ready' &&
      !(state.transcripts[nextKey]?.status === 'loading' && nextPending)
    ) {
      load(nextKey)
    } else if (
      nextKey &&
      (event.type === 'index' || event.type === 'snapshot') &&
      cacheInvalidated &&
      !placeholderNow
    ) {
      load(nextKey)
    } else if (
      nextKey &&
      (event.type === 'index' || event.type === 'snapshot') &&
      state.transcripts[nextKey]?.status === 'failed' &&
      !previous.index.sessions.some((session) => session.key === nextKey) &&
      state.index.sessions.some((session) => session.key === nextKey)
    ) {
      load(nextKey)
    } else if (
      nextKey &&
      !placeholderNow &&
      state.transcripts[nextKey]?.status === 'loading' &&
      !nextPending
    ) {
      load(nextKey)
    }
    const child = state.rail.child
    if (child && child !== previous.rail.child && !rosterCached) loadChild(child)
    const mainAgent = openMainAgent(state)
    if (
      mainAgent &&
      !rosterCached &&
      (mainAgent !== openMainAgent(previous) ||
        event.type === 'index' ||
        event.type === 'snapshot' ||
        (rosterCachedBefore && !rosterCached))
    ) {
      ensureRoutineTranscripts(mainAgent)
    }
    const groupId = openGroupId(state)
    if (groupId && !rosterCached) {
      const reconnected =
        previous.index.server?.kind !== 'connected' && state.index.server?.kind === 'connected'
      if (
        groupId !== openGroupId(previous) ||
        event.type === 'snapshot' ||
        reconnected ||
        (rosterCachedBefore && !rosterCached)
      ) {
        refreshTeamMembers(true)
      } else {
        const memberKeys = openGroupMemberKeys(state)
        if (event.type === 'run' && memberKeys.includes(event.run.sessionKey)) {
          const prevRun = previous.runs[event.run.runId]
          const started = prevRun?.state !== 'running' && event.run.state === 'running'
          const ended = (prevRun?.state === 'running' || !prevRun) && event.run.state !== 'running'
          if (started || ended) loadMember(event.run.sessionKey)
        } else if (event.type === 'index') {
          for (const memberKey of memberKeys) {
            const nextSession = state.index.sessions.find((session) => session.key === memberKey)
            if (!nextSession) continue
            const prevSession = previous.index.sessions.find((session) => session.key === memberKey)
            const changed =
              !state.transcripts[memberKey] ||
              (prevSession !== undefined &&
                (nextSession.updatedAt !== prevSession.updatedAt ||
                  nextSession.preview !== prevSession.preview ||
                  (prevSession.running && !nextSession.running)))
            if (changed) loadMember(memberKey)
          }
        } else if (event.type === 'message' && memberKeys.includes(event.sessionKey)) {
          const transcript = state.transcripts[event.sessionKey]
          if (transcript?.status !== 'ready') {
            if (!state.historyReads[event.sessionKey]) loadMember(event.sessionKey)
          } else if (
            api.loadOlder &&
            !state.memberMarkerSearch[event.sessionKey] &&
            state.historyPaging[event.sessionKey]?.older === 'more' &&
            hasLeadingMidTurnReplies(transcript.messages)
          ) {
            const epoch = state.historyPaging[event.sessionKey]?.epoch
            if (epoch !== undefined) void seekMemberMarker(event.sessionKey, epoch)
          } else if (event.message.role === 'assistant' && !state.historyReads[event.sessionKey]) {
            const lastUser = transcript.messages.findLast((row) => row.role === 'user')
            const direct = lastUser ? readDirectTeamMarker(lastUser.text) : null
            if (lastUser && direct?.slug !== groupId) loadMember(event.sessionKey)
          }
        }
      }
    }
  }

  const store: AssistantStore = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispatch,
    start() {
      let pushedIndex = false
      const latencyOn = sendLatencyEnabled()
      const unsubscribe = api.subscribe((event) => {
        if (event.type === 'send-latency') {
          if (latencyOn) noteSendLatencyServer(event.data)
          return
        }
        if (latencyOn) noteSendLatencyPush(event)
        if (event.type === 'index') pushedIndex = true
        if (event.type === 'message' && event.message.failure) {
          notifyRunFailure(event.sessionKey, event.message.id, event.message.failure)
        } else if (event.type === 'run' && event.run.state === 'error' && event.run.error) {
          const { sessionKey, runId, failedModel } = event.run
          notifyRunFailure(sessionKey, runId, {
            error: event.run.error,
            model: failedModel ?? null,
            turnId: runId,
          })
        }
        dispatch(event)
      })
      const unsubscribeGroups = subscribeBotTeams(() => {
        if (openGroupId(state)) refreshTeamMembers(true)
      })
      api.snapshot().then(
        ({ index, runs, subagents, routing }) =>
          dispatch({
            type: 'snapshot',
            index: pushedIndex ? state.index : index,
            runs,
            subagents,
            routing: routing ?? [],
          }),
        (error: unknown) => showToast(t('chat.store.loadBotsFailed', { error: errorText(error) })),
      )
      return () => {
        unsubscribe()
        unsubscribeGroups()
        if (latencyOn) leaveSendLatencySession(null)
      }
    },
    controls: (target) => api.controls(target),
    updateBotModel: (target, patch) =>
      api.updateBotModel
        ? api.updateBotModel(target, patch)
        : Promise.resolve({ ok: false as const, error: t('models.connectToChange') }),
    loadTranscript: (sessionKey) => loadChild(sessionKey),
    loadOlder,
    reading(sessionKey, atBottom) {
      api.reading?.(sessionKey, atBottom).catch(() => undefined)
    },
    async patchSession(sessionKey, patch, previous) {
      const result = await api.patchSession(sessionKey, patch)
      const agentId = agentIdFromKey(sessionKey)
      if (!result.ok || !agentId) return result
      if (patch.model !== undefined) {
        const pending = pendingModelChanges.get(sessionKey)
        const original = pending ? pending.previous : previous
        const notice = modelPatchNotice(agentId, patch.model, result.view, original)
        if (notice) pendingModelChanges.set(sessionKey, { previous: original, notice })
        else pendingModelChanges.delete(sessionKey)
      }
      if (patch.permissionMode !== undefined) {
        const mode = patch.permissionMode
        const label = mode
          ? t('chat.settings.permissionSet', { mode: PERMISSION_COPY[mode].label })
          : t('chat.settings.permissionReset')
        recordSettingsNotice({
          agentId,
          label: t('chat.settings.changed', { change: label }),
          rawText: label,
        })
      }
      return result
    },
    async send(text, files, target, options = {}) {
      const acceptedLatency = takeComposerSend()
      const view = state.view
      const sessionKey =
        target ??
        view?.session?.key ??
        (view?.kind === 'agent' ? mainSessionKey(view.agentId) : null)
      if (!sessionKey) return
      const { replyTo, replaceId } = options
      const commentInputs =
        options.comments === undefined ? undefined : wireComments(options.comments)
      const linked = replyTo && isServerMessageId(replyTo.id) ? replyTo.id : undefined
      const outgoing = replyTo && !linked ? `${quoteMarkdown(replyTo)}${text}` : text
      const message: Message = {
        id: `local-${++localIds}`,
        role: 'user',
        text: outgoing,
        timestamp: Date.now(),
        attachments:
          options.attachments ??
          files.map(({ file, attachment }) => ({
            name: attachment.name,
            mimeType: attachment.type,
            size: attachment.size,
            ...(isImageFile(file) ? { url: URL.createObjectURL(file) } : {}),
          })),
        error: false,
        tool: null,
        ...(linked && replyTo ? { replyTo } : {}),
        ...(options.comments === undefined ? {} : { comments: options.comments }),
      }
      if (!options.keepCompose && state.compose?.sessionKey === sessionKey) {
        dispatch({ type: 'compose', intent: null })
      }
      if (replaceId) dispatch({ type: 'truncate', sessionKey, messageId: replaceId })
      const clientKey = replaceId ? undefined : crypto.randomUUID()
      const queued = clientKey !== undefined && willQueueOnSend(state, sessionKey, replaceId)
      if (
        acceptedLatency !== null &&
        clientKey !== undefined &&
        !replaceId &&
        replyTo === undefined &&
        files.length === 0 &&
        (commentInputs?.length ?? 0) === 0 &&
        !queued
      ) {
        beginSendLatencyTrace(clientKey, sessionKey, acceptedLatency)
      }
      const pending = pendingModelChanges.get(sessionKey)
      if (clientKey && pending) {
        pendingModelChanges.delete(sessionKey)
        recordSettingsNotice(pending.notice, [message.id, clientKey])
      }
      if (clientKey && queued) {
        const pendingId = pendingTurnId(clientKey)
        dispatch({
          type: 'pending-queue-add',
          sessionKey,
          item: {
            turnId: pendingId,
            messageId: clientKey,
            text: outgoing,
            ...(message.replyTo ? { replyTo: message.replyTo } : {}),
          },
        })
        const request = deliverQueued(
          sessionKey,
          message,
          clientKey,
          async () => ({
            sessionKey,
            text: outgoing,
            attachments: files.map((file) => file.attachment),
            ...(linked ? { replyToId: linked } : {}),
            ...(commentInputs === undefined ? {} : { comments: commentInputs }),
            clientKey,
          }),
          options.onDelivery,
        )
        pendingSends.set(pendingId, request)
        try {
          await request
        } finally {
          if (pendingSends.get(pendingId) === request) pendingSends.delete(pendingId)
        }
        return
      }
      dispatch({ type: 'outbox-add', sessionKey, message, ...(clientKey ? { clientKey } : {}) })
      const delivery = await deliver(sessionKey, message.id, async () => ({
        sessionKey,
        text: outgoing,
        attachments: files.map((file) => file.attachment),
        ...(linked ? { replyToId: linked } : {}),
        ...(replaceId ? { replaceId } : {}),
        ...(commentInputs === undefined ? {} : { comments: commentInputs }),
        ...(clientKey ? { clientKey } : {}),
      }))
      if (replaceId && delivery.state === 'failed') load(sessionKey, true)
      options.onDelivery?.(delivery)
    },
    async upload(request, onProgress) {
      if (!api.upload) return { ok: false, error: t('composer.upload.unavailable') }
      return api
        .upload(request, onProgress)
        .catch((error: unknown) => ({ ok: false as const, error: errorText(error) }))
    },
    cancelUpload(upload) {
      api.cancelUpload?.(upload).catch(() => undefined)
    },
    async resend(sessionKey, messageId) {
      const entry = state.outbox[sessionKey]?.find((row) => row.message.id === messageId)
      const input = entry?.clientKey ? unsent.get(entry.clientKey) : undefined
      if (!entry || entry.delivery.state !== 'failed' || !input) return
      if (entry.clientKey && willQueueOnSend(state, sessionKey)) {
        const clientKey = entry.clientKey
        const pendingId = pendingTurnId(clientKey)
        dispatch({
          type: 'outbox-move-to-queue',
          sessionKey,
          messageId,
          item: { turnId: pendingId, messageId: clientKey, text: entry.message.text },
        })
        const request = deliverQueued(sessionKey, entry.message, clientKey, () =>
          Promise.resolve(input),
        )
        pendingSends.set(pendingId, request)
        try {
          await request
        } finally {
          if (pendingSends.get(pendingId) === request) pendingSends.delete(pendingId)
        }
        return
      }
      dispatch({
        type: 'outbox-settled',
        sessionKey,
        messageId,
        delivery: { state: 'sending', retrying: { error: entry.delivery.error } },
      })
      await deliver(sessionKey, messageId, () => Promise.resolve(input))
    },
    discardFailed(sessionKey, messageId) {
      const entry = state.outbox[sessionKey]?.find((row) => row.message.id === messageId)
      if (!entry || entry.delivery.state !== 'failed') return
      if (entry.clientKey) unsent.delete(entry.clientKey)
      dispatch({ type: 'outbox-discard', sessionKey, messageId })
    },
    async regenerate(messageId, target) {
      const sessionKey = target ?? openSessionKey(state)
      const transcript = sessionKey ? state.transcripts[sessionKey] : undefined
      if (!sessionKey || transcript?.status !== 'ready') return
      const prompt = promptFor(transcript.messages, messageId)
      if (!prompt || !isServerMessageId(prompt.id)) return
      await store.send(prompt.text, [], sessionKey, {
        replaceId: prompt.id,
        attachments: prompt.attachments,
        ...(prompt.replyTo ? { replyTo: prompt.replyTo } : {}),
      })
    },
    async retryLastTurn() {
      const sessionKey = openSessionKey(state)
      const transcript = sessionKey ? state.transcripts[sessionKey] : undefined
      if (!sessionKey || transcript?.status !== 'ready') return
      const prompt = lastPrompt(transcript.messages)
      if (!prompt) return
      await store.send(prompt.text, [], sessionKey, {
        ...(isServerMessageId(prompt.id) ? { replaceId: prompt.id } : {}),
        attachments: prompt.attachments,
        ...(prompt.replyTo ? { replyTo: prompt.replyTo } : {}),
      })
    },
    async retryTurn(turnId) {
      const sessionKey = state.runs[turnId]?.sessionKey ?? openSessionKey(state)
      if (!sessionKey || !api.retryTurn) return
      const result = await api
        .retryTurn(sessionKey, turnId)
        .catch((error: unknown): SendResult => ({ ok: false, error: errorText(error) }))
      if (!result.ok) showToast(t('chat.store.retryFailed', { error: result.error }))
    },
    async react(messageId, emoji, target) {
      const sessionKey = target ?? openSessionKey(state)
      if (!sessionKey) return
      const current = state.reactions[sessionKey]?.[messageId] ?? []
      const { views, remove } = toggleReaction(current, emoji)
      dispatch({ type: 'reactions-set', sessionKey, messageId, views })
      const wasLocal = current.some((view) => view.emoji === emoji && view.localOnly !== null)
      let reason: string | null = null
      if (wasLocal || !isServerMessageId(messageId)) {
        reason = wasLocal ? t('chat.reaction.savedLocally') : t(LOCAL_ONLY_REASON)
      } else {
        try {
          const result = await api.react({ sessionKey, messageId, emoji, remove })
          if (result.ok) {
            const latest = state.reactions[sessionKey]?.[messageId] ?? views
            const local = localEmojis(latest).filter((candidate) => candidate !== emoji)
            const merged = mergeReactions(
              result.reactions,
              latest,
              local,
              t('chat.reaction.savedLocally'),
            )
            dispatch({ type: 'reactions-set', sessionKey, messageId, views: merged })
            return
          }
          reason = t('chat.reaction.serverRefused', { error: result.error })
        } catch (error) {
          reason = t('chat.reaction.serverRefused', { error: errorText(error) })
        }
        if (remove) {
          dispatch({ type: 'reactions-set', sessionKey, messageId, views: current })
          return
        }
      }
      const latest = state.reactions[sessionKey]?.[messageId] ?? views
      const next = remove ? latest : markLocalOnly(latest, emoji, reason)
      localReactions.write(sessionKey, messageId, localEmojis(next))
      if (!remove) dispatch({ type: 'reactions-set', sessionKey, messageId, views: next })
    },
    async abort(target) {
      const sessionKey = target ?? openSessionKey(state)
      if (!sessionKey || state.stopping[sessionKey]) return
      const activeRun = Object.values(state.runs).find(
        (run) => run.sessionKey === sessionKey && run.state === 'running' && !run.routine,
      )
      const marker: string | true = activeRun?.runId ?? true
      const currentMarker = () => state.stopping[sessionKey]
      dispatch({ type: 'stopping', sessionKey, runId: marker })
      try {
        await api.abort(sessionKey)
      } catch (error) {
        if (currentMarker() === marker) {
          dispatch({ type: 'stopping', sessionKey, runId: null })
        }
        throw error
      }
      if (marker === true && currentMarker() === true && !selectWorking(state, sessionKey)) {
        dispatch({ type: 'stopping', sessionKey, runId: null })
      }
    },
    async queue(sessionKey, action) {
      if (!api.queue) return
      const pendingBefore = state.pendingQueues[sessionKey] ?? []
      if (pendingBefore.some((item) => item.turnId === action.turnId)) {
        const nextPending = applyQueueAction(pendingBefore, action) as PendingQueueItem[]
        dispatch({ type: 'pending-queue-update', sessionKey, items: nextPending })
        const inflight = pendingSends.get(action.turnId)
        const turnId = inflight ? await inflight : action.turnId
        if (!turnId || turnId.startsWith('pending:') || turnId in state.runs) return
        const serverBefore = state.queues[sessionKey] ?? NO_QUEUE
        const resolvedAction = { ...action, turnId }
        const serverHas = serverBefore.some((item) => item.turnId === turnId)
        const serverOptimistic = serverHas ? applyQueueAction(serverBefore, resolvedAction) : null
        if (serverOptimistic) {
          dispatch({ type: 'queue-optimistic', sessionKey, items: serverOptimistic })
        }
        const result = await api
          .queue(sessionKey, resolvedAction)
          .catch((error: unknown) => ({ ok: false as const, error: errorText(error) }))
        if (result.ok) return
        if (serverOptimistic && state.queues[sessionKey] === serverOptimistic) {
          dispatch({ type: 'queue-optimistic', sessionKey, items: serverBefore })
        }
        showToast(t('composer.queue.failed', { error: result.error }))
        return
      }
      const before = state.queues[sessionKey] ?? NO_QUEUE
      const optimistic = applyQueueAction(before, action)
      dispatch({ type: 'queue-optimistic', sessionKey, items: optimistic })
      const result = await api
        .queue(sessionKey, action)
        .catch((error: unknown) => ({ ok: false as const, error: errorText(error) }))
      if (result.ok) return
      if (state.queues[sessionKey] === optimistic) {
        dispatch({ type: 'queue-optimistic', sessionKey, items: before })
      }
      showToast(t('composer.queue.failed', { error: result.error }))
    },
    async setRoutineEnabled(id, enabled) {
      const snapshot = state.optimistic
      let error = t('chat.store.updateRoutineFailed')
      const ok = await runOptimisticMutation({
        failureLabel: t('chat.store.updateRoutineFailed'),
        apply() {
          dispatch({
            type: 'optimistic',
            optimistic: setRoutineOptimistic(state.optimistic, id, enabled),
          })
          return snapshot
        },
        rollback(previous) {
          dispatch({ type: 'optimistic', optimistic: previous })
        },
        commit: async () => {
          const result = await api.setRoutineEnabled(id, enabled)
          if (!result.ok) error = result.error
          return result
        },
      })
      return ok ? { ok: true as const } : { ok: false as const, error }
    },
    async updateRoutineSchedule(id, schedule) {
      const result = await api.updateRoutineSchedule(id, schedule)
      return result
    },
    async runRoutine(id) {
      const routine = selectIndex(state).routines.find((row) => row.id === id)
      let error = t('chat.store.runRoutineFailed')
      const ok = await runOptimisticMutation({
        failureLabel: routine
          ? t('chat.store.runNamedFailed', { name: routine.name })
          : t('chat.store.runRoutineFailed'),
        apply() {
          return null
        },
        rollback() {},
        commit: async () => {
          const result = await api.runRoutine(id)
          if (!result.ok) error = result.error
          return result
        },
      })
      return ok ? { ok: true as const } : { ok: false as const, error }
    },
    async openRoutineSession(id) {
      const result = await api.openRoutineSession(id)
      if (!result.ok) return result
      const routine = selectIndex(state).routines.find((row) => row.id === id)
      const agentId = routine?.agentId ?? agentIdFromKey(result.sessionKey)
      if (agentId) {
        dispatch({ type: 'select-agent', agentId })
        return { ok: true, sessionKey: mainSessionKey(agentId) }
      }
      dispatch({ type: 'select-session', sessionKey: result.sessionKey })
      return result
    },
    async createRoutine(input) {
      return api.createRoutine ? api.createRoutine(input) : NO_ROUTINES
    },
    async editRoutine(input) {
      return api.editRoutine ? api.editRoutine(input) : NO_ROUTINES
    },
    async deleteRoutine(id) {
      return api.deleteRoutine ? api.deleteRoutine(id) : NO_ROUTINES
    },
    async createAgent(input) {
      const create = api.createAgent
      if (!create) {
        return { ok: false as const, error: t('chat.store.createUnavailable') }
      }
      const name = input.name.trim()
      const serverId = state.index.serverPaired ? crypto.randomUUID() : null
      const placeholderId = serverId ?? `pending:${String(++localIds)}`
      const placeholder = makePlaceholderAgent(placeholderId, name, input.title ?? null)
      const snapshot = state.optimistic
      let createdId: string | null = null
      const createFailed = name
        ? t('chat.store.createNamedFailed', { name })
        : t('chat.store.createBotFailed')
      let error = createFailed
      const ok = await runOptimisticMutation({
        failureLabel: createFailed,
        apply() {
          dispatch({
            type: 'optimistic',
            optimistic: addPlaceholder(state.optimistic, placeholder),
          })
          return snapshot
        },
        rollback(previous) {
          dispatch({ type: 'optimistic', optimistic: previous })
        },
        commit: async () => {
          const result = await create(serverId ? { ...input, id: serverId } : input)
          if (!result.ok) {
            error = result.error
            return result
          }
          createdId = result.agentId
          return { ok: true as const }
        },
      })
      if (!serverId || !ok) {
        dispatch({
          type: 'optimistic',
          optimistic: clearPlaceholder(state.optimistic, placeholderId),
        })
      }
      if (!ok || !createdId) return { ok: false as const, error }
      return { ok: true as const, agentId: createdId }
    },
    async searchMessages(input) {
      if (!api.searchMessages) return { ok: false as const, reason: 'unsupported' as const }
      return api
        .searchMessages(input)
        .catch(() => ({ ok: false as const, reason: 'unavailable' as const }))
    },
    revealMessage(sessionKey, messageId, highlight) {
      dispatch({ type: 'select-session', sessionKey })
      dispatch({
        type: 'reveal-message',
        sessionKey,
        messageId,
        ...(highlight ? { highlight } : {}),
      })
    },
    async newBotModels() {
      if (!api.newBotModels) return NO_NEW_BOT_MODELS
      return api.newBotModels().catch(() => NO_NEW_BOT_MODELS)
    },
    async designBots() {
      if (!api.designBots) return { ok: false as const, error: 'Designer is unavailable' }
      return api.designBots().catch(() => ({
        ok: false as const,
        error: 'Designer is unavailable',
      }))
    },
    async designerSources() {
      if (!api.designerSources) return { ok: false as const, error: 'Designer is unavailable' }
      return api
        .designerSources()
        .catch(() => ({ ok: false as const, error: 'Designer is unavailable' }))
    },
    async designerRecommend(input) {
      if (!api.designerRecommend) return { ok: false as const, error: 'Designer is unavailable' }
      return api
        .designerRecommend(input)
        .catch(() => ({ ok: false as const, error: 'Designer is unavailable' }))
    },
    async designerApply(input) {
      if (!api.designerApply) return { ok: false as const, error: 'Designer is unavailable' }
      return api.designerApply(input).catch(() => ({
        ok: false as const,
        error: 'Designer is unavailable',
      }))
    },
    async designerDismiss(input) {
      if (!api.designerDismiss) return { ok: false as const, error: 'Designer is unavailable' }
      return api.designerDismiss(input).catch(() => ({
        ok: false as const,
        error: 'Designer is unavailable',
      }))
    },
    async designerWeeklyGet() {
      if (!api.designerWeeklyGet) return { ok: false as const, error: 'Designer is unavailable' }
      return api
        .designerWeeklyGet()
        .catch(() => ({ ok: false as const, error: 'Designer is unavailable' }))
    },
    async designerWeeklySet(enabled) {
      if (!api.designerWeeklySet) return { ok: false as const, error: 'Designer is unavailable' }
      return api
        .designerWeeklySet(enabled)
        .catch(() => ({ ok: false as const, error: 'Designer is unavailable' }))
    },
    async deleteAgent(agentId) {
      const agent = state.index.agents.find((row) => row.id === agentId)
      const name = agent?.name ?? agentId
      const wasPinned = isPinned(agentId)
      const wasHidden = isHidden(agentId)
      const previousOrder = loadBotOrder()
      const appearance = botAppearanceStore.getMap()[agentId] ?? null
      const snapshot = {
        optimistic: state.optimistic,
        pinned: wasPinned,
        hidden: wasHidden,
        order: previousOrder,
        appearance,
      }
      let error = t('chat.store.deleteFailed', { name })
      const ok = await runOptimisticMutation({
        failureLabel: t('chat.store.deleteFailed', { name }),
        apply() {
          clearPinnedBot(agentId)
          clearHiddenBot(agentId)
          clearBotOrder(agentId)
          void botAppearanceStore.set(agentId, null)
          dispatch({
            type: 'optimistic',
            optimistic: addRemovedAgent(state.optimistic, agentId),
          })
          return snapshot
        },
        rollback(previous) {
          if (previous.pinned) pinBot(agentId)
          if (previous.hidden) hideBot(agentId)
          saveBotOrder(previous.order)
          void botAppearanceStore.set(agentId, previous.appearance)
          dispatch({ type: 'optimistic', optimistic: previous.optimistic })
        },
        commit: async () => {
          const result = await api.deleteAgent(agentId)
          if (!result.ok) error = result.error
          return result
        },
      })
      return ok ? { ok: true as const } : { ok: false as const, error }
    },
    createTeam: (input) => api.createTeam?.(input) ?? Promise.resolve(NO_TEAMS),
    updateTeam: (input) => api.updateTeam?.(input) ?? Promise.resolve(NO_TEAMS),
    deleteTeam: (id) => api.deleteTeam?.(id) ?? Promise.resolve(NO_TEAMS),
    rerouteTeamPost: (post, bot) =>
      api.rerouteTeamPost?.(post, bot) ??
      Promise.resolve({ ok: false as const, error: t('chat.store.teamsNeedDesktop') }),
    cancelTeamPlan: (post) => api.cancelTeamPlan?.(post) ?? Promise.resolve(NO_TEAMS),
    modelChains: () =>
      api.modelChains
        ? api.modelChains()
        : Promise.resolve({ ok: false, error: t('chat.store.modelFallbacksNeedDesktop') } as const),
    saveModelChain: (input) =>
      api.saveModelChain
        ? api.saveModelChain(input)
        : Promise.resolve({ ok: false, error: t('chat.store.modelFallbacksNeedDesktop') } as const),
    botModels: async (agentId, options) => {
      if (!api.botModels)
        return { ok: false, error: t('models.panel.needNewer'), unavailable: true }
      try {
        return { ok: true, view: await api.botModels(agentId, options ?? {}) }
      } catch (failure: unknown) {
        return { ok: false, error: errorText(failure) }
      }
    },
    applyModel: async (input) => {
      if (!api.applyModel) {
        return { ok: false, error: t('models.panel.needNewer'), unavailable: true }
      }
      try {
        return await api.applyModel(input)
      } catch (failure: unknown) {
        return { ok: false, error: errorText(failure) }
      }
    },
  }
  return store
}

function modelChangeName(view: ControlsView, ref: string): ModelChangeName {
  return {
    name: modelName(view, ref),
    provider: view.models.find((option) => option.ref === ref)?.provider,
  }
}

function modelPatchNotice(
  agentId: string,
  model: string | null,
  current: ControlsView,
  previous?: ControlsView,
): SettingsChangeNotice | null {
  const before = previous
    ? shownModelRef(previous.settings.model, previous.defaults.model, previous.models)
    : null
  const after = shownModelRef(current.settings.model, current.defaults.model, current.models)
  if (before !== null && before === after) return null

  const transition =
    previous && before && after
      ? { before: modelChangeName(previous, before), after: modelChangeName(current, after) }
      : null
  const chosen = model ? modelChangeName(current, model) : null
  const label = transition
    ? t('chat.settings.modelChanged', {
        before: transition.before.name,
        after: transition.after.name,
      })
    : chosen
      ? t('chat.settings.modelSet', { model: chosen.name })
      : t('chat.settings.modelReset')
  return {
    agentId,
    label: `${label}.`,
    rawText: '',
    modelChange: transition ?? (chosen ? { after: chosen } : true),
  }
}
