import type { UsageAgentName, UsageListView } from '../../shared/usage'

const AGENT_OF: Readonly<Record<string, UsageAgentName>> = {
  claude: 'claude',
  chatgpt: 'codex',
  codex: 'codex',
  grok: 'grok',
  antigravity: 'antigravity',
}

const FIVE_HOURS = 300
const WEEK = 10_080
const GEMINI_LIMIT = /^gemini\b/i

const RING_WARNING_AT = 80
const RING_DANGER_AT = 95

export type RingWindow = {
  readonly name: string | null
  readonly span: 'fiveHour' | 'week'
  readonly usedPercent: number
  readonly resetsAt: string | null
}

type ComposerUsage = {
  readonly used: number
  readonly tone: 'normal' | 'warning' | 'danger'
  readonly windows: readonly RingWindow[]
  readonly checkedAt: string
  readonly refreshing: boolean
}

export function composerUsage(
  list: UsageListView | null,
  provider: string | undefined,
  account: string | undefined,
  identity?: string,
): ComposerUsage | null {
  const agent = provider === undefined ? undefined : AGENT_OF[provider]
  if (agent === undefined || list === null) return null
  const rows = list.agents.filter(
    (row) => row.agent === agent && row.unknown === null && row.limits.length > 0,
  )
  const wanted = account?.trim().toLowerCase() ?? ''
  const wantedIdentity = identity?.trim().toLowerCase() ?? ''
  const row =
    rows.find(
      (entry) => wantedIdentity.length > 0 && entry.account?.toLowerCase() === wantedIdentity,
    ) ??
    rows.find(
      (entry) =>
        wanted.length > 0 &&
        (entry.account?.toLowerCase() === wanted || entry.name?.toLowerCase() === wanted),
    ) ??
    rows.find((entry) => entry.offline !== true) ??
    rows[0]
  if (row === undefined) return null
  const limits = row.limits.filter((limit) => limit.window === FIVE_HOURS || limit.window === WEEK)
  if (limits.length === 0) return null
  const gemini =
    row.agent === 'antigravity' ? limits.filter((limit) => GEMINI_LIMIT.test(limit.name)) : []
  const ordered =
    gemini.length === 0
      ? limits
      : [...gemini, ...limits.filter((limit) => !GEMINI_LIMIT.test(limit.name))]
  const named = new Set(ordered.map((limit) => limit.name)).size > 1
  const windows = ordered.map((limit): RingWindow => ({
    name: named ? limit.name : null,
    span: limit.window === FIVE_HOURS ? 'fiveHour' : 'week',
    usedPercent: Math.min(100, Math.max(0, limit.usedPercent)),
    resetsAt: limit.resetsAt,
  }))
  const ringWindows = gemini.length === 0 ? windows : windows.slice(0, gemini.length)
  const used = Math.max(...ringWindows.map((window) => window.usedPercent))
  return {
    used,
    tone: used >= RING_DANGER_AT ? 'danger' : used >= RING_WARNING_AT ? 'warning' : 'normal',
    windows,
    checkedAt: row.checkedAt,
    refreshing: row.refreshing === true,
  }
}
