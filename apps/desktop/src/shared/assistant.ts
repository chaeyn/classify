import type {
  Attachment,
  EventData,
  ChoiceKey,
  CommentInput,
  MessageComment,
  ChoiceOption,
  DesignAnswers,
  DesignCard,
  DesignOrigin,
  DesignOverrides,
  DesignProposal,
  RunOutcome,
  SecretOutcome,
  HandoffMode,
  HandoffRoute,
  SignalProject,
  SoulEvent,
  TeamMemoryEvent,
  TeamRoutingEvent,
  TeamPlan,
  TeamRoute,
  WebSearchSuggestions,
  WorkStepKind,
} from '@chaeyn/classify-protocol'
import { t } from './i18n'
import type {
  ModelChainsView,
  NewBotModels,
  SaveModelChainInput,
  SaveModelChainResult,
} from './model-chains'
import type { BotModelsView, ModelApplyInput, ModelApplyResult } from './bot-models'
import type { ClassifyServerStatus } from './connection'
import type { MediaUploadApi } from './media-upload'
import type { RoutineScheduleKind } from './routine-schedule'
import type { SaveTeamInput, ServerTeam, TeamResult } from './teams'
import type {
  BotModelPatch,
  ControlsTarget,
  ControlsView,
  PatchResult,
  SettingsPatch,
} from './session-settings'

const BRIEFING_KEY_MARKERS = [':briefing', ':cron:'] as const

export function isBriefingSession(sessionKey: string): boolean {
  return BRIEFING_KEY_MARKERS.some((marker) => sessionKey.includes(marker))
}

type AgentStatus = 'idle' | 'thinking' | 'working' | 'waiting' | 'blocked' | 'done'

export type Agent = {
  id: string
  name: string
  emoji: string | null
  title: string | null
  isDefault: boolean
  status: AgentStatus
  unread: number
  activity: string | null
  handoff?: HandoffMode
  handoffCountdown?: false
  builtIn?: 'designer'
}

export function mainSessionKey(agentId: string): string {
  return `agent:${agentId}:main`
}

export function isHistoricalClassifyChat(sessionKey: string): boolean {
  return /^agent:[^:]+:maru-/.test(sessionKey)
}

export type Session = {
  key: string
  agentId: string
  title: string
  preview: string
  updatedAt: number
  unread: boolean
  unreadCount: number
  readThrough: number | null
  readSeq?: number
  replySuggest?: false
  running: boolean
  briefing: boolean
}

export type Routine = {
  id: string
  name: string
  agentId: string | null
  enabled: boolean
  schedule: string
  cronExpr: string | null
  tz: string | null
  scheduleKind?: RoutineScheduleKind
  everyMs?: number | null
  atMs?: number | null
  system?: boolean
  nextRunAt: number | null
  lastStatus: 'ok' | 'error' | 'skipped' | null
  sessionKey: string | null
  prompt?: string
  weekly?: { days: number[]; times: RoutineClockTime[] }
}

type RoutineClockTime = { hour: number; minute: number }

export type RoutineScheduleInput =
  | { kind?: 'cron'; days: number[]; times: RoutineClockTime[] }
  | { kind: 'every'; everyMs: number }
  | { kind: 'at'; atMs: number }

export type RoutineActionResult = { ok: true } | { ok: false; error: string }

export type RoutineDraftInput = {
  agentId: string
  name: string
  prompt: string
  schedule: RoutineScheduleInput
}

export type RoutineEditInput = {
  id: string
  name: string
  prompt: string
  schedule: RoutineScheduleInput
}

export type RoutineCard = {
  routine: string | null
  name: string
  error: boolean
  steps: RunStep[]
}

type ConnectReason = 'install' | 'sign-in' | 'permission'

export type ConnectCard = {
  plugin: string | null
  connector: string | null
  label: string | null
  reason: ConnectReason
  connected: boolean
}

export type { ChoiceOption }

export type ChoiceCard = {
  question: string
  options: readonly ChoiceOption[]
  answer: { by: 'option'; key: ChoiceKey } | { by: 'text' } | null
}

export type { DesignCard, DesignOverrides, DesignProposal }

export type DesignerPackRef = { source: string; device: string }

type DesignerPack = DesignerPackRef & {
  importedAt: string
  projects: readonly SignalProject[]
}

export type DesignerSourcesResult =
  { ok: true; packs: readonly DesignerPack[] } | { ok: false; error: string }

export type DesignerRecommendInput = {
  origin: DesignOrigin
  packs?: DesignerPackRef[]
  answers?: DesignAnswers
  key: string
}

export type DesignerRecommendResult =
  | { ok: true; status: 'empty' }
  | { ok: true; status: 'card'; message: Message }
  | { ok: false; error: string }

export type DesignerApplyInput = {
  message: string
  proposal?: string
  all?: boolean
  overrides?: DesignOverrides
  key: string
}

type DesignerApplyError = { proposal: string; error: string }

export type DesignerApplyResult =
  | { ok: true; design: DesignCard; errors: readonly DesignerApplyError[] }
  | { ok: false; error: string }

export type DesignerDismissInput = {
  message: string
  proposal?: string
  key: string
}

export type DesignerDismissResult = { ok: true; design: DesignCard } | { ok: false; error: string }

type DesignerWeeklyState = {
  enabled: boolean
  lastRunAt: string | null
  nextRunAt: string | null
  ran?: 'card' | 'quiet' | 'error'
}

export type DesignerWeeklyResult =
  { ok: true; state: DesignerWeeklyState } | { ok: false; error: string }

export type { SecretOutcome }

export type RunCard = {
  command: string
  reason: string
  binding: string
  approval: string
  outcome: RunOutcome | null
  device: string | null
  exec: string | null
}

export type SecretCard = {
  label: string
  reason: string
  target: string
  expiresAt: number
  outcome: SecretOutcome | null
}

type DraftState = 'pending' | 'allowed' | 'denied' | 'expired'

export type DraftPreview =
  | {
      form: 'mapped'
      to: string | null
      subject: string | null
      body: string | null
      attachments: string[]
    }
  | { form: 'table'; rows: { name: string; value: string }[]; observed?: string | null }

export type DraftCard = {
  approval: string
  state: DraftState
  address: string
  tool: string | null
  review: string | null
  expiresAt: number
  preview: DraftPreview
  previewOnly?: boolean
  edited?: boolean
  arguments?: Record<string, unknown>
}

export type OpenRoutineResult = { ok: true; sessionKey: string } | { ok: false; error: string }

export type AssistantIndex = {
  agents: Agent[]
  sessions: Session[]
  routines: Routine[]
  serverPaired?: boolean
  serverTeams?: ServerTeam[]
  server?: ClassifyServerStatus
  serverDataId?: string
  rosterCached?: boolean
}

export type RunState = 'running' | 'done' | 'error' | 'aborted'

export type { WorkStepKind }

export type StepStatus = 'running' | 'done' | 'error' | 'denied'

export type RunStep = {
  id: string
  seq?: number
  tool: string
  title: string
  status: StepStatus
  startedAt: number
  endedAt: number | null
  input: string | null
  output: string | null
  narration?: string
  suggestions?: WebSearchSuggestions
  kind?: WorkStepKind
  purpose?: string
  images?: AttachmentInfo[]
}

export type Run = {
  runId: string
  sessionKey: string
  agentId: string
  state: RunState
  startedAt: number
  endedAt: number | null
  progress: string | null
  draft: string
  error: string | null
  failedModel?: string | null
  routine?: true
  background?: true
  statusLine?: true
  stoppedWhileRunning?: true
  steps: RunStep[]
}

export type RunAttempt = {
  account: string
  accountLabel: string
  model: string
  outcome: 'answered' | 'failed' | 'skipped'
  error: string | null
}

export type RunFailure = {
  error: string
  model: string | null
  attempts?: RunAttempt[]
  turnId?: string
}

export type Subagent = {
  sessionKey: string
  parentSessionKey: string
  label: string
  model: string | null
  activity: string | null
  state: RunState
  startedAt: number
  endedAt: number | null
}

export type AttachmentInfo = {
  name: string
  mimeType: string
  size: number
  url?: string
  ref?: string
  localPath?: string
  alt?: string
  document?: string
}

type ToolCall = {
  tool: string
  title: string
  input: string | null
  output: string | null
  narration?: string
  status?: StepStatus
  suggestions?: WebSearchSuggestions
  kind?: WorkStepKind
  purpose?: string
  images?: AttachmentInfo[]
}

export type ReplyRef = { id: string; text: string; sender: string | null }

export type CommentRef = Omit<MessageComment, 'author' | 'occurrence'> & {
  occurrence: number
  sender: string | null
}

type SenderKind = 'bot' | 'human' | 'unknown'

export type MessageProvenance = {
  kind: string
  sourceTool?: string
  sourcePromptPrefix?: string
  jobId?: string
  runId?: string
  sourceSessionKey?: string
  sourceChannel?: string
  originSessionId?: string
  sourceRole?: 'subagent'
}

export type VoiceCallRecap = {
  callId: string
  startedAt?: number
  endedAt?: number
  durationSeconds?: number
  durationMs: number
  transcript: { role: 'user' | 'assistant'; text: string; at?: number }[]
}

export type VoiceCallRecapTeam = {
  team: string
  leader: string
}

export type Message = {
  id: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  text: string
  timestamp: number
  attachments: AttachmentInfo[]
  error: boolean
  tool: ToolCall | null
  workTurn?: {
    id: string
    state: RunState
    startedAt: number
    endedAt: number | null
    background?: true
  }
  progressNote?: true
  modelFallback?: true
  newer?: true
  serverTurnId?: string
  replyTo?: ReplyRef
  comments?: CommentRef[]
  provenance?: MessageProvenance
  display?: boolean
  delivery?: ReplyDelivery
  failure?: RunFailure
  fromGroup?: string | { id?: string; name?: string }
  senderIsOwner?: boolean
  senderId?: string
  senderName?: string
  senderKind?: SenderKind
  groupName?: string
  seq?: number
  card?: RoutineCard
  routineLabel?: string
  routineQuiet?: { routine: string; name: string }
  connect?: ConnectCard
  draft?: DraftCard
  choice?: ChoiceCard
  design?: DesignCard
  run?: RunCard
  runResult?: string
  secret?: SecretCard
  exchange?: BotExchange
  team?: TeamPostRef
  teamAnswer?: TeamPostRef
  teamAnswerFor?: boolean
  handoff?: { bot: string; name: string; brief: string; conversation: string }
  handoffReply?: { bot: string; name: string; conversation: string }
  handoffInbound?: boolean
  from?: string
  to?: string
  forUser?: boolean
  createdAt?: string | number
  queuePosition?: number
  soul?: SoulEvent
  teamMemory?: TeamMemoryEvent
  teamRouting?: TeamRoutingEvent
  route?: HandoffRoute
  teamRoute?: TeamRoute
  teamPlan?: TeamPlan
  planStep?: string
  planInput?: boolean
  voiceCall?: VoiceCallRecap
}

export type TeamRerouteResult = { ok: true; route: TeamRoute } | { ok: false; error: string }

export type TeamPostRef = {
  conversation: string
  post: string
  turn: string | null
  role?: 'answer' | 'work' | 'read'
}

export type TeamRoutingStatus = {
  sessionKey: string
  post: string
  bot: string
}

type BotExchange = {
  id: string
  bots: readonly string[]
}

export function firstUnreadAfterSeq(messages: readonly Message[], readSeq: number): string | null {
  const index = messages.findIndex(
    (message) =>
      message.role === 'assistant' &&
      message.exchange === undefined &&
      message.team === undefined &&
      message.seq !== undefined &&
      message.seq > readSeq,
  )
  return index > 0 ? (messages[index]?.id ?? null) : null
}

type ReplyDelivery = { toolCallId: string | null; final: boolean }

const SYNTHETIC_ID = /^(?:local-\d+|(?:user|assistant|system|tool):\d+)$|:tool:/

export function isServerMessageId(id: string): boolean {
  return !SYNTHETIC_ID.test(id)
}

export function isPersonFacingMessage(
  message: Pick<Message, 'forUser' | 'handoffInbound'>,
): boolean {
  return message.forUser === true || message.handoffInbound === true
}

export function isBotMessageEvent(
  message: Pick<Message, 'provenance' | 'from' | 'to' | 'exchange'>,
): boolean {
  return (
    message.provenance?.sourceTool === 'bot.message' ||
    message.from !== undefined ||
    message.to !== undefined ||
    message.exchange?.id !== undefined
  )
}

export function isOwnerUserTurn(
  message: Pick<Message, 'role' | 'senderIsOwner' | 'senderKind'>,
): boolean {
  if (message.role !== 'user') return false
  if (message.senderIsOwner === false) return false
  if (message.senderIsOwner !== true && message.senderKind === 'bot') return false
  return true
}

export function userBubbleName(
  message: Pick<Message, 'role' | 'senderIsOwner' | 'senderKind' | 'senderId' | 'senderName'>,
): string {
  if (isOwnerUserTurn(message)) return t('sidebar.you')
  const name = message.senderName?.trim()
  if (name) return name
  const id = message.senderId?.trim()
  if (id) return id
  return message.senderKind === 'bot' ? t('sidebar.senderBot') : t('sidebar.sender')
}

const SILENT_OUTPUT_TOKENS = new Set(['NO_REPLY', 'HEARTBEAT_OK', 'ANNOUNCE_SKIP', 'REPLY_SKIP'])

const SILENT_PHRASES = new Set(['visible reply sent.'])

export function isSilentAssistantText(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return true
  if (SILENT_OUTPUT_TOKENS.has(trimmed.toUpperCase())) return true
  return SILENT_PHRASES.has(trimmed.toLowerCase())
}

export type SendInput = {
  sessionKey: string
  text: string
  attachments: Attachment[]
  replyToId?: string
  replaceId?: string
  clientKey?: string
  comments?: CommentInput[]
}

export type ReactionSummary = { emoji: string; count: number; mine?: boolean }

export type ReactInput = { sessionKey: string; messageId: string; emoji: string; remove: boolean }

export type ReactResult = { ok: true; reactions: ReactionSummary[] } | { ok: false; error: string }

export type SendResult =
  { ok: true; runId: string } | { ok: false; error: string; unconfirmed?: true }

export type MessageSearchInput = {
  query: string
  agentId?: string
  from?: number
  to?: number
}

export type MessageSearchHit = {
  id: string
  sessionKey: string
  agentId: string
  seq: number
  timestamp: number
  snippet: string
}

export type MessageSearchResult =
  { ok: true; hits: MessageSearchHit[] } | { ok: false; reason: 'unsupported' | 'unavailable' }

export type SessionHistory = {
  messages: Message[]
  hasMore: boolean
  replace?: boolean
  keepOlder?: boolean
}

export type AssistantPush =
  | { type: 'index'; index: AssistantIndex }
  | { type: 'run'; run: Run }
  | { type: 'draft'; runId: string; text: string }
  | { type: 'subagent'; subagent: Subagent }
  | { type: 'message'; sessionKey: string; message: Message }
  | {
      type: 'backfill'
      sessionKey: string
      messages: Message[]
      hasMore?: boolean
      replace?: boolean
      keepOlder?: boolean
      reset?: boolean
    }
  | { type: 'open-session'; sessionKey: string }
  | { type: 'reactions'; sessionKey: string; messageId: string; reactions: ReactionSummary[] }
  | { type: 'send-checked'; sessionKey: string; clientKey: string; stored: boolean }
  | { type: 'queue'; sessionKey: string; items: QueuedMessage[] }
  | { type: 'team-routing'; routing: TeamRoutingStatus[] }
  | { type: 'send-latency'; data: EventData<'send.latency'> }

export type QueuedMessage = {
  replyTo?: ReplyRef
  turnId: string
  messageId: string
  text: string
  waitingFor?: string
}

export type QueueAction =
  | { kind: 'edit'; turnId: string; text: string }
  | { kind: 'remove'; turnId: string }
  | { kind: 'move'; turnId: string; index: number }
  | { kind: 'send-now'; turnId: string }

export type QueueResult = { ok: true } | { ok: false; error: string }

export type CreateAgentInput = {
  id?: string
  name: string
  title?: string | null
  model?: string | null
  instructions?: string | null
  emoji?: string | null
  greet?: boolean
}

export type CreateAgentResult = { ok: true; agentId: string } | { ok: false; error: string }

export type DesignBotsResult = { ok: true; agentId: string } | { ok: false; error: string }

export type DeleteAgentResult = { ok: true } | { ok: false; error: string }

export interface AssistantApi extends Partial<MediaUploadApi> {
  snapshot(): Promise<{
    index: AssistantIndex
    runs: Run[]
    subagents?: Subagent[]
    routing?: TeamRoutingStatus[]
  }>
  openSession(sessionKey: string | null): Promise<Message[] | SessionHistory>
  noteOpen?(sessionKey: string | null, newestSeq?: number): Promise<void>
  readSession(
    sessionKey: string,
    options?: { keepOlder?: boolean },
  ): Promise<Message[] | SessionHistory>
  loadOlder?(sessionKey: string): Promise<SessionHistory>
  searchMessages?(input: MessageSearchInput): Promise<MessageSearchResult>
  reading?(sessionKey: string, atBottom: boolean): Promise<void>
  send(input: SendInput): Promise<SendResult>
  abort(sessionKey: string): Promise<void>
  queue?(sessionKey: string, action: QueueAction): Promise<QueueResult>
  controls(target: ControlsTarget): Promise<ControlsView>
  patchSession(sessionKey: string, patch: SettingsPatch): Promise<PatchResult>
  updateBotModel?(target: ControlsTarget, patch: BotModelPatch): Promise<PatchResult>
  retryTurn?(sessionKey: string, turnId: string): Promise<SendResult>
  react(input: ReactInput): Promise<ReactResult>
  listReactions(sessionKey: string): Promise<Record<string, ReactionSummary[]>>
  setRoutineEnabled(id: string, enabled: boolean): Promise<RoutineActionResult>
  updateRoutineSchedule(id: string, schedule: RoutineScheduleInput): Promise<RoutineActionResult>
  runRoutine(id: string): Promise<RoutineActionResult>
  openRoutineSession(id: string): Promise<OpenRoutineResult>
  createRoutine?(input: RoutineDraftInput): Promise<RoutineActionResult>
  editRoutine?(input: RoutineEditInput): Promise<RoutineActionResult>
  deleteRoutine?(id: string): Promise<RoutineActionResult>
  createAgent?(input: CreateAgentInput): Promise<CreateAgentResult>
  designBots?(): Promise<DesignBotsResult>
  designerSources?(): Promise<DesignerSourcesResult>
  designerRecommend?(input: DesignerRecommendInput): Promise<DesignerRecommendResult>
  designerApply?(input: DesignerApplyInput): Promise<DesignerApplyResult>
  designerDismiss?(input: DesignerDismissInput): Promise<DesignerDismissResult>
  designerWeeklyGet?(): Promise<DesignerWeeklyResult>
  designerWeeklySet?(enabled: boolean): Promise<DesignerWeeklyResult>
  newBotModels?(): Promise<NewBotModels>
  deleteAgent(agentId: string): Promise<DeleteAgentResult>
  createTeam?(input: SaveTeamInput): Promise<TeamResult>
  updateTeam?(input: SaveTeamInput): Promise<TeamResult>
  deleteTeam?(id: string): Promise<TeamResult>
  rerouteTeamPost?(post: string, bot: string): Promise<TeamRerouteResult>
  cancelTeamPlan?(post: string): Promise<TeamResult>
  modelChains?(): Promise<ModelChainsView>
  saveModelChain?(input: SaveModelChainInput): Promise<SaveModelChainResult>
  botModels?(agentId: string, options?: { refresh?: boolean }): Promise<BotModelsView>
  applyModel?(input: ModelApplyInput): Promise<ModelApplyResult>
  subscribe(listener: (push: AssistantPush) => void): () => void
}

export const ASSISTANT_CHANNELS = {
  snapshot: 'assistant:snapshot',
  openSession: 'assistant:open-session',
  noteOpen: 'assistant:note-open',
  readSession: 'assistant:read-session',
  loadOlder: 'assistant:load-older',
  searchMessages: 'assistant:search-messages',
  reading: 'assistant:reading',
  send: 'assistant:send',
  abort: 'assistant:abort',
  queue: 'assistant:queue',
  retryTurn: 'assistant:retry-turn',
  controls: 'assistant:controls',
  patchSession: 'assistant:patch-session',
  updateBotModel: 'assistant:update-bot-model',
  react: 'assistant:react',
  listReactions: 'assistant:list-reactions',
  setRoutineEnabled: 'assistant:set-routine-enabled',
  updateRoutineSchedule: 'assistant:update-routine-schedule',
  runRoutine: 'assistant:run-routine',
  openRoutineSession: 'assistant:open-routine-session',
  createRoutine: 'assistant:create-routine',
  editRoutine: 'assistant:edit-routine',
  deleteRoutine: 'assistant:delete-routine',
  createAgent: 'assistant:create-agent',
  designBots: 'assistant:design-bots',
  designerSources: 'assistant:designer-sources',
  designerRecommend: 'assistant:designer-recommend',
  designerApply: 'assistant:designer-apply',
  designerDismiss: 'assistant:designer-dismiss',
  designerWeeklyGet: 'assistant:designer-weekly-get',
  designerWeeklySet: 'assistant:designer-weekly-set',
  newBotModels: 'assistant:new-bot-models',
  deleteAgent: 'assistant:delete-agent',
  createTeam: 'assistant:create-team',
  updateTeam: 'assistant:update-team',
  deleteTeam: 'assistant:delete-team',
  rerouteTeamPost: 'assistant:reroute-team-post',
  cancelTeamPlan: 'assistant:cancel-team-plan',
  modelChains: 'assistant:model-chains',
  saveModelChain: 'assistant:save-model-chain',
  botModels: 'assistant:bot-models',
  applyModel: 'assistant:apply-model',
  push: 'assistant:push',
} as const
