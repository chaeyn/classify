import * as RadioGroup from '@radix-ui/react-radio-group'
import { useEffect, useMemo, useState } from 'react'
import { USAGE_PERIOD_DAYS, type UsagePeriodDays } from '@chaeyn/classify-protocol'
import { currentLocale } from '../../shared/i18n'
import type { TokenUsageResult, UsageApi } from '../../shared/usage'
import { Icon } from '../assistant/icons'
import { useT, type MessageKey } from '../i18n'
import { useServerFeature } from '../update/useServerFeature'
import { readFakeTokens } from '../usage/tokenFixture'
import { costLabel, periodSince, tokenCount } from '../usage/tokens'
import {
  botWorkerSplit,
  chartSeries,
  topUsageSources,
  usageBuckets,
  usageMetricValue,
  usageTotals,
  type UsageMetric,
} from './model'

const PERIOD_KEY = {
  1: 'home.usage.period1',
  3: 'home.usage.period3',
  7: 'home.usage.period7',
  30: 'home.usage.period30',
} as const

const METRICS: readonly { readonly value: UsageMetric; readonly key: MessageKey }[] = [
  { value: 'total', key: 'home.usage.metricTotal' },
  { value: 'input', key: 'home.usage.metricInput' },
  { value: 'output', key: 'home.usage.metricOutput' },
]

function defaultNow(): number {
  return Date.now()
}

function windowUsageApi(now: () => number): UsageApi | null {
  const fake = readFakeTokens(window.location.search, now)
  if (fake) {
    return {
      list: async () => ({
        ok: true as const,
        list: { agents: [], checkedAt: new Date(now()).toISOString() },
      }),
      onList: () => () => undefined,
      tokens: async (since) => {
        const load = await fake.read(since)
        if (load.kind === 'ok') return { ok: true as const, usage: load.usage }
        return {
          ok: false as const,
          reason: load.kind === 'failed' ? load.reason : 'missing',
        }
      },
    }
  }
  return (window as { classify?: { usage?: UsageApi } }).classify?.usage ?? null
}

function bucketRange(from: string, to: string): string {
  const start = new Date(from)
  const end = new Date(to)
  if (Number.isNaN(start.getTime())) return ''
  if (Number.isNaN(end.getTime())) return from
  const sameDay = start.toDateString() === end.toDateString()
  if (sameDay) {
    const format = new Intl.DateTimeFormat(currentLocale(), { hour: '2-digit', minute: '2-digit' })
    return `${format.format(start)}–${format.format(end)}`
  }
  const format = new Intl.DateTimeFormat(currentLocale(), { month: 'short', day: 'numeric' })
  return format.format(start)
}

export function UsageCard({
  onOpenDetails,
  source,
  now = defaultNow,
}: {
  readonly onOpenDetails: () => void
  readonly source?: UsageApi | null
  readonly now?: () => number
}) {
  const t = useT()
  const feature = useServerFeature('usage.tokens')
  const api = useMemo(() => (source === undefined ? windowUsageApi(now) : source), [source, now])
  const ready = feature.kind === 'ready' && api !== null
  const [days, setDays] = useState<UsagePeriodDays>(1)
  const [metric, setMetric] = useState<UsageMetric>('total')
  const [read, setRead] = useState<{
    readonly days: UsagePeriodDays
    readonly load: TokenUsageResult
  } | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [activeBar, setActiveBar] = useState<number | null>(null)

  useEffect(() => {
    if (!ready || !api) return
    let alive = true
    void api.tokens(periodSince(now(), days)).then(
      (result) => {
        if (!alive) return
        setRead({ days, load: result })
      },
      () => {
        if (!alive) return
        setRead({ days, load: { ok: false, reason: 'failed' } })
      },
    )
    return () => {
      alive = false
    }
  }, [api, days, now, ready, reloadToken])

  if (feature.kind === 'missing' || api === null) return null

  const load = read?.days === days ? read.load : null
  const usage = load?.ok ? load.usage : null
  const totals = usage ? usageTotals(usage) : null
  const buckets = usage ? usageBuckets(usage) : null
  const series = buckets ? chartSeries(buckets, metric) : []
  const maxBar = Math.max(1, ...series.map((bucket) => bucket.value))
  const split = usage ? botWorkerSplit(usage.rows) : null
  const sources = usage
    ? topUsageSources(usage.rows, metric, {
        worker: t('home.usage.worker'),
        unknownBot: t('usage.tokens.noBot'),
      })
    : []
  const tokens = totals ? (tokenCount(usageMetricValue(totals, metric)) ?? '0') : '0'
  const totalCost = totals ? (costLabel(totals.costUsd) ?? '$0.00') : '$0.00'
  const costBasis = split ? (split.bots.costUsd ?? 0) + (split.workers.costUsd ?? 0) : 0
  const tokenBasis = split ? split.bots.tokens + split.workers.tokens : 0
  const basis = costBasis > 0 ? costBasis : tokenBasis
  const botBasis = split ? (costBasis > 0 ? (split.bots.costUsd ?? 0) : split.bots.tokens) : 0
  const botShare = basis > 0 ? Math.round((botBasis / basis) * 100) : 0
  const workerShare = basis > 0 ? 100 - botShare : 0

  const splitLabel = (label: string, tokensIn: number, share: number): string =>
    t('home.usage.splitTooltip', {
      label,
      tokens: tokenCount(tokensIn) ?? '0',
      share: `${share}%`,
    })

  return (
    <section className="home-card home-card-usage" aria-label={t('home.usage.title')}>
      <header className="home-card-head">
        <h3 className="home-card-title">
          <Icon name="usage" size={14} />
          {t('home.usage.title')}
        </h3>
        <button type="button" className="home-link-button" onClick={onOpenDetails}>
          {t('home.usage.details')}
        </button>
      </header>

      <div className="home-usage-period">
        <RadioGroup.Root
          className="home-segmented"
          orientation="horizontal"
          aria-label={t('home.usage.period')}
          value={String(days)}
          onValueChange={(value) => {
            const next = USAGE_PERIOD_DAYS.find((item) => String(item) === value)
            if (next !== undefined) setDays(next)
          }}
        >
          {USAGE_PERIOD_DAYS.map((item) => (
            <RadioGroup.Item key={item} value={String(item)} className="home-segment">
              {t(PERIOD_KEY[item])}
            </RadioGroup.Item>
          ))}
        </RadioGroup.Root>
      </div>

      {load === null ? (
        <p className="home-empty-text" role="status">
          {t('home.usage.loading')}
        </p>
      ) : !load.ok ? (
        <div className="home-preparing">
          <span className="home-preparing-body">{t('home.usage.failed')}</span>
          <button
            type="button"
            className="home-link-button"
            onClick={() => {
              setRead(null)
              setReloadToken((value) => value + 1)
            }}
          >
            {t('home.hero.retry')}
          </button>
        </div>
      ) : (
        <>
          <div className="home-usage-headline">
            <span className="home-usage-cost">{totalCost}</span>
            <span className="home-usage-tokens">{t('home.usage.tokens', { tokens })}</span>
            <RadioGroup.Root
              className="home-segmented home-segmented-small"
              orientation="horizontal"
              aria-label={t('home.usage.metric')}
              value={metric}
              onValueChange={(value) => {
                if (value === 'total' || value === 'input' || value === 'output') {
                  setMetric(value)
                }
              }}
            >
              {METRICS.map((item) => (
                <RadioGroup.Item key={item.value} value={item.value} className="home-segment">
                  {t(item.key)}
                </RadioGroup.Item>
              ))}
            </RadioGroup.Root>
          </div>
          {totals && (
            <p className="home-usage-breakdown">
              {t('home.usage.breakdown', {
                input: tokenCount(totals.input) ?? '0',
                cache: tokenCount(totals.cache) ?? '0',
                output: tokenCount(totals.output) ?? '0',
              })}
            </p>
          )}

          {series.length > 0 && (
            <div className="home-usage-chart" role="img" aria-label={t('home.usage.chartLabel')}>
              {activeBar !== null && series[activeBar] && (
                <div className="home-usage-tooltip" role="tooltip">
                  {t('home.usage.bucketTooltip', {
                    range: bucketRange(series[activeBar].from, series[activeBar].to),
                    tokens: tokenCount(series[activeBar].tokens) ?? '0',
                    cost: costLabel(series[activeBar].costUsd) ?? '$0.00',
                  })}
                </div>
              )}
              <div className="home-usage-bars">
                {series.map((bucket, index) => {
                  const height = bucket.value > 0 ? Math.max(4, (bucket.value / maxBar) * 100) : 2
                  return (
                    <button
                      key={`${bucket.from}:${index}`}
                      type="button"
                      className="home-usage-bar"
                      data-active={activeBar === index || undefined}
                      aria-label={t('home.usage.bucketTooltip', {
                        range: bucketRange(bucket.from, bucket.to),
                        tokens: tokenCount(bucket.tokens) ?? '0',
                        cost: costLabel(bucket.costUsd) ?? '$0.00',
                      })}
                      onMouseEnter={() => setActiveBar(index)}
                      onMouseLeave={() =>
                        setActiveBar((current) => (current === index ? null : current))
                      }
                      onFocus={() => setActiveBar(index)}
                      onBlur={() => setActiveBar((current) => (current === index ? null : current))}
                    >
                      <span
                        className="home-usage-bar-fill"
                        style={{ height: `${height}%` }}
                        aria-hidden="true"
                      />
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {split && (
            <div className="home-usage-split">
              <div className="home-usage-split-bar" aria-hidden="true">
                <span className="home-usage-split-bot" style={{ width: `${botShare}%` }} />
                <span className="home-usage-split-worker" style={{ width: `${workerShare}%` }} />
              </div>
              <div className="home-usage-split-labels">
                <span
                  className="home-usage-split-label"
                  title={splitLabel(t('home.usage.bots'), split.bots.tokens, botShare)}
                >
                  <span>{t('home.usage.bots')}</span>
                  <span className="home-usage-split-amount">
                    {costLabel(split.bots.costUsd) ?? '$0.00'}
                  </span>
                </span>
                <span
                  className="home-usage-split-label"
                  title={splitLabel(t('home.usage.worker'), split.workers.tokens, workerShare)}
                >
                  <span>{t('home.usage.worker')}</span>
                  <span className="home-usage-split-amount">
                    {costLabel(split.workers.costUsd) ?? '$0.00'}
                  </span>
                </span>
              </div>
            </div>
          )}

          {sources.length > 0 && (
            <p className="home-usage-sources">
              <span className="home-usage-sources-label">{t('home.usage.top')}</span>
              {sources.map((item) => (
                <span key={item.key} className="home-usage-source">
                  <span>{item.label}</span>
                  <span className="home-usage-source-cost">
                    {costLabel(item.costUsd) ?? '$0.00'}
                  </span>
                </span>
              ))}
            </p>
          )}
        </>
      )}
    </section>
  )
}
