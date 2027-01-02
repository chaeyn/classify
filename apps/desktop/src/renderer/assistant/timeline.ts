import {
  isBotMessageEvent,
  isOwnerUserTurn,
  isPersonFacingMessage,
  type ChoiceCard,
  type ConnectCard,
  type DesignCard,
  type DraftCard,
  type RunCard,
  type SecretCard,
  isSilentAssistantText,
  type Message,
  type Run,
  type RunFailure,
  type RunState,
  type RunStep,
  type Subagent,
} from '../../shared/assistant'
import { parseBotId } from '../../shared/runs'
import {
  hidesTeamRoutingRow,
  stripTeamPreamble,
  stripInterSessionHeader,
} from '../../shared/teamRouting'
import type { ExchangeItem } from './exchangeFold'
import type { BriefingFeedItem } from './briefingFeed'
import { readSystemEvent, type SystemEvent } from './sysEvents'
import { formatDateTime, t } from '../i18n'

export type Delivery =
  | { state: 'delivered' }
  | { state: 'sending'; retrying?: { error: string } }
  | { state: 'unconfirmed'; error: string }
  | { state: 'failed'; error: string; retryable?: true }

export type TimelineEntry = {
  message: Message
  delivery: Delivery
  clientKey?: string
  speakerAgentId?: string | null
  source?: 'group' | 'direct'
  sessionKey?: string
  postId?: string
}

type WorkProgressNote = { id: string; text: string; at: number; seq?: number }

export type Work = {
  state: RunState
  startedAt: number
  endedAt: number | null
  untimed?: true
  status?: string
  replyStarted?: true
  unanswered?: true
  steps: RunStep[]
  progressNotes?: WorkProgressNote[]
  subagents: Subagent[]
}

const DIRECT_BACKGROUND_CARDS = [
  'choice',
  'draft',
  'run',
  'secret',
  'connect',
  'design',
  'handoff',
  'handoffReply',
  'failure',
  'routineQuiet',
  'voiceCall',
] as const

function keepsInDirectChat(message: Message): boolean {
  return DIRECT_BACKGROUND_CARDS.some((key) => message[key] !== undefined)
}

export function directBackgroundTurnIds(
  messages: readonly Message[],
  runs: readonly Run[],
): Set<string> {
  const ids = new Set<string>()
  for (const run of runs) if (run.background === true) ids.add(run.runId)
  for (const message of messages) {
    if (message.workTurn?.background === true) ids.add(message.workTurn.id)
  }
  return ids
}

export function hiddenInDirectChat(
  message: Message,
  backgroundTurnIds: ReadonlySet<string>,
): boolean {
  if (isPersonFacingMessage(message)) return false
  if (keepsInDirectChat(message)) return false
  const event = readSystemEvent(message)
  if (event && (event.kind === 'inter-session' || event.kind === 'group-message')) return true
  if (isBotMessageEvent(message)) return true
  if (message.workTurn?.background === true) return true
  return message.serverTurnId !== undefined && backgroundTurnIds.has(message.serverTurnId)
}

export type ModelChangeName = { name: string; provider?: string }
export type ModelChange = { before?: ModelChangeName; after: ModelChangeName }

export type TypingRow = {
  kind: 'typing'
  key: string
  agentId: string
  work?: Work | null
  progress?: string | null
  classifying?: true
}

export type TypingGroup = {
  kind: 'typing-group'
  key: string
  rows: [TypingRow, TypingRow, ...TypingRow[]]
}

export type TimelineItem =
  | { kind: 'day-stamp'; key: string; label: string }
  | { kind: 'new-divider'; key: string }
  | {
      kind: 'bubble'
      key: string
      message: Message
      delivery: Delivery
      speakerAgentId?: string
      continued?: true
    }
  | { kind: 'system-line'; key: string; message: Message; modelChange?: true | ModelChange }
  | { kind: 'connect-card'; key: string; message: Message; card: ConnectCard }
  | { kind: 'draft-card'; key: string; message: Message; card: DraftCard }
  | { kind: 'choice-card'; key: string; message: Message; card: ChoiceCard }
  | { kind: 'design-card'; key: string; message: Message; card: DesignCard }
  | { kind: 'run-card'; key: string; message: Message; card: RunCard; pending: boolean }
  | { kind: 'secret-card'; key: string; message: Message; card: SecretCard }
  | {
      kind: 'system-event'
      key: string
      message: Message
      event: SystemEvent
      work?: Work
      handledSilently?: boolean
      teamBotMessage?: true
    }
  | { kind: 'no-reply'; key: string; message: Message }
  | {
      kind: 'routine-quiet'
      key: string
      routine: string
      name: string
      at: number
      stamp: string
      runs: number
    }
  | { kind: 'work'; key: string; work: Work }
  | { kind: 'streaming-run'; key: string; run: Run; statusInWork?: true }
  | TypingRow
  | TypingGroup
  | { kind: 'run-error'; key: string; at: number; failure: RunFailure; retry: boolean }
  | { kind: 'handoff-card'; key: string; message: Message }
  | { kind: 'voice-call-recap'; key: string; message: Message }
  | ExchangeItem
  | BriefingFeedItem

const STAMP_GAP_MS = 60 * 60 * 1000

const RUN_GAP_MS = 5 * 60 * 1000

export function isFileOnly(message: Message): boolean {
  return (
    message.role === 'assistant' &&
    !message.progressNote &&
    message.text.trim() === '' &&
    message.attachments.length > 0
  )
}

function continuesRun(
  previous: TimelineItem | undefined,
  message: Message,
  speakerAgentId: string | undefined,
) {
  return (
    previous?.kind === 'bubble' &&
    previous.speakerAgentId === speakerAgentId &&
    previous.message.senderName === message.senderName &&
    message.timestamp - previous.message.timestamp <= RUN_GAP_MS
  )
}

const DAY_MS = 24 * 60 * 60 * 1000

const CLOCK_SKEW_MS = 5_000

function plainSpaces(text: string): string {
  return text.replace(/[\u202f\u00a0]/g, ' ')
}

function startOfDay(timestamp: number): number {
  const date = new Date(timestamp)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

export function formatTime(timestamp: number): string {
  return plainSpaces(formatDateTime(timestamp, { hour: 'numeric', minute: '2-digit' }))
}

export function calendarDaysAgo(timestamp: number, now: number): number {
  return Math.round((startOfDay(now) - startOfDay(timestamp)) / DAY_MS)
}

export function formatStamp(timestamp: number, now: number): string {
  const time = formatTime(timestamp)
  const daysAgo = calendarDaysAgo(timestamp, now)
  if (daysAgo === 0) return t('chat.stamp.today', { time })
  if (daysAgo === 1) return t('chat.stamp.yesterday', { time })
  if (daysAgo === -1) return t('chat.stamp.tomorrow', { time })
  if (Math.abs(daysAgo) < 7) {
    return t('chat.stamp.weekday', {
      day: formatDateTime(timestamp, { weekday: 'long' }),
      time,
    })
  }
  const sameYear = new Date(timestamp).getFullYear() === new Date(now).getFullYear()
  const date = formatDateTime(
    timestamp,
    sameYear
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' },
  )
  return plainSpaces(t('chat.stamp.date', { date, time }))
}

export function needsDayStamp(previousAt: number | undefined, at: number): boolean {
  return previousAt === undefined || at - previousAt > STAMP_GAP_MS
}

export function firstUnreadId(messages: Message[], lastReadAt: number | null): string | null {
  const lastUser = messages.findLastIndex((message) => message.role === 'user')
  const index = messages.findIndex((message, at) =>
    message.routineQuiet
      ? false
      : lastReadAt === null
        ? at > lastUser
        : message.role !== 'user' && message.timestamp > lastReadAt,
  )
  return index > 0 ? (messages[index]?.id ?? null) : null
}

type Unit = {
  key: string
  at: number
  claims: Set<string>
  work: Work
  fromRun: boolean
  turnId?: string
  background?: true
  showElapsed?: true
}

const SPAWN_TITLE = 'Sub-agent '

function isTool(entry: TimelineEntry | undefined): boolean {
  return entry?.message.role === 'tool'
}

function isReply(entry: TimelineEntry | undefined): boolean {
  return !!entry && entry.message.role !== 'user' && entry.message.role !== 'tool'
}

function runResults(entries: readonly TimelineEntry[]): ReadonlySet<string> {
  return new Set(entries.flatMap((entry) => (entry.message.runResult ? [entry.message.id] : [])))
}

function isRunPending(card: RunCard, delivered: ReadonlySet<string>): boolean {
  const outcome = card.outcome
  if (outcome === null || outcome.by === 'dismissed' || outcome.result === undefined) return false
  return !delivered.has(outcome.result)
}

function isHiddenBubble(entry: TimelineEntry): boolean {
  const { message } = entry
  if (message.role === 'tool' || message.runResult) return true
  if (message.voiceCall) return false
  if (readSystemEvent(message)) return false
  if (message.display === false) return true
  if (
    message.role === 'assistant' &&
    isSilentAssistantText(message.text) &&
    message.attachments.length === 0
  ) {
    return true
  }
  return false
}

class Turns {
  private readonly starts: number[]

  constructor(private readonly entries: TimelineEntry[]) {
    this.starts = entries.flatMap((entry, index) => (entry.message.role === 'user' ? [index] : []))
  }

  at(time: number): number {
    return this.starts.findLastIndex(
      (index) => (this.entries[index]?.message.timestamp ?? 0) - CLOCK_SKEW_MS <= time,
    )
  }

  holding(at: number): number {
    return this.starts.findLastIndex((start) => start < at)
  }

  range(turn: number): { from: number; to: number } {
    return {
      from: turn < 0 ? 0 : (this.starts[turn] ?? 0),
      to: this.starts[turn + 1] ?? this.entries.length,
    }
  }
}

function toolStep(message: Message): RunStep {
  const status = message.tool?.status ?? (message.error ? 'error' : 'done')
  return {
    id: message.id,
    ...(message.seq === undefined ? {} : { seq: message.seq }),
    tool: message.tool?.tool ?? 'tool',
    title: message.tool?.title || message.text,
    status,
    startedAt: message.timestamp,
    endedAt: status === 'running' ? null : message.timestamp,
    input: message.tool?.input ?? null,
    output: message.tool?.output ?? null,
    ...(message.tool?.narration ? { narration: message.tool.narration } : {}),
    ...(message.tool?.suggestions ? { suggestions: message.tool.suggestions } : {}),
    ...(message.tool?.kind ? { kind: message.tool.kind } : {}),
    ...(message.tool?.purpose ? { purpose: message.tool.purpose } : {}),
    ...(message.tool?.images?.length ? { images: message.tool.images } : {}),
  }
}

function runUnit(run: Run, entries: TimelineEntry[], turns: Turns): Unit {
  const claims = new Set(run.steps.map((step) => step.id))
  const earlierSteps: RunStep[] = []
  for (const { message } of entries) {
    if (message.role !== 'tool' || message.workTurn?.id !== run.runId || claims.has(message.id)) {
      continue
    }
    claims.add(message.id)
    earlierSteps.push(toolStep(message))
  }
  let at = entries.findIndex((entry) => isTool(entry) && claims.has(entry.message.id))
  const { from, to } = turns.range(turns.at(run.startedAt))
  const { runId, state, startedAt, endedAt } = run
  const finished = state === 'done' && endedAt !== null && !run.routine
  const streamed = state === 'running' && run.draft.trim() !== ''
  const answerAt =
    (state === 'running' && !streamed) || finished
      ? entries.findIndex((entry, index) => {
          const { message } = entry
          if (message.serverTurnId) return message.serverTurnId === runId && isAnswer(entry)
          return (
            index >= from &&
            index < to &&
            message.timestamp >= startedAt &&
            (endedAt === null || message.timestamp <= endedAt + CLOCK_SKEW_MS) &&
            isAnswer(entry)
          )
        })
      : -1
  const showElapsed = finished && answerAt >= 0
  if (at < 0 && showElapsed) at = answerAt
  if (at < 0) {
    const since =
      (run.state === 'running' ? run.startedAt : (run.endedAt ?? run.startedAt)) - CLOCK_SKEW_MS
    at = entries.findIndex(
      (entry, index) =>
        index >= from && index < to && isReply(entry) && entry.message.timestamp >= since,
    )
    if (at < 0) at = to
  }
  if (run.state === 'running') {
    const lastUser = entries.findLastIndex((entry) => entry.message.role === 'user')
    if (lastUser >= at) at = lastUser + 1
  }
  const status =
    (run.routine || run.statusLine) && state === 'running' ? run.progress?.trim() : undefined
  const replyStarted = state === 'running' && (streamed || answerAt >= 0)
  const work: Work = {
    state,
    startedAt,
    endedAt,
    ...(status ? { status } : {}),
    ...(replyStarted ? { replyStarted: true } : {}),
    steps:
      earlierSteps.length > 0
        ? [...earlierSteps, ...run.steps].sort((a, b) => a.startedAt - b.startedAt)
        : run.steps,
    subagents: [],
  }
  return {
    key: `work-${runId}`,
    at,
    claims,
    work,
    fromRun: true,
    turnId: runId,
    ...(run.background ? { background: true } : {}),
    ...(showElapsed ? { showElapsed: true } : {}),
  }
}

function historyUnits(entries: TimelineEntry[], claimed: Set<string>, runIds: Set<string>): Unit[] {
  const units: Unit[] = []
  const byTurn = new Map<string, Unit>()
  let stretch: Message[] = []
  const close = (next: number) => {
    const first = stretch[0]
    const last = stretch.at(-1)
    if (first && last) {
      const reply = entries[next]
      const endedAt = isReply(reply) ? (reply?.message.timestamp ?? 0) : last.timestamp
      units.push({
        key: `work-${first.id}`,
        at: next - stretch.length,
        claims: new Set(stretch.map((message) => message.id)),
        work: {
          state: 'done',
          startedAt: first.timestamp,
          endedAt,
          steps: stretch.map(toolStep),
          subagents: [],
        },
        fromRun: false,
      })
    }
    stretch = []
  }
  entries.forEach((entry, index) => {
    const { message } = entry
    const turn = message.workTurn
    const savedAnswer =
      turn?.state === 'done' && turn.endedAt !== null && !runIds.has(turn.id) && isAnswer(entry)
    if ((!isTool(entry) || claimed.has(message.id)) && !savedAnswer) {
      close(index)
      return
    }
    if (!turn) {
      stretch.push(message)
      return
    }
    close(index)
    let unit = byTurn.get(turn.id)
    if (!unit) {
      unit = {
        key: `work-${turn.id}`,
        turnId: turn.id,
        at: index,
        claims: new Set(),
        work: {
          state: turn.state,
          startedAt: turn.startedAt,
          endedAt: turn.endedAt,
          steps: [],
          subagents: [],
        },
        fromRun: true,
        ...(turn.background ? { background: true } : {}),
      }
      byTurn.set(turn.id, unit)
    }
    if (savedAnswer) {
      unit.showElapsed = true
    } else {
      unit.claims.add(message.id)
      unit.work.steps.push(toolStep(message))
    }
  })
  close(entries.length)
  return [...units, ...byTurn.values()]
}

const PROGRESS_COMMAND =
  /^(?:classify|maru|"\$HOME\/\.local\/bin\/(?:classify|maru)"|(?:\$HOME|~|\/[\w./-]+)\/\.local\/bin\/(?:classify|maru))[ \t]+send[ \t]+--progress[ \t]+(?:'([^']*)'|"([^"$`\\]*)")$/

function progressCommandText(step: RunStep): string | undefined {
  if (step.tool !== 'shell' || step.input === null) return undefined
  try {
    const args = JSON.parse(step.input) as { command?: unknown } | null
    if (typeof args?.command !== 'string') return undefined
    const match = PROGRESS_COMMAND.exec(args.command.trim())
    return match?.[1] ?? match?.[2]
  } catch {
    return undefined
  }
}

function foldProgressNotes(entries: TimelineEntry[], units: Unit[]): Set<string> {
  const byTurn = new Map<string, Unit>()
  for (const unit of units) if (unit.turnId) byTurn.set(unit.turnId, unit)
  for (const { work } of units) {
    for (const step of work.steps) {
      if (!step.narration || isSilentAssistantText(step.narration)) continue
      work.progressNotes ??= []
      work.progressNotes.push({
        id: `narration-${step.id}`,
        text: step.narration,
        at: step.startedAt,
        ...(step.seq === undefined ? {} : { seq: step.seq }),
      })
    }
  }
  const folded = new Set<string>()
  for (const { message } of entries) {
    const { id, progressNote, serverTurnId, seq, text, timestamp } = message
    if (!progressNote || !serverTurnId || seq === undefined) continue
    const unit = byTurn.get(serverTurnId)
    if (!unit) continue
    const step = unit.work.steps.find((candidate) => candidate.seq === seq - 1)
    if (!step || step.status === 'error' || progressCommandText(step) !== text) continue
    unit.work.steps = unit.work.steps.filter((candidate) => candidate !== step)
    if (step.narration !== text) {
      unit.work.progressNotes ??= []
      unit.work.progressNotes.push({ id, text, at: timestamp, seq })
    }
    unit.claims.add(id)
    folded.add(id)
  }
  for (const { work } of units) {
    work.progressNotes?.sort((a, b) => a.at - b.at || (a.seq ?? 0) - (b.seq ?? 0))
  }
  return folded
}

function homeFor(subagent: Subagent, units: Unit[], turns: Turns): Unit | undefined {
  const title = `${SPAWN_TITLE}${subagent.label}`
  const turn = turns.at(subagent.startedAt)
  const inTurn = units.filter((unit) => turns.holding(unit.at) === turn)
  return (
    units.find((unit) =>
      unit.work.steps.some(
        (step) =>
          step.title.startsWith(SPAWN_TITLE) && !!step.output?.includes(subagent.sessionKey),
      ),
    ) ??
    inTurn.find((unit) => unit.work.steps.some((step) => step.title === title)) ??
    inTurn
      .filter((unit) => unit.work.startedAt - CLOCK_SKEW_MS <= subagent.startedAt)
      .sort((a, b) => b.work.startedAt - a.work.startedAt)[0]
  )
}

function placeSubagents(subagents: Subagent[], units: Unit[], turns: Turns): Unit[] {
  const strays = new Map<number, Unit>()
  for (const subagent of [...subagents].sort((a, b) => a.startedAt - b.startedAt)) {
    const home = homeFor(subagent, units, turns)
    if (home) {
      home.work.subagents.push(subagent)
      continue
    }
    const { to } = turns.range(turns.at(subagent.startedAt))
    const stray = strays.get(to) ?? {
      key: `work-${subagent.sessionKey}`,
      at: to,
      claims: new Set<string>(),
      work: {
        state: 'done',
        startedAt: subagent.startedAt,
        endedAt: null,
        steps: [],
        subagents: [],
      },
      fromRun: false,
    }
    stray.work.subagents.push(subagent)
    strays.set(to, stray)
  }
  return [...units, ...strays.values()]
}

function settle(unit: Unit): Unit {
  if (unit.fromRun) return unit
  const { work } = unit
  const running = work.subagents.some((subagent) => subagent.state === 'running')
  const ends = [
    work.endedAt ?? work.startedAt,
    ...work.subagents.map((subagent) => subagent.endedAt ?? subagent.startedAt),
  ]
  return {
    ...unit,
    work: {
      ...work,
      state: running ? 'running' : 'done',
      endedAt: running ? null : Math.max(...ends),
    },
  }
}

function followedEnd(
  unit: Unit,
  units: readonly Unit[],
  index: number,
  entries: readonly TimelineEntry[],
): number | null {
  const { work } = unit
  const later = units.slice(index + 1)
  let end: number | null = null
  if (later.length > 0) {
    const next = later.find((candidate) => candidate.work.startedAt >= work.startedAt)
    end = next?.work.startedAt ?? work.startedAt
  }
  let lastCovered = unit.at - 1
  entries.forEach((entry, at) => {
    if (unit.claims.has(entry.message.id)) lastCovered = Math.max(lastCovered, at)
  })
  for (let at = lastCovered + 1; at < entries.length; at += 1) {
    const entry = entries[at]
    if (!entry) continue
    const { message } = entry
    if (message.role === 'user') {
      if (end === null && message.timestamp >= work.startedAt) end = message.timestamp
      continue
    }
    if (!isAnswer(entry)) continue
    if (unit.turnId !== undefined && message.serverTurnId === unit.turnId) {
      end ??= Math.max(work.startedAt, message.timestamp)
      continue
    }
    if (end === null && message.timestamp >= work.startedAt) end = message.timestamp
  }
  return end
}

function isEmpty({ work, showElapsed }: Unit): boolean {
  return (
    !showElapsed &&
    work.state !== 'running' &&
    !work.steps.length &&
    !work.progressNotes?.length &&
    !work.subagents.length
  )
}

function leftNothing({ background, turnId, work }: Unit, spoke: ReadonlySet<string>): boolean {
  return (
    background === true &&
    work.state === 'done' &&
    !work.progressNotes?.length &&
    !work.subagents.length &&
    !(turnId !== undefined && spoke.has(turnId))
  )
}

function isVisibleAssistant(entry: TimelineEntry | undefined): boolean {
  if (!entry || entry.message.role !== 'assistant') return false
  if (isHiddenBubble(entry)) return false
  return true
}

function isAnswer(entry: TimelineEntry): boolean {
  return isVisibleAssistant(entry) && !entry.message.progressNote && !entry.message.failure
}

function turnRanges(entries: TimelineEntry[]): { from: number; to: number }[] {
  const starts = entries.flatMap((entry, index) => (entry.message.role === 'user' ? [index] : []))
  return starts.map((from, index) => ({
    from,
    to: starts[index + 1] ?? entries.length,
  }))
}

function turnHasVisibleReply(entries: TimelineEntry[], from: number, to: number): boolean {
  for (let index = from + 1; index < to; index += 1) {
    if (isVisibleAssistant(entries[index])) return true
  }
  return false
}

function turnHasAnswer(entries: TimelineEntry[], from: number, to: number): boolean {
  for (let index = from + 1; index < to; index += 1) {
    const entry = entries[index]
    if (entry && isAnswer(entry)) return true
  }
  return false
}

function turnEndedSilently(entries: TimelineEntry[], from: number, to: number): boolean {
  for (let index = to - 1; index > from; index -= 1) {
    const entry = entries[index]
    if (!entry) continue
    if (entry.message.role === 'tool') continue
    if (entry.message.role === 'assistant') {
      if (entry.message.failure) return false
      return isSilentAssistantText(entry.message.text) && entry.message.attachments.length === 0
    }
    break
  }
  return false
}

function retainStoppedWork(entries: TimelineEntry[], runs: Run[], units: Unit[]): Set<string> {
  const byTurn = new Map(units.flatMap((unit) => (unit.turnId ? [[unit.turnId, unit]] : [])))
  const replies = new Map<string, number>()
  const starts = new Map<string, number>()
  const stops = new Map<string, number>()
  const retained = new Set<string>()
  entries.forEach((entry, index) => {
    const { message } = entry
    const turnId = message.serverTurnId
    if (!turnId) return
    if (message.role === 'user') starts.set(turnId, index + 1)
    if (message.role === 'system' && message.display === false) stops.set(turnId, index)
    if (
      !isVisibleAssistant(entry) ||
      message.progressNote ||
      message.failure ||
      (message.text.trim() === '' && message.attachments.length === 0)
    ) {
      return
    }
    if (!replies.has(turnId)) replies.set(turnId, index)
    const turn = message.workTurn
    if (turn?.state !== 'aborted' || turn.endedAt === null) return
    const existing = byTurn.get(turnId)
    if (existing) {
      if (existing.work.state !== 'aborted') return
      if (isEmpty(existing)) existing.at = index
      retained.add(existing.key)
      return
    }
    const unit: Unit = {
      key: `work-${turnId}`,
      turnId,
      at: index,
      claims: new Set(),
      work: {
        state: 'aborted',
        startedAt: turn.startedAt,
        endedAt: turn.endedAt,
        steps: [],
        subagents: [],
      },
      fromRun: true,
    }
    units.push(unit)
    byTurn.set(turnId, unit)
    retained.add(unit.key)
  })
  for (const run of runs) {
    if (run.state !== 'aborted' || run.endedAt === null || run.routine) continue
    const reply = replies.get(run.runId)
    const stop = stops.get(run.runId)
    if (!run.stoppedWhileRunning && (reply === undefined || stop === undefined)) continue
    const unit = byTurn.get(run.runId)
    if (!unit) continue
    if (isEmpty(unit)) unit.at = reply ?? stop ?? starts.get(run.runId) ?? unit.at
    retained.add(unit.key)
  }
  return retained
}

type RoutingTarget = { readonly post: string; readonly bot: string }

export function buildTimeline(input: {
  entries: TimelineEntry[]
  firstUnreadId: string | null
  runs: Run[]
  draft: Run | null
  subagents: Subagent[]
  routing?: readonly RoutingTarget[]
  now: number
  group?: TeamThread | null
  keepStepsOnly?: boolean
  direct?: boolean
}): TimelineItem[] {
  if (input.group) return buildGroupTimeline({ ...input, group: input.group })
  const direct = input.direct === true
  const sourceEntries = input.entries.filter(
    (entry) => !hidesTeamRoutingRow(entry.message.teamRouting),
  )
  const backgroundTurnIds = direct
    ? directBackgroundTurnIds(
        sourceEntries.map((entry) => entry.message),
        input.runs,
      )
    : null
  const entries = backgroundTurnIds
    ? sourceEntries.filter((entry) => !hiddenInDirectChat(entry.message, backgroundTurnIds))
    : sourceEntries
  const runs = direct ? input.runs.filter((run) => run.background !== true) : input.runs
  const delivered = runResults(entries)
  const items: TimelineItem[] = []
  const turns = new Turns(entries)
  const runUnits = [...runs]
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((run) => runUnit(run, entries, turns))
  const claimed = new Set(runUnits.flatMap((unit) => [...unit.claims]))
  const runIds = new Set(runs.map((run) => run.runId))
  const workUnits = placeSubagents(
    input.subagents,
    [...runUnits, ...historyUnits(entries, claimed, runIds)],
    turns,
  )
  const foldedProgress = foldProgressNotes(entries, workUnits)
  const stoppedWork = retainStoppedWork(entries, runs, workUnits)
  const spoke = new Set(
    entries.flatMap((entry) =>
      isVisibleAssistant(entry) && entry.message.serverTurnId ? [entry.message.serverTurnId] : [],
    ),
  )
  const dropEmpty = (unit: Unit) =>
    leftNothing(unit, spoke) && !(input.keepStepsOnly === true && unit.work.steps.length > 0)
  const units = workUnits
    .map(settle)
    .filter((unit) => (!isEmpty(unit) || stoppedWork.has(unit.key)) && !dropEmpty(unit))
    .sort((a, b) => a.at - b.at || a.work.startedAt - b.work.startedAt)

  for (const [index, unit] of units.entries()) {
    if (unit.work.state !== 'running') continue
    const end = followedEnd(unit, units, index, entries)
    if (end === null) continue
    units[index] = { ...unit, work: { ...unit.work, state: 'done', endedAt: end } }
  }
  const visibleUnits = units.filter(
    (unit) =>
      !(direct && unit.background === true) &&
      (unit.background !== true ||
        ((!isEmpty(unit) || stoppedWork.has(unit.key)) && !dropEmpty(unit))),
  )

  const newestOpener = entries.findLast((entry) => entry.message.role === 'user')
  const lastTurnStart =
    newestOpener && !readSystemEvent(newestOpener.message)
      ? entries.findLastIndex((entry) => entry.message.role === 'user')
      : entries.length
  const failedRuns = new Map<number, Run[]>()
  for (const run of runs) {
    if (run.state !== 'error' || !run.error) continue
    const { from, to } = turns.range(turns.at(run.startedAt))
    const saved = entries
      .slice(from, to)
      .some(
        (entry) =>
          entry.message.failure && entry.message.timestamp >= run.startedAt - CLOCK_SKEW_MS,
      )
    if (saved) continue
    const at = runUnit(run, entries, turns).at
    failedRuns.set(at, [...(failedRuns.get(at) ?? []), run])
  }

  const collapsedWork = new Map<string, Work>()
  const collapsedUnitKeys = new Set<string>()
  const noReplyAfter = new Map<number, Message>()
  const unansweredKeys = new Set<string>()

  for (const { from, to } of turnRanges(entries)) {
    const opener = entries[from]
    if (!opener || opener.message.role !== 'user') continue
    const systemEvent = readSystemEvent(opener.message)
    const visibleReply = turnHasVisibleReply(entries, from, to)
    const turnUnits = visibleUnits.filter((unit) => unit.at > from && unit.at <= to)
    if (!systemEvent && !turnHasAnswer(entries, from, to)) {
      for (const unit of turnUnits) if (unit.work.state === 'done') unansweredKeys.add(unit.key)
    }
    if (systemEvent && !visibleReply) {
      if (turnUnits.length > 0 && systemEvent.kind === 'inter-session') continue
      if (turnUnits.length > 0) {
        const merged = mergeTurnWork(turnUnits.map((unit) => unit.work))
        collapsedWork.set(opener.message.id, merged)
        for (const unit of turnUnits) collapsedUnitKeys.add(unit.key)
      } else {
        if (turnEndedSilently(entries, from, to)) {
          collapsedWork.set(opener.message.id, {
            state: 'done',
            startedAt: opener.message.timestamp,
            endedAt: entries[to - 1]?.message.timestamp ?? opener.message.timestamp,
            steps: [],
            subagents: [],
          })
        }
      }
      continue
    }
    if (!systemEvent && !visibleReply && turnEndedSilently(entries, from, to)) {
      const anchor = entries[to - 1]?.message ?? opener.message
      noReplyAfter.set(to, anchor)
    }
  }

  let previous: Message | undefined

  const pushStamp = (message: Message) => {
    if (message.id === input.firstUnreadId) {
      items.push({ kind: 'new-divider', key: `new-${message.id}` })
    }
    if (needsDayStamp(previous?.timestamp, message.timestamp)) {
      items.push({
        kind: 'day-stamp',
        key: `stamp-${message.id}`,
        label: formatStamp(message.timestamp, input.now),
      })
    }
  }

  const pushUnits = (index: number, answer?: Message) => {
    let stampPlaced = false
    for (const unit of visibleUnits) {
      if (unit.at !== index) continue
      if (collapsedUnitKeys.has(unit.key)) continue
      if (
        answer &&
        !stampPlaced &&
        unit.showElapsed &&
        (!answer.serverTurnId || unit.turnId === answer.serverTurnId)
      ) {
        pushStamp(answer)
        stampPlaced = true
      }
      if (input.firstUnreadId && unit.claims.has(input.firstUnreadId)) {
        items.push({ kind: 'new-divider', key: `new-${input.firstUnreadId}` })
      }
      const work = unansweredKeys.has(unit.key)
        ? { ...unit.work, unanswered: true as const }
        : unit.work
      items.push({ kind: 'work', key: unit.key, work })
    }
    const failed = failedRuns.get(index) ?? []
    for (const run of failed) {
      items.push({
        kind: 'run-error',
        key: `run-error-${run.runId}`,
        at: run.endedAt ?? run.startedAt,
        failure: {
          error: run.error ?? t('chat.runError.runFailed'),
          model: run.failedModel ?? null,
        },
        retry: index > lastTurnStart,
      })
    }
    const noReply = failed.length ? undefined : noReplyAfter.get(index)
    if (noReply) {
      items.push({ kind: 'no-reply', key: `no-reply-${noReply.id}`, message: noReply })
    }
    return stampPlaced
  }

  const pushMessage = ({ message, delivery }: TimelineEntry) => {
    const handed = handoffEvent(message)
    if (handed) {
      items.push({ kind: 'system-event', key: message.id, message, event: handed })
      previous = message
      return
    }
    if (message.handoffReply) {
      items.push({ kind: 'handoff-card', key: message.id, message })
      previous = message
      return
    }
    if (message.voiceCall) {
      items.push({ kind: 'voice-call-recap', key: message.id, message })
      previous = message
      return
    }
    const systemEvent = readSystemEvent(message)
    if (message.connect) {
      items.push({ kind: 'connect-card', key: message.id, message, card: message.connect })
    } else if (message.draft) {
      items.push({ kind: 'draft-card', key: message.id, message, card: message.draft })
    } else if (message.choice) {
      items.push({ kind: 'choice-card', key: message.id, message, card: message.choice })
    } else if (message.design) {
      items.push({ kind: 'design-card', key: message.id, message, card: message.design })
    } else if (message.run) {
      items.push({
        kind: 'run-card',
        key: message.id,
        message,
        card: message.run,
        pending: isRunPending(message.run, delivered),
      })
    } else if (message.secret) {
      items.push({ kind: 'secret-card', key: message.id, message, card: message.secret })
    } else if (message.routineQuiet) {
      items.push({
        kind: 'routine-quiet',
        key: message.id,
        routine: message.routineQuiet.routine,
        name: message.routineQuiet.name,
        at: message.timestamp,
        stamp: formatStamp(message.timestamp, input.now),
        runs: 1,
      })
    } else if (message.card) {
      items.push({
        kind: 'briefing-card',
        key: message.id,
        run: {
          id: message.id,
          at: message.timestamp,
          routineName: message.card.name,
          output: message,
          steps: message.card.steps,
          error: message.card.error,
        },
      })
    } else if (systemEvent) {
      const folded = collapsedWork.get(message.id)
      const handledSilently = folded !== undefined
      const event = handledSilently
        ? { ...systemEvent, label: t('chat.event.handledSilently', { label: systemEvent.label }) }
        : systemEvent
      items.push({
        kind: 'system-event',
        key: message.id,
        message,
        event,
        ...(folded &&
        (folded.steps.length || folded.progressNotes?.length || folded.subagents.length)
          ? { work: folded }
          : {}),
        ...(handledSilently ? { handledSilently: true } : {}),
      })
    } else if (message.role === 'system') {
      items.push({ kind: 'system-line', key: message.id, message })
    } else {
      const presented = withAgentSpeaker(message)
      const last = items.at(-1)
      const continued =
        isFileOnly(presented.message) &&
        last?.kind === 'bubble' &&
        isFileOnly(last.message) &&
        continuesRun(last, presented.message, presented.speakerAgentId)
      items.push({
        kind: 'bubble',
        key: message.id,
        message: presented.message,
        delivery,
        ...(presented.speakerAgentId ? { speakerAgentId: presented.speakerAgentId } : {}),
        ...(continued ? { continued: true } : {}),
      })
    }
    previous = message
  }

  entries.forEach((entry, index) => {
    const stampPlaced = pushUnits(index, isAnswer(entry) ? entry.message : undefined)
    if (foldedProgress.has(entry.message.id)) return
    const quiet = entry.message.routineQuiet
    const last = items.at(-1)
    if (quiet && last?.kind === 'routine-quiet' && last.routine === quiet.routine) {
      items[items.length - 1] = {
        ...last,
        name: quiet.name,
        at: entry.message.timestamp,
        stamp: formatStamp(entry.message.timestamp, input.now),
        runs: last.runs + 1,
      }
      previous = entry.message
      return
    }
    const { failure } = entry.message
    if (failure && entry.message.text.trim() === '') {
      pushStamp(entry.message)
      items.push({
        kind: 'run-error',
        key: `run-error-${entry.message.id}`,
        at: entry.message.timestamp,
        failure,
        retry: index > lastTurnStart,
      })
      previous = entry.message
    } else if (!isHiddenBubble(entry)) {
      if (!stampPlaced) pushStamp(entry.message)
      pushMessage(entry)
    }
  })
  pushUnits(entries.length)
  const draft =
    direct &&
    input.draft &&
    (input.draft.background === true || backgroundTurnIds?.has(input.draft.runId))
      ? null
      : input.draft
  if (draft && draft.draft.trim() !== '') {
    const statusInWork = items.some(
      (item) =>
        item.kind === 'work' && item.key === `work-${draft.runId}` && item.work.state === 'running',
    )
    items.push({
      kind: 'streaming-run',
      key: `run-${draft.runId}`,
      run: draft,
      ...(statusInWork ? { statusInWork: true } : {}),
    })
  }
  return items
}

export type TeamThread = {
  coordinatorId: string
  coordinatorSessionKey?: string
}

type GroupVisible =
  | { kind: 'bubble'; message: Message; delivery: Delivery; speakerAgentId?: string }
  | { kind: 'system-line'; message: Message }
  | { kind: 'system-event'; message: Message; event: SystemEvent; teamBotMessage?: true }
  | { kind: 'run-error'; message: Message }

function cleanOwnerMessage(message: Message): Message {
  const text = stripTeamPreamble(message.text)
  return text === message.text ? message : { ...message, text }
}

function handoffEvent(message: Message): SystemEvent | null {
  const handoff = message.handoff
  if (!handoff) return null
  return {
    kind: 'handoff',
    label: t('chat.event.handedTo', { name: handoff.name }),
    rawText: handoff.brief,
    sourceAgentId: handoff.bot,
  }
}

function groupVisible(entry: TimelineEntry, group: TeamThread): GroupVisible | null {
  const { message, delivery } = entry
  const handed = handoffEvent(message)
  if (handed) return { kind: 'system-event', message, event: handed }
  if (message.draft) {
    return {
      kind: 'bubble',
      message,
      delivery,
      speakerAgentId: entry.speakerAgentId ?? group.coordinatorId,
    }
  }
  if (entry.source === 'direct') {
    if (entry.speakerAgentId === null) {
      return { kind: 'bubble', message: cleanOwnerMessage(message), delivery }
    }
    if (message.failure && message.text.trim() === '') return { kind: 'run-error', message }
    if (isHiddenBubble(entry)) return null
    return {
      kind: 'bubble',
      message,
      delivery,
      ...(entry.speakerAgentId ? { speakerAgentId: entry.speakerAgentId } : {}),
    }
  }
  if (message.role === 'tool') return null
  if (message.failure && message.text.trim() === '') return { kind: 'run-error', message }
  if (isHiddenBubble(entry)) return null
  const systemEvent = readSystemEvent(message)
  if (
    systemEvent &&
    (systemEvent.kind === 'inter-session' || systemEvent.kind === 'group-message')
  ) {
    const sourceKey = message.provenance?.sourceSessionKey
    const speaker =
      systemEvent.sourceAgentId ??
      (sourceKey ? agentIdFromSessionKey(sourceKey) : null) ??
      parseBotId(message.senderId) ??
      parseBotId(message.from)
    if (!speaker) {
      return {
        kind: 'system-event',
        message,
        event: systemEvent,
        teamBotMessage: true,
      }
    }
    const attributed: Message = {
      ...message,
      role: 'assistant',
      text: stripInterSessionHeader(message.text),
      display: undefined,
      provenance: undefined,
    }
    return {
      kind: 'bubble',
      message: attributed,
      delivery,
      speakerAgentId: speaker,
    }
  }
  if (systemEvent) return { kind: 'system-event', message, event: systemEvent }
  if (message.role === 'system') return { kind: 'system-line', message }
  if (message.role === 'assistant') {
    return {
      kind: 'bubble',
      message,
      delivery,
      speakerAgentId: entry.speakerAgentId ?? group.coordinatorId,
    }
  }
  if (message.role === 'user') {
    const presented = withAgentSpeaker(message)
    if (presented.speakerAgentId) {
      return {
        kind: 'bubble',
        message: presented.message,
        delivery,
        speakerAgentId: presented.speakerAgentId,
      }
    }
    if (!isOwnerUserTurn(message)) return { kind: 'bubble', message, delivery }
    return { kind: 'bubble', message: cleanOwnerMessage(message), delivery }
  }
  return { kind: 'bubble', message: cleanOwnerMessage(message), delivery }
}

function withAgentSpeaker(message: Message): { message: Message; speakerAgentId?: string } {
  const speakerAgentId = agentSpeakerId(message)
  if (!speakerAgentId) return { message }
  return { message: { ...message, role: 'assistant' }, speakerAgentId }
}

function agentSpeakerId(message: Message): string | null {
  if (message.role !== 'user' || isOwnerUserTurn(message) || message.senderKind === 'human') {
    return null
  }
  return parseBotId(message.senderId)
}

function agentIdFromSessionKey(sessionKey: string): string | null {
  return /^agent:([^:]+):/.exec(sessionKey)?.[1] ?? null
}

function runsForTyping(runs: readonly Run[], draft: Run | null): Run[] {
  const byId = new Map(runs.map((run) => [run.runId, run]))
  if (draft) byId.set(draft.runId, draft)
  return [...byId.values()]
}

function subagentsForRuns(runs: readonly Run[], subagents: readonly Subagent[]): Subagent[] {
  if (runs.length === 0 || subagents.length === 0) return []
  const sessions = new Set(runs.map((run) => run.sessionKey))
  return subagents.filter((subagent) => sessions.has(subagent.parentSessionKey))
}

function workForRuns(runs: readonly Run[], subagents: readonly Subagent[]): Work | null {
  if (runs.length === 0) return null
  const ordered = [...runs].sort((a, b) => a.startedAt - b.startedAt)
  const first = ordered[0]
  if (!first) return null
  return {
    state: 'running',
    startedAt: first.startedAt,
    endedAt: null,
    steps: ordered.flatMap((run) => run.steps),
    subagents: subagentsForRuns(ordered, subagents),
  }
}

function progressForRuns(runs: readonly Run[]): string | null {
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const text = runs[index]?.progress?.trim()
    if (text) return text
  }
  return null
}

function typingRows(
  runs: readonly Run[],
  subagents: readonly Subagent[],
  group: TeamThread,
  routing: readonly RoutingTarget[] = [],
): TimelineItem[] {
  const working = new Set<string>()
  const classifying = new Set<string>()
  const agentRuns = new Map<string, Run[]>()
  const addRun = (agentId: string, run: Run) => {
    working.add(agentId)
    const list = agentRuns.get(agentId)
    if (!list) {
      agentRuns.set(agentId, [run])
    } else if (!list.includes(run)) {
      list.push(run)
    }
  }
  const onGroupSession = (run: Run) =>
    group.coordinatorSessionKey !== undefined && run.sessionKey === group.coordinatorSessionKey
  for (const run of runs) {
    if (run.state === 'running') {
      const agentId = run.agentId || agentIdFromSessionKey(run.sessionKey)
      if (agentId) addRun(agentId, run)
      if (onGroupSession(run)) addRun(group.coordinatorId, run)
    }
  }
  for (const target of routing) {
    if (!target.bot || working.has(target.bot)) continue
    working.add(target.bot)
    classifying.add(target.bot)
  }
  const ordered = [...working]
    .filter((id) => id !== group.coordinatorId)
    .sort((a, b) => a.localeCompare(b))
  if (working.has(group.coordinatorId)) ordered.unshift(group.coordinatorId)
  const rows = ordered.map((agentId): TypingRow => {
    if (classifying.has(agentId)) {
      return { kind: 'typing', key: `typing-${agentId}`, agentId, classifying: true }
    }
    const botRuns = agentRuns.get(agentId) ?? []
    const work = workForRuns(botRuns, subagents)
    const progress = progressForRuns(botRuns)
    return {
      kind: 'typing',
      key: `typing-${agentId}`,
      agentId,
      ...(work ? { work } : {}),
      ...(progress ? { progress } : {}),
    }
  })
  const [first, second, ...rest] = rows
  if (!first || !second) return rows
  return [{ kind: 'typing-group', key: 'typing-group', rows: [first, second, ...rest] }]
}

function afterNewestUser(
  message: Message,
  index: number,
  newest: { timestamp: number; index: number } | null,
): boolean {
  if (!newest) return false
  if (message.timestamp !== newest.timestamp) return message.timestamp > newest.timestamp
  return index > newest.index
}

function buildGroupTimeline(input: {
  entries: TimelineEntry[]
  firstUnreadId: string | null
  runs: Run[]
  draft: Run | null
  subagents?: Subagent[]
  routing?: readonly RoutingTarget[]
  now: number
  group: TeamThread
}): TimelineItem[] {
  const entries = input.entries.filter((entry) => !hidesTeamRoutingRow(entry.message.teamRouting))
  const delivered = runResults(entries)
  const indexed = entries.map((entry, index) => ({ entry, index }))
  indexed.sort((a, b) => a.entry.message.timestamp - b.entry.message.timestamp || a.index - b.index)

  let newestUser: { timestamp: number; index: number } | null = null
  for (const row of indexed) {
    const { entry } = row
    const { message } = entry
    const isOwnerPost =
      (entry.source === 'direct' && entry.speakerAgentId === null) ||
      (entry.source !== 'direct' && isOwnerUserTurn(message) && !readSystemEvent(message))
    if (isOwnerPost) {
      newestUser = { timestamp: message.timestamp, index: row.index }
    }
  }

  const items: TimelineItem[] = []
  const usedKeys = new Set<string>()
  const uniqueKey = (base: string, entry: TimelineEntry, index: number): string => {
    if (!usedKeys.has(base)) {
      usedKeys.add(base)
      return base
    }
    const candidate = `${base}:${entry.sessionKey ?? String(index)}`
    const unique = usedKeys.has(candidate) ? `${candidate}:${String(index)}` : candidate
    usedKeys.add(unique)
    return unique
  }
  let previous: Message | undefined
  for (const { entry, index } of indexed) {
    const visible = groupVisible(entry, input.group)
    if (!visible) continue
    const { message } = entry
    const key = uniqueKey(message.id, entry, index)
    if (message.id === input.firstUnreadId) {
      items.push({ kind: 'new-divider', key: `new-${key}` })
    }
    if (needsDayStamp(previous?.timestamp, message.timestamp)) {
      items.push({
        kind: 'day-stamp',
        key: `stamp-${key}`,
        label: formatStamp(message.timestamp, input.now),
      })
    }
    if (visible.kind === 'run-error') {
      items.push({
        kind: 'run-error',
        key: `run-error-${key}`,
        at: message.timestamp,
        failure: message.failure ?? { error: t('chat.runError.runFailed'), model: null },
        retry: afterNewestUser(message, index, newestUser),
      })
    } else if (visible.kind === 'bubble' && message.voiceCall) {
      items.push({ kind: 'voice-call-recap', key, message })
    } else if (visible.kind === 'bubble' && visible.speakerAgentId && message.choice) {
      items.push({ kind: 'choice-card', key, message, card: message.choice })
    } else if (visible.kind === 'bubble' && visible.speakerAgentId && message.run) {
      items.push({
        kind: 'run-card',
        key,
        message,
        card: message.run,
        pending: isRunPending(message.run, delivered),
      })
    } else if (visible.kind === 'bubble' && visible.speakerAgentId && message.secret) {
      items.push({ kind: 'secret-card', key, message, card: message.secret })
    } else if (visible.kind === 'bubble' && visible.speakerAgentId && message.draft) {
      items.push({ kind: 'draft-card', key, message, card: message.draft })
    } else if (visible.kind === 'bubble' && visible.speakerAgentId && message.connect) {
      items.push({ kind: 'connect-card', key, message, card: message.connect })
    } else if (visible.kind === 'bubble') {
      const continued =
        visible.speakerAgentId !== undefined &&
        continuesRun(items.at(-1), visible.message, visible.speakerAgentId)
      items.push({
        kind: 'bubble',
        key,
        message: visible.message,
        delivery: visible.delivery,
        ...(visible.speakerAgentId ? { speakerAgentId: visible.speakerAgentId } : {}),
        ...(continued ? { continued: true } : {}),
      })
    } else if (visible.kind === 'system-line') {
      items.push({ kind: 'system-line', key, message })
    } else {
      items.push({
        kind: 'system-event',
        key,
        message,
        event: visible.event,
        ...(visible.teamBotMessage ? { teamBotMessage: true as const } : {}),
      })
    }
    previous = message
  }

  items.push(
    ...typingRows(
      runsForTyping(input.runs, input.draft),
      input.subagents ?? [],
      input.group,
      input.routing,
    ),
  )
  return items
}

function mergeTurnWork(works: Work[]): Work {
  const first = works[0]
  const last = works.at(-1) ?? first
  if (!first || !last) {
    return { state: 'done', startedAt: 0, endedAt: 0, steps: [], subagents: [] }
  }
  const running = works.some((work) => work.state === 'running')
  const progressNotes = works.flatMap((work) => work.progressNotes ?? [])
  return {
    state: running ? 'running' : 'done',
    startedAt: Math.min(...works.map((work) => work.startedAt)),
    endedAt: running ? null : Math.max(...works.map((work) => work.endedAt ?? work.startedAt)),
    steps: works.flatMap((work) => work.steps),
    ...(progressNotes.length > 0 ? { progressNotes } : {}),
    subagents: works.flatMap((work) => work.subagents),
  }
}
