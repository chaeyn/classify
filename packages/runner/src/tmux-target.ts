import { createHash } from 'node:crypto'
import { TERMINAL_SESSION, type RunId } from './model.js'
import type { Tmux } from './tmux.js'

export const DEFAULT_RUNS_SESSION = 'maru-runs'
export const WORKER_SESSION_PREFIX = 'maru-w-'

const NAME = /^[A-Za-z0-9._-]{1,128}$/
const WORKER_ID = /^[A-Za-z0-9._-]{1,64}$/

export interface TmuxTarget {
  readonly session: string
  readonly window: RunId
}

function isName(value: string): boolean {
  return NAME.test(value) && !value.startsWith('-')
}

export function workerSession(workerId: string): string {
  if (WORKER_ID.test(workerId)) return `${WORKER_SESSION_PREFIX}${workerId}`
  return `${WORKER_SESSION_PREFIX}${createHash('sha256').update(workerId).digest('hex').slice(0, 16)}`
}

export function isWorkerSession(session: string): boolean {
  return session.startsWith(WORKER_SESSION_PREFIX)
}

export function socketOfSession(session: string, local = false): string | null {
  if (isWorkerSession(session)) return session
  return local && session === TERMINAL_SESSION ? TERMINAL_SESSION : null
}

export function socketOfTmuxTarget(tmuxTarget: string): string | null {
  const at = tmuxTarget.indexOf(':')
  if (at <= 0) return null
  const session = tmuxTarget.slice(0, at)
  return isName(session) ? socketOfSession(session) : null
}

export function withTmuxSocket(
  session: string,
  args: readonly string[],
  local = false,
): readonly string[] {
  const socket = socketOfSession(session, local)
  return socket === null ? args : ['-L', socket, ...args]
}

export function targetTmuxArgs(
  target: TmuxTarget,
  args: readonly string[],
  local = false,
): readonly string[] {
  return withTmuxSocket(target.session, args, local)
}

export function parseTmuxTarget(
  content: string | null,
  runId: RunId,
  defaultSession: string,
): TmuxTarget | null {
  const parts = (content ?? `${defaultSession}:${runId}`).trim().split(':')
  if (parts.length !== 2) return null
  const [session = '', window = ''] = parts
  if (!isName(session) || window !== runId) return null
  return { session, window: runId }
}


export function windowArg(target: TmuxTarget): string {
  return `=${target.session}:=${target.window}`
}

export function windowKey(session: string, window: string): string {
  return `${session}\t${window}`
}

export async function liveWindows(tmux: Tmux, socket: string | null = null): Promise<Set<string>> {
  const args = ['list-windows', '-a', '-F', '#{session_name}\t#{window_name}']
  const result = await tmux(socket === null ? args : ['-L', socket, ...args])
  if (!result.ok) return new Set()
  return new Set(result.stdout.split('\n').filter((line) => line !== ''))
}

export async function isWindowAlive(
  tmux: Tmux,
  target: TmuxTarget,
  local = false,
): Promise<boolean> {
  return (await liveWindows(tmux, socketOfSession(target.session, local))).has(
    windowKey(target.session, target.window),
  )
}
