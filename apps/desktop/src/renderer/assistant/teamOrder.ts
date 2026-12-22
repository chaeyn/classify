import type { BotTeam } from '../../shared/teamModel'

export const TEAM_ORDER_KEY = 'maru.team-order'

type Listener = () => void

const listeners = new Set<Listener>()
let cached: string[] | null = null

function read(): string[] {
  try {
    const raw = window.localStorage.getItem(TEAM_ORDER_KEY)
    if (raw == null || raw === '') return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const seen = new Set<string>()
    const ids: string[] = []
    for (const item of parsed) {
      if (typeof item !== 'string') continue
      const id = item.trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      ids.push(id)
    }
    return ids
  } catch {
    return []
  }
}

function emit(): void {
  for (const listener of listeners) listener()
}

export function loadTeamOrder(): string[] {
  if (cached === null) cached = read()
  return cached
}

export function saveTeamOrder(ids: readonly string[]): void {
  const seen = new Set<string>()
  const next: string[] = []
  for (const item of ids) {
    const id = item.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    next.push(id)
  }
  cached = next
  try {
    window.localStorage.setItem(TEAM_ORDER_KEY, JSON.stringify(cached))
  } catch {
    emit()
    return
  }
  emit()
}

export function orderTeams(teams: readonly BotTeam[], savedOrder: readonly string[]): BotTeam[] {
  if (savedOrder.length === 0 || teams.length <= 1) return [...teams]
  const byId = new Map(teams.map((team) => [team.id, team]))
  const ordered: BotTeam[] = []
  const placed = new Set<string>()
  for (const id of savedOrder) {
    const team = byId.get(id)
    if (!team || placed.has(id)) continue
    placed.add(id)
    ordered.push(team)
  }
  for (const team of teams) {
    if (!placed.has(team.id)) ordered.push(team)
  }
  return ordered
}

export function subscribeTeamOrder(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function resetTeamOrderCache(): void {
  cached = null
}
