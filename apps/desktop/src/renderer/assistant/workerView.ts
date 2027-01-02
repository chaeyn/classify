import { TERMINAL_WORKER_STATUSES, type WorkerStatus, type WorkerTurn } from '@chaeyn/classify-jobs'
import { DSH_WORKER } from '../../shared/dsh-worker'
import type { WorkerView } from '../../shared/jobs'
import type { RunStep } from '../../shared/assistant'
import type { RunsListing } from '../../shared/runs'
import { t, type MessageKey } from '../i18n'
import { toolDisplayName } from '../../shared/tool-name-words'
import { isRoutineWorker } from './jobEvents'
import type { ThreadItem } from './Thread'
import type { Work } from './timeline'

const CLOCK_SKEW_MS = 5_000

const STATUS_LABELS: Record<WorkerStatus, MessageKey> = {
  queued: 'work.status.queued',
  running: 'work.status.running',
  waiting: 'work.status.waiting',
  blocked: 'work.status.blocked',
  done: 'work.status.done',
  failed: 'work.status.failed',
  cancelled: 'work.status.cancelled',
  stale: 'work.status.stale',
}

const KIND_LABELS: Record<WorkerView['kind'], MessageKey> = {
  terminal: 'work.kind.terminal',
  subagent: 'work.kind.subagent',
  'local-agent': 'work.kind.localAgent',
  'cloud-agent': 'work.kind.cloudAgent',
  ci: 'work.kind.ci',
  pr: 'work.kind.pr',
  command: 'work.kind.command',
  cron: 'work.kind.cron',
  other: 'work.kind.other',
}

const ENGINE_NAMES: Record<string, string> = {
  claude: 'Claude Code',
  'claude-code': 'Claude Code',
  'claude-sdk': 'Claude Agent SDK',
  grok: 'Grok Build',
  codex: 'Codex',
  antigravity: 'Antigravity',
  agy: 'Antigravity',
  dsh: DSH_WORKER.label,
}

export function isLiveWorker(worker: WorkerView): boolean {
  return !worker.stale && !TERMINAL_WORKER_STATUSES.has(worker.status)
}

export function showsWorkerDeviceChip(worker: WorkerView): boolean {
  // docs/design/components-chat-work.md: only a Worker on another device shows the chip.
  return !worker.devicePrimary && Boolean(worker.deviceName || worker.deviceId)
}

export function workerStatusLabel(worker: WorkerView): string {
  return t(STATUS_LABELS[worker.stale ? 'stale' : worker.status])
}

export function workerKindLabel(kind: WorkerView['kind']): string {
  return t(KIND_LABELS[kind])
}

const FINISHED_WORKER_TTL_MS = 3 * 24 * 60 * 60 * 1000
export const TEAM_FINISHED_WORKER_TTL_MS = 24 * 60 * 60 * 1000

export type TeamWorkerScope = {
  readonly teamId: string
  readonly sessionKeys: ReadonlySet<string>
}

export function isTeamStartedWorker(worker: WorkerView, scope: TeamWorkerScope): boolean {
  if (worker.teamId === scope.teamId || worker.conversationId === scope.teamId) return true
  return worker.parentSessionKey !== undefined && scope.sessionKeys.has(worker.parentSessionKey)
}

function compareTeamWorkers(scope: TeamWorkerScope): (a: WorkerView, b: WorkerView) => number {
  return (a, b) =>
    Number(isTeamStartedWorker(b, scope)) - Number(isTeamStartedWorker(a, scope)) ||
    Date.parse(b.startedAt) - Date.parse(a.startedAt) ||
    a.id.localeCompare(b.id)
}

export type WorkerSections = {
  readonly running: readonly WorkerView[]
  readonly finished: readonly WorkerView[]
}

export function workerSections(
  workers: readonly WorkerView[],
  now: number,
  teamScope?: TeamWorkerScope | null,
): WorkerSections {
  if (teamScope) {
    const order = compareTeamWorkers(teamScope)
    return {
      running: workers.filter(isLiveWorker).sort(order),
      finished: workers
        .filter(
          (worker) =>
            !isLiveWorker(worker) &&
            now - Date.parse(worker.updatedAt) <= TEAM_FINISHED_WORKER_TTL_MS,
        )
        .sort(order),
    }
  }
  const newest = (a: WorkerView, b: WorkerView) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
  return {
    running: workers.filter(isLiveWorker).sort(newest),
    finished: workers
      .filter(
        (worker) =>
          !isLiveWorker(worker) && now - Date.parse(worker.updatedAt) <= FINISHED_WORKER_TTL_MS,
      )
      .sort(newest),
  }
}

export function chatWorkers(workers: readonly WorkerView[]): WorkerView[] {
  return workers
    .filter((worker) => !isRoutineWorker(worker))
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
}

export const RECENT_WORKER_MS = 30 * 60 * 1000

export type WorkerDock =
  | { readonly kind: 'hidden' }
  | {
      readonly kind: 'live'
      readonly running: readonly WorkerView[]
      readonly finished: readonly WorkerView[]
    }
  | { readonly kind: 'finished'; readonly finished: readonly WorkerView[] }

export function workerEndKey(worker: WorkerView): string {
  return `${worker.id}:${worker.stale ? 'stale' : worker.status}`
}

export function workerDock(
  workers: readonly WorkerView[],
  now: number,
  seen: ReadonlySet<string>,
  teamScope?: TeamWorkerScope | null,
): WorkerDock {
  const shown = chatWorkers(workers)
  if (teamScope) {
    const order = compareTeamWorkers(teamScope)
    const running = shown.filter(isLiveWorker).sort(order)
    const unseen = (worker: WorkerView) =>
      now - Date.parse(worker.updatedAt) <= TEAM_FINISHED_WORKER_TTL_MS &&
      (worker.seen === undefined ? !seen.has(workerEndKey(worker)) : !worker.seen)
    const finished = shown.filter((worker) => !isLiveWorker(worker) && unseen(worker)).sort(order)
    if (running.length > 0) return { kind: 'live', running, finished }
    if (finished.length > 0) return { kind: 'finished', finished }
    return { kind: 'hidden' }
  }
  const running = shown.filter(isLiveWorker).reverse()
  const unseen = (worker: WorkerView) =>
    worker.seen === undefined
      ? !seen.has(workerEndKey(worker)) && now - Date.parse(worker.updatedAt) <= RECENT_WORKER_MS
      : !worker.seen
  const finished = shown
    .filter((worker) => !isLiveWorker(worker) && unseen(worker))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  if (running.length > 0) return { kind: 'live', running, finished }
  if (finished.length > 0) return { kind: 'finished', finished }
  return { kind: 'hidden' }
}

export function workerEngineLabel(worker: WorkerView, model: string | null = null): string {
  const engine =
    worker.control?.kind === 'provider'
      ? worker.control.provider === 'cursor-cloud'
        ? 'Cursor Cloud'
        : 'GitHub'
      : worker.engine
        ? (ENGINE_NAMES[worker.engine] ?? worker.engine)
        : workerKindLabel(worker.kind)
  const shown = model ?? worker.model
  return shown ? `${engine} · ${shown}` : engine
}

const TOOL_VERBS: Record<string, MessageKey> = {
  Read: 'work.step.reading',
  Edit: 'work.step.editing',
  MultiEdit: 'work.step.editing',
  NotebookEdit: 'work.step.editing',
  Write: 'work.step.writing',
  Grep: 'work.step.searching',
  Glob: 'work.step.finding',
  WebFetch: 'work.step.fetching',
  WebSearch: 'work.step.searching',
  Task: 'work.step.delegating',
  Agent: 'work.step.delegating',
}

type ToolTurn = Extract<WorkerTurn, { kind: 'tool' }>

function readableTitle(turn: ToolTurn): string {
  const whole = toolDisplayName(turn.title)
  if (whole !== turn.title) return whole
  const head = toolDisplayName(turn.tool)
  return head !== turn.tool && turn.title.startsWith(`${turn.tool} `)
    ? `${head} ${turn.title.slice(turn.tool.length + 1).trim()}`
    : turn.title
}

function stepLine(turn: ToolTurn, live: boolean): string {
  const detail = turn.title.startsWith(`${turn.tool} `)
    ? turn.title.slice(turn.tool.length + 1).trim()
    : ''
  if (!live || !detail) return readableTitle(turn)
  if (turn.tool === 'Bash') {
    return /^\p{Lu}/u.test(detail) ? detail : t('work.step.running', { detail })
  }
  const verb = Object.hasOwn(TOOL_VERBS, turn.tool) ? TOOL_VERBS[turn.tool] : undefined
  return verb ? t(verb, { detail }) : readableTitle(turn)
}

const GLYPH_PREFIX = /^[\p{So}\u23bf*·•>❯|\s]+/u
const TUI_CHROME = /esc to interrupt|\? for shortcuts|bypass permissions|ctrl\+[a-z] to /i

function meaningfulLine(line: string): string | null {
  if (TUI_CHROME.test(line)) return null
  const text = line.replace(GLYPH_PREFIX, '').trim()
  return /\p{L}{2}/u.test(text) ? text : null
}

function reportSummaryLine(progress: string): string {
  for (const rawLine of progress.split(/\r?\n/)) {
    let line = rawLine.trim()
    if (line === '' || /^(?:`{3,}|~{3,})/u.test(line)) continue
    line = line
      .replace(/^#{1,6}\s*/u, '')
      .replace(/^([-*+]|\d+[.)])\s+/u, '')
      .replace(/^\[[ xX]\]\s+/u, '')
      .replace(/[*_`~]/gu, '')
      .replace(/\s+/gu, ' ')
      .trim()
    if (line !== '') return line
  }
  return ''
}

export function workerActivityLine(worker: WorkerView): string | null {
  const live = isLiveWorker(worker)
  const lastStep = worker.transcript?.findLast((turn) => turn.kind === 'tool')
  const step = lastStep?.kind === 'tool' ? stepLine(lastStep, live) : null
  const activity = worker.activity?.trim() || null
  const progress = worker.progress?.trim() || null
  const progressLine =
    progress === null
      ? null
      : progress.includes('\n')
        ? reportSummaryLine(progress) || null
        : progress
  const output =
    worker.output
      ?.split('\n')
      .map(meaningfulLine)
      .findLast((line) => line !== null) ?? null
  const line = live ? (step ?? activity ?? progressLine) : (activity ?? progressLine ?? step)
  return line ?? output
}

export function workerActivityTitle(worker: WorkerView): string | undefined {
  const lastStep = worker.transcript?.findLast((turn) => turn.kind === 'tool')
  if (lastStep?.kind !== 'tool') return undefined
  const readable = readableTitle(lastStep)
  return readable !== lastStep.title && workerActivityLine(worker) === readable
    ? lastStep.title
    : undefined
}

const WINDOW_CLOSED = 'tmux window closed'

export function settleWorker(worker: WorkerView, listing: RunsListing | null): WorkerView {
  if (!isLiveWorker(worker)) return worker
  if (worker.progress?.trim() === WINDOW_CLOSED) return { ...worker, status: 'done' }
  if (!worker.attach) return worker
  const runs = listing?.runs.filter((run) => run.id === worker.id) ?? []
  if (runs.length === 0 || runs.some((run) => run.live)) return worker
  return { ...worker, status: 'done' }
}

export function workerElapsedMs(worker: WorkerView, now: number): number {
  const end = isLiveWorker(worker) ? now : Date.parse(worker.updatedAt)
  return Math.max(0, end - Date.parse(worker.startedAt))
}

export function workerSessionKey(worker: WorkerView): string | null {
  return worker.control?.kind === 'session' ? worker.control.sessionKey : null
}

function workerStartStep(worker: WorkerView): RunStep {
  const at = Date.parse(worker.startedAt)
  return {
    id: `worker-start:${worker.id}`,
    tool: 'worker',
    title: t('work.workerStarted', { title: worker.title }),
    status: 'done',
    startedAt: at,
    endedAt: at,
    input: null,
    output: null,
  }
}

function itemWork(item: ThreadItem): Work | null {
  if (item.kind === 'work') return item.work
  if (item.kind === 'system-event') return item.work ?? null
  return null
}

function withSteps(item: ThreadItem, added: readonly RunStep[]): ThreadItem {
  const merge = (steps: readonly RunStep[]) =>
    [...steps, ...added].sort((a, b) => a.startedAt - b.startedAt)
  if (item.kind === 'work') {
    return { ...item, work: { ...item.work, steps: merge(item.work.steps) } }
  }
  if (item.kind === 'system-event' && item.work) {
    return { ...item, work: { ...item.work, steps: merge(item.work.steps) } }
  }
  return item
}

export function placeWorkerStarts(
  items: readonly ThreadItem[],
  workers: readonly WorkerView[],
  sessionKey: string | null,
  teamScope?: TeamWorkerScope | null,
): ThreadItem[] {
  const added = new Map<number, RunStep[]>()
  for (const worker of chatWorkers(workers)) {
    if (worker.kind === 'subagent') continue
    if (teamScope) {
      if (
        (worker.parentSessionKey || worker.conversationId || worker.teamId) &&
        !isTeamStartedWorker(worker, teamScope)
      ) {
        continue
      }
    } else if (worker.parentSessionKey && worker.parentSessionKey !== sessionKey) {
      continue
    }
    const startedAt = Date.parse(worker.startedAt)
    const at = items.findLastIndex((item) => {
      const work = itemWork(item)
      return (
        work !== null &&
        work.startedAt <= startedAt + CLOCK_SKEW_MS &&
        (work.endedAt ?? Infinity) + CLOCK_SKEW_MS >= startedAt
      )
    })
    if (at < 0) continue
    added.set(at, [...(added.get(at) ?? []), workerStartStep(worker)])
  }
  return items.map((item, index) => {
    const steps = added.get(index)
    return steps ? withSteps(item, steps) : item
  })
}
