import { randomUUID } from 'node:crypto'
import { botDisplayName } from '../../shared/botDisplayName'
import { nfc } from '../../shared/nfc'
import { streamGapMs } from '../../shared/stream-pace'
import { t } from '../../shared/i18n'
import type {
  Attachment,
  Attempt,
  Bot,
  ChainEntry,
  EventFrame,
  Approval,
  Message as ServerMessage,
  MethodName,
  Params,
  QueuedItem,
  Result,
  Turn,
} from '@chaeyn/classify-protocol'
import {
  FeatureMissingError,
  STEP_IMAGES_MAX,
  WORK_STEP_KINDS,
  featureMissingText,
  isNewerMessage,
  type WorkStepKind,
} from '@chaeyn/classify-protocol'
import {
  type CommentInput,
  type MessageSearchInput,
  type MessageSearchResult,
  mainSessionKey,
  type AssistantPush,
  type CreateAgentResult,
  type DeleteAgentResult,
  type Message,
  type QueueAction,
  type QueueResult,
  type ReactInput,
  type ReactionSummary,
  type ReactResult,
  type ReplyRef,
  type RoutineCard,
  type RunAttempt,
  type Run,
  type RunState,
  type RunStep,
  type SendInput,
  type SendResult,
  type SessionHistory,
  type TeamRerouteResult,
  type TeamRoutingStatus,
  type AttachmentInfo,
} from '../../shared/assistant'
import { MESSAGE_COMMENTS_FEATURE } from '../../shared/comments'
import { workerEndNotice } from '../assistant/notices'
import { serverMediaRef } from '../../shared/local-files'
import { stepBodies } from '../../shared/step-fields'
import { noteArtifactAttachment } from '../artifactFiles'
import type { SaveTeamInput, TeamResult } from '../../shared/teams'
import { workerTranscriptKey } from '../../shared/worker-transcript'
import { ClassifyServerCallError, type ServerRoster } from './client'
import { conversationSessionKey as rosterSessionKey } from './roster'
import { toDraftMessage, type DraftApproval } from './drafts'
const CHECK_LIMIT = 500

function lostAnswer(error: unknown): boolean {
  return error instanceof ClassifyServerCallError && error.code === 'unavailable'
}

function wireComments(list: readonly CommentInput[]): CommentInput[] {
  return list.map((item) => ({
    source: item.source,
    quote: item.quote,
    ...(item.comment ? { comment: item.comment } : {}),
    ...(item.occurrence === undefined ? {} : { occurrence: item.occurrence }),
  }))
}

export type ServerAssistantDeps = {
  call<M extends MethodName>(
    method: M,
    params: Params<M>,
    answered?: (result: Result<M>) => void,
  ): Promise<Result<M>>
  roster(): ServerRoster
  emit(push: AssistantPush): void
  newId?: () => string
  routineName?: (id: string | null) => string
  hasFeature?: (feature: string) => boolean
}

type CreateServerBotInput = {
  id: string
  name: string
  emoji?: string | null
  title?: string | null
  instructions?: string | null
  chain?: ChainEntry | null
  greet?: boolean
  greetingLanguage?: Params<'bot.create'>['greetingLanguage']
}

const SEARCH_LIMIT = 20

export type ServerAssistant = {
  apply(frame: EventFrame): void
  resume(): void
  openSession(sessionKey: string, options?: { keepOlder?: boolean }): Promise<SessionHistory>
  loadOlder(sessionKey: string): Promise<SessionHistory>
  searchMessages(input: MessageSearchInput): Promise<MessageSearchResult>
  send(input: SendInput): Promise<SendResult>
  abort(sessionKey: string): Promise<void>
  queue(sessionKey: string, action: QueueAction): Promise<QueueResult>
  retry(sessionKey: string, turnId: string): Promise<SendResult>
  react(input: ReactInput): Promise<ReactResult>
  reactions(sessionKey: string): Record<string, ReactionSummary[]>
  createBot(input: CreateServerBotInput): Promise<CreateAgentResult>
  deleteBot(botId: string): Promise<DeleteAgentResult>
  runs(): Run[]
  isChat(sessionKey: string): boolean
  createTeam(input: SaveTeamInput): Promise<TeamResult>
  updateTeam(input: SaveTeamInput): Promise<TeamResult>
  deleteTeam(id: string): Promise<TeamResult>
  rerouteTeamPost(post: string, bot: string): Promise<TeamRerouteResult>
  cancelTeamPlan(post: string): Promise<TeamResult>
  routing(): TeamRoutingStatus[]
}

type Live = { turn: Turn; run: Run; partial: string | null }

type MessageFrame = Extract<EventFrame, { event: 'message' }>
type DeltaFrame = Extract<EventFrame, { event: 'message.delta' }>
type StepRow = Extract<ServerMessage, { kind: 'step' }>
type CardRow = Extract<ServerMessage, { kind: 'card' }>
type NoticeFrame = Extract<EventFrame, { event: 'notice' }>

type ReactionFrame = Extract<EventFrame, { event: 'reaction' }>

type Read = { held: MessageFrame[] }

const ME = ''

const RUN_STATES: Record<Turn['state'], RunState | null> = {
  queued: null,
  running: 'running',
  done: 'done',
  error: 'error',
  stopped: 'aborted',
  interrupted: 'aborted',
}

function fileCaption(text: string, files: readonly { name: string }[]): string {
  const caption = nfc(text.trim())
  const tail = caption.split(/[\\/]/).at(-1)
  const repeated = files.some(({ name }) => {
    const file = nfc(name)
    return tail === file || caption === file.replace(/\.[^.]+$/, '')
  })
  return repeated ? '' : text
}

function personStarted(turn: Turn): boolean {
  return turn.trigger === 'user' || turn.trigger === 'retry' || turn.trigger === 'resume'
}

function time(iso: string): number {
  return Date.parse(iso)
}

function stepStatus(status: 'running' | 'done' | 'failed' | 'denied'): RunStep['status'] {
  if (status === 'running') return 'running'
  if (status === 'done') return 'done'
  return status === 'denied' ? 'denied' : 'error'
}

type StepMeta = {
  kind?: WorkStepKind
  purpose?: string
  images?: AttachmentInfo[]
}

const STEP_KINDS: ReadonlySet<string> = new Set(WORK_STEP_KINDS)

function stepImageOf(raw: unknown): AttachmentInfo | null {
  if (!raw || typeof raw !== 'object') return null
  const entry = raw as Record<string, unknown>
  const { media, name, type, size } = entry
  if (typeof media !== 'string' || media.trim() === '') return null
  if (typeof name !== 'string' || name.trim() === '') return null
  if (typeof type !== 'string' || type.trim() === '') return null
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null
  return { name: nfc(name), mimeType: type, size, ref: serverMediaRef(media) }
}

function stepMetaOf(row: StepRow): StepMeta {
  const kind =
    row.stepKind && STEP_KINDS.has(row.stepKind) ? (row.stepKind as WorkStepKind) : undefined
  const purpose = row.purpose?.trim() ?? ''
  const images = (row.images ?? [])
    .flatMap((entry) => {
      const image = stepImageOf(entry)
      return image ? [image] : []
    })
    .slice(0, STEP_IMAGES_MAX)
  return {
    ...(kind ? { kind } : {}),
    ...(purpose ? { purpose } : {}),
    ...(images.length > 0 ? { images } : {}),
  }
}

type ServerComment = CommentInput & { author?: string }

function rowComments(row: ServerMessage): ServerComment[] {
  const raw = (row as unknown as { comments?: unknown }).comments
  if (!Array.isArray(raw)) return []
  const result: ServerComment[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const source = typeof entry.source === 'string' ? entry.source.trim() : ''
    const quote = typeof entry.quote === 'string' ? entry.quote.trim() : ''
    if (!source || !quote) continue
    const comment = typeof entry.comment === 'string' ? entry.comment.trim() : ''
    const occurrence =
      typeof entry.occurrence === 'number' &&
      Number.isInteger(entry.occurrence) &&
      entry.occurrence >= 0
        ? entry.occurrence
        : 0
    const author = typeof entry.author === 'string' ? entry.author.trim() : ''
    result.push({
      source,
      quote,
      ...(comment ? { comment } : {}),
      occurrence,
      ...(author ? { author } : {}),
    })
  }
  return result
}

export function toMessage(
  row: ServerMessage,
  quote: (id: string) => ReplyRef = (id) => ({ id, text: '', sender: null }),
  senderOf: (id: string) => string | null = () => null,
): Message | null {
  if (row.replaced) return null
  if (isNewerMessage(row)) {
    return {
      id: row.id,
      seq: row.seq,
      timestamp: time(row.createdAt),
      role: 'system',
      text: featureMissingText({ side: 'app', feature: row.kind }),
      attachments: [],
      error: false,
      tool: null,
      newer: true,
    }
  }
  const base = {
    id: row.id,
    seq: row.seq,
    timestamp: time(row.createdAt),
    error: false,
    tool: null,
    ...(row.exchange ? { exchange: { id: row.exchange.id, bots: [...row.exchange.bots] } } : {}),
    ...(row.team
      ? {
          team: {
            conversation: row.team.conversation,
            post: row.team.post,
            turn: row.turn,
            ...(row.team.role === undefined ? {} : { role: row.team.role }),
          },
        }
      : {}),
  }
  switch (row.kind) {
    case 'user': {
      const comments = rowComments(row).map((item) => ({
        source: item.source,
        quote: item.quote,
        ...(item.comment ? { comment: item.comment } : {}),
        occurrence: item.occurrence ?? 0,
        sender: item.author ?? senderOf(item.source),
      }))
      return {
        ...base,
        role: 'user',
        text: row.text,
        attachments: row.attachments.map((file) => toAttachment(file, row.seq)),
        ...(row.replyTo ? { replyTo: quote(row.replyTo) } : {}),
        ...(comments.length > 0 ? { comments } : {}),
        ...(row.teamRoute ? { teamRoute: row.teamRoute } : {}),
        ...(row.teamPlan ? { teamPlan: row.teamPlan } : {}),
        ...(row.planInput ? { planInput: true } : {}),
        ...(row.runResult ? { runResult: row.runResult, display: false } : {}),
      }
    }
    case 'assistant':
      return {
        ...base,
        role: row.kind,
        text: row.post === 'file' ? fileCaption(row.text, row.attachments) : row.text,
        attachments: row.attachments.map((file) => toAttachment(file, row.seq)),
        ...(row.post === 'progress' ? { progressNote: true } : {}),
        ...(row.planStep ? { planStep: row.planStep } : {}),
        ...(row.turn !== null ? { serverTurnId: row.turn } : {}),
        ...(row.choice ? { choice: { ...row.choice, answer: row.choice.answer ?? null } } : {}),
        ...(row.design ? { design: row.design } : {}),
        ...(row.run
          ? {
              run: {
                command: row.run.command,
                reason: row.run.reason,
                binding: row.run.binding,
                approval: row.run.approval,
                outcome: row.run.outcome ?? null,
                device: row.run.device ?? null,
                exec: row.run.exec ?? null,
              },
            }
          : {}),
        ...(row.secret
          ? {
              secret: {
                label: row.secret.label,
                reason: row.secret.reason,
                target: row.secret.target,
                expiresAt: time(row.secret.expiresAt),
                outcome: row.secret.outcome ?? null,
              },
            }
          : {}),
      }
    case 'step': {
      const bodies = stepBodies(row)
      const meta = stepMetaOf(row)
      return {
        ...base,
        role: 'tool',
        text: row.summary,
        attachments: [],
        error: row.status === 'failed' || row.status === 'denied',
        tool: {
          tool: row.tool,
          title: row.summary || row.tool,
          input: bodies.input,
          output: bodies.output,
          ...(row.narration ? { narration: row.narration } : {}),
          ...(row.suggestions ? { suggestions: row.suggestions } : {}),
          status: stepStatus(row.status),
          ...meta,
        },
      }
    }
    case 'event':
      return {
        ...base,
        role: 'system',
        text: row.text,
        attachments: [],
        ...(row.type === 'model-switched' ? { modelFallback: true } : {}),
        ...(row.soul ? { soul: row.soul } : {}),
        ...(row.teamMemory ? { teamMemory: row.teamMemory } : {}),
        ...(row.teamRouting ? { teamRouting: row.teamRouting } : {}),
        ...(row.route ? { route: row.route } : {}),
        ...(row.type === 'turn-stopped'
          ? { display: false, ...(row.turn === null ? {} : { serverTurnId: row.turn }) }
          : {}),
        ...(row.handoff
          ? {
              handoff: {
                bot: row.handoff.bot,
                name: row.handoff.name,
                brief: row.handoff.brief ?? '',
                conversation: row.handoff.conversation,
              },
            }
          : {}),
      }
    case 'card':
      return { ...base, role: 'assistant', text: row.text, attachments: [] }
    case 'connect':
      return {
        ...base,
        role: 'system',
        text: row.text,
        attachments: [],
        connect: {
          plugin: row.plugin,
          connector: row.connector,
          label: row.label,
          reason: row.reason,
          connected: row.state === 'connected',
        },
      }
  }
}

const BOT_MESSAGE = /^Message from ([^\n]+)\n([\s\S]*)$/

function botParty(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (value && typeof value === 'object') {
    const id = (value as { id?: unknown }).id
    if (typeof id === 'string') return id.trim() || undefined
  }
  return undefined
}

export function fromBot(message: Message, row: ServerMessage, bots: readonly Bot[]): Message {
  if (row.kind !== 'event' || row.type !== 'bot-message') return message
  const match = BOT_MESSAGE.exec(row.text)
  const header = match?.[1]?.trim() ?? ''
  const sender = bots.find((bot) => bot.name === header || bot.id === header)
  const resolved = botDisplayName(sender?.name, header)
  const forUser = row.forUser === true
  const base = forUser ? omitExchange(message) : message
  const from = botParty(row.from)
  const to = botParty(row.to)
  return {
    ...base,
    role: 'user',
    text: match?.[2] ?? row.text,
    createdAt: row.createdAt,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(forUser
      ? {
          senderName: `${resolved} and you`,
          senderKind: 'bot' as const,
          senderIsOwner: false,
          handoffInbound: true,
          forUser: true,
        }
      : { senderName: resolved, ...(sender ? { senderId: sender.id } : {}) }),
    provenance: {
      kind: 'inter_session',
      sourceTool: 'bot.message',
      ...(sender ? { sourceSessionKey: mainSessionKey(sender.id) } : {}),
    },
  }
}

function omitExchange(message: Message): Message {
  if (message.exchange === undefined) return message
  const next = { ...message }
  delete next.exchange
  return next
}

function toRunAttempt(attempt: Attempt): RunAttempt {
  return {
    account: attempt.account,
    accountLabel: attempt.accountLabel,
    model: attempt.model,
    outcome: attempt.outcome,
    error: attempt.error,
  }
}

function toAttachment(file: Attachment, seq: number) {
  noteArtifactAttachment(file.media, file.files, seq)
  return {
    name: nfc(file.name),
    mimeType: file.type,
    size: file.size,
    ref: serverMediaRef(file.media),
    ...(file.document === undefined ? {} : { document: file.document }),
  }
}

export function toStep(row: StepRow): RunStep {
  const at = time(row.createdAt)
  const bodies = stepBodies(row)
  const meta = stepMetaOf(row)
  return {
    id: row.id,
    seq: row.seq,
    tool: row.tool,
    title: row.summary || row.tool,
    status: stepStatus(row.status),
    startedAt: at,
    endedAt: row.status === 'running' ? null : at,
    input: bodies.input,
    output: bodies.output,
    ...(row.narration ? { narration: row.narration } : {}),
    ...(row.suggestions ? { suggestions: row.suggestions } : {}),
    ...meta,
  }
}

function withSteps(steps: readonly RunStep[], updates: readonly RunStep[]): RunStep[] {
  if (updates.length === 0) return [...steps]
  const byId = new Map(steps.map((step) => [step.id, step]))
  for (const step of updates) byId.set(step.id, step)
  return [...byId.values()].sort((a, b) => a.startedAt - b.startedAt)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function conversationSessionKey(conversation: {
  id: string
  bot: string
  kind: string
  team?: string
}): string | null {
  if (conversation.kind === 'worker') return workerTranscriptKey(conversation.id)
  return rosterSessionKey(conversation)
}

export function createServerAssistant(deps: ServerAssistantDeps): ServerAssistant {
  const newId = deps.newId ?? randomUUID
  const live = new Map<string, Live>()
  const loaded = new Map<string, { oldest: number | null; newest: number | null; more: boolean }>()
  const reads = new Map<string, Set<Read>>()
  const unconfirmed = new Map<string, string>()
  const through = new Map<string, number>()
  const attempts = new Map<string, readonly Attempt[]>()
  const failedRows = new Map<string, ServerMessage>()
  const reacted = new Map<string, { conversation: string; by: Map<string, Set<string>> }>()
  const stale = new Set<string>()
  const routineTurns = new Map<string, Turn['state']>()
  const routineSteps = new Map<string, RunStep[]>()
  const cards = new Map<string, CardRow>()
  const handoffCards = new Map<string, Message>()
  const waitingRows = new Map<string, ServerMessage>()
  const failedCards = new Set<string>()
  const drafts = new Map<string, DraftApproval>()
  const routing = new Map<string, TeamRoutingStatus>()
  const cardKey = (conversation: string, seq: number) => `${conversation}:${String(seq)}`
  const emitRouting = () => deps.emit({ type: 'team-routing', routing: [...routing.values()] })

  const noteTurn = (turn: Turn) => {
    attempts.set(turn.id, turn.attempts)
    if (turn.trigger === 'routine') routineTurns.set(turn.id, turn.state)
  }
  const cardOf = (row: CardRow): RoutineCard => ({
    routine: row.routine,
    name: deps.routineName?.(row.routine) ?? 'Routine',
    error:
      failedCards.has(cardKey(row.conversation, row.seq)) ||
      (row.turn !== null && routineTurns.get(row.turn) === 'error'),
    steps: row.turn ? (routineSteps.get(row.turn) ?? []) : [],
  })
  const routineStep = (row: ServerMessage): row is StepRow =>
    row.kind === 'step' && row.turn !== null && routineTurns.has(row.turn)
  const keepStep = (row: StepRow) => {
    if (row.turn === null) return
    routineSteps.set(row.turn, withSteps(routineSteps.get(row.turn) ?? [], [toStep(row)]))
  }

  const keyOf = conversationSessionKey
  const conversationOf = (sessionKey: string): { id: string; bot: string } | null => {
    for (const conversation of deps.roster().conversations) {
      if (keyOf(conversation) === sessionKey) return { id: conversation.id, bot: conversation.bot }
    }
    return null
  }
  const botOf = (conversationId: string): string | null =>
    deps.roster().conversations.find((conversation) => conversation.id === conversationId)?.bot ??
    null
  const sessionKeyOf = (conversationId: string): string | null => {
    const conversation = deps
      .roster()
      .conversations.find((candidate) => candidate.id === conversationId)
    return conversation ? keyOf(conversation) : null
  }

  const require = (sessionKey: string) => {
    const conversation = conversationOf(sessionKey)
    if (!conversation) throw new Error('This chat is not on the Classify Server.')
    return conversation
  }

  function noteAttempts(turn: Turn) {
    if (turn.attempts.length === 0) return
    const known = attempts.get(turn.id)
    attempts.set(turn.id, turn.attempts)
    const row = failedRows.get(turn.id)
    if (row && JSON.stringify(known) !== JSON.stringify(turn.attempts)) pushRow(row)
  }

  const unsent = new Map<string, string>()
  let draftTimer: ReturnType<typeof setTimeout> | null = null
  const sendDrafts = () => {
    draftTimer = null
    for (const [runId, text] of unsent) deps.emit({ type: 'draft', runId, text })
    unsent.clear()
  }
  const queueDraft = (entry: Live, text: string) => {
    unsent.set(entry.turn.id, (unsent.get(entry.turn.id) ?? '') + text)
    draftTimer ??= setTimeout(sendDrafts, streamGapMs(entry.run.draft.length))
  }

  const emitRun = (entry: Live) => {
    if (entry.run.state === 'running' && entry.turn.state === 'queued') return
    unsent.delete(entry.turn.id)
    deps.emit({ type: 'run', run: entry.run })
    if (entry.run.state !== 'running') live.delete(entry.turn.id)
  }

  const applyTurn = (turn: Turn, steps: readonly RunStep[] = []) => {
    noteAttempts(turn)
    if (turn.trigger === 'routine') {
      const before = routineTurns.get(turn.id)
      routineTurns.set(turn.id, turn.state)
      const card = cards.get(turn.id)
      if (card && before !== turn.state && turn.state === 'error') pushRow(card)
    }
    const bot = botOf(turn.conversation)
    const sessionKey = sessionKeyOf(turn.conversation)
    const state = RUN_STATES[turn.state]
    if (!bot || !sessionKey) return
    const previous = live.get(turn.id)
    const run: Run = {
      runId: turn.id,
      sessionKey,
      agentId: bot,
      state: state ?? 'running',
      startedAt: time(turn.startedAt),
      endedAt: turn.endedAt ? time(turn.endedAt) : null,
      progress: turn.status,
      draft: turn.partial?.text ?? '',
      error: null,
      ...(turn.trigger === 'routine' ? { routine: true as const } : {}),
      ...(personStarted(turn) ? {} : { background: true as const }),
      ...(turn.state === 'stopped' &&
      (previous?.turn.state === 'running' || previous?.run.stoppedWhileRunning) &&
      personStarted(turn)
        ? { stoppedWhileRunning: true as const }
        : {}),
      statusLine: true,
      steps:
        turn.trigger === 'routine' && state !== null && state !== 'running'
          ? []
          : withSteps(previous?.run.steps ?? [], steps),
    }
    const entry: Live = { turn, run, partial: turn.partial?.message ?? null }
    live.set(turn.id, entry)
    emitRun(entry)
    const waiting = waitingRows.get(turn.id)
    if (waiting) pushRow(waiting)
  }

  const updateRun = (turnId: string, change: (entry: Live) => Partial<Live['run']>) => {
    const entry = live.get(turnId)
    if (!entry) return
    entry.run = { ...entry.run, ...change(entry) }
    emitRun(entry)
  }

  const applyDelta = (data: DeltaFrame['data']) => {
    const card = handoffCards.get(data.message)
    if (card) {
      const next = { ...card, text: card.text + data.text }
      handoffCards.set(data.message, next)
      const sessionKey = sessionKeyOf(data.conversation)
      if (sessionKey) deps.emit({ type: 'message', sessionKey, message: next })
      return
    }
    const entry = live.get(data.turn)
    if (!entry) return
    if (entry.partial !== data.message) {
      entry.partial = data.message
      entry.run = { ...entry.run, draft: data.text }
      emitRun(entry)
      return
    }
    entry.run = { ...entry.run, draft: entry.run.draft + data.text }
    if (entry.turn.state !== 'queued') queueDraft(entry, data.text)
  }

  const applyRowToTurn = (row: ServerMessage) => {
    if (row.turn === null) return
    if (row.kind === 'step') {
      const step = toStep(row)
      updateRun(row.turn, (entry) => {
        entry.partial = null
        return { draft: '', steps: withSteps(entry.run.steps, [step]) }
      })
    } else if (
      (row.kind === 'assistant' || row.kind === 'card') &&
      live.get(row.turn)?.partial === row.id
    ) {
      updateRun(row.turn, (entry) => {
        entry.partial = null
        return { draft: '' }
      })
    }
  }

  const quoted = new Map<string, Omit<ReplyRef, 'id'>>()
  const quote = (id: string): ReplyRef => ({
    id,
    ...(quoted.get(id) ?? { text: '', sender: null }),
  })
  const senderOf = (id: string): string | null => quoted.get(id)?.sender ?? null
  const remember = (row: ServerMessage) => {
    if (row.kind === 'user') quoted.set(row.id, { text: row.text.slice(0, 500), sender: 'You' })
    if (row.kind === 'assistant' || row.kind === 'card') {
      const bot = deps.roster().bots.find((candidate) => candidate.id === botOf(row.conversation))
      quoted.set(row.id, { text: row.text.slice(0, 500), sender: bot?.name ?? null })
    }
  }
  const failureOf = (row: ServerMessage, message: Message): Message => {
    if (row.kind !== 'event' || row.type !== 'turn-failed' || row.turn === null) return message
    failedRows.set(row.turn, row)
    const tried = (attempts.get(row.turn) ?? []).map(toRunAttempt)
    const failed = tried.findLast((attempt) => attempt.outcome === 'failed')
    return {
      ...message,
      role: 'assistant',
      text: '',
      failure: {
        error: row.text,
        model: failed?.model ?? null,
        attempts: tried,
        turnId: row.turn,
      },
    }
  }
  const inLine = (row: ServerMessage, message: Message, turn: Turn | undefined): Message => {
    if (row.kind !== 'event' || row.type !== 'bot-message' || row.turn === null) return message
    if (turn?.state !== 'queued' || turn.position === undefined) {
      waitingRows.delete(row.turn)
      return message
    }
    waitingRows.set(row.turn, row)
    return { ...message, queuePosition: turn.position }
  }
  const draw = (
    rows: readonly ServerMessage[],
    turns: readonly Turn[] = [],
    atHistoryStart = false,
  ): Message[] => {
    const turnsById = new Map(turns.map((turn) => [turn.id, turn]))
    const firstMessage = atHistoryStart
      ? rows.find((row) => !row.replaced && row.kind !== 'step')
      : undefined
    for (const row of rows) {
      remember(row)
      if (routineStep(row)) keepStep(row)
      if (row.kind === 'card' && row.turn !== null) cards.set(row.turn, row)
    }
    return rows.flatMap((row) => {
      if (routineStep(row)) return []
      const message = toMessage(row, quote, senderOf)
      if (!message) return []
      if (row.turn !== null) {
        const turn = turnsById.get(row.turn)
        const state = turn && RUN_STATES[turn.state]
        const timedReply =
          row.kind === 'assistant' &&
          row.post === 'reply' &&
          state === 'done' &&
          turn?.endedAt &&
          (personStarted(turn) || (turn.trigger === 'wake' && row === firstMessage))
        if (turn && state && (message.role === 'tool' || timedReply)) {
          message.workTurn = {
            id: turn.id,
            state,
            startedAt: time(turn.startedAt),
            endedAt: turn.endedAt ? time(turn.endedAt) : null,
            ...(personStarted(turn) ? {} : { background: true as const }),
          }
        }
      }
      if (row.kind === 'assistant' && row.post === 'reply' && row.turn !== null) {
        message.serverTurnId ??= row.turn
        const turn = turnsById.get(row.turn)
        if (
          turn?.state === 'stopped' &&
          turn.endedAt &&
          personStarted(turn) &&
          (row.text.trim() !== '' || row.attachments.length > 0)
        ) {
          message.workTurn = {
            id: turn.id,
            state: 'aborted',
            startedAt: time(turn.startedAt),
            endedAt: time(turn.endedAt),
          }
        }
      }
      if (row.kind === 'card' && row.link) {
        const linked: Message = {
          ...message,
          handoffReply: {
            bot: row.link.bot,
            name: row.link.name,
            conversation: row.link.conversation,
          },
        }
        handoffCards.set(linked.id, linked)
        return [linked]
      }
      if (row.kind === 'card') return [{ ...message, card: cardOf(row) }]
      if (row.kind === 'event' && row.type === 'routine-quiet' && row.routine) {
        const name = row.routineName ?? deps.routineName?.(row.routine) ?? 'Routine'
        return [{ ...message, routineQuiet: { routine: row.routine, name } }]
      }
      if (row.kind === 'assistant' && row.routine) {
        const routineLabel = row.routineName ?? deps.routineName?.(row.routine) ?? 'Routine'
        return [{ ...message, routineLabel }]
      }
      const turn =
        row.turn === null ? undefined : (live.get(row.turn)?.turn ?? turnsById.get(row.turn))
      return [inLine(row, failureOf(row, fromBot(message, row, deps.roster().bots)), turn)]
    })
  }

  const applyNotice = (data: NoticeFrame['data']) => {
    if (data.kind !== 'failed' || workerEndNotice(data)) return
    failedCards.add(cardKey(data.conversation, data.seq))
    for (const card of cards.values()) {
      if (card.conversation === data.conversation && card.seq === data.seq) pushRow(card)
    }
  }

  const noteNewest = (conversationId: string, seq: number) => {
    const cursor = loaded.get(conversationId)
    if (!cursor) return
    if (cursor.newest === null || seq > cursor.newest) {
      loaded.set(conversationId, { ...cursor, newest: seq })
    }
  }

  const pushRow = (row: ServerMessage) => {
    noteNewest(row.conversation, row.seq)
    const [message] = draw([row])
    const sessionKey = sessionKeyOf(row.conversation)
    if (message && sessionKey) deps.emit({ type: 'message', sessionKey, message })
  }

  const noteDraft = (approval: Approval): Message | null => {
    if (approval.kind !== 'draft' || approval.conversation === null) return null
    drafts.set(approval.id, approval)
    return toDraftMessage(approval)
  }

  const applyClassifying = (data: Extract<EventFrame, { event: 'team.classifying' }>['data']) => {
    if (data.bot === null) {
      if (routing.delete(data.post)) emitRouting()
      return
    }
    const sessionKey = sessionKeyOf(data.conversation)
    if (!sessionKey) return
    routing.set(data.post, { sessionKey, post: data.post, bot: data.bot })
    emitRouting()
  }

  const applyApproval = (approval: Approval) => {
    const message = noteDraft(approval)
    const sessionKey = approval.conversation ? sessionKeyOf(approval.conversation) : null
    if (message && sessionKey) deps.emit({ type: 'message', sessionKey, message })
  }

  const withDrafts = (messages: Message[], conversationId: string): Message[] => {
    const cards = [...drafts.values()]
      .filter((approval) => approval.conversation === conversationId)
      .map(toDraftMessage)
    const merged = [...messages]
    for (const card of cards.sort((a, b) => a.timestamp - b.timestamp)) {
      const at = merged.findIndex((message) => !message.draft && message.timestamp > card.timestamp)
      merged.splice(at < 0 ? merged.length : at, 0, card)
    }
    return merged
  }

  const applyPageTurns = (page: Result<'conversation.read'>) => {
    for (const turn of page.turns) noteTurn(turn)
    for (const turn of page.turns) {
      if (turn.state !== 'running' && turn.state !== 'queued' && !live.has(turn.id)) continue
      const steps = page.messages.flatMap((row) =>
        row.turn === turn.id && row.kind === 'step' ? [toStep(row)] : [],
      )
      applyTurn(turn, steps)
    }
  }

  const readNewest = async (conversationId: string, keepOlder = false): Promise<SessionHistory> => {
    const read: Read = { held: [] }
    const open = reads.get(conversationId) ?? new Set<Read>()
    open.add(read)
    reads.set(conversationId, open)
    const release = () => {
      open.delete(read)
      if (open.size === 0) reads.delete(conversationId)
    }
    void deps.call('conversation.queue.list', { conversation: conversationId }).then(
      (result) => emitQueue(conversationId, result.items),
      () => undefined,
    )
    const listed = deps.call('approval.list', {}).then(
      (result) => {
        for (const approval of result.approvals) noteDraft(approval)
      },
      () => undefined,
    )
    let page: Result<'conversation.read'>
    try {
      page = await deps.call('conversation.read', { conversation: conversationId }, applyPageTurns)
    } catch (error) {
      release()
      if (open.size === 0) for (const frame of read.held) pushRow(frame.data)
      throw error
    }
    release()
    await listed
    const rows = [...page.messages]
    for (const frame of read.held) {
      if (frame.seq <= page.eventSeq) continue
      const at = rows.findIndex((row) => row.id === frame.data.id)
      if (at >= 0) rows[at] = frame.data
      else rows.push(frame.data)
    }
    through.set(conversationId, Math.max(through.get(conversationId) ?? 0, page.eventSeq))
    const firstPageSeq = page.messages[0]?.seq ?? null
    const oldest = rows[0]?.seq ?? null
    const newest = rows.reduce<number | null>(
      (max, row) => (max === null || row.seq > max ? row.seq : max),
      null,
    )
    const previous = loaded.get(conversationId)
    const contiguous =
      keepOlder &&
      previous !== undefined &&
      (firstPageSeq === null || (previous.newest !== null && firstPageSeq <= previous.newest + 1))
    if (contiguous && previous !== undefined) {
      loaded.set(conversationId, {
        oldest: previous.oldest,
        newest:
          newest === null
            ? previous.newest
            : previous.newest === null
              ? newest
              : Math.max(previous.newest, newest),
        more: previous.more,
      })
      return {
        messages: withDrafts(draw(rows, page.turns, !page.more), conversationId),
        hasMore: previous.more,
        keepOlder: true,
      }
    }
    loaded.set(conversationId, { oldest, newest, more: page.more })
    return {
      messages: withDrafts(draw(rows, page.turns, !page.more), conversationId),
      hasMore: page.more,
    }
  }

  const applyMessage = (frame: MessageFrame) => {
    if (frame.seq <= (through.get(frame.data.conversation) ?? -1)) return
    if (frame.data.replaced) {
      const conversationId = frame.data.conversation
      if (!stale.has(conversationId)) {
        stale.add(conversationId)
        queueMicrotask(() => {
          stale.delete(conversationId)
          refresh(conversationId)
        })
      }
      return
    }
    const open = reads.get(frame.data.conversation)
    if (open) for (const read of open) read.held.push(frame)
    else {
      noteNewest(frame.data.conversation, frame.data.seq)
      pushRow(frame.data)
    }
    applyRowToTurn(frame.data)
  }

  const summaries = (messageId: string): ReactionSummary[] =>
    [...(reacted.get(messageId)?.by ?? new Map<string, Set<string>>())].flatMap(
      ([emoji, actors]) =>
        actors.size > 0 ? [{ emoji, count: actors.size, mine: actors.has(ME) }] : [],
    )

  const setReaction = (
    data: Pick<ReactionFrame['data'], 'message' | 'conversation' | 'emoji' | 'removed'>,
    actor: string,
  ) => {
    const entry = reacted.get(data.message) ?? { conversation: data.conversation, by: new Map() }
    const actors = entry.by.get(data.emoji) ?? new Set<string>()
    if (data.removed) actors.delete(actor)
    else actors.add(actor)
    entry.by.set(data.emoji, actors)
    reacted.set(data.message, entry)
  }

  const applyReaction = (data: ReactionFrame['data']) => {
    setReaction(data, data.bot ?? ME)
    const sessionKey = sessionKeyOf(data.conversation)
    if (sessionKey) {
      deps.emit({
        type: 'reactions',
        sessionKey,
        messageId: data.message,
        reactions: summaries(data.message),
      })
    }
  }

  const landings = (conversationId: string): string[] => {
    const { conversations } = deps.roster()
    const members = conversations.find((row) => row.id === conversationId)?.members ?? []
    const mains = conversations.filter(
      (row) => row.kind === 'main' && members.some((member) => member.bot === row.bot),
    )
    return [conversationId, ...mains.map((row) => row.id)]
  }

  const storedIn = async (conversationId: string): Promise<Map<string, string>> => {
    const found = new Map<string, string>()
    for (const landing of landings(conversationId)) {
      const page = await deps.call('conversation.read', {
        conversation: landing,
        limit: CHECK_LIMIT,
      })
      for (const row of page.messages) found.set(row.id, landing)
    }
    return found
  }

  const checkUnconfirmed = () => {
    const keys = new Map<string, string[]>()
    for (const [key, conversationId] of unconfirmed) {
      keys.set(conversationId, [...(keys.get(conversationId) ?? []), key])
    }
    for (const [conversationId, waiting] of keys) {
      storedIn(conversationId).then(
        (found) => {
          const sessionKey = sessionKeyOf(conversationId)
          const touched = new Set<string>()
          for (const key of waiting) {
            if (unconfirmed.get(key) !== conversationId) continue
            unconfirmed.delete(key)
            const landing = found.get(key)
            if (landing) touched.add(landing)
            if (sessionKey) {
              deps.emit({ type: 'send-checked', sessionKey, clientKey: key, stored: !!landing })
            }
          }
          for (const landing of touched) refresh(landing)
        },
        () => undefined,
      )
    }
  }

  const emitQueue = (conversationId: string, items: readonly QueuedItem[]) => {
    const sessionKey = sessionKeyOf(conversationId)
    if (!sessionKey) return
    deps.emit({
      type: 'queue',
      sessionKey,
      items: items.map((item) => ({
        turnId: item.turn,
        messageId: item.message,
        text: item.text,
        ...(item.waitingFor === undefined ? {} : { waitingFor: item.waitingFor }),
      })),
    })
  }

  const queueCall = (conversation: string, action: QueueAction): Promise<unknown> => {
    const key = newId()
    switch (action.kind) {
      case 'edit':
        return deps.call('conversation.queue.edit', {
          conversation,
          turn: action.turnId,
          text: action.text,
          key,
        })
      case 'remove':
        return deps.call('conversation.queue.remove', { conversation, turn: action.turnId, key })
      case 'move':
        return deps.call('conversation.queue.move', {
          conversation,
          turn: action.turnId,
          index: action.index,
          key,
        })
      case 'send-now':
        return deps.call('conversation.queue.sendNow', { conversation, turn: action.turnId, key })
    }
  }

  const refresh = (conversationId: string, options: { reset?: boolean } = {}) => {
    const sessionKey = sessionKeyOf(conversationId)
    if (!sessionKey) return
    readNewest(conversationId, true).then(
      (page) =>
        deps.emit({
          type: 'backfill',
          sessionKey,
          messages: page.messages,
          hasMore: page.hasMore,
          ...(page.keepOlder === true ? { keepOlder: true } : { replace: true }),
          ...(options.reset === true ? { reset: true } : {}),
        }),
      () => undefined,
    )
  }

  return {
    apply(frame) {
      switch (frame.event) {
        case 'message':
          applyMessage(frame)
          return
        case 'message.delta':
          applyDelta(frame.data)
          return
        case 'turn':
          applyTurn(frame.data)
          return
        case 'reaction':
          applyReaction(frame.data)
          return
        case 'notice':
          applyNotice(frame.data)
          return
        case 'approval':
          applyApproval(frame.data)
          return
        case 'conversation.queue':
          emitQueue(frame.data.conversation, frame.data.items)
          return
        case 'team.classifying':
          applyClassifying(frame.data)
          return
        case 'reset':
          if (routing.size > 0) {
            routing.clear()
            emitRouting()
          }
          through.clear()
          for (const conversationId of loaded.keys()) refresh(conversationId, { reset: true })
          return
        default:
          return
      }
    },
    resume() {
      if (routing.size > 0) {
        routing.clear()
        emitRouting()
      }
      checkUnconfirmed()
      const conversations = new Set([...live.values()].map((entry) => entry.turn.conversation))
      for (const conversation of conversations) {
        deps
          .call('conversation.read', { conversation, limit: 1 }, applyPageTurns)
          .catch(() => undefined)
      }
    },
    async openSession(sessionKey, options) {
      return readNewest(require(sessionKey).id, options?.keepOlder === true)
    },
    async loadOlder(sessionKey) {
      const { id } = require(sessionKey)
      const paging = loaded.get(id)
      if (!paging || !paging.more || paging.oldest === null) return { messages: [], hasMore: false }
      const page = await deps.call('conversation.read', { conversation: id, before: paging.oldest })
      for (const turn of page.turns) noteTurn(turn)
      loaded.set(id, {
        oldest: page.messages[0]?.seq ?? paging.oldest,
        newest: paging.newest,
        more: page.more,
      })
      return { messages: draw(page.messages, page.turns, !page.more), hasMore: page.more }
    },
    async searchMessages(input) {
      try {
        const query = input.query.trim()
        if (query === '') return { ok: true, hits: [] }
        const found = await deps.call('message.search', {
          query,
          limit: SEARCH_LIMIT,
          ...(input.agentId ? { bot: input.agentId } : {}),
          ...(input.from === undefined ? {} : { from: new Date(input.from).toISOString() }),
          ...(input.to === undefined ? {} : { to: new Date(input.to).toISOString() }),
        })
        return {
          ok: true,
          hits: found.hits.flatMap((hit) => {
            const sessionKey = sessionKeyOf(hit.conversation)
            if (!sessionKey) return []
            return [
              {
                id: hit.message,
                sessionKey,
                agentId: hit.bot,
                seq: hit.seq,
                timestamp: Date.parse(hit.createdAt),
                snippet: hit.snippet,
              },
            ]
          }),
        }
      } catch (error) {
        return {
          ok: false,
          reason: error instanceof FeatureMissingError ? 'unsupported' : 'unavailable',
        }
      }
    },
    async send(input) {
      try {
        const { id } = require(input.sessionKey)
        const { attachments } = input
        if (input.replaceId && attachments.length > 0) {
          return {
            ok: false,
            error: 'Editing a message to a Classify Server bot cannot change its files.',
          }
        }
        const comments = input.comments === undefined ? undefined : wireComments(input.comments)
        const gated = deps.hasFeature?.(MESSAGE_COMMENTS_FEATURE) === true ? comments : undefined
        if (input.replaceId) {
          const params: Params<'conversation.edit'> & { comments?: readonly CommentInput[] } = {
            conversation: id,
            message: input.replaceId,
            text: input.text,
            key: newId(),
            ...(gated === undefined ? {} : { comments: gated }),
          }
          const edited = await deps.call('conversation.edit', params)
          return { ok: true, runId: edited.turn }
        }
        const key = input.clientKey ?? newId()
        try {
          const params: Params<'conversation.send'> & { comments?: readonly CommentInput[] } = {
            conversation: id,
            id: key,
            text: input.text,
            ...(attachments.length > 0 ? { attachments } : {}),
            ...(input.replyToId ? { replyTo: input.replyToId } : {}),
            ...(gated && gated.length > 0 ? { comments: gated } : {}),
          }
          const result = await deps.call('conversation.send', params)
          unconfirmed.delete(key)
          return { ok: true, runId: result.turn }
        } catch (error) {
          if (
            input.replyToId &&
            error instanceof ClassifyServerCallError &&
            error.code === 'not_found'
          ) {
            return { ok: false, error: t('chat.reply.targetGone') }
          }
          if (!input.clientKey || !lostAnswer(error)) throw error
          unconfirmed.set(key, id)
          checkUnconfirmed()
          return { ok: false, error: errorText(error), unconfirmed: true }
        }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async abort(sessionKey) {
      await deps.call('conversation.stop', { conversation: require(sessionKey).id, key: newId() })
    },
    async queue(sessionKey, action) {
      try {
        await queueCall(require(sessionKey).id, action)
        return { ok: true }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async retry(sessionKey, turnId) {
      try {
        const result = await deps.call('conversation.retry', {
          conversation: require(sessionKey).id,
          turn: turnId,
          key: newId(),
        })
        return { ok: true, runId: result.turn }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async react(input) {
      try {
        const { id } = require(input.sessionKey)
        await deps.call('message.react', {
          message: input.messageId,
          emoji: input.emoji,
          key: newId(),
          ...(input.remove ? { remove: true } : {}),
        })
        setReaction(
          { message: input.messageId, conversation: id, emoji: input.emoji, removed: input.remove },
          ME,
        )
        return { ok: true, reactions: summaries(input.messageId) }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    reactions(sessionKey) {
      const conversation = conversationOf(sessionKey)
      const all: Record<string, ReactionSummary[]> = {}
      for (const [messageId, entry] of reacted) {
        if (entry.conversation !== conversation?.id) continue
        const list = summaries(messageId)
        if (list.length > 0) all[messageId] = list
      }
      return all
    },
    async createBot(input) {
      const appearance = {
        ...(input.emoji ? { emoji: input.emoji } : {}),
        ...(input.title ? { role: input.title } : {}),
      }
      const params: Params<'bot.create'> = {
        id: input.id,
        name: input.name,
        conversation: newId(),
        appearance,
        ...(input.chain ? { chain: [input.chain] } : {}),
        ...(input.instructions ? { instructions: input.instructions } : {}),
        ...(input.greet === true ? { greet: true } : {}),
      }
      const greetingLanguage = input.greet === true ? input.greetingLanguage : undefined
      try {
        const bot = await deps
          .call('bot.create', greetingLanguage ? { ...params, greetingLanguage } : params)
          .catch((error: unknown) => {
            if (
              greetingLanguage &&
              error instanceof ClassifyServerCallError &&
              error.code === 'invalid_params' &&
              error.message === 'unknown field'
            ) {
              return deps.call('bot.create', params)
            }
            throw error
          })
        return { ok: true, agentId: bot.id }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async deleteBot(botId) {
      try {
        await deps.call('bot.delete', { id: botId, key: newId() })
        return { ok: true }
      } catch (error) {
        if (error instanceof ClassifyServerCallError && error.code === 'not_found')
          return { ok: true }
        return { ok: false, error: errorText(error) }
      }
    },
    runs() {
      return [...live.values()]
        .filter((entry) => entry.turn.state !== 'queued')
        .map((entry) => entry.run)
    },
    isChat: (sessionKey) => conversationOf(sessionKey) !== null,
    async createTeam(input) {
      try {
        await deps.call('team.create', {
          id: input.id,
          title: input.name,
          coordinator: input.coordinatorId,
          members: input.memberIds,
        })
        return { ok: true }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async updateTeam(input) {
      try {
        await deps.call('team.update', {
          id: input.id,
          key: newId(),
          title: input.name,
          coordinator: input.coordinatorId,
          members: input.memberIds,
        })
        return { ok: true }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async deleteTeam(id) {
      try {
        await deps.call('team.delete', { id, key: newId() })
        return { ok: true }
      } catch (error) {
        if (error instanceof ClassifyServerCallError && error.code === 'not_found')
          return { ok: true }
        return { ok: false, error: errorText(error) }
      }
    },
    async rerouteTeamPost(post, bot) {
      try {
        const route = await deps.call('team.reroute', { post, bot, key: newId() })
        return { ok: true, route }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    async cancelTeamPlan(post) {
      try {
        await deps.call('team.plan.cancel', { post, key: newId() })
        return { ok: true }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },
    routing: () => [...routing.values()],
  }
}
