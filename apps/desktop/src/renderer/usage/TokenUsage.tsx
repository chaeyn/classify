import * as RadioGroup from '@radix-ui/react-radio-group'
import { useEffect, useState } from 'react'
import {
  tokenUsageCsv,
  USAGE_PERIOD_DAYS,
  type TeamPostUsageRow,
  type UsagePeriodDays,
} from '@chaeyn/classify-protocol'
import { CSV, downloadText } from '../download'
import { formatNumber, useT, type MessageKey } from '../i18n'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature } from '../update/useServerFeature'
import { readFakeTokens, type TokenLoad, type TokenSource } from './tokenFixture'
import {
  costLabel,
  csvFilename,
  groupTokens,
  hitLabel,
  periodSince,
  skippedTotals,
  splitTokens,
  tokenCount,
  totalsOf,
  type TokenLine,
  type TokenTotals,
  type TokenView,
} from './tokens'

const VIEWS: readonly {
  readonly view: TokenView
  readonly label: MessageKey
  readonly column: MessageKey
}[] = [
  { view: 'bot', label: 'usage.tokens.byBot', column: 'usage.tokens.bot' },
  { view: 'model', label: 'usage.tokens.byModel', column: 'usage.tokens.model' },
  { view: 'kind', label: 'usage.tokens.byKind', column: 'usage.tokens.kind' },
]

export function TokenUsageSection({
  source,
  now,
}: {
  source?: TokenSource | null
  now: () => number
}) {
  const t = useT()
  const feature = useServerFeature('usage.tokens')
  const [days, setDays] = useState<UsagePeriodDays>(1)
  const [view, setView] = useState<TokenView>('bot')
  const [read, setRead] = useState<{
    readonly days: UsagePeriodDays
    readonly load: TokenLoad
  } | null>(null)
  const load = read?.days === days ? read.load : null
  const available = (source === undefined ? sourceFromWindow(now) : source) !== null
  const ready = feature.kind === 'ready' && available

  useEffect(() => {
    const active = source === undefined ? sourceFromWindow(now) : source
    if (!ready || !active) return
    let alive = true
    void active.read(periodSince(now(), days)).then((next) => {
      if (alive) setRead({ days, load: next })
    })
    return () => {
      alive = false
    }
  }, [ready, source, now, days])

  if (!available) return null
  const missing =
    feature.kind === 'missing' ? feature.missing : load?.kind === 'missing' ? load.missing : null
  const title = t('usage.tokens.title')
  if (missing) {
    return (
      <section className="usage-tokens" aria-label={title}>
        <h3 className="usage-title">{title}</h3>
        <div className="usage-tokens-card">
          <UpdateNeeded missing={missing} />
        </div>
      </section>
    )
  }
  const usage = load?.kind === 'ok' ? load.usage : null
  const column = VIEWS.find((item) => item.view === view)?.column ?? 'usage.tokens.bot'
  const exportCsv = () => {
    if (usage) downloadText(csvFilename(now(), days), tokenUsageCsv(usage), CSV)
  }
  return (
    <section className="usage-tokens" aria-label={title} data-days={days} data-view={view}>
      <header className="usage-tokens-head">
        <h3 className="usage-title">{title}</h3>
        <div className="usage-controls">
          <RadioGroup.Root
            className="segmented"
            orientation="horizontal"
            aria-label={t('usage.tokens.period')}
            value={String(days)}
            onValueChange={(value) => {
              const next = USAGE_PERIOD_DAYS.find((item) => String(item) === value)
              if (next !== undefined) setDays(next)
            }}
          >
            {USAGE_PERIOD_DAYS.map((item) => (
              <RadioGroup.Item key={item} value={String(item)} className="segment">
                {item === 1 ? t('usage.tokens.today') : t('usage.tokens.days', { count: item })}
              </RadioGroup.Item>
            ))}
          </RadioGroup.Root>
          <RadioGroup.Root
            className="segmented"
            orientation="horizontal"
            aria-label={t('usage.tokens.view')}
            value={view}
            onValueChange={(value) => {
              const next = VIEWS.find((item) => item.view === value)
              if (next) setView(next.view)
            }}
          >
            {VIEWS.map((item) => (
              <RadioGroup.Item key={item.view} value={item.view} className="segment">
                {t(item.label)}
              </RadioGroup.Item>
            ))}
          </RadioGroup.Root>
          <button
            type="button"
            className="usage-export"
            disabled={!usage || usage.rows.length === 0}
            onClick={exportCsv}
          >
            {t('usage.tokens.export')}
          </button>
        </div>
      </header>
      {load === null && <p className="usage-note">{t('usage.tokens.reading')}</p>}
      {load?.kind === 'failed' && (
        <p className="usage-error" role="alert">
          {t('usage.tokens.failed', { error: load.reason })}
        </p>
      )}
      {usage && usage.rows.length === 0 && <p className="usage-note">{t('usage.tokens.empty')}</p>}
      {usage && <SkippedNote usage={usage} />}
      {usage && usage.rows.length > 0 && (
        <TokenTables usage={usage} view={view} column={t(column)} />
      )}
    </section>
  )
}

function SkippedNote({ usage }: { usage: Parameters<typeof skippedTotals>[0] }) {
  const t = useT()
  const { checkIns, routines } = skippedTotals(usage)
  if (checkIns + routines === 0) return null
  return (
    <p className="usage-note" data-testid="usage-skipped">
      {t('usage.tokens.skipped', { checkIns, routines })}
    </p>
  )
}

function TokenTables({
  usage,
  view,
  column,
}: {
  usage: Parameters<typeof splitTokens>[0]
  view: TokenView
  column: string
}) {
  const t = useT()
  const split = splitTokens(usage)
  const totals = totalsOf(usage.rows)
  const cost = totals.costUsd !== null
  const posts = usage.posts ?? []
  return (
    <>
      <Summary totals={totals} />
      {split.chat.length > 0 && (
        <TokenTable
          caption={t('usage.tokens.chat')}
          column={column}
          lines={groupTokens(split.chat, view, t)}
          cost={cost}
        />
      )}
      {split.background.length > 0 && (
        <TokenTable
          caption={t('usage.tokens.background')}
          column={column}
          lines={groupTokens(split.background, view, t)}
          cost={cost}
          background
        />
      )}
      {posts.length > 0 && <TeamPostTable posts={posts} cost={cost} />}
    </>
  )
}

function Summary({ totals }: { totals: TokenTotals }) {
  const t = useT()
  const items: readonly [MessageKey, string | null][] = [
    ['usage.tokens.input', tokenCount(totals.input)],
    ['usage.tokens.output', tokenCount(totals.output)],
    ['usage.tokens.cacheRead', tokenCount(totals.cacheRead)],
    ['usage.tokens.cacheWrite', tokenCount(totals.cacheWrite)],
    ['usage.tokens.hit', hitLabel(totals)],
    ...(totals.costUsd === null
      ? []
      : [['usage.tokens.cost', costLabel(totals.costUsd)] as [MessageKey, string | null]]),
  ]
  return (
    <dl className="usage-tokens-summary" aria-label={t('usage.tokens.summary')}>
      {items.map(([label, value]) => (
        <div key={label} className="usage-tokens-figure">
          <dt>{t(label)}</dt>
          <dd>
            <Figure value={value} />
          </dd>
        </div>
      ))}
    </dl>
  )
}

function TokenTable({
  caption,
  column,
  lines,
  cost,
  background = false,
}: {
  caption: string
  column: string
  lines: readonly TokenLine[]
  cost: boolean
  background?: boolean
}) {
  const t = useT()
  const heads: readonly MessageKey[] = [
    'usage.tokens.calls',
    'usage.tokens.input',
    'usage.tokens.output',
    'usage.tokens.cacheRead',
    'usage.tokens.cacheWrite',
    'usage.tokens.hit',
    ...(cost ? (['usage.tokens.cost'] as const) : []),
  ]
  return (
    <div className="usage-tokens-card" data-background={background ? 'true' : undefined}>
      <table className="usage-tokens-table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{column}</th>
            {heads.map((head) => (
              <th key={head} scope="col">
                {t(head)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.key}>
              <th scope="row" title={line.label}>
                {line.label}
              </th>
              <td>{formatNumber(line.calls)}</td>
              <td>
                <Figure value={tokenCount(line.input)} />
              </td>
              <td>
                <Figure value={tokenCount(line.output)} />
              </td>
              <td>
                <Figure value={tokenCount(line.cacheRead)} />
              </td>
              <td>
                <Figure value={tokenCount(line.cacheWrite)} />
              </td>
              <td>
                <Figure value={hitLabel(line)} />
              </td>
              {cost && (
                <td>
                  <Figure value={costLabel(line.costUsd)} />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function TeamPostTable({ posts, cost }: { posts: readonly TeamPostUsageRow[]; cost: boolean }) {
  const t = useT()
  const heads: readonly MessageKey[] = [
    'usage.tokens.turns',
    'usage.tokens.calls',
    'usage.tokens.input',
    'usage.tokens.output',
    'usage.tokens.cacheRead',
    'usage.tokens.cacheWrite',
    'usage.tokens.hit',
    ...(cost ? (['usage.tokens.cost'] as const) : []),
  ]
  return (
    <div className="usage-tokens-card">
      <table className="usage-tokens-table">
        <caption>{t('usage.tokens.teamPosts')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('usage.tokens.post')}</th>
            {heads.map((head) => (
              <th key={head} scope="col">
                {t(head)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {posts.map((post) => (
            <tr key={post.post}>
              <th scope="row" title={post.text}>
                {post.text.length > 0 ? post.text : post.post}
              </th>
              <td>{formatNumber(post.turns)}</td>
              <td>{formatNumber(post.calls)}</td>
              <td>
                <Figure value={tokenCount(post.input)} />
              </td>
              <td>
                <Figure value={tokenCount(post.output)} />
              </td>
              <td>
                <Figure value={tokenCount(post.cacheRead)} />
              </td>
              <td>
                <Figure value={tokenCount(post.cacheWrite)} />
              </td>
              <td>
                <Figure value={hitLabel(post)} />
              </td>
              {cost && (
                <td>
                  <Figure value={costLabel(post.costUsd)} />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Figure({ value }: { value: string | null }) {
  const t = useT()
  if (value !== null) return <>{value}</>
  return (
    <span
      className="usage-tokens-unknown"
      title={t('usage.tokens.notReported')}
      aria-label={t('usage.tokens.notReported')}
    >
      —
    </span>
  )
}

function sourceFromWindow(now: () => number): TokenSource | null {
  const fake = readFakeTokens(window.location.search, now)
  if (fake) return fake
  const usage = window.classify?.usage
  if (!usage) return null
  return {
    async read(since) {
      try {
        const result = await usage.tokens(since)
        return result.ok
          ? { kind: 'ok', usage: result.usage }
          : { kind: 'failed', reason: result.reason }
      } catch {
        return { kind: 'failed', reason: "Couldn't read usage" }
      }
    },
  }
}
