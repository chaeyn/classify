import { randomUUID } from 'node:crypto'
import {
  FeatureMissingError,
  type Attempt,
  type EventFrame,
  type Message as ServerMessage,
  type Turn,
} from '@chaeyn/classify-protocol'
import type { Message, Run, RunAttempt, RunState, RunStep } from '../../shared/assistant'
import type { QuickApi, QuickEvent, QuickResult, QuickSession } from '../../shared/quick'
import { stepBodies } from '../../shared/step-fields'
import type { ServerAccountSource } from './accounts'
import { toMessage } from './assistant'

export type QuickSource = Pick<ServerAccountSource, 'isConnected' | 'call' | 'onEvent'>

type QuickService = QuickApi & {
  stopService(): void
}

const OFFLINE = { ok: false, code: 'offline', error: 'Classify Server is not connected.' } as const

const RUN_STATES: Record<Turn['state'], RunState | null> = {
  queued: null,
  running: 'running',
  done: 'done',
  error: 'error',
  stopped: 'aborted',
  interrupted: 'aborted',
}

type Live = { turn: Turn; run: Run; partial: string | null }
type StepRow = Extract<ServerMessage, { kind: 'step' }>

function time(iso: string): number {
  return Date.parse(iso)
}

function failure(error: unknown): QuickResult<never> {
  if (error instanceof FeatureMissingError) {
    return { ok: false, code: 'outdated', error: error.message, missing: error.missing }
  }
  const message = error instanceof Error ? error.message : String(error)
  const code = (error as { code?: unknown } | null)?.code
  return {
    ok: false,
    code: code === 'conflict' || code === 'not_found' ? code : 'failed',
    error: message,
  }
}

function stepStatus(status: 'running' | 'done' | 'failed' | 'denied'): RunStep['status'] {
  if (status === 'running') return 'running'
  return status === 'done' ? 'done' : 'error'
}

function toStep(row: StepRow): RunStep {
  const at = time(row.createdAt)
  const bodies = stepBodies(row)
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
  }
}

function withSteps(steps: readonly RunStep[], updates: readonly RunStep[]): RunStep[] {
  if (updates.length === 0) return [...steps]
  const byId = new Map(steps.map((step) => [step.id, step]))
  for (const step of updates) byId.set(step.id, step)
  return [...byId.values()].sort((a, b) => a.startedAt - b.startedAt)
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

function quickSessionKey(bot: string): string {
  return `agent:${bot}:quick`
}

export function createQuickService(
  source: QuickSource,
  newId: () => string = randomUUID,
): QuickService {
  const active = new Map<string, string>()
  const byBot = new Map<string, string>()
  const live = new Map<string, Live>()
  const attempts = new Map<string, readonly Attempt[]>()
  const listeners = new Set<(event: QuickEvent) => void>()

  const emit = (event: QuickEvent) => {
    for (const listener of listeners) listener(event)
  }

  const convertRow = (row: ServerMessage): Message | null => {
    const message = toMessage(row)
    if (!message) return null
    if (row.kind === 'user' && row.turn !== null) {
      message.serverTurnId = row.turn
    }
    if (row.kind === 'event' && row.type === 'turn-failed' && row.turn !== null) {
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
    return message
  }

  const buildRun = (turn: Turn, bot: string, steps: readonly RunStep[] = []): Live => {
    const previous = live.get(turn.id)
    const state = RUN_STATES[turn.state] ?? 'running'
    const run: Run = {
      runId: turn.id,
      sessionKey: quickSessionKey(bot),
      agentId: bot,
      state,
      startedAt: time(turn.startedAt),
      endedAt: turn.endedAt ? time(turn.endedAt) : null,
      progress: turn.status,
      draft: turn.partial?.text ?? '',
      error: null,
      statusLine: true,
      steps: withSteps(previous?.run.steps ?? [], steps),
    }
    return { turn, run, partial: turn.partial?.message ?? null }
  }

  const applyTurn = (turn: Turn, steps: readonly RunStep[] = [], broadcast = true): Run | null => {
    if (turn.attempts.length > 0) attempts.set(turn.id, turn.attempts)
    const bot = active.get(turn.conversation)
    if (!bot) return null
    const entry = buildRun(turn, bot, steps)
    live.set(turn.id, entry)
    if (entry.run.state !== 'running') live.delete(turn.id)
    if (broadcast && !(entry.run.state === 'running' && entry.turn.state === 'queued')) {
      emit({ type: 'run', conversation: turn.conversation, run: entry.run })
    }
    return entry.run
  }

  const updateRun = (turnId: string, change: (entry: Live) => Partial<Run>) => {
    const entry = live.get(turnId)
    if (!entry) return
    entry.run = { ...entry.run, ...change(entry) }
    emit({ type: 'run', conversation: entry.turn.conversation, run: entry.run })
  }

  const readConversation = async (
    conversation: string,
  ): Promise<{ messages: Message[]; run: Run | null }> => {
    const page = await source.call('conversation.read', { conversation })
    for (const turn of page.turns) {
      if (turn.attempts.length > 0) attempts.set(turn.id, turn.attempts)
    }
    let currentRun: Run | null = null
    for (const turn of page.turns) {
      if (turn.state !== 'running' && turn.state !== 'queued') continue
      const steps = page.messages.flatMap((row) =>
        row.turn === turn.id && row.kind === 'step' ? [toStep(row)] : [],
      )
      currentRun = applyTurn(turn, steps, false)
    }
    const messages = page.messages.flatMap((row) => {
      const converted = convertRow(row)
      return converted ? [converted] : []
    })
    return { messages, run: currentRun }
  }

  const reloadConversation = (conversation: string) => {
    void readConversation(conversation).then(
      ({ messages, run }) => emit({ type: 'replace', conversation, messages, run }),
      () => undefined,
    )
  }

  const applyEvent = (frame: EventFrame) => {
    switch (frame.event) {
      case 'message': {
        const row = frame.data
        if (!active.has(row.conversation)) return
        if (row.replaced) {
          reloadConversation(row.conversation)
          return
        }
        if (row.turn !== null) {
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
        const message = convertRow(row)
        if (message) emit({ type: 'message', conversation: row.conversation, message })
        return
      }
      case 'message.delta': {
        const data = frame.data
        if (!active.has(data.conversation)) return
        updateRun(data.turn, (entry) => {
          if (entry.partial === data.message) return { draft: entry.run.draft + data.text }
          entry.partial = data.message
          return { draft: data.text }
        })
        return
      }
      case 'turn': {
        if (!active.has(frame.data.conversation)) return
        applyTurn(frame.data)
        return
      }
      case 'reset': {
        for (const conversation of active.keys()) reloadConversation(conversation)
        return
      }
      default:
        return
    }
  }

  const offEvent = source.onEvent(applyEvent)

  const run = async <T>(work: () => Promise<T>): Promise<QuickResult<T>> => {
    if (!source.isConnected()) return OFFLINE
    try {
      return { ok: true, value: await work() }
    } catch (error) {
      return failure(error)
    }
  }

  return {
    open: (bot) =>
      run(async (): Promise<QuickSession> => {
        const opened = await source.call('quick.open', { bot })
        const previous = byBot.get(bot)
        if (previous && previous !== opened.conversation.id) active.delete(previous)
        active.set(opened.conversation.id, bot)
        byBot.set(bot, opened.conversation.id)
        const { messages, run: activeRun } = await readConversation(opened.conversation.id)
        return {
          bot,
          conversation: opened.conversation.id,
          expiresAt: opened.expiresAt,
          messages,
          run: activeRun,
        }
      }),
    send: (conversation, text) =>
      run(() => source.call('conversation.send', { conversation, id: newId(), text })),
    stop: (conversation) =>
      run(async () => {
        await source.call('conversation.stop', { conversation, key: newId() })
      }),
    retry: (conversation, turn) =>
      run(() => source.call('conversation.retry', { conversation, turn, key: newId() })),
    clear: (bot) =>
      run(async () => {
        await source.call('quick.clear', { bot })
        const conversation = byBot.get(bot)
        if (conversation) {
          active.delete(conversation)
          byBot.delete(bot)
          for (const [turnId, entry] of live) {
            if (entry.turn.conversation === conversation) live.delete(turnId)
          }
          emit({ type: 'cleared', bot, conversation })
        }
      }),
    continueInMain: (conversation, message, id) =>
      run(() => source.call('quick.continue', { conversation, message, id })),
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    stopService() {
      offEvent()
      listeners.clear()
      active.clear()
      byBot.clear()
      live.clear()
    },
  }
}
