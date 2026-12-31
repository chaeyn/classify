import {
  FeatureMissingError,
  type Elicitation,
  type ElicitationAction,
  type EventFrame,
} from '@chaeyn/classify-protocol'
import { mainSessionKey } from '../../shared/assistant'
import type {
  ElicitationAnswerResult,
  ElicitationRequest,
  ElicitationState,
  ServerElicitationsState,
} from '../../shared/elicitations'
import type { ServerAccountSource } from './accounts'
import { ClassifyServerCallError } from './client'

export type ServerElicitationsSource = Pick<
  ServerAccountSource,
  'url' | 'isConnected' | 'call' | 'onEvent' | 'onStatusChange'
>

type ServerElicitationsSnapshot = {
  state: ServerElicitationsState
  pending: readonly ElicitationRequest[]
  resolved: readonly ElicitationRequest[]
}

export type ServerElicitationsService = {
  snapshot(): ServerElicitationsSnapshot
  answer(
    id: string,
    action: ElicitationAction,
    content?: Record<string, unknown>,
  ): Promise<ElicitationAnswerResult>
  onChange(listener: (snapshot: ServerElicitationsSnapshot) => void): () => void
  stop(): void
}

type ServerElicitationsServiceDeps = {
  source: ServerElicitationsSource
  sessionKeyOf?: (conversationId: string) => string | null
  resolvedTtlMs?: number
  log?: (message: string) => void
}

const RESOLVED_TTL_MS = 8_000

export function toElicitationRequest(
  item: Elicitation,
  sessionKeyOf?: (conversationId: string) => string | null,
): ElicitationRequest {
  return {
    id: item.id,
    agentId: item.bot,
    conversationId: item.conversation,
    sessionKey: item.conversation
      ? (sessionKeyOf?.(item.conversation) ?? mainSessionKey(item.bot))
      : mainSessionKey(item.bot),
    connectionId: item.connectionId,
    connector: item.connector,
    label: item.label,
    address: item.address,
    tool: item.tool,
    message: item.message,
    requestedSchema: item.requestedSchema,
    state: item.state,
    createdAtMs: Date.parse(item.createdAt),
    expiresAtMs: Date.parse(item.expiresAt),
    decidedBy: item.decidedBy ?? null,
    decidedAtMs: item.decidedAt ? Date.parse(item.decidedAt) : null,
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const TERMINAL_STATES: ReadonlySet<ElicitationState> = new Set([
  'accepted',
  'declined',
  'cancelled',
  'expired',
])

export function createServerElicitationsService(
  deps: ServerElicitationsServiceDeps,
): ServerElicitationsService {
  const { source } = deps
  const resolvedTtlMs = deps.resolvedTtlMs ?? RESOLVED_TTL_MS
  const listeners = new Set<(snapshot: ServerElicitationsSnapshot) => void>()
  const pending = new Map<string, Elicitation>()
  const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const resolved = new Map<string, { item: Elicitation; timer: ReturnType<typeof setTimeout> }>()
  let generation = 0
  let connected = false
  let unsupported = false

  const snapshot = (): ServerElicitationsSnapshot => {
    const state: ServerElicitationsState =
      source.url() === null ? 'off' : source.isConnected() ? 'connected' : 'offline'
    return {
      state,
      pending: [...pending.values()].map((item) => toElicitationRequest(item, deps.sessionKeyOf)),
      resolved: [...resolved.values()].map((entry) =>
        toElicitationRequest(entry.item, deps.sessionKeyOf),
      ),
    }
  }

  const emit = () => {
    const next = snapshot()
    for (const listener of listeners) listener(next)
  }

  const clearPendingTimer = (id: string) => {
    const timer = pendingTimers.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      pendingTimers.delete(id)
    }
  }

  const clearResolvedTimer = (id: string) => {
    const entry = resolved.get(id)
    if (entry !== undefined) clearTimeout(entry.timer)
  }

  const addResolved = (item: Elicitation) => {
    clearResolvedTimer(item.id)
    const timer = setTimeout(() => {
      const current = resolved.get(item.id)
      if (current === undefined || current.item !== item) return
      resolved.delete(item.id)
      emit()
    }, resolvedTtlMs)
    timer.unref?.()
    resolved.set(item.id, { item, timer })
  }

  const scheduleExpiry = (item: Elicitation) => {
    clearPendingTimer(item.id)
    const delay = Math.max(0, Date.parse(item.expiresAt) - Date.now())
    const timer = setTimeout(() => {
      if (pending.get(item.id) !== item) return
      pendingTimers.delete(item.id)
      pending.delete(item.id)
      const expired: Elicitation = {
        ...item,
        state: 'expired',
        decidedBy: null,
        decidedAt: new Date().toISOString(),
      }
      addResolved(expired)
      emit()
    }, delay)
    timer.unref?.()
    pendingTimers.set(item.id, timer)
  }

  const forget = (id: string) => {
    clearPendingTimer(id)
    pending.delete(id)
  }

  const clearAll = () => {
    for (const timer of pendingTimers.values()) clearTimeout(timer)
    pendingTimers.clear()
    for (const entry of resolved.values()) clearTimeout(entry.timer)
    resolved.clear()
    pending.clear()
  }

  const apply = (item: Elicitation) => {
    if (item.state === 'pending') {
      clearResolvedTimer(item.id)
      resolved.delete(item.id)
      pending.set(item.id, item)
      scheduleExpiry(item)
      return
    }
    if (!TERMINAL_STATES.has(item.state)) return
    const wasPending = pending.delete(item.id)
    clearPendingTimer(item.id)
    if (wasPending || resolved.has(item.id)) addResolved(item)
  }

  const hydrate = async () => {
    generation += 1
    const run = generation
    unsupported = false
    try {
      const result = await source.call('elicitation.list', {})
      if (run !== generation) return
      clearAll()
      for (const item of result.elicitations) {
        if (item.state === 'pending') apply(item)
      }
      emit()
    } catch (failure) {
      if (run !== generation) return
      if (failure instanceof FeatureMissingError) {
        unsupported = true
        clearAll()
        emit()
        return
      }
      deps.log?.(`elicitation.list failed: ${errorText(failure)}`)
    }
  }

  const handleStatus = () => {
    if (source.url() === null) {
      generation += 1
      clearAll()
      connected = false
      unsupported = false
      emit()
      return
    }
    const now = source.isConnected()
    if (now && !connected) void hydrate()
    connected = now
    emit()
  }

  const handleEvent = (frame: EventFrame) => {
    if (frame.event === 'elicitation') {
      if (unsupported) return
      if (source.url() === null || !source.isConnected()) return
      apply(frame.data)
      emit()
    } else if (frame.event === 'reset' && source.isConnected()) {
      void hydrate()
    }
  }

  const offEvent = source.onEvent(handleEvent)
  const offStatus = source.onStatusChange(handleStatus)
  connected = source.isConnected()
  if (connected) void hydrate()

  return {
    snapshot,
    async answer(id, action, content) {
      if (unsupported) return { ok: false, reason: 'unsupported' }
      const item = pending.get(id)
      if (item === undefined) return { ok: false, reason: 'not-pending' }
      try {
        const updated = await source.call('elicitation.answer', {
          id: item.id,
          connection: item.address,
          tool: item.tool,
          step: item.step,
          action,
          ...(action === 'accept' && content !== undefined ? { content } : {}),
        })
        apply(updated)
        emit()
        return { ok: true }
      } catch (failure) {
        if (failure instanceof FeatureMissingError) {
          return { ok: false, reason: 'unsupported', message: errorText(failure) }
        }
        if (failure instanceof ClassifyServerCallError) {
          if (failure.code === 'conflict') {
            forget(id)
            emit()
            return { ok: false, reason: 'already-resolved' }
          }
          if (failure.code === 'not_found') {
            forget(id)
            emit()
            return { ok: false, reason: 'not-pending' }
          }
          if (failure.code === 'invalid_params') {
            return { ok: false, reason: 'invalid_params', message: errorText(failure) }
          }
        }
        return { ok: false, reason: 'failed', message: errorText(failure) }
      }
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    stop() {
      generation += 1
      offEvent()
      offStatus()
      clearAll()
      listeners.clear()
    },
  }
}
