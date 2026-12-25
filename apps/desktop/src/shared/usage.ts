import type { TokenUsage, UsageAgentName } from '@chaeyn/classify-protocol'

export const USAGE_CHANNEL = 'usage:list'
export const USAGE_EVENT_CHANNEL = 'usage:changed'
export const USAGE_TOKENS_CHANNEL = 'usage:tokens'

export type { UsageAgentName }

export type UsageLimitView = {
  readonly name: string
  readonly usedPercent: number
  readonly resetsAt: string | null
  readonly window: number | null
}

export type UsageAgentView = {
  readonly agent: UsageAgentName
  readonly device: string
  readonly devices?: readonly string[]
  readonly account?: string
  readonly name?: string
  readonly unlisted?: boolean
  readonly offline?: boolean
  readonly refreshing?: boolean
  readonly plan: string | null
  readonly limits: readonly UsageLimitView[]
  readonly unknown: string | null
  readonly checkedAt: string
}

export type UsageListView = {
  readonly agents: readonly UsageAgentView[]
  readonly checkedAt: string
}

export type UsageListResult =
  | { readonly ok: true; readonly list: UsageListView }
  | { readonly ok: false; readonly reason: string }

export type TokenUsageBucket = {
  readonly from: string
  readonly to: string
  readonly input: number
  readonly output: number
  readonly cacheInput: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly costUsd: number | null
}

export type TokenUsageWithBuckets = TokenUsage & {
  readonly buckets?: readonly TokenUsageBucket[]
}

export type TokenUsageResult =
  | { readonly ok: true; readonly usage: TokenUsage }
  | { readonly ok: false; readonly reason: string }

export type UsageApi = {
  list(refresh: boolean): Promise<UsageListResult>
  onList(listener: (list: UsageListView) => void): () => void
  tokens(since: string): Promise<TokenUsageResult>
}
