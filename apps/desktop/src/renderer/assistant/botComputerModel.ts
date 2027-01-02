import { useSyncExternalStore } from 'react'
import type { WorkerView } from '@chaeyn/classify-jobs'
import type { Agent, Message, Run, RunStep } from '../../shared/assistant'
import { t, type MessageKey } from '../i18n'
import { liveJobCards } from './jobEvents'
import type { Transcript } from './store'

export type ToolComputerKind = 'browser' | 'desktop' | 'terminal'

export type BotComputer =
  | { readonly source: 'worker'; readonly live: boolean; readonly worker: WorkerView }
  | {
      readonly source: 'tool'
      readonly live: boolean
      readonly kind: ToolComputerKind
      readonly what: string
      readonly where: string
      readonly startedAt: number
      readonly url: string | null
      readonly imageUrl: string | null
      readonly output: string | null
    }

type BotComputerLevel = 'preview' | 'takeover'

type BotComputerFocus =
  | { readonly kind: 'computer' }
  | { readonly kind: 'workers' }
  | { readonly kind: 'worker'; readonly workerId: string }

export type BotComputerView = {
  readonly agentId: string
  readonly teamId?: string
  readonly level: BotComputerLevel
  readonly focus: BotComputerFocus
}

const COMPUTER: BotComputerFocus = { kind: 'computer' }

export function focusedWorkerId(view: BotComputerView | null): string | null {
  return view?.focus.kind === 'worker' ? view.focus.workerId : null
}

type BotComputerSlot =
  { readonly kind: 'workers'; readonly workerId: string | null } | { readonly kind: 'computer' }

export function botComputerSlot(
  focus: BotComputerFocus | null,
  computer: BotComputer | null,
): BotComputerSlot | null {
  if (!focus) return null
  if (focus.kind === 'workers') return { kind: 'workers', workerId: null }
  if (focus.kind === 'worker') return { kind: 'workers', workerId: focus.workerId }
  if (computer?.source === 'worker') return { kind: 'workers', workerId: computer.worker.id }
  return computer ? { kind: 'computer' } : null
}

const TOOL_KINDS: readonly [RegExp, ToolComputerKind][] = [
  [/^(?:computer|desktop|screen|screenshot|nodes?|canvas)(?:[_.:].*)?$/i, 'desktop'],
  [/^(?:browser|web_browse|open_tab|navigate|playwright)(?:[_.:].*)?$/i, 'browser'],
  [/^(?:exec|bash|process|terminal|shell)(?:[_.:].*)?$/i, 'terminal'],
]

const WHERE: Record<ToolComputerKind, MessageKey> = {
  browser: 'work.computer.kind.browser',
  desktop: 'work.computer.where.desktop',
  terminal: 'work.computer.where.terminal',
}

const ACTIVITY_KINDS: readonly [RegExp, ToolComputerKind][] = [
  [/\b(?:brows\w*|web ?page|website)\b/i, 'browser'],
  [/\b(?:computer|screen|desktop)\b/i, 'desktop'],
]

const BUSY: ReadonlySet<Agent['status']> = new Set(['working', 'waiting', 'blocked'])
const URL_IN_TEXT = /https?:\/\/[^\s"'<>)\]]+/i

export function classifyComputerTool(tool: string): ToolComputerKind | null {
  const name = tool.replace(/^mcp__.+?__/, '').trim()
  return TOOL_KINDS.find(([pattern]) => pattern.test(name))?.[1] ?? null
}

function activityKind(agent: Agent): ToolComputerKind | null {
  if (!agent.activity || !BUSY.has(agent.status)) return null
  return ACTIVITY_KINDS.find(([pattern]) => pattern.test(agent.activity ?? ''))?.[1] ?? null
}

function firstUrl(...texts: (string | null)[]): string | null {
  for (const text of texts) {
    const match = text ? URL_IN_TEXT.exec(text) : null
    if (match) return match[0]
  }
  return null
}

function latestImage(messages: readonly Message[] | null): string | null {
  for (const message of [...(messages ?? [])].reverse()) {
    if (message.role === 'user') continue
    const image = message.attachments.find(
      (attachment) => attachment.url && attachment.mimeType.startsWith('image/'),
    )
    if (image?.url) return image.url
  }
  return null
}

function latestComputerStep(
  runs: readonly Run[],
  agentId: string,
): { run: Run; step: RunStep; kind: ToolComputerKind } | null {
  const ordered = runs
    .filter((run) => run.agentId === agentId)
    .sort(
      (a, b) =>
        Number(b.state === 'running') - Number(a.state === 'running') || b.startedAt - a.startedAt,
    )
  for (const run of ordered) {
    for (const step of [...run.steps].reverse()) {
      const kind = classifyComputerTool(step.tool)
      if (kind) return { run, step, kind }
    }
  }
  return null
}

export function isComputerActive(
  agent: Agent,
  runs: readonly Run[],
  workers: readonly WorkerView[],
): boolean {
  if (liveJobCards(workers).some((worker) => !worker.stale)) return true
  if (activityKind(agent)) return true
  return runs.some(
    (run) =>
      run.agentId === agent.id &&
      run.state === 'running' &&
      run.steps.some((step) => classifyComputerTool(step.tool) !== null),
  )
}

export type BotStatus = 'idle' | 'working' | 'waiting'

export type BotStatusDetail = BotStatus | 'computer'

type OpenAsks = { readonly until: number; readonly blockedBots: ReadonlySet<string> }

const OPEN_PLAN: ReadonlySet<string> = new Set(['running', 'paused'])
const askCache = new WeakMap<readonly Message[], OpenAsks>()

function askOpenUntil(message: Message): number {
  if (message.choice?.answer === null) return Infinity
  if (message.run?.outcome === null) return Infinity
  if (message.secret?.outcome === null) return message.secret.expiresAt
  if (message.draft?.state === 'pending') return message.draft.expiresAt
  return 0
}

function openAsks(messages: readonly Message[]): OpenAsks {
  const cached = askCache.get(messages)
  if (cached) return cached
  let until = 0
  const blockedBots = new Set<string>()
  for (const message of messages) {
    until = Math.max(until, askOpenUntil(message))
    const plan = message.teamPlan
    if (!plan || !OPEN_PLAN.has(plan.state)) continue
    for (const step of plan.steps) if (step.state === 'blocked') blockedBots.add(step.bot)
  }
  const asks = { until, blockedBots }
  askCache.set(messages, asks)
  return asks
}

function sessionAgentId(sessionKey: string): string | null {
  return /^agent:([^:]+):/.exec(sessionKey)?.[1] ?? null
}

function isWaitingForInput(
  agent: Agent,
  transcripts: Readonly<Record<string, Transcript>>,
  workers: readonly WorkerView[],
  now: number,
): boolean {
  if (agent.status === 'waiting') return true
  if (workers.some((worker) => worker.status === 'waiting')) return true
  return Object.entries(transcripts).some(([sessionKey, transcript]) => {
    if (transcript.status !== 'ready') return false
    const asks = openAsks(transcript.messages)
    if (asks.blockedBots.has(agent.id)) return true
    return sessionAgentId(sessionKey) === agent.id && asks.until > now
  })
}

type BotStatusState = {
  readonly runs: Readonly<Record<string, Run>>
  readonly transcripts: Readonly<Record<string, Transcript>>
}

export function botStatusDetail(
  agent: Agent,
  state: BotStatusState,
  workers: readonly WorkerView[],
  now: number,
): BotStatusDetail {
  if (isWaitingForInput(agent, state.transcripts, workers, now)) return 'waiting'
  const runs = Object.values(state.runs)
  if (isComputerActive(agent, runs, workers)) return 'computer'
  return runs.some((run) => run.agentId === agent.id && run.state === 'running')
    ? 'working'
    : 'idle'
}

export function botStatus(
  agent: Agent,
  state: BotStatusState,
  workers: readonly WorkerView[],
  now: number,
): BotStatus {
  const detail = botStatusDetail(agent, state, workers, now)
  return detail === 'computer' ? 'working' : detail
}

export function resolveBotComputer(input: {
  readonly agent: Agent
  readonly runs: readonly Run[]
  readonly messages: readonly Message[] | null
  readonly workers: readonly WorkerView[]
  readonly workerId: string | null
}): BotComputer | null {
  const { agent, runs, messages, workers, workerId } = input
  const picked = workerId ? workers.find((worker) => worker.id === workerId) : undefined
  if (picked) return { source: 'worker', live: liveJobCards([picked]).length > 0, worker: picked }

  const step = latestComputerStep(runs, agent.id)
  const running = step?.run.state === 'running'
  const live = liveJobCards(workers).find((worker) => !worker.stale)
  if (!running && live) return { source: 'worker', live: true, worker: live }

  const imageUrl = latestImage(messages)
  if (step && running) return toolComputer(step, true, imageUrl)

  const kind = activityKind(agent)
  if (kind && agent.activity) {
    return {
      source: 'tool',
      live: true,
      kind,
      what: agent.activity,
      where: t(WHERE[kind]),
      startedAt: step?.step.startedAt ?? Date.now(),
      url: firstUrl(agent.activity),
      imageUrl,
      output: null,
    }
  }
  return step ? toolComputer(step, false, imageUrl) : null
}

function toolComputer(
  { run, step, kind }: { run: Run; step: RunStep; kind: ToolComputerKind },
  live: boolean,
  imageUrl: string | null,
): BotComputer {
  const url = firstUrl(step.input, step.title, step.output)
  return {
    source: 'tool',
    live,
    kind,
    what: step.title,
    where: kind === 'browser' && url ? new URL(url).host : t(WHERE[kind]),
    startedAt: step.startedAt || run.startedAt,
    url,
    imageUrl,
    output: step.output ?? step.input,
  }
}

type StoreState = {
  readonly view: BotComputerView | null
  readonly workers: Readonly<Record<string, readonly WorkerView[]>>
  readonly seenWorkerEnds: Readonly<Record<string, ReadonlySet<string>>>
}

const EMPTY: StoreState = { view: null, workers: {}, seenWorkerEnds: {} }

let state: StoreState = EMPTY
const listeners = new Set<() => void>()

function set(next: StoreState): void {
  state = next
  for (const listener of listeners) listener()
}

export const botComputerStore = {
  get: (): StoreState => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  reportWorkers(agentId: string, workers: readonly WorkerView[]): void {
    const prev = state.workers[agentId]
    if (
      prev === workers ||
      (prev !== undefined &&
        prev.length === workers.length &&
        prev.every((worker, index) => worker === workers[index]))
    ) {
      return
    }
    set({ ...state, workers: { ...state.workers, [agentId]: workers } })
  },
  open(
    agentId: string,
    level: BotComputerLevel,
    focus: BotComputerFocus = COMPUTER,
    teamId?: string,
  ): void {
    set({ ...state, view: { agentId, ...(teamId ? { teamId } : {}), level, focus } })
  },
  markWorkersSeen(agentId: string, keys: readonly string[]): void {
    const seen = state.seenWorkerEnds[agentId] ?? new Set<string>()
    if (keys.every((key) => seen.has(key))) return
    const next = new Set([...seen, ...keys])
    set({ ...state, seenWorkerEnds: { ...state.seenWorkerEnds, [agentId]: next } })
  },
  togglePreview(agentId: string): void {
    const open = !state.view?.teamId && state.view?.agentId === agentId
    set({ ...state, view: open ? null : { agentId, level: 'preview', focus: COMPUTER } })
  },
  exitTakeover(): void {
    if (state.view?.level !== 'takeover') return
    set({ ...state, view: { ...state.view, level: 'preview' } })
  },
  close(): void {
    if (state.view) set({ ...state, view: null })
  },
  leave(agentId: string): void {
    const matchesView = !state.view?.teamId && state.view?.agentId === agentId
    if (!matchesView && !(agentId in state.workers)) return
    set({
      ...state,
      view: matchesView ? null : state.view,
      workers: Object.fromEntries(Object.entries(state.workers).filter(([id]) => id !== agentId)),
    })
  },
  leaveTeam(teamId: string): void {
    if (state.view?.teamId !== teamId) return
    set({ ...state, view: null })
  },
  reset(): void {
    set(EMPTY)
  },
}

export function useBotComputerStore(): StoreState {
  return useSyncExternalStore(
    botComputerStore.subscribe,
    botComputerStore.get,
    botComputerStore.get,
  )
}
