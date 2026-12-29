import {
  cacheHitRate,
  isBackgroundUsage,
  usagePeriodStart,
  type TokenUsage,
  type TokenUsageRow,
  type UsageKind,
  type UsagePeriodDays,
} from '@chaeyn/classify-protocol'
import { formatNumber, type MessageKey, type T } from '../i18n'

export type TokenView = 'bot' | 'model' | 'kind'

export type TokenTotals = Pick<
  TokenUsageRow,
  'calls' | 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'cacheInput' | 'costUsd'
>

export type TokenLine = TokenTotals & { readonly key: string; readonly label: string }

const KIND_LABEL: Record<UsageKind, MessageKey> = {
  chat: 'usage.tokens.kind.chat',
  routine: 'usage.tokens.kind.routine',
  'check-in': 'usage.tokens.kind.checkIn',
  worker: 'usage.tokens.kind.worker',
  compaction: 'usage.tokens.kind.compaction',
  routing: 'usage.tokens.kind.routing',
  'permission-review': 'usage.tokens.kind.permissionReview',
  soul: 'usage.tokens.kind.soul',
  'catch-up': 'usage.tokens.kind.catchUp',
  'skill-loop': 'usage.tokens.kind.skillLoop',
  'vault-tidy': 'usage.tokens.kind.vaultTidy',
  designer: 'usage.tokens.kind.designer',
  'reply-suggest': 'usage.tokens.kind.replySuggest',
  'reply-style': 'usage.tokens.kind.replyStyle',
  'memory-consolidate': 'usage.tokens.kind.memoryConsolidate',
}

const EMPTY: TokenTotals = {
  calls: 0,
  input: 0,
  output: 0,
  cacheRead: null,
  cacheWrite: null,
  cacheInput: 0,
  costUsd: null,
}

function addNullable(left: number | null, right: number | null): number | null {
  if (left === null) return right
  return right === null ? left : left + right
}

function add(total: TokenTotals, row: TokenTotals): TokenTotals {
  return {
    calls: total.calls + row.calls,
    input: total.input + row.input,
    output: total.output + row.output,
    cacheRead: addNullable(total.cacheRead, row.cacheRead),
    cacheWrite: addNullable(total.cacheWrite, row.cacheWrite),
    cacheInput: total.cacheInput + row.cacheInput,
    costUsd: addNullable(total.costUsd, row.costUsd),
  }
}

export function totalsOf(rows: readonly TokenTotals[]): TokenTotals {
  return rows.reduce(add, EMPTY)
}

export function splitTokens(usage: TokenUsage): {
  readonly chat: readonly TokenUsageRow[]
  readonly background: readonly TokenUsageRow[]
} {
  return {
    chat: usage.rows.filter((row) => !isBackgroundUsage(row.kind)),
    background: usage.rows.filter((row) => isBackgroundUsage(row.kind)),
  }
}

function keyOf(row: TokenUsageRow, view: TokenView): string {
  if (view === 'bot') return row.bot ?? ''
  if (view === 'model') return row.model ?? ''
  return row.kind
}

function labelOf(row: TokenUsageRow, view: TokenView, t: T): string {
  if (view === 'bot') return row.botName ?? row.bot ?? t('usage.tokens.noBot')
  if (view === 'model') return row.model ?? t('usage.tokens.defaultModel')
  return t(KIND_LABEL[row.kind])
}

export function groupTokens(rows: readonly TokenUsageRow[], view: TokenView, t: T): TokenLine[] {
  const lines = new Map<string, TokenLine>()
  for (const row of rows) {
    const key = keyOf(row, view)
    const before = lines.get(key)
    lines.set(key, {
      ...add(before ?? EMPTY, row),
      key,
      label: before?.label ?? labelOf(row, view, t),
    })
  }
  return [...lines.values()].sort(
    (left, right) =>
      right.input + right.output - (left.input + left.output) ||
      left.label.localeCompare(right.label),
  )
}

export function tokenCount(value: number | null): string | null {
  if (value === null) return null
  return formatNumber(value, { notation: 'compact', maximumFractionDigits: 1 })
}

export function hitLabel(totals: Pick<TokenTotals, 'cacheRead' | 'cacheInput'>): string | null {
  const hit = cacheHitRate(totals)
  return hit === null ? null : formatNumber(hit, { style: 'percent', maximumFractionDigits: 0 })
}

export function costLabel(value: number | null): string | null {
  if (value === null) return null
  return formatNumber(value, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: value < 1 ? 4 : 2,
  })
}

export function periodSince(now: number, days: UsagePeriodDays): string {
  return usagePeriodStart(new Date(now), days).toISOString()
}

export function csvFilename(now: number, days: UsagePeriodDays): string {
  const start = usagePeriodStart(new Date(now), days)
  const day = [
    String(start.getFullYear()),
    String(start.getMonth() + 1).padStart(2, '0'),
    String(start.getDate()).padStart(2, '0'),
  ].join('-')
  return `classify-usage-${day}-${String(days)}d.csv`
}

export function skippedTotals(usage: TokenUsage): {
  readonly checkIns: number
  readonly routines: number
} {
  const skipped = usage.skipped ?? []
  const of = (kind: 'check-in' | 'routine') =>
    skipped.filter((row) => row.kind === kind).reduce((sum, row) => sum + row.calls, 0)
  return { checkIns: of('check-in'), routines: of('routine') }
}
