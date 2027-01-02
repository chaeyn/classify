import { parseTeamSessionKey } from '../../../shared/teamModel'
import type { CallState } from '../callMachine'

type CallViewKind =
  'idle' | 'failed' | 'starting' | 'listening' | 'thinking' | 'speaking' | 'working' | 'muted'

export type CallViewState = {
  readonly kind: CallViewKind
  readonly botActive: boolean
  readonly userActive: boolean
  readonly timerVisible: boolean
  readonly messaged: boolean
}

export function callView(state: CallState): CallViewState {
  if (state.phase === 'idle') {
    const kind = state.failure === null ? 'idle' : 'failed'
    return { kind, botActive: false, userActive: false, timerVisible: false, messaged: false }
  }
  const muted = state.muted && state.phase === 'listening'
  const kind: CallViewKind = muted ? 'muted' : state.phase
  const botActive =
    state.phase === 'thinking' || state.phase === 'speaking' || state.phase === 'working'
  const userActive = state.phase === 'listening' && !state.muted
  return {
    kind,
    botActive,
    userActive,
    timerVisible: true,
    messaged: state.phase === 'working',
  }
}

export function callElapsedMs(state: CallState, now: number): number {
  if (state.phase === 'idle' || state.failure !== null || state.startedAt === undefined) return 0
  return Math.max(0, now - state.startedAt)
}

export function formatCallElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function callAgentId(sessionKey: string | null): string | null {
  if (sessionKey === null) return null
  const match = /^agent:([^:]+):main$/.exec(sessionKey)
  if (match?.[1]) return match[1]
  return parseTeamSessionKey(sessionKey)?.coordinatorId ?? null
}
