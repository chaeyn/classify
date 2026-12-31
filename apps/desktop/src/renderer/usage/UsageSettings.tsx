import * as RadioGroup from '@radix-ui/react-radio-group'
import { useEffect, useRef, useState } from 'react'
import type { WebSearchProvider } from '@chaeyn/classify-protocol'
import type {
  UsageAgentName,
  UsageAgentView,
  UsageLimitView,
  UsageListView,
} from '../../shared/usage'
import { Icon } from '../assistant/icons'
import { providerMarkId } from '../assistant/provider-mark-paths'
import { ProviderMark } from '../assistant/provider-marks'
import { requestOpenSettings } from '../assistant/settingsNav'
import { IconButton } from '../assistant/ui'
import { t, useT, type MessageKey } from '../i18n'
import { useServerFeature } from '../update/useServerFeature'
import { WEB_SEARCH_NAMES, WEB_SEARCH_WARN_AT, type WebSearchApi } from '../../shared/websearch'
import { webSearchApi } from '../websearch/client'
import { monthLine, todayLine, warningLine } from '../websearch/present'
import { readFakeUsage, type UsageLoad } from './fixture'
import {
  AGENT_LABEL,
  WARNING_AT,
  barLabel,
  groupSeats,
  limitCaption,
  offlineLabel,
  resetsIn,
  roundPercent,
  seatDevices,
  seatName,
  seatWhere,
  sortAgents,
  topLimit,
  updatedLabel,
  type UsageSort,
} from './present'
import { TokenUsageSection } from './TokenUsage'
import './usage.css'

export type UsageSource = {
  list(refresh: boolean): Promise<UsageLoad>
  watch?(listener: (list: UsageListView) => void): () => void
}

type UsageSettingsProps = {
  source?: UsageSource | null
  now?: () => number
  onManageAccounts?: () => void
}

const SORT_LABEL: Record<UsageSort, MessageKey> = {
  used: 'usage.accounts.used',
  resets: 'usage.accounts.resets',
  name: 'usage.accounts.name',
}

const NEXT_SORT: Record<UsageSort, UsageSort> = {
  used: 'name',
  name: 'resets',
  resets: 'used',
}

export function UsageSettings({ source, now = Date.now, onManageAccounts }: UsageSettingsProps) {
  const t = useT()
  const [fetched, setFetched] = useState<UsageLoad | null>(null)
  const [view, setView] = useState<'detailed' | 'compact'>('detailed')
  const [sort, setSort] = useState<UsageSort>('used')
  const [openAgent, setOpenAgent] = useState<UsageAgentName | null>(null)
  const token = useRef(0)

  useEffect(() => {
    if (source === undefined && readFakeUsage(window.location.search, now()) !== null) return
    const active = source === undefined ? sourceFromWindow() : source
    if (!active) return
    const mine = ++token.current
    let alive = true
    void active.list(false).then((next) => {
      if (alive && mine === token.current) setFetched(next)
    })
    const stop = active.watch?.((list) => {
      if (alive) setFetched({ ok: true, list })
    })
    return () => {
      alive = false
      stop?.()
    }
  }, [source, now])

  async function reload(refresh: boolean) {
    const mine = ++token.current
    const active = source === undefined ? sourceFromWindow() : source
    if (!active) {
      const fake = source === undefined ? readFakeUsage(window.location.search, now()) : null
      if (fake?.ok && refresh && mine === token.current) {
        setFetched({
          ok: true,
          list: { ...fake.list, checkedAt: new Date(now()).toISOString() },
        })
        return
      }
      if (mine === token.current) setFetched(fake)
      return
    }
    const next = await active.list(refresh)
    if (mine === token.current) setFetched(next)
  }

  function manage() {
    if (onManageAccounts) onManageAccounts()
    else requestOpenSettings('account')
  }

  const clock = now()
  const preview = source === undefined ? readFakeUsage(window.location.search, now()) : null
  const connected = source === undefined ? sourceFromWindow() : source
  const load =
    fetched ??
    preview ??
    (connected ? null : { ok: false as const, reason: t('usage.accounts.offline') })
  const failed = load !== null && !load.ok
  const list = load?.ok ? load.list : null
  const opened = list?.agents.filter((agent) => agent.agent === openAgent) ?? []
  const mode = opened.length > 0 ? 'detail' : failed ? 'error' : list ? view : 'loading'

  return (
    <section className="usage-panel" data-view={mode} aria-label={t('usage.accounts.title')}>
      {opened.length > 0 ? (
        <AgentDetail
          seats={opened}
          clock={clock}
          onBack={() => setOpenAgent(null)}
          onAdd={manage}
        />
      ) : (
        <>
          <header className="usage-head">
            <div className="usage-title-block">
              <h3 className="usage-title">{t('usage.accounts.all')}</h3>
              {list && (
                <p className="usage-checked" data-checked={list.checkedAt}>
                  {updatedLabel(list.checkedAt, clock)}
                </p>
              )}
            </div>
            <div className="usage-controls">
              <IconButton
                label={t('usage.accounts.refresh')}
                icon="retry"
                iconSize={16}
                size="sm"
                onClick={() => void reload(true)}
              />
              <button
                type="button"
                className="usage-sort"
                aria-label={t('usage.accounts.sort', { name: t(SORT_LABEL[sort]) })}
                onClick={() => setSort((current) => NEXT_SORT[current])}
              >
                {t(SORT_LABEL[sort])} ⇅
              </button>
              <RadioGroup.Root
                className="segmented"
                orientation="horizontal"
                aria-label={t('usage.accounts.detail')}
                value={view}
                onValueChange={(value) => {
                  if (value === 'compact' || value === 'detailed') setView(value)
                }}
              >
                <RadioGroup.Item value="detailed" className="segment">
                  {t('usage.accounts.detailed')}
                </RadioGroup.Item>
                <RadioGroup.Item value="compact" className="segment">
                  {t('usage.accounts.compact')}
                </RadioGroup.Item>
              </RadioGroup.Root>
            </div>
          </header>
          <div className="usage-scroll">
            {failed && (
              <p className="usage-error" role="alert">
                {load.reason}
              </p>
            )}
            {!load && <p className="usage-note">{t('usage.accounts.loading')}</p>}
            {list && (
              <div className="usage-body">
                {groupSeats(sortAgents(list.agents, sort, clock)).map((group) => (
                  <div
                    key={group.agent}
                    className="usage-group"
                    role="group"
                    aria-label={AGENT_LABEL[group.agent]}
                    data-seats={group.seats.length}
                  >
                    {group.seats.map((seat, index) => (
                      <AgentRow
                        key={`${seat.agent}-${index}`}
                        agent={seat}
                        clock={clock}
                        view={view}
                        shared={group.seats.length > 1}
                        continued={index > 0}
                        onOpen={() => setOpenAgent(seat.agent)}
                      />
                    ))}
                  </div>
                ))}
              </div>
            )}
            <TokenUsageSection now={now} />
            <WebSearchUsage />
          </div>
        </>
      )}
    </section>
  )
}

function WebSearchUsage() {
  const feature = useServerFeature('websearch.get')
  const api = feature.kind === 'ready' ? webSearchApi() : null
  return api ? <WebSearchUsageBlock api={api} /> : null
}

function WebSearchUsageBlock({ api }: { api: WebSearchApi }) {
  const t = useT()
  const [providers, setProviders] = useState<readonly WebSearchProvider[]>([])
  useEffect(() => {
    let live = true
    void api.get().then((result) => {
      if (live && result.ok) setProviders(result.value.providers)
    })
    return () => {
      live = false
    }
  }, [api])
  if (providers.length === 0) return null
  return (
    <section className="usage-websearch" aria-label={t('websearch.usage.title')}>
      <h3 className="usage-title">{t('websearch.usage.title')}</h3>
      <div className="usage-body">
        {providers.map((provider) => {
          const name = WEB_SEARCH_NAMES[provider.provider]
          const warning = warningLine(provider, t)
          const limits = [
            { text: monthLine(provider, t), used: provider.month, limit: provider.free },
            { text: todayLine(provider, t), used: provider.today, limit: provider.dailyCap },
          ]
          return (
            <div
              key={provider.provider}
              className="usage-websearch-row"
              role="group"
              aria-label={name}
              data-provider={provider.provider}
              data-warn={warning ? 'true' : undefined}
            >
              <span className="usage-name">{name}</span>
              {limits.map(({ text, used, limit }) =>
                text === null ? null : (
                  <span key={text} className="usage-line">
                    <span className="usage-device">{text}</span>
                    {limit !== null && (
                      <UsageMeter
                        name={`${name}: ${text}`}
                        percent={Math.min(100, Math.round((used / limit) * 100))}
                        warn={used / limit >= WEB_SEARCH_WARN_AT}
                        inline
                      />
                    )}
                  </span>
                ),
              )}
              {warning && (
                <span className="status-line usage-websearch-warning">
                  <span className="status-line-dot" aria-hidden="true" />
                  <span>{warning}</span>
                </span>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

function AgentRow({
  agent,
  clock,
  view,
  shared,
  continued,
  onOpen,
}: {
  agent: UsageAgentView
  clock: number
  view: 'detailed' | 'compact'
  shared: boolean
  continued: boolean
  onOpen: () => void
}) {
  const name = seatName(agent)
  const blocked = agent.unknown !== null || agent.limits.length === 0
  const top = topLimit(agent)
  const topPercent = top ? roundPercent(top.usedPercent) : null
  const away = offlineLabel(agent, clock)
  const reset = !blocked && !away && view === 'detailed' ? resetsIn(agent.limits, clock) : null
  return (
    <button
      type="button"
      className="usage-row"
      data-agent={agent.agent}
      data-continued={continued ? 'true' : undefined}
      data-offline={agent.offline ? 'true' : undefined}
      aria-label={
        shared
          ? t('usage.accounts.on', { name, device: seatDevices(agent) })
          : t('usage.accounts.of', { name })
      }
      onClick={onOpen}
    >
      <span className="usage-line">
        {continued ? (
          <span className="usage-mark" aria-hidden="true" />
        ) : (
          <AgentMark agent={agent.agent} />
        )}
        <span className="usage-id">
          <span className="usage-name">{name}</span>
          {agent.plan && (
            <>
              <span className="usage-sep">{'\u00a0·\u00a0'}</span>
              <span className="usage-plan">{agent.plan}</span>
            </>
          )}
          {agent.unlisted && <span className="usage-badge">{t('usage.accounts.unlisted')}</span>}
        </span>
        <span className="usage-device">{seatWhere(agent)}</span>
        {away && <span className="usage-reset">{away}</span>}
        {reset && <span className="usage-reset">{reset}</span>}
        {blocked && <span className="usage-note">{blockedNote(agent)}</span>}
        {agent.refreshing && !blocked && (
          <span className="usage-refreshing">{t('usage.accounts.refreshing')}</span>
        )}
        {!blocked && view === 'compact' && top && topPercent !== null && (
          <>
            <span className="usage-callout">
              {barLabel(top, agent.limits)} {topPercent}%
            </span>
            <UsageMeter
              name={barLabel(top, agent.limits)}
              percent={topPercent}
              warn={topPercent >= WARNING_AT}
              inline
            />
          </>
        )}
        <span className="usage-chevron" aria-hidden="true">
          <Icon name="chevronRight" size={14} />
        </span>
      </span>
      {!blocked && view === 'detailed' && (
        <span className="usage-inline">
          {agent.limits.map((limit, index) => (
            <LimitChip
              key={`${limit.name}-${limit.window ?? 'none'}-${index}`}
              limit={limit}
              siblings={agent.limits}
            />
          ))}
        </span>
      )}
    </button>
  )
}

function AgentDetail({
  seats,
  clock,
  onBack,
  onAdd,
}: {
  seats: readonly UsageAgentView[]
  clock: number
  onBack: () => void
  onAdd: () => void
}) {
  const first = seats[0] as UsageAgentView
  const name = AGENT_LABEL[first.agent]
  const newest = seats.reduce(
    (latest, seat) => (Date.parse(seat.checkedAt) > Date.parse(latest) ? seat.checkedAt : latest),
    first.checkedAt,
  )
  return (
    <div className="usage-detail">
      <header className="usage-head">
        <IconButton
          label={t('usage.accounts.back')}
          icon="chevronLeft"
          iconSize={16}
          size="sm"
          onClick={onBack}
        />
        <div className="usage-title-block">
          <h3 className="usage-title">
            <AgentMark agent={first.agent} />
            {name}
          </h3>
          <p className="usage-checked">{updatedLabel(newest, clock)}</p>
        </div>
      </header>
      <div className="usage-scroll">
        {seats.map((seat, index) => (
          <SeatCard key={`${seat.agent}-${index}`} seat={seat} clock={clock} />
        ))}
        <button type="button" className="usage-add" onClick={onAdd}>
          {t('usage.accounts.add')}
        </button>
      </div>
    </div>
  )
}

function SeatCard({ seat, clock }: { seat: UsageAgentView; clock: number }) {
  const blocked = seat.unknown !== null || seat.limits.length === 0
  const title = seat.name ?? seat.account ?? seat.plan ?? seatDevices(seat)
  const meta = [
    seat.account || seat.name ? seat.plan : null,
    seat.name && seat.account && seat.name !== seat.account ? seat.account : null,
    title === seatDevices(seat) ? null : seatDevices(seat),
  ]
    .filter((part): part is string => part !== null)
    .join(' · ')
  const away = offlineLabel(seat, clock)
  return (
    <article className="usage-account" data-offline={seat.offline ? 'true' : undefined}>
      <h4 className="usage-account-title">{title}</h4>
      {meta && <p className="usage-device">{meta}</p>}
      {away && <p className="usage-note">{away}</p>}
      {seat.refreshing && !blocked && (
        <p className="usage-refreshing">{t('usage.accounts.refreshing')}</p>
      )}
      {blocked ? (
        <p className="usage-note">{blockedNote(seat)}</p>
      ) : (
        <div className="usage-limits">
          {seat.limits.map((limit, index) => (
            <LimitLine
              key={`${limit.name}-${limit.window ?? 'none'}-${index}`}
              limit={limit}
              siblings={seat.limits}
              caption={limitCaption(limit, seat.limits, clock)}
            />
          ))}
        </div>
      )}
    </article>
  )
}

function blockedNote(agent: UsageAgentView): string {
  if (agent.unknown === 'Not installed') return t('models.cli.notInstalled')
  if (agent.unknown !== null) return agent.unknown
  return agent.refreshing ? t('usage.accounts.reading') : t('usage.accounts.unknown')
}

function AgentMark({ agent }: { agent: UsageAgentName }) {
  return (
    <span className="usage-mark" aria-hidden="true">
      <ProviderMark id={providerMarkId(agent)} />
    </span>
  )
}

function LimitChip({
  limit,
  siblings,
}: {
  limit: UsageLimitView
  siblings: readonly UsageLimitView[]
}) {
  const percent = roundPercent(limit.usedPercent)
  const caption = barLabel(limit, siblings)
  return (
    <span className="usage-chip">
      <span className="usage-limit-name">{caption}</span>
      <UsageMeter name={caption} percent={percent} warn={percent >= WARNING_AT} />
      <strong className="usage-percent">{percent}%</strong>
    </span>
  )
}

function LimitLine({
  limit,
  siblings,
  caption,
}: {
  limit: UsageLimitView
  siblings: readonly UsageLimitView[]
  caption: string
}) {
  const percent = roundPercent(limit.usedPercent)
  return (
    <span className="usage-limit">
      <span className="usage-limit-name">{caption}</span>
      <strong className="usage-percent">{percent}%</strong>
      <UsageMeter name={barLabel(limit, siblings)} percent={percent} warn={percent >= WARNING_AT} />
    </span>
  )
}

function UsageMeter({
  name,
  percent,
  warn,
  inline = false,
}: {
  name: string
  percent: number
  warn: boolean
  inline?: boolean
}) {
  return (
    <span
      className="usage-meter"
      role="meter"
      aria-label={name}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      data-warn={warn ? 'true' : undefined}
      data-inline={inline ? 'true' : undefined}
    >
      <span style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </span>
  )
}

function sourceFromWindow(): UsageSource | null {
  const usage = window.classify?.usage
  if (!usage) return null
  return {
    watch: (listener) => usage.onList(listener),
    async list(refresh) {
      try {
        const result = await usage.list(refresh)
        if (result.ok) return { ok: true, list: result.list }
        return { ok: false, reason: result.reason || t('usage.accounts.error') }
      } catch {
        return { ok: false, reason: t('usage.accounts.error') }
      }
    },
  }
}
