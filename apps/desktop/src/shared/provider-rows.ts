import { t } from './i18n'
import {
  SUBSCRIPTION_ENGINE_LIST,
  extractAccountEmail,
  isAgentStorageEngine,
  isSubscriptionEngine,
  providerOfAccount,
  subscriptionEngineSpec,
  statusPresentation,
  type HttpProvider,
  type ServerAccountEntry,
  type SubscriptionAccount,
  type SubscriptionAccountGroup,
  type SubscriptionActionInput,
  type SubscriptionDeviceState,
  type SubscriptionEngine,
  type SubscriptionUsageWindow,
  type SubscriptionsSnapshot,
} from './subscriptions'
import type { UsageAgentName, UsageAgentView, UsageLimitView, UsageListView } from './usage'

const SHORT_NAMES: Readonly<Record<string, string>> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  xai: 'xAI',
  openrouter: 'OpenRouter',
  'openai-compatible': 'OpenAI-compatible',
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  codex: 'Codex',
  copilot: 'GitHub Copilot',
  kiro: 'Kiro',
  auggie: 'Auggie',
  grok: 'Grok Build',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  pi: 'Pi',
}

const BLOCKING_STATUS = new Set([
  'needs-sign-in',
  'signed-out',
  'unusable',
  'plan-sharing-not-granted',
])

const READY_STATUS = new Set(['signed-in', 'ok', 'usage-limit-reached'])

type ProviderKind = 'subscription' | 'api-key'

type ProviderRowName = {
  readonly providerKey: string
  readonly title: string
  readonly mark: string
  readonly qualifier: string | null
  readonly kind: ProviderKind
  readonly kindLabel: string
  readonly kindLine: string
}

export type RowMeter =
  | { readonly kind: 'ring'; readonly used: number | null; readonly empty: boolean }
  | { readonly kind: 'status'; readonly text: string }

export type ConnectItem = {
  readonly id: string
  readonly group: 'subscription' | 'api'
  readonly label: string
  readonly kind: 'chatgpt' | 'subscription' | 'api-key'
  readonly engine?: SubscriptionEngine
  readonly provider?: HttpProvider
  readonly needsBaseUrl: boolean
}

export function shortProviderName(provider: string): string {
  if (provider === 'openai-compatible') return t('models.provider.openaiCompatible')
  return SHORT_NAMES[provider] ?? t('models.provider.account')
}

export function derivedAccountLabel(provider: string): string {
  return SHORT_NAMES[provider] ?? 'Account'
}

const NEUTRAL_MARK = 'openai-compatible'

function apiKeyDisplayName(label: string, provider: string): string {
  return label.trim() || derivedAccountLabel(provider)
}

export function pickerGroupOf(account: SubscriptionAccount): {
  readonly title: string
  readonly provider: string
} {
  if (account.kind === 'api-key') {
    return {
      title: apiKeyDisplayName(account.label, account.provider),
      provider: NEUTRAL_MARK,
    }
  }
  const provider = providerOfAccount(account)
  return { title: shortProviderName(provider), provider }
}

export function providerRowNames(groups: readonly SubscriptionAccountGroup[]): ProviderRowName[] {
  const keys = groups.map(providerKeyOf)
  const counts = new Map<string, number>()
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1)
  return groups.map((group, index) => {
    const providerKey = keys[index] ?? providerKeyOf(group)
    const title =
      group.kind === 'api-key'
        ? apiKeyDisplayName(group.label, nameKeyOf(group))
        : shortProviderName(nameKeyOf(group))
    const mark = group.kind === 'api-key' ? NEUTRAL_MARK : nameKeyOf(group)
    const qualifier = (counts.get(providerKey) ?? 0) > 1 ? qualifierOf(group, title) : null
    const kind: ProviderKind = group.kind === 'api-key' ? 'api-key' : 'subscription'
    const kindLabel = t(kind === 'api-key' ? 'models.kind.apiKey' : 'models.kind.subscription')
    const workers = workersOnly(group) ? t('models.kind.workersOnly') : null
    return {
      providerKey,
      title,
      mark,
      qualifier,
      kind,
      kindLabel,
      kindLine: [kindLabel, workers, qualifier].filter((part) => part !== null).join(' · '),
    }
  })
}

function workersOnly(group: SubscriptionAccountGroup): boolean {
  return (
    group.kind === 'subscription' &&
    isSubscriptionEngine(group.provider) &&
    !subscriptionEngineSpec(group.provider).chat
  )
}

export function rowMeter(group: SubscriptionAccountGroup): RowMeter {
  const blocking = group.devices.find((device) => BLOCKING_STATUS.has(device.status))
  const ready = group.devices.some(
    (device) => READY_STATUS.has(device.status) || device.status === 'unknown',
  )
  if (blocking && !ready) {
    const error = blocking.error
    return {
      kind: 'status',
      text:
        error && group.usage === null
          ? error
          : statusPresentation({
              kind: group.kind,
              status: blocking.status,
              engine: blocking.engine ?? undefined,
            }).label,
    }
  }
  const failed = group.devices.find((device) => device.error)
  if (failed?.error && group.usage === null && group.kind !== 'api-key' && !ready) {
    return { kind: 'status', text: failed.error }
  }
  const empty = group.kind === 'api-key' || group.usage === null
  return { kind: 'ring', used: empty ? null : group.usage, empty }
}

export function deviceActionInput(
  device: SubscriptionDeviceState,
  intent?: 'remove' | 'install',
): SubscriptionActionInput {
  return {
    serverId: device.serverId,
    accountId: device.accountId,
    ...(device.engine && isAgentStorageEngine(device.engine) ? { engine: device.engine } : {}),
    ...(intent ? { intent } : {}),
  }
}

export function canSignInAgain(group: SubscriptionAccountGroup): boolean {
  return group.kind !== 'api-key' && !group.devices.some((device) => device.signingIn)
}

export function canSignOut(group: SubscriptionAccountGroup): boolean {
  return (
    group.kind !== 'api-key' && !group.devices.every((device) => device.status === 'signed-out')
  )
}

export function signInTarget(group: SubscriptionAccountGroup): SubscriptionDeviceState | null {
  if (group.kind === 'api-key') return null
  return (
    group.devices.find((device) => !READY_STATUS.has(device.status)) ?? group.devices[0] ?? null
  )
}

export function connectedServer(snapshot: SubscriptionsSnapshot) {
  return snapshot.servers.find((server) => server.connected) ?? null
}

export function nextAccountId(prefix: string, taken: ReadonlySet<string>): string {
  const slug = prefix
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+$/g, '')
  const base = (slug.length > 0 ? slug : 'account').slice(0, 120)
  if (!taken.has(base)) return base
  let count = 2
  while (taken.has(`${base}-${String(count)}`)) count += 1
  return `${base}-${String(count)}`.slice(0, 128)
}

export function takenAccountIds(entries: readonly ServerAccountEntry[]): Set<string> {
  return new Set(entries.map((entry) => entry.account.id))
}

const API_PROVIDERS: readonly { readonly id: HttpProvider; readonly needsBaseUrl: boolean }[] = [
  { id: 'anthropic', needsBaseUrl: false },
  { id: 'openai', needsBaseUrl: false },
  { id: 'google', needsBaseUrl: false },
  { id: 'xai', needsBaseUrl: false },
  { id: 'openrouter', needsBaseUrl: false },
  { id: 'openai-compatible', needsBaseUrl: true },
]

export function shownInModels(group: SubscriptionAccountGroup): boolean {
  return !(group.kind === 'subscription' && group.provider === 'codex')
}

export function codexSignInDevice(
  snapshot: SubscriptionsSnapshot,
  deviceId: string | undefined,
): SubscriptionDeviceState | null {
  if (deviceId === undefined) return null
  for (const group of snapshot.accounts) {
    if (group.kind !== 'subscription' || group.provider !== 'codex') continue
    const device = group.devices.find((candidate) => candidate.accountId === deviceId)
    if (device) return device
  }
  return null
}

function subscriptionItems(): ConnectItem[] {
  const items: ConnectItem[] = []
  for (const spec of SUBSCRIPTION_ENGINE_LIST) {
    if (spec.id === 'codex') continue
    items.push({
      id: spec.id,
      group: 'subscription',
      label: derivedAccountLabel(spec.id),
      kind: 'subscription',
      engine: spec.id,
      needsBaseUrl: false,
    })
    if (spec.id === 'claude') {
      items.push({
        id: 'chatgpt',
        group: 'subscription',
        label: 'ChatGPT',
        kind: 'chatgpt',
        needsBaseUrl: false,
      })
    }
  }
  return items
}

export const CONNECT_ITEMS: readonly ConnectItem[] = [
  ...subscriptionItems(),
  ...API_PROVIDERS.map((item): ConnectItem => ({
    id: item.id,
    group: 'api',
    label: derivedAccountLabel(item.id),
    kind: 'api-key',
    provider: item.id,
    needsBaseUrl: item.needsBaseUrl,
  })),
]

export function filterConnectItems(items: readonly ConnectItem[], query: string): ConnectItem[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...items]
  return items.filter(
    (item) =>
      item.label.toLowerCase().includes(needle) ||
      shortProviderName(item.provider ?? item.engine ?? item.id)
        .toLowerCase()
        .includes(needle),
  )
}

export function sameConnectProvider(group: SubscriptionAccountGroup, item: ConnectItem): boolean {
  if (item.kind === 'chatgpt') return group.kind === 'chatgpt'
  if (item.kind === 'subscription')
    return group.kind === 'subscription' && group.provider === item.engine
  return group.kind === 'api-key' && group.provider === item.provider
}

function providerKeyOf(group: SubscriptionAccountGroup): string {
  if (group.kind === 'api-key') return `api:${group.provider}`
  return nameKeyOf(group)
}

function nameKeyOf(group: SubscriptionAccountGroup): string {
  if (group.kind === 'chatgpt') return 'chatgpt'
  return String(group.provider)
}

function qualifierOf(group: SubscriptionAccountGroup, title: string): string | null {
  const label = group.label.trim()
  const named =
    label !== '' && label.toLowerCase() !== title.toLowerCase() && !extractAccountEmail(label)
  if (named) return label
  return emailOf(group) ?? group.devices[0]?.accountId ?? null
}

function emailOf(group: SubscriptionAccountGroup): string | null {
  if (group.identity?.includes('@')) return group.identity
  return extractAccountEmail(group.label)
}

const USAGE_AGENT_BY_PROVIDER: Readonly<Partial<Record<string, UsageAgentName>>> = {
  claude: 'claude',
  chatgpt: 'codex',
  codex: 'codex',
  grok: 'grok',
  antigravity: 'antigravity',
}

const GENERIC_LIMIT_NAMES = new Set([
  'all models',
  'claude',
  'codex',
  'grok',
  'antigravity',
  'usage',
])
const FIVE_HOURS_MINUTES = 300
const DAY_MINUTES = 1_440
const WEEK_MINUTES = 10_080
const MINUTE_MS = 60_000

export function usageWindowsForGroup(
  group: SubscriptionAccountGroup,
  feed: UsageListView | null,
  now: number,
): SubscriptionUsageWindow[] {
  const own = group.devices.flatMap((device) => device.usageWindows)
  if (own.length > 0) return own
  if (feed === null || (group.kind !== 'subscription' && group.kind !== 'chatgpt')) return []
  const agent = USAGE_AGENT_BY_PROVIDER[group.provider]
  if (agent === undefined) return []
  const rows = feed.agents.filter(
    (row) => row.agent === agent && row.unknown === null && row.limits.length > 0,
  )
  if (rows.length === 0) return []
  const match = matchUsageRow(group, agent, rows)
  if (match === null) return []
  return match.limits.map((limit, index) => ({
    id: `${agent}-${String(index)}`,
    label: limitRowLabel(limit, match.limits),
    usedPercent: Math.min(100, Math.max(0, limit.usedPercent)),
    resetsAt: nextLimitResetAt(limit.resetsAt, limit.window, now),
  }))
}

function matchUsageRow(
  group: SubscriptionAccountGroup,
  agent: UsageAgentName,
  rows: readonly UsageAgentView[],
): UsageAgentView | null {
  if (group.kind === 'chatgpt') return rows.find((row) => row.offline !== true) ?? rows[0] ?? null
  const identity = group.identity?.trim().toLowerCase() ?? ''
  if (identity.length > 0) {
    const byIdentity = rows.find((row) => row.account?.trim().toLowerCase() === identity)
    if (byIdentity) return byIdentity
  }
  const label = group.label.trim().toLowerCase()
  if (label.length > 0) {
    const byName = rows.filter((row) => row.name?.trim().toLowerCase() === label)
    if (byName.length === 1) return byName[0] ?? null
  }
  if (agent === 'claude') {
    if (identity.length === 0 && rows.length === 1) return rows[0] ?? null
    return null
  }
  return rows.find((row) => row.offline !== true) ?? rows[0] ?? null
}

function limitRowLabel(limit: UsageLimitView, siblings: readonly UsageLimitView[]): string {
  const span = limitSpanLabel(limit.window)
  if (GENERIC_LIMIT_NAMES.has(limit.name.trim().toLowerCase())) {
    return span ? `${span} limit` : limit.name
  }
  const same = siblings.filter((entry) => entry.name === limit.name).length
  if (same > 1 && span) return `${limit.name} (${span})`
  return limit.name
}

function limitSpanLabel(minutes: number | null): string | null {
  if (minutes === null) return null
  if (minutes === FIVE_HOURS_MINUTES) return '5-hour'
  if (minutes === DAY_MINUTES) return 'Daily'
  if (minutes === WEEK_MINUTES) return 'Weekly'
  if (minutes % WEEK_MINUTES === 0) return `${String(minutes / WEEK_MINUTES)}-week`
  if (minutes % DAY_MINUTES === 0) return `${String(minutes / DAY_MINUTES)}-day`
  if (minutes % 60 === 0) return `${String(minutes / 60)}-hour`
  return `${String(minutes)}-minute`
}

function nextLimitResetAt(
  resetsAt: string | null,
  windowMinutes: number | null,
  now: number,
): number | null {
  if (resetsAt === null) return null
  const at = Date.parse(resetsAt)
  if (!Number.isFinite(at)) return null
  if (at > now) return at
  if (windowMinutes === null || windowMinutes < 1) return null
  const windowMs = windowMinutes * MINUTE_MS
  const steps = Math.floor((now - at) / windowMs) + 1
  const next = at + steps * windowMs
  return next > now ? next : null
}
