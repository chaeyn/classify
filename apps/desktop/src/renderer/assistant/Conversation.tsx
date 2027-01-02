import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type DragEvent,
  type ReactNode,
} from 'react'
import { MESSAGE_COMMENTS_FEATURE, TEAM_BOT_RECORD_FEATURE } from '@chaeyn/classify-protocol'
import { resolveBotAppearance } from '../../shared/bot-appearance'
import { botDisplayName, readableBotName } from '../../shared/botDisplayName'
import { ApprovalDock } from '../approvals'
import { ElicitationDock } from '../elicitations'
import { approvalsSource } from '../approvals/approvalsSource'
import { useApprovals } from '../approvals/useApprovals'
import {
  mainSessionKey,
  userBubbleName,
  type Agent,
  type CommentRef,
  type Message,
  type VoiceCallRecapTeam,
} from '../../shared/assistant'
import { parseTeamSessionKey } from '../../shared/teamModel'
import { stripTeamPreamble, type TeamMemberName } from '../../shared/teamRouting'
import type { OlderStatus } from './olderHistory'
import type { ClassifyServerApi, ClassifyServerStatus } from '../../shared/connection'
import { CatchUpCard } from './CatchUpCard'
import { useCatchUp } from './catchUpClient'
import { useReplySuggestion } from './replySuggestClient'
import { suggestionAfter, suggestionSettingsOn } from './replySuggestTrigger'
import { useServerSettings } from './useServerSettings'
import { botAppearanceStore, useResolvedAppearance } from './botAppearance'
import { Avatar } from './Avatar'
import type { UploadedFile } from './attachmentModel'
import { voiceInputDeps } from '../voice/client'
import { useVoiceCallTeam } from '../voice/callTeam'
import { Composer, type ComposerHandle, type ComposerIntent } from './Composer'
import type { MentionOption } from './MentionPicker'
import { ArtifactOriginContext } from './artifactOrigins'
import { composerFill } from './composerFill'
import { hasBlockingOverlay, isImeComposing, isNonComposerInput, isPlainEscape } from './escapeStop'
import { coarseNetwork, coarseRuntime, type ComposerLatencyScope } from './sendLatency'
import { botConnection, serverOfflineSummary, useClassifyServerView } from './connection'
import {
  useAssistant,
  useAssistantSelector,
  useDraftAssistantState,
  useNow,
  useSteadyAssistantState,
} from './context'
import { loadBotTeams, subscribeBotTeams } from './teams'
import { isServerTeam, teamChatKeys } from '../../shared/teams'
import { Icon } from './icons'
import type { WorkerView } from '../../shared/jobs'
import { BotComputerPreview, BotComputerTakeover } from './BotComputer'
import {
  botComputerSlot,
  botComputerStore,
  focusedWorkerId,
  resolveBotComputer,
  useBotComputerStore,
  type BotComputerView,
} from './botComputerModel'
import { WorkerDock } from './WorkerRows'
import { openSubagentTab, openWorkersTab, revealChatPane } from '../workspace/workspaceStore'
import { placeWorkerStarts, settleWorker, workerDock, workerEndKey } from './workerView'
import { useRuns } from '../runs/useRuns'
import type { QueuedMessage } from '../../shared/assistant'
import { MessageQueue } from './MessageQueue'
import { TeamPausedBanner } from './TeamPausedBanner'
import { activeTeamPlan } from './teamPlanState'
import { TerminalWaitNotice } from './TerminalWaitNotice'
import { waitingOnTerminal } from './terminalWait'
import { directMentionMembers } from './directMentions'
import { STARTER_NEEDS, STARTER_TASKS } from '../../shared/starter-tasks'
import { EMPTY_MENTION_MEMBERS, type MentionTarget, type MessageActions } from './thread-context'
import { messageTargets, replyQuote, replyRef } from './messages'
import {
  openSessionKey,
  selectAgents,
  selectCurrentAgent,
  selectOpenSubagent,
  keyedQueueAction,
  selectKeyedQueueFrom,
  selectRowSessionKeys,
  selectTeamKeyedQueue,
  selectTeamRegenerable,
  selectRunningSubagentCount,
  selectStopping,
  selectTimeline,
  selectTranscript,
  selectWorking,
  type ComposeIntent,
  type SendOptions,
} from './store'
import { showToast } from './toasts'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { firstRunApi } from './firstRunApi'
import { resolvePlaceApi } from './fakePlace'
import { macServerApi, useMacServer } from './useMacServer'
import { closeGetStarted, useGetStartedPrefs } from './getStartedPrefs'
import { requestNewBot, requestOpenSettings } from './settingsNav'
import { requestOpenConnectApps } from './connectAppsNav'
import { useSubscriptions } from './useSubscriptions'
import {
  firstGetStartedBot,
  getStartedComplete,
  getStartedShown,
  getStartedSteps,
} from '../../shared/get-started'
import { macServerActive } from '../../shared/mac-server'
import { MovedBanner } from './MovedBanner'
import { Thread, type ThreadItem } from './Thread'
import { useJobs } from './useJobs'
import { subagentCountLabel } from './work'
import { t, useLanguage, useT } from '../i18n'
import { useCallPresence } from '../voice/callPresence'
import { callAgentId } from '../voice/call/callView'

const GetStarted = lazy(() => import('./GetStarted').then((mod) => ({ default: mod.GetStarted })))
const FirstRunExtras = lazy(() =>
  import('./FirstRunExtras').then((mod) => ({ default: mod.FirstRunExtras })),
)
const FirstRunOffers = lazy(() =>
  import('./FirstRunOffers').then((mod) => ({ default: mod.FirstRunOffers })),
)
const PersonNamePrompt = lazy(() =>
  import('./PersonName').then((mod) => ({ default: mod.PersonNamePrompt })),
)
const CallStart = lazy(() =>
  import('../voice/call/CallUi').then((mod) => ({ default: mod.CallStart })),
)
const CallBar = lazy(() => import('../voice/call/CallUi').then((mod) => ({ default: mod.CallBar })))
const CallCard = lazy(() =>
  import('../voice/call/CallUi').then((mod) => ({ default: mod.CallCard })),
)

const LANGUAGE_LABELS = {
  en: 'settings.language.en',
  ko: 'settings.language.ko',
} as const

function ServerBanner({
  status,
  api,
  onOpenConnection,
}: {
  status: ClassifyServerStatus
  api: ClassifyServerApi | null
  onOpenConnection(): void
}) {
  const t = useT()
  if (status.kind === 'moved') {
    return <MovedBanner moved={status.moved} api={api} onChooseReach={onOpenConnection} />
  }
  const summary = serverOfflineSummary(status)
  if (!summary) return null
  return (
    <div className="connection-banner" role="status" data-kind={status.kind}>
      <span className="connection-dot" aria-hidden="true" />
      <span
        className="connection-text"
        title={summary.detail ? `${summary.text} ${summary.detail}` : summary.text}
      >
        {summary.text}
        {summary.detail && <span className="connection-action"> {summary.detail}</span>}
      </span>
      {summary.tone === 'error' ? (
        <button type="button" className="link-button connection-link" onClick={onOpenConnection}>
          {t('chat.server.connectionSettings')}
        </button>
      ) : null}
    </div>
  )
}

function emptyServerStatus(status: ClassifyServerStatus): {
  tone: 'ok' | 'pending' | 'error'
  label: string
} {
  switch (status.kind) {
    case 'connected':
      return { tone: 'ok', label: t('chat.server.connected') }
    case 'connecting':
      return { tone: 'pending', label: t('chat.server.connecting') }
    case 'reconnecting':
      return { tone: 'pending', label: t('chat.server.offline') }
    case 'off':
    case 'refused':
    case 'moved':
      return { tone: 'error', label: t('chat.server.offline') }
  }
}

function emptyCopy(
  status: ClassifyServerStatus,
  hasBots: boolean,
): {
  title: string
  subtitle: string
} {
  const summary = serverOfflineSummary(status)
  if (hasBots) {
    if (status.kind === 'connected') {
      return {
        title: t('chat.empty.selectTitle'),
        subtitle: t('chat.empty.selectConnected'),
      }
    }
    if (status.kind === 'connecting') {
      return {
        title: t('chat.empty.selectTitle'),
        subtitle: t('chat.empty.selectConnecting'),
      }
    }
    return {
      title: summary?.text ?? t('chat.empty.notPaired'),
      subtitle: summary?.detail ?? t('chat.empty.selectOffline'),
    }
  }
  if (status.kind === 'connected') {
    return {
      title: t('chat.empty.noBotsTitle'),
      subtitle: t('chat.empty.noBotsSubtitle'),
    }
  }
  if (status.kind === 'connecting') {
    return {
      title: t('chat.empty.connectingTitle'),
      subtitle: t('chat.empty.connectingSubtitle'),
    }
  }
  return {
    title: summary?.text ?? t('chat.empty.notPaired'),
    subtitle: summary?.detail ?? t('chat.empty.pairSubtitle'),
  }
}

function ServerEmptyState({
  status,
  hasBots,
  onOpenConnection,
  onNewBot,
  onOpenAccount,
}: {
  status: ClassifyServerStatus
  hasBots: boolean
  onOpenConnection(): void
  onNewBot?(): void
  onOpenAccount?(): void
}) {
  const t = useT()
  const serverStatus = emptyServerStatus(status)
  const copy = emptyCopy(status, hasBots)
  return (
    <div className="conversation-empty">
      <div className="conversation-empty-server">
        <div
          className="conversation-empty-status"
          role="status"
          data-kind={status.kind}
          data-tone={serverStatus.tone}
        >
          <span className="conversation-empty-dot" aria-hidden="true" />
          <span>{serverStatus.label}</span>
        </div>
        {status.kind !== 'connected' ? (
          <button type="button" className="link-button" onClick={onOpenConnection}>
            {t('chat.server.openConnectionSettings')}
          </button>
        ) : null}
      </div>
      <h2 className="page-title">{copy.title}</h2>
      <p className="page-subtitle">{copy.subtitle}</p>
      <div className="conversation-empty-actions">
        <button
          type="button"
          className="text-button"
          data-variant={hasBots ? undefined : 'primary'}
          onClick={onNewBot}
        >
          {hasBots ? t('chat.empty.createBot') : t('chat.empty.createFirstBot')}
        </button>
        <button type="button" className="text-button" onClick={onOpenAccount}>
          {t('chat.empty.connectAccount')}
        </button>
      </div>
    </div>
  )
}

type ComposerChromeProps = Omit<
  ComponentProps<typeof Composer>,
  'placeholder' | 'leading' | 'trailing' | 'notice' | 'onSend'
> & {
  agent: Agent | null
  onSend(text: string, files: UploadedFile[], comments?: CommentRef[]): void
}

type ChatComposerProps = ComposerChromeProps & { leading?: ReactNode }

function TeamChatComposer({
  onSend,
  leading,
  ...props
}: Omit<ComposerChromeProps, 'agent'> & { leading?: ReactNode }) {
  const t = useT()
  const [voice] = useState(voiceInputDeps)
  return (
    <Composer
      {...props}
      leading={leading}
      voice={voice}
      placeholder={t('chat.composer.placeholderTeam')}
      onSend={onSend}
    />
  )
}

function ChatComposer({ agent, onSend, leading, ...props }: ChatComposerProps) {
  const t = useT()
  const [voice] = useState(voiceInputDeps)
  return (
    <Composer
      {...props}
      leading={leading}
      voice={voice}
      placeholder={
        agent
          ? t('chat.composer.placeholder', { name: agent.name })
          : t('chat.composer.placeholderNoBot')
      }
      onSend={onSend}
    />
  )
}

function isBotGreeting(item: ThreadItem): boolean {
  if (item.kind !== 'bubble') return false
  const { message } = item
  return (
    message.role === 'assistant' &&
    !message.progressNote &&
    !message.failure &&
    !message.error &&
    message.text.trim() !== '' &&
    message.attachments.length === 0 &&
    message.routineLabel === undefined
  )
}

function starterTasksVisible(items: readonly ThreadItem[]): boolean {
  const rows = items.filter((item) => item.kind !== 'day-stamp' && item.kind !== 'new-divider')
  if (rows.length === 0) return true
  return rows.length === 1 && rows[0] !== undefined && isBotGreeting(rows[0])
}

const starterIcons = ['listTodo', 'inbox', 'clock', 'folder'] as const

function StarterTasks({
  disabled,
  onPick,
  suggested = false,
}: {
  disabled: boolean
  onPick(text: string): void
  suggested?: boolean
}) {
  const t = useT()
  return (
    <section className="starter-tasks" aria-label={t('chat.starter.title')}>
      <p className="starter-tasks-needs">{t('chat.starter.needs', { needs: t(STARTER_NEEDS) })}</p>
      <ul className="starter-tasks-list">
        {STARTER_TASKS.map((key, index) => {
          const tryFirst = suggested && key === STARTER_TASKS[0]
          return (
            <li key={key}>
              <button
                type="button"
                className="starter-task"
                data-suggested={tryFirst || undefined}
                disabled={disabled}
                onClick={() => onPick(t(key))}
              >
                <Icon name={starterIcons[index] ?? 'fileText'} size={16} />
                <span>
                  {tryFirst ? (
                    <span className="starter-task-try">{t('chat.starter.tryFirst')}</span>
                  ) : null}
                  {t(key)}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function EmptyConversation({ agent, children }: { agent: Agent | null; children?: ReactNode }) {
  const t = useT()
  const appearance = useResolvedAppearance(agent?.id ?? '', agent?.name ?? '')
  return (
    <div className="conversation-empty">
      {agent && (
        <Avatar key={agent.id} appearance={appearance} size="xl" variant="animated-character" />
      )}
      <h1 className="page-title">{agent ? appearance.displayName : t('chat.empty.newChat')}</h1>
      <p className="page-subtitle">{t('chat.empty.newChatSubtitle')}</p>
      {children}
    </div>
  )
}

function LoadFailed({ error }: { error: string }) {
  const t = useT()
  return <div className="center-note">{t('chat.thread.loadFailed', { error })}</div>
}

function composerIntent(
  intent: ComposeIntent | null,
  commentsEnabled: boolean,
): ComposerIntent | null {
  if (!intent) return null
  if (intent.kind === 'edit') {
    return {
      kind: 'edit',
      id: intent.message.id,
      text: stripTeamPreamble(intent.message.text),
      ...(commentsEnabled ? { comments: intent.message.comments ?? [] } : {}),
    }
  }
  return {
    kind: 'reply',
    id: intent.reply.id,
    sender: intent.reply.sender ?? t('chat.reply.fallbackSender'),
    quote: replyQuote(intent.reply.text),
  }
}

function sendOptions(intent: ComposeIntent | null): SendOptions {
  if (intent?.kind === 'reply') return { replyTo: intent.reply }
  if (intent?.kind === 'edit') {
    return {
      replaceId: intent.message.id,
      attachments: intent.message.attachments,
      ...(intent.message.replyTo ? { replyTo: intent.message.replyTo } : {}),
    }
  }
  return {}
}

function hasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes('Files')
}

function SubagentChip({
  count,
  agentId,
  teamId,
  sessionKey,
}: {
  count: number
  agentId: string
  teamId?: string
  sessionKey?: string | null
}) {
  useT()
  return (
    <button
      type="button"
      className="subagent-chip"
      onClick={() => openWorkersTab({ agentId, teamId, sessionKey })}
    >
      <Icon name="subagents" size={14} />
      {subagentCountLabel(count)}
    </button>
  )
}

function ConversationThread({
  agent,
  isGroup,
  serverTeam,
  sessionKey,
  now,
  workers,
  openKey,
  teamWorkerScope,
  actions,
  compactDirectActions,
  compactWorkTrace,
  mentionMembers,
  mentionTeams,
  onOpenMention,
  older,
  onLoadOlder,
  reveal,
  revealHighlight,
  onRevealed,
  onFollowingChange,
  visible,
  header,
  starterTasks,
  recapTeam,
  commentsEnabled,
  onAddComment,
  commentCount,
}: {
  agent: Agent | null
  isGroup: boolean
  serverTeam: boolean
  sessionKey: string
  now: number
  workers: readonly WorkerView[]
  openKey: string | null
  teamWorkerScope: { readonly teamId: string; readonly sessionKeys: ReadonlySet<string> } | null
  actions: MessageActions | null
  compactDirectActions: boolean
  compactWorkTrace: boolean
  mentionMembers: readonly TeamMemberName[]
  mentionTeams: readonly TeamMemberName[]
  onOpenMention: (target: MentionTarget) => void
  older: OlderStatus
  onLoadOlder: (() => void) | undefined
  reveal: string | null
  revealHighlight?: { quote: string; occurrence: number } | null
  onRevealed: (messageId: string) => void
  onFollowingChange: (following: boolean) => void
  visible: boolean
  header: ReactNode
  starterTasks?: ReactNode
  recapTeam?: VoiceCallRecapTeam
  commentsEnabled: boolean
  onAddComment: (comment: CommentRef) => void
  commentCount: () => number
}) {
  const t = useT()
  const state = useDraftAssistantState()
  const teamBotRecord = useServerFeature(TEAM_BOT_RECORD_FEATURE).kind === 'ready'
  const items = useMemo(() => {
    const timeline = selectTimeline(state, now, teamBotRecord)
    return placeWorkerStarts(timeline, workers, openKey, teamWorkerScope)
    // eslint-disable-next-line react-hooks/exhaustive-deps, react/memo-dependencies
  }, [state, now, workers, openKey, teamWorkerScope, t, teamBotRecord])
  const starter = starterTasks && starterTasksVisible(items) ? starterTasks : null
  if (items.length === 0) {
    if (isGroup) {
      return (
        <div className="conversation-empty">
          <Icon name="chat" size={28} />
          <h2 className="page-title">{t('chat.team.title')}</h2>
          <p className="page-subtitle">
            {serverTeam ? t('chat.team.serverHint') : t('chat.team.localHint')}
          </p>
        </div>
      )
    }
    return <EmptyConversation agent={agent}>{starter}</EmptyConversation>
  }
  return (
    <Thread
      key={sessionKey}
      pinLatestReplyActions
      chatFind
      conversationKey={sessionKey}
      items={items}
      label={t('chat.thread.label')}
      actions={actions}
      compactDirectActions={compactDirectActions}
      teamThread={isGroup}
      compactWorkTrace={compactWorkTrace}
      recapTeam={recapTeam}
      mentionMembers={mentionMembers}
      mentionTeams={mentionTeams}
      onOpenMention={onOpenMention}
      older={older}
      onLoadOlder={onLoadOlder}
      reveal={reveal}
      revealHighlight={revealHighlight}
      onRevealed={onRevealed}
      onFollowingChange={onFollowingChange}
      visible={visible}
      header={header}
      footer={starter}
      commentsEnabled={commentsEnabled}
      onAddComment={onAddComment}
      commentCount={commentCount}
    />
  )
}

function ConversationComputer({
  agent,
  computerAgent,
  computerView,
  workers,
  messages,
}: {
  agent: Agent | null
  computerAgent: Agent | null
  computerView: BotComputerView
  workers: readonly WorkerView[]
  messages: Message[] | null
}) {
  const t = useT()
  const state = useDraftAssistantState()
  const computer = useMemo(
    () =>
      computerAgent
        ? resolveBotComputer({
            agent: computerAgent,
            runs: Object.values(state.runs),
            messages,
            workers,
            workerId: focusedWorkerId(computerView),
          })
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps, react/memo-dependencies
    [computerAgent, computerView, state.runs, messages, workers, t],
  )
  const computerNow = useNow(computer?.live ?? false, 1000)
  const slot = botComputerSlot(computerView.focus, computer)
  const agentId = agent
    ? computer?.source === 'worker'
      ? (computer.worker.agentId ?? agent.id)
      : (computerAgent?.id ?? agent.id)
    : null
  return (
    <>
      {agent && agentId && slot?.kind === 'computer' && computer ? (
        <BotComputerPreview computer={computer} agentId={agentId} now={computerNow} />
      ) : null}
      {agent && agentId && computer && computerView.level === 'takeover' ? (
        <BotComputerTakeover computer={computer} agentId={agentId} now={computerNow} />
      ) : null}
    </>
  )
}

export function Conversation({
  onOpenConnection,
  onNewBot,
  onOpenAccount,
  visible = true,
}: {
  onOpenConnection(): void
  onNewBot?(): void
  onOpenAccount?(): void
  visible?: boolean
}) {
  const t = useT()
  const {
    store,
    platform,
    workers: workersApi,
    connection,
    subscriptions: subscriptionsApi,
    serverSettings,
  } = useAssistant()
  const state = useSteadyAssistantState()
  const commentsEnabled = useServerFeature(MESSAGE_COMMENTS_FEATURE).kind === 'ready'
  const serverView = useClassifyServerView(connection?.classifyServer)
  const serverSettingsSnapshot = useServerSettings(serverSettings ?? null)
  const approvals = useApprovals()
  const teamCallSupported = useVoiceCallTeam()
  const now = useNow(true, 60_000)
  const composer = useRef<ComposerHandle>(null)
  const conversationMainRef = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  const [composerEmpty, setComposerEmpty] = useState<{ key: string | null; empty: boolean }>({
    key: null,
    empty: false,
  })
  const view = state.view
  const agent = selectCurrentAgent(state)
  const agentName = useResolvedAppearance(agent?.id ?? '', agent?.name ?? '').displayName
  const presence = useCallPresence()
  const callActive = presence.active
  const callKey = presence.sessionKey
  const callAgentIdValue = callAgentId(callKey) ?? (view?.kind === 'agent' ? view.agentId : null)
  const callAgent = callAgentIdValue
    ? state.index.agents.find((candidate) => candidate.id === callAgentIdValue)
    : undefined
  const callBotAppearance = useResolvedAppearance(callAgentIdValue ?? '', callAgent?.name ?? '')
  const callBotName = callBotAppearance.displayName || callAgent?.name || ''
  const returnToCall = useCallback(() => {
    if (callKey === null) return
    if (parseTeamSessionKey(callKey) !== null) {
      const group = loadBotTeams().find((candidate) => candidate.sessionKey === callKey)
      if (!group) return
      store.dispatch({
        type: 'select-group',
        groupId: group.id,
        coordinatorId: group.coordinatorId,
        sessionKey: group.sessionKey,
      })
      revealChatPane()
      return
    }
    const target = callAgentId(callKey)
    if (!target) return
    store.dispatch({ type: 'select-agent', agentId: target })
    revealChatPane()
  }, [callKey, store])
  const transcript = selectTranscript(state)
  const isGroup = view?.kind === 'group'
  const groups = useSyncExternalStore(subscribeBotTeams, loadBotTeams, loadBotTeams)
  const appearanceMap = useSyncExternalStore(
    botAppearanceStore.subscribe,
    botAppearanceStore.getMap,
    botAppearanceStore.getMap,
  )
  const activeGroup =
    view?.kind === 'group' ? (groups.find((group) => group.id === view.groupId) ?? null) : null
  const groupMembers = useMemo<readonly TeamMemberName[]>(() => {
    if (!activeGroup) return EMPTY_MENTION_MEMBERS
    const byId = new Map(state.index.agents.map((candidate) => [candidate.id, candidate]))
    return activeGroup.memberIds.map((id) => {
      const stored = byId.get(id)?.name
      const name = stored ?? id
      const displayName = botDisplayName(
        resolveBotAppearance(id, readableBotName(stored) ?? '', appearanceMap[id]).displayName,
        stored,
      )
      return { id, name, displayName }
    })
  }, [activeGroup, state.index.agents, appearanceMap])
  const callGroup =
    callKey === null ? undefined : groups.find((group) => group.sessionKey === callKey)
  const callTeamName = callGroup?.name ?? ''
  const recapTeam = useMemo<VoiceCallRecapTeam | undefined>(() => {
    if (!isGroup || !activeGroup) return undefined
    const leader = groupMembers.find((member) => member.id === activeGroup.coordinatorId)
    return { team: activeGroup.name, leader: leader?.displayName ?? activeGroup.coordinatorId }
  }, [isGroup, activeGroup, groupMembers])
  const selfId = view?.kind === 'agent' ? view.agentId : ''
  const directMembers = useMemo(
    () =>
      selfId.length === 0
        ? EMPTY_MENTION_MEMBERS
        : directMentionMembers(state.index.agents, selfId, appearanceMap),
    [selfId, state.index.agents, appearanceMap],
  )
  const mentionMembers = isGroup ? groupMembers : directMembers
  const threadMentionMembers = useMemo(() => {
    const known = new Set(state.index.agents.map((candidate) => candidate.id))
    return mentionMembers.filter((member) => known.has(member.id))
  }, [mentionMembers, state.index.agents])
  const mentionTeams = useMemo<readonly MentionOption[]>(
    () =>
      groups.map((group) => ({
        id: group.id,
        name: group.name,
        displayName: group.name,
        members: group.memberIds.map((id) => ({
          id,
          name: state.index.agents.find((candidate) => candidate.id === id)?.name ?? id,
        })),
      })),
    [groups, state.index.agents],
  )
  const openMention = useCallback(
    (target: MentionTarget) => {
      if (target.kind === 'agent') {
        if (!store.getState().index.agents.some((candidate) => candidate.id === target.id)) return
        store.dispatch({ type: 'select-agent', agentId: target.id })
        return
      }
      const group = loadBotTeams().find((candidate) => candidate.id === target.id)
      if (!group) return
      store.dispatch({
        type: 'select-group',
        groupId: group.id,
        coordinatorId: group.coordinatorId,
        sessionKey: group.sessionKey,
      })
    },
    [store],
  )
  const openKey = openSessionKey(state)
  const callSessionKey = isGroup
    ? isServerTeam(activeGroup) && teamCallSupported
      ? activeGroup.sessionKey
      : null
    : (openKey ?? (view?.kind === 'agent' ? mainSessionKey(view.agentId) : null))
  const callAvailable =
    callSessionKey !== null &&
    voiceInputDeps() !== null &&
    (isGroup || view?.kind === 'agent' || openKey !== null)
  const callBar =
    callActive || presence.failed || (callAvailable && callSessionKey !== null) ? (
      <Suspense fallback={null}>
        <CallBar
          sessionKey={openKey ?? callSessionKey}
          onReturn={returnToCall}
          returnName={callBotName || undefined}
          teamName={callTeamName || undefined}
        />
      </Suspense>
    ) : undefined
  const chatKeys = useMemo(
    () => (isGroup && activeGroup ? teamChatKeys(activeGroup) : openKey ? [openKey] : []),
    [isGroup, activeGroup, openKey],
  )
  const running = useAssistantSelector((current) =>
    chatKeys.some((key) => selectWorking(current, key)),
  )
  const stopping = useAssistantSelector((current) =>
    chatKeys.some((key) => selectStopping(current, key)),
  )
  const queues = useAssistantSelector((current) => current.queues)
  const pendingQueues = useAssistantSelector((current) => current.pendingQueues)
  const transcripts = state.transcripts
  const keyedQueue = useMemo(
    () =>
      isGroup && activeGroup
        ? selectTeamKeyedQueue(queues, pendingQueues, activeGroup, transcripts)
        : selectKeyedQueueFrom(queues, pendingQueues, chatKeys),
    [isGroup, activeGroup, queues, pendingQueues, transcripts, chatKeys],
  )
  const queued = useMemo(() => {
    const replies = new Map<string, Map<string, NonNullable<QueuedMessage['replyTo']>>>()
    return keyedQueue.map(({ sessionKey, item }) => {
      if (item.waitingFor || item.replyTo) return item
      const transcript = transcripts[sessionKey]
      if (transcript?.status !== 'ready') return item
      let byId = replies.get(sessionKey)
      if (!byId) {
        byId = new Map()
        for (const message of transcript.messages) {
          if (message.replyTo) byId.set(message.id, message.replyTo)
        }
        replies.set(sessionKey, byId)
      }
      const replyTo = byId.get(item.messageId)
      return replyTo ? { ...item, replyTo } : item
    })
  }, [keyedQueue, transcripts])
  const rowKeys = useMemo(
    () => (isGroup ? selectRowSessionKeys(state.transcripts, chatKeys) : null),
    [isGroup, state.transcripts, chatKeys],
  )
  const teamRegenerableId = useAssistantSelector((current) =>
    isGroup && activeGroup
      ? (selectTeamRegenerable(current, activeGroup, running)?.messageId ?? null)
      : null,
  )
  const memberNames = useMemo(
    () => Object.fromEntries(state.index.agents.map((agent) => [agent.id, agent.name])),
    [state.index.agents],
  )
  const workingKeys = useAssistantSelector((current) =>
    chatKeys.filter((key) => selectWorking(current, key)).join('\n'),
  )
  const stopChat = useCallback(() => {
    if (!isGroup) {
      void store.abort()
      return
    }
    for (const key of workingKeys.split('\n')) if (key) void store.abort(key)
  }, [isGroup, store, workingKeys])
  const runningSubagents = useAssistantSelector((current) =>
    selectRunningSubagentCount(current, openKey),
  )
  const showComposer = view !== null
  const link = botConnection(state.index, serverView)
  const connected = link.connected
  const compose = state.compose?.sessionKey === openKey ? state.compose : null
  const messages = transcript?.status === 'ready' ? transcript.messages : null
  const latencyScope = useMemo<ComposerLatencyScope>(
    () => ({
      conversationKind:
        messages !== null && messages.some((message) => message.role === 'user')
          ? 'continuing'
          : 'new',
      model: 'unknown',
      network: coarseNetwork(serverView),
      runtime: coarseRuntime(platform),
    }),
    [messages, serverView, platform],
  )
  const activePlan = useMemo(
    () => (isGroup && transcript?.status === 'ready' ? activeTeamPlan(transcript.messages) : null),
    [isGroup, transcript],
  )
  const sessionReactions = openKey ? state.reactions[openKey] : undefined
  const agentId = agent?.id ?? null
  const teamId = isGroup ? (activeGroup?.id ?? null) : null
  const jobsTeam = useMemo(
    () => (teamId && activeGroup ? { teamId, memberIds: activeGroup.memberIds } : null),
    [teamId, activeGroup],
  )
  const jobsSnapshot = useJobs(agentId, openKey, jobsTeam)
  const { listing: runsListing } = useRuns()
  const workers = useMemo(
    () => (jobsSnapshot?.workers ?? []).map((worker) => settleWorker(worker, runsListing)),
    [jobsSnapshot, runsListing],
  )
  const teamMemberDisplayNames = useMemo(
    () => Object.fromEntries(groupMembers.map((member) => [member.id, member.displayName])),
    [groupMembers],
  )
  const teamWorkerScope = useMemo(
    () => (teamId ? { teamId, sessionKeys: new Set(chatKeys) } : null),
    [teamId, chatKeys],
  )
  const computerStore = useBotComputerStore()
  const seenWorkerEnds = useMemo<ReadonlySet<string>>(() => {
    if (teamId && activeGroup) {
      const merged = new Set<string>()
      for (const memberId of activeGroup.memberIds) {
        const set = computerStore.seenWorkerEnds[memberId]
        if (set) for (const key of set) merged.add(key)
      }
      return merged
    }
    return (agentId && computerStore.seenWorkerEnds[agentId]) || new Set<string>()
  }, [teamId, activeGroup, agentId, computerStore.seenWorkerEnds])
  const dock = workerDock(workers, now, seenWorkerEnds, teamWorkerScope)
  const markDockSeen = () => {
    if (!agentId || dock.kind === 'hidden') return
    const localByOwner = new Map<string, string[]>()
    for (const worker of dock.finished) {
      const ownerId = worker.agentId ?? agentId
      if (worker.seen === undefined) {
        const keys = localByOwner.get(ownerId) ?? []
        keys.push(workerEndKey(worker))
        localByOwner.set(ownerId, keys)
      } else if (worker.seen === false) {
        void workersApi?.dismiss({ agentId: ownerId, workerId: worker.id })
      }
    }
    for (const [ownerId, keys] of localByOwner) {
      botComputerStore.markWorkersSeen(ownerId, keys)
    }
  }
  const sendMessage = (text: string, files: UploadedFile[], comments: CommentRef[] = []) => {
    markDockSeen()
    const base = sendOptions(compose)
    const editing = compose?.kind === 'edit'
    const hadComments = editing && (compose.message.comments?.length ?? 0) > 0
    const options: SendOptions =
      commentsEnabled && (comments.length > 0 || hadComments) ? { ...base, comments } : base
    void store.send(text, files, undefined, options)
  }
  const dockListsSubagents =
    dock.kind === 'live' && dock.running.some((worker) => worker.kind === 'subagent')
  const computerView = teamId
    ? computerStore.view?.teamId === teamId
      ? computerStore.view
      : null
    : agent && !computerStore.view?.teamId && computerStore.view?.agentId === agent.id
      ? computerStore.view
      : null
  const computerAgent = useMemo(() => {
    if (!agent) return null
    if (!teamId || !computerView) return agent
    return state.index.agents.find((candidate) => candidate.id === computerView.agentId) ?? agent
  }, [agent, teamId, computerView, state.index.agents])
  const showComputer = useAssistantSelector((current) => {
    if (!agent || !computerAgent || !computerView) return false
    const computer = resolveBotComputer({
      agent: computerAgent,
      runs: Object.values(current.runs),
      messages,
      workers,
      workerId: focusedWorkerId(computerView),
    })
    return Boolean(botComputerSlot(computerView.focus, computer)?.kind === 'computer' && computer)
  })
  const openSubagent = selectOpenSubagent(state)
  const openSubagentKey = openSubagent?.sessionKey ?? null
  useEffect(() => {
    if (openSubagentKey) openSubagentTab(openSubagentKey)
  }, [openSubagentKey])
  const ownTargets = messageTargets(messages ?? [], running || !connected)
  const editable = ownTargets.editable
  const regenerable =
    isGroup && connected ? (teamRegenerableId ?? ownTargets.regenerable) : ownTargets.regenerable
  const targets = useMemo(() => ({ editable, regenerable }), [editable, regenerable])

  useEffect(() => {
    if (!jobsSnapshot) return
    if (teamId && activeGroup) {
      for (const memberId of activeGroup.memberIds) {
        botComputerStore.reportWorkers(
          memberId,
          workers.filter((worker) => worker.agentId === memberId),
        )
      }
      return
    }
    botComputerStore.reportWorkers(jobsSnapshot.agentId, workers)
  }, [jobsSnapshot, workers, teamId, activeGroup])

  useEffect(() => {
    if (teamId) return () => botComputerStore.leaveTeam(teamId)
    if (!agentId) return
    return () => botComputerStore.leave(agentId)
  }, [agentId, teamId])

  const actions = useMemo<MessageActions | null>(() => {
    if (!openKey) return null
    const senderName = (message: Message) =>
      message.role === 'user' ? userBubbleName(message) : agentName || 'Assistant'
    const startEdit = (message: Message) => {
      store.dispatch({ type: 'compose', intent: { kind: 'edit', sessionKey: openKey, message } })
    }
    return {
      senderName,
      speakerAgentId: () => null,
      targets,
      reactions: sessionReactions ?? {},
      reply(message, sender) {
        const reply = replyRef(message, sender ?? senderName(message))
        store.dispatch({ type: 'compose', intent: { kind: 'reply', sessionKey: openKey, reply } })
        composer.current?.focus()
      },
      edit: startEdit,
      regenerate: (message) => void store.regenerate(message.id, rowKeys?.get(message.id)),
      resend: (message) => void store.resend(openKey, message.id),
      discardFailed: (message) => store.discardFailed(openKey, message.id),
      retryFailed: (failure) =>
        void (failure.turnId ? store.retryTurn(failure.turnId) : store.retryLastTurn()),
      react: (message, emoji) => void store.react(message.id, emoji, rowKeys?.get(message.id)),
    }
  }, [openKey, agentName, targets, sessionReactions, store, rowKeys])

  const editLast = () => {
    const message = messages?.find((candidate) => candidate.id === targets.editable)
    if (message && actions) actions.edit(message)
  }

  const threadKey = view?.session?.key ?? null
  const older = (threadKey && state.historyPaging[threadKey]?.older) || 'hidden'
  const onLoadOlder = useCallback(() => {
    if (threadKey) store.loadOlder(threadKey)
  }, [store, threadKey])
  const revealState = state.reveal?.sessionKey === threadKey ? state.reveal : null
  const reveal = revealState?.messageId ?? null
  const revealHighlight = revealState?.highlight ?? null
  useEffect(() => {
    if (!reveal || !threadKey || transcript?.status !== 'ready') return
    if (messages?.some((message) => message.id === reveal)) return
    if (older === 'more') onLoadOlder()
    else if (older === 'start') {
      showToast(t('chat.thread.messageNotFound'), undefined, { tone: 'error' })
      store.dispatch({ type: 'reveal-done', sessionKey: threadKey, messageId: reveal })
    }
  }, [reveal, threadKey, transcript?.status, messages, older, onLoadOlder, store, t])
  const onRevealed = useCallback(
    (messageId: string) => {
      if (threadKey) store.dispatch({ type: 'reveal-done', sessionKey: threadKey, messageId })
    },
    [store, threadKey],
  )
  const addThreadComment = useCallback((comment: CommentRef) => {
    composer.current?.addComment(comment)
  }, [])
  const threadCommentCount = useCallback(() => composer.current?.commentCount() ?? 0, [])
  const revealComment = (comment: CommentRef) => {
    if (!openKey) return
    store.revealMessage(openKey, comment.source, {
      quote: comment.quote,
      occurrence: comment.occurrence,
    })
  }
  const reportFollowing = useCallback(
    (following: boolean) => {
      if (threadKey) store.reading(threadKey, following)
    },
    [store, threadKey],
  )

  const opened = view?.session?.kind === 'existing' ? view.session : null
  const catchUp = useCatchUp(
    opened?.key ?? null,
    opened?.unread.kind === 'at' ? (opened.unread.readSeq ?? null) : null,
  )

  const conversationId =
    view?.session?.kind === 'existing'
      ? view.session.key
      : `new:${view?.kind === 'agent' ? view.agentId : view?.kind === 'group' ? view.groupId : ''}`

  const approvalWaiting = (approvals?.pending ?? []).some(
    (request) => request.sessionKey !== null && chatKeys.includes(request.sessionKey),
  )
  const approvalsLoading = approvalsSource() !== undefined && approvals === null
  const suggestionSessionKey = view?.session?.kind === 'existing' ? view.session.key : null
  const suggestionConversation =
    suggestionSessionKey === null
      ? null
      : (state.index.sessions.find((session) => session.key === suggestionSessionKey) ?? null)
  const suggestionAfterSeq = suggestionAfter(messages, running)
  const suggestionOn =
    visible &&
    connected &&
    (serverSettings === null
      ? suggestionConversation?.replySuggest !== false
      : suggestionSettingsOn(serverSettingsSnapshot, suggestionConversation)) &&
    compose === null &&
    composerEmpty.key === conversationId &&
    composerEmpty.empty &&
    !approvalsLoading &&
    !approvalWaiting
  const { suggestion, mark: markSuggestion } = useReplySuggestion({
    sessionKey: suggestionSessionKey,
    after: suggestionAfterSeq,
    enabled: suggestionOn,
  })

  useEffect(() => {
    if (!composer.current) return
    return composerFill.bind(`chat:${conversationId}`, {
      setText: (report) => composer.current?.setText(report),
    })
  }, [conversationId])

  useEffect(() => {
    if (!visible || (!running && !compose)) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isPlainEscape(event)) return
      if (isImeComposing(event)) return
      const main = conversationMainRef.current
      if (!main || hasBlockingOverlay(main.ownerDocument)) return
      const target =
        event.target instanceof Element
          ? event.target
          : event.target === window || event.target === main.ownerDocument
            ? main.ownerDocument.activeElement
            : null
      const chatPane = main.closest('.workspace-pane[data-kind="chat"]')
      const inConversation =
        target !== null && (main.contains(target) || (chatPane !== null && target === chatPane))
      if (!inConversation || isNonComposerInput(target)) return
      if (compose) {
        event.preventDefault()
        composer.current?.cancelIntent()
        return
      }
      if (!running) return
      event.preventDefault()
      if (!stopping && !event.repeat) stopChat()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [visible, running, stopping, compose, stopChat])

  const agents = selectAgents(state)
  const botCount = agents.length
  const hasBots = botCount > 0
  const firstBot = firstGetStartedBot(agents)
  const firstBotKey = firstBot ? mainSessionKey(firstBot.id) : null
  const firstBotTranscript = firstBotKey ? state.transcripts[firstBotKey] : undefined
  const requestedTranscript = useRef<string | null>(null)
  const openAccount = onOpenAccount ?? (() => requestOpenSettings('account'))
  const getStartedPrefs = useGetStartedPrefs()
  const placeApi = useMemo(() => resolvePlaceApi(), [])
  const macApi = useMemo(() => macServerApi(), [])
  const firstRun = useMemo(() => firstRunApi(), [])
  const mac = useMacServer(macApi).status
  const onMac = macApi !== null && macServerActive(mac)
  const { snapshot: subscriptions } = useSubscriptions()
  const getStartedOpen = getStartedShown(getStartedPrefs)
  const designFeature = useServerFeature('designer.recommend')
  const language = useLanguage()
  const languageLabel = t(LANGUAGE_LABELS[language])
  useEffect(() => {
    if (!getStartedOpen || !firstBotKey) return
    if (state.transcripts[firstBotKey] !== undefined) return
    if (requestedTranscript.current === firstBotKey) return
    requestedTranscript.current = firstBotKey
    store.loadTranscript(firstBotKey)
  }, [getStartedOpen, firstBotKey, state.transcripts, store])
  const chatMessages = firstBotTranscript?.status === 'ready' ? firstBotTranscript.messages : null
  const steps = useMemo(
    () =>
      getStartedSteps({
        server: link.status,
        accounts: subscriptions.accounts.map((group) => ({
          label: group.providerLabel,
          tone: group.tone,
        })),
        bots: agents,
        chat: firstBot && chatMessages ? { botId: firstBot.id, messages: chatMessages } : null,
        language: languageLabel,
        mac: onMac,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps, react/memo-dependencies
    [link.status, subscriptions.accounts, agents, firstBot, chatMessages, languageLabel, onMac],
  )
  const openDesigner = async () => {
    const result = await store.designBots()
    if (!result.ok) {
      showToast(result.error, undefined, { tone: 'error' })
      return
    }
    store.dispatch({ type: 'select-agent', agentId: result.agentId })
    void store.send(t('sidebar.getStarted.designBotsKickoff'), [], mainSessionKey(result.agentId))
  }
  const stepsDone = getStartedComplete(steps)
  const chatStep = steps.find((step) => step.id === 'chat')
  const chatDone = chatStep?.state === 'done'
  const showSuggestedFirst =
    getStartedOpen && firstBot !== null && agent?.id === firstBot.id && chatStep?.state !== 'done'
  const hasUserMessage =
    (transcript?.status === 'ready' &&
      transcript.messages.some((message) => message.role === 'user')) ||
    Boolean(openKey && state.outbox[openKey]?.length)
  const starterTasks =
    view?.kind === 'agent' && !hasUserMessage ? (
      <StarterTasks
        disabled={!connected}
        suggested={showSuggestedFirst}
        onPick={(text) => {
          markDockSeen()
          void store.send(text, [], undefined, sendOptions(compose))
        }}
      />
    ) : null
  let body
  if (!view && getStartedOpen && !stepsDone) {
    body = (
      <Suspense fallback={null}>
        <GetStarted
          steps={steps}
          status={link.status}
          placeApi={placeApi}
          mac={mac}
          macApi={macApi}
          onOpenConnection={onOpenConnection}
          onOpenAccount={openAccount}
          onNewBot={() => {
            if (!requestNewBot()) onNewBot?.()
          }}
          onDesignBots={designFeature.kind === 'missing' ? undefined : () => void openDesigner()}
          designNotice={
            designFeature.kind === 'missing' ? (
              <UpdateNeeded missing={designFeature.missing} />
            ) : null
          }
          onSkip={() => void closeGetStarted('dismissed')}
          onOpenBot={
            firstBot
              ? () => store.dispatch({ type: 'select-agent', agentId: firstBot.id })
              : undefined
          }
          chatBotName={firstBot?.name ?? null}
          accountConnect={
            subscriptionsApi
              ? {
                  api: subscriptionsApi,
                  snapshot: subscriptions,
                  onOpenConnection,
                }
              : null
          }
          offers={
            <Suspense fallback={null}>
              <FirstRunOffers
                api={firstRun}
                subscriptions={subscriptionsApi ?? null}
                serverId={subscriptions.servers[0]?.serverId ?? null}
                accountReady={subscriptions.accounts.some((group) => group.tone === 'ok')}
                onOpenImport={() => requestOpenSettings('import')}
              />
            </Suspense>
          }
          namePrompt={
            <Suspense fallback={null}>
              <PersonNamePrompt />
            </Suspense>
          }
        />
      </Suspense>
    )
  } else if (!view) {
    body = (
      <ServerEmptyState
        status={link.status}
        hasBots={hasBots}
        onOpenConnection={onOpenConnection}
        onNewBot={onNewBot}
        onOpenAccount={openAccount}
      />
    )
  } else if (!view.session) {
    body = isGroup ? (
      <div className="conversation-empty">
        <Icon name="chat" size={28} />
        <h2 className="page-title">{t('chat.team.title')}</h2>
        <p className="page-subtitle">
          {isServerTeam(activeGroup) ? t('chat.team.serverHint') : t('chat.team.localHint')}
        </p>
      </div>
    ) : (
      <EmptyConversation agent={agent}>{starterTasks}</EmptyConversation>
    )
  } else if (transcript?.status === 'ready') {
    body = (
      <ConversationThread
        key={view.session.key}
        agent={agent}
        isGroup={isGroup}
        serverTeam={isServerTeam(activeGroup)}
        sessionKey={view.session.key}
        now={now}
        workers={workers}
        openKey={openKey}
        teamWorkerScope={teamWorkerScope}
        actions={actions}
        compactDirectActions={view.kind === 'agent'}
        compactWorkTrace={view.kind === 'agent'}
        mentionMembers={threadMentionMembers}
        mentionTeams={mentionTeams}
        onOpenMention={openMention}
        older={older}
        onLoadOlder={onLoadOlder}
        reveal={reveal}
        revealHighlight={revealHighlight}
        onRevealed={onRevealed}
        onFollowingChange={reportFollowing}
        visible={visible}
        header={
          catchUp.view ? <CatchUpCard view={catchUp.view} onDismiss={catchUp.dismiss} /> : null
        }
        starterTasks={starterTasks}
        recapTeam={recapTeam}
        commentsEnabled={commentsEnabled}
        onAddComment={addThreadComment}
        commentCount={threadCommentCount}
      />
    )
  } else if (transcript?.status === 'failed') {
    body = <LoadFailed error={transcript.error} />
  } else {
    body = <div className="center-note">{t('common.loading')}</div>
  }

  const dropHandlers = showComposer
    ? {
        onDragOver: (event: DragEvent) => {
          if (!hasFiles(event)) return
          event.preventDefault()
          setDragging(true)
        },
        onDragLeave: (event: DragEvent) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
        },
        onDrop: (event: DragEvent) => {
          if (!hasFiles(event)) return
          event.preventDefault()
          setDragging(false)
          composer.current?.addFiles(Array.from(event.dataTransfer.files))
        },
      }
    : {}

  return (
    <main
      className="conversation"
      data-kind={view?.kind}
      data-dragging={dragging || undefined}
      data-worker-pane={showComputer ? 'open' : undefined}
      {...dropHandlers}
    >
      <div
        ref={conversationMainRef}
        className="conversation-main"
        data-avatar-gaze-agent={view?.kind === 'agent' ? view.agentId : undefined}
        data-call={callActive ? 'active' : undefined}
      >
        {view ? (
          <ServerBanner
            status={link.status}
            api={connection?.classifyServer ?? null}
            onOpenConnection={onOpenConnection}
          />
        ) : null}
        <ArtifactOriginContext.Provider value={`chat:${conversationId}`}>
          {body}
        </ArtifactOriginContext.Provider>
        {callActive && (
          <Suspense fallback={null}>
            <CallCard
              sessionKey={openKey}
              botName={callBotName}
              botId={callAgentIdValue ?? undefined}
              teamName={callTeamName || undefined}
              onReturn={returnToCall}
            />
          </Suspense>
        )}
        {getStartedOpen && firstBot !== null && chatDone === true ? (
          <Suspense fallback={null}>
            <FirstRunExtras
              visible={agent?.id === firstBot.id}
              onDone={() => void closeGetStarted('completed')}
              onEmpty={() => void closeGetStarted('completed')}
              onOpenApps={() => {
                requestOpenConnectApps()
              }}
            />
          </Suspense>
        ) : null}
        {showComposer && (
          <div className="composer-dock">
            <div className="composer-activity">
              {openKey && (
                <ApprovalDock
                  sessionKeys={chatKeys}
                  botName={agent?.name ?? null}
                  botNames={memberNames}
                />
              )}
              {openKey && (
                <ElicitationDock
                  sessionKeys={chatKeys}
                  botName={agent?.name ?? null}
                  botNames={memberNames}
                />
              )}
              {agent && (
                <WorkerDock
                  key={teamId ? `team:${teamId}` : agent.id}
                  agentId={agent.id}
                  teamId={teamId ?? undefined}
                  sessionKey={openKey}
                  showOwner={isGroup}
                  memberNames={isGroup ? teamMemberDisplayNames : undefined}
                  dock={dock}
                  onSeen={markDockSeen}
                />
              )}
              {agent && runningSubagents > 0 && !dockListsSubagents && (
                <SubagentChip
                  count={runningSubagents}
                  agentId={agent.id}
                  teamId={teamId ?? undefined}
                  sessionKey={openKey}
                />
              )}
              {openKey && running && waitingOnTerminal(messages) && <TerminalWaitNotice />}
              {openKey && !(running && waitingOnTerminal(messages)) && (
                <MessageQueue
                  key={openKey}
                  items={queued}
                  names={isGroup ? teamMemberDisplayNames : undefined}
                  onAction={(action) => {
                    const routed = keyedQueueAction(keyedQueue, action)
                    if (routed) void store.queue(routed.sessionKey, routed.action)
                  }}
                />
              )}
              {isGroup && activePlan?.plan.state === 'paused' && (
                <TeamPausedBanner key={activePlan.postId} postId={activePlan.postId} />
              )}
            </div>
            {isGroup ? (
              <TeamChatComposer
                key={conversationId}
                ref={composer}
                callBar={callBar}
                leading={
                  callAvailable && callSessionKey !== null ? (
                    <Suspense fallback={null}>
                      <CallStart
                        sessionKey={callSessionKey}
                        disabled={!connected}
                        otherCallName={callBotName || undefined}
                      />
                    </Suspense>
                  ) : undefined
                }
                draftKey={`chat:${conversationId}`}
                mentionMembers={mentionMembers}
                mentionTeams={mentionTeams}
                running={running}
                stopping={stopping}
                disabled={!connected}
                uploads={store}
                onSend={sendMessage}
                onAbort={stopChat}
                intent={composerIntent(compose, commentsEnabled)}
                onCancelIntent={() => store.dispatch({ type: 'compose', intent: null })}
                onEditLast={targets.editable ? editLast : undefined}
                suggestion={suggestion}
                onSuggestionMark={markSuggestion}
                commentsEnabled={commentsEnabled}
                onRevealComment={revealComment}
                onEmptyChange={(empty) =>
                  setComposerEmpty((current) =>
                    current.key === conversationId && current.empty === empty
                      ? current
                      : { key: conversationId, empty },
                  )
                }
              />
            ) : (
              <>
                <ChatComposer
                  key={conversationId}
                  ref={composer}
                  callBar={callBar}
                  draftKey={`chat:${conversationId}`}
                  agent={agent}
                  latencyScope={latencyScope}
                  mentionMembers={mentionMembers}
                  mentionTeams={mentionTeams}
                  running={running}
                  stopping={stopping}
                  disabled={!connected}
                  uploads={store}
                  onSend={sendMessage}
                  onAbort={stopChat}
                  intent={composerIntent(compose, commentsEnabled)}
                  onCancelIntent={() => store.dispatch({ type: 'compose', intent: null })}
                  onEditLast={targets.editable ? editLast : undefined}
                  suggestion={suggestion}
                  onSuggestionMark={markSuggestion}
                  commentsEnabled={commentsEnabled}
                  onRevealComment={revealComment}
                  leading={
                    callAvailable && callSessionKey !== null ? (
                      <Suspense fallback={null}>
                        <CallStart
                          sessionKey={callSessionKey}
                          disabled={!connected}
                          otherCallName={callBotName || undefined}
                        />
                      </Suspense>
                    ) : undefined
                  }
                  onEmptyChange={(empty) =>
                    setComposerEmpty((current) =>
                      current.key === conversationId && current.empty === empty
                        ? current
                        : { key: conversationId, empty },
                    )
                  }
                />
              </>
            )}
          </div>
        )}
        {dragging && (
          <div className="drop-overlay" aria-hidden="true">
            <Icon name="paperclip" size={22} />
            {t('chat.dropFiles')}
          </div>
        )}
      </div>
      {agent && computerView ? (
        <ConversationComputer
          agent={agent}
          computerAgent={computerAgent}
          computerView={computerView}
          workers={workers}
          messages={messages}
        />
      ) : null}
    </main>
  )
}
