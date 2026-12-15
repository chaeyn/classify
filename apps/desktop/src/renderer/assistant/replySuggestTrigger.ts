import { isOwnerUserTurn, type Message } from '../../shared/assistant'
import type { ServerSettingsSnapshot } from '../../shared/server-settings'

function teamRouteDone(messages: readonly Message[]): boolean {
  const post = [...messages]
    .reverse()
    .find(
      (message) =>
        message.role === 'user' && isOwnerUserTurn(message) && message.teamRoute !== undefined,
    )
  if (!post?.teamRoute) return true
  const done = new Set(post.teamRoute.done)
  const waiting = post.teamRoute.roles.some(
    (role) => (role.role === 'answer' || role.role === 'work') && !done.has(role.bot),
  )
  if (waiting) return false
  const last = messages[messages.length - 1]
  return last === undefined || last.timestamp >= post.timestamp
}

export function suggestionAfter(
  messages: readonly Message[] | null,
  running: boolean,
): number | null {
  if (running || !messages || messages.length === 0) return null
  const last = messages[messages.length - 1]
  if (!last || last.role !== 'assistant' || last.seq === undefined) return null
  if (last.progressNote || last.error || last.newer || last.display === false) return null
  if (last.routineLabel !== undefined) return null
  if (last.choice && last.choice.answer === null) return null
  if (last.run && last.run.outcome === null) return null
  if (last.secret && last.secret.outcome === null) return null
  if (last.draft !== undefined) return null
  if (!teamRouteDone(messages)) return null
  return last.seq
}

export function suggestionSettingsOn(
  snapshot: ServerSettingsSnapshot,
  conversation: { readonly replySuggest?: boolean } | null = null,
): boolean {
  if (conversation?.replySuggest === false) return false
  if (snapshot.state === 'ready') return snapshot.defaults.replySuggest !== false
  if (snapshot.state === 'offline') return snapshot.defaults?.replySuggest !== false
  return false
}
