import type { FeatureMissing, TokenUsage, TokenUsageRow } from '@chaeyn/classify-protocol'
import { isFake } from '../assistant/demoMode'

export type TokenLoad =
  | { readonly kind: 'ok'; readonly usage: TokenUsage }
  | { readonly kind: 'failed'; readonly reason: string }
  | { readonly kind: 'missing'; readonly missing: FeatureMissing }

export type TokenSource = {
  read(since: string): Promise<TokenLoad>
}

const DAY = 24 * 60 * 60 * 1000

type Seed = Omit<TokenUsageRow, 'cacheInput'> & { readonly cached: boolean }

const SEEDS: readonly Seed[] = [
  {
    bot: 'chief',
    botName: 'Chief',
    model: 'claude-sonnet-4-6',
    kind: 'chat',
    calls: 42,
    input: 1_840_000,
    output: 31_200,
    cacheRead: 1_702_000,
    cacheWrite: 64_000,
    costUsd: null,
    cached: true,
  },
  {
    bot: 'chief',
    botName: 'Chief',
    model: 'claude-sonnet-4-6',
    kind: 'routine',
    calls: 6,
    input: 212_000,
    output: 4_800,
    cacheRead: 170_000,
    cacheWrite: 21_000,
    costUsd: null,
    cached: true,
  },
  {
    bot: 'scout',
    botName: 'Scout',
    model: 'gpt-5.5',
    kind: 'chat',
    calls: 18,
    input: 420_000,
    output: 9_600,
    cacheRead: 351_000,
    cacheWrite: null,
    costUsd: null,
    cached: true,
  },
  {
    bot: 'scout',
    botName: 'Scout',
    model: 'gpt-5.5',
    kind: 'check-in',
    calls: 3,
    input: 38_000,
    output: 900,
    cacheRead: 30_100,
    cacheWrite: null,
    costUsd: null,
    cached: true,
  },
  {
    bot: 'builder',
    botName: 'Builder',
    model: 'claude-opus-4-7',
    kind: 'worker',
    calls: 4,
    input: 960_000,
    output: 52_000,
    cacheRead: 880_000,
    cacheWrite: 41_000,
    costUsd: 3.42,
    cached: true,
  },
  {
    bot: 'chief',
    botName: 'Chief',
    model: 'claude-haiku-4-5',
    kind: 'compaction',
    calls: 2,
    input: 96_000,
    output: 2_000,
    cacheRead: 0,
    cacheWrite: 0,
    costUsd: null,
    cached: true,
  },
  {
    bot: 'chief',
    botName: 'Chief',
    model: 'claude-haiku-4-5',
    kind: 'routing',
    calls: 9,
    input: 27_000,
    output: 1_400,
    cacheRead: null,
    cacheWrite: null,
    costUsd: null,
    cached: false,
  },
  {
    bot: 'scout',
    botName: 'Scout',
    model: 'gpt-5.5-mini',
    kind: 'permission-review',
    calls: 2,
    input: 14_000,
    output: 120,
    cacheRead: null,
    cacheWrite: null,
    costUsd: null,
    cached: false,
  },
  {
    bot: 'chief',
    botName: 'Chief',
    model: 'claude-haiku-4-5',
    kind: 'soul',
    calls: 1,
    input: 8_000,
    output: 600,
    cacheRead: 0,
    cacheWrite: 0,
    costUsd: null,
    cached: true,
  },
]

function previewBuckets(since: string, now: number): NonNullable<TokenUsage['buckets']> {
  const start = Date.parse(since)
  if (!Number.isFinite(start) || start >= now) return []
  const span = now - start
  const step = span <= 2 * DAY ? 4 * 60 * 60 * 1000 : DAY
  const count = Math.min(31, Math.max(1, Math.ceil(span / step)))
  return Array.from({ length: count }, (_, index) => {
    const from = start + index * step
    const to = Math.min(now, from + step)
    const share = (to - from) / DAY
    const wave = 0.4 + ((index * 7) % 10) / 10
    const input = Math.round(3_600_000 * share * wave)
    const output = Math.round(80_000 * share * wave)
    return {
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      input,
      output,
      cacheInput: 0,
      cacheRead: Math.round(input * 0.8),
      cacheWrite: Math.round(input * 0.05),
      costUsd: Math.round((input / 1_000_000) * 2.5 * 100) / 100,
    }
  })
}

function previewTokenUsage(since: string, now: number): TokenUsage {
  const days = Math.max(1, Math.round((now - Date.parse(since)) / DAY))
  const scale = (value: number) => Math.round(value * days)
  const scaleNull = (value: number | null) => (value === null ? null : scale(value))
  return {
    since,
    until: new Date(now).toISOString(),
    posts: [
      {
        post: 'post-1',
        conversation: 'team-1',
        text: '@Chief ship the usage table',
        turns: scale(2),
        calls: scale(3),
        input: scale(12_000),
        output: scale(400),
        cacheRead: scale(10_000),
        cacheWrite: scale(0),
        cacheInput: scale(12_000),
        costUsd: null,
      },
    ],
    rows: SEEDS.map(({ cached, ...seed }) => ({
      ...seed,
      calls: scale(seed.calls),
      input: scale(seed.input),
      output: scale(seed.output),
      cacheRead: scaleNull(seed.cacheRead),
      cacheWrite: scaleNull(seed.cacheWrite),
      cacheInput: cached ? scale(seed.input) : 0,
      costUsd: seed.costUsd === null ? null : Math.round(seed.costUsd * days * 100) / 100,
    })),
    buckets: previewBuckets(since, now),
  }
}

export function readFakeTokens(search: string, now: () => number): TokenSource | null {
  const params = new URLSearchParams(search)
  if (!isFake(params.get('fake'))) return null
  const variant = params.get('fakeTokens')
  return {
    read: async (since) => {
      if (variant === 'outdated')
        return { kind: 'missing', missing: { side: 'server', feature: 'usage.tokens' } }
      if (variant === 'error') return { kind: 'failed', reason: 'Classify Server is not connected' }
      const usage = previewTokenUsage(since, now())
      return {
        kind: 'ok',
        usage: variant === 'empty' ? { ...usage, rows: [], buckets: [] } : usage,
      }
    },
  }
}
