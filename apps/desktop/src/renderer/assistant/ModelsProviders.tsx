import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { ANTIGRAVITY_ACCOUNTS_FEATURE, type FeatureMissing } from '@chaeyn/classify-protocol'
import { useEffect, useRef, useState } from 'react'
import {
  CONNECT_ITEMS,
  canSignInAgain,
  canSignOut,
  connectedServer,
  derivedAccountLabel,
  deviceActionInput,
  filterConnectItems,
  nextAccountId,
  providerRowNames,
  rowMeter,
  sameConnectProvider,
  shownInModels,
  shortProviderName,
  signInTarget,
  takenAccountIds,
  usageWindowsForGroup,
  type ConnectItem,
  type RowMeter,
} from '../../shared/provider-rows'
import {
  actionErrorText,
  isAgentStorageEngine,
  ACCOUNT_LABEL_MAX,
  noticeText,
  type SignInNotice,
  type SubscriptionAccountGroup,
  type SubscriptionActionResult,
  type SubscriptionsApi,
  type SubscriptionsSnapshot,
  waitsOnPerson,
} from '../../shared/subscriptions'
import { forgetUsageRing, usageRingFor } from '../../shared/usage-ring-cache'
import { reloadUsageFeed, useUsageFeed } from '../usage/feed'
import { useT } from '../i18n'
import { useAssistant, usePortalContainer } from './context'
import { formatUsageWindow } from './format'
import { Icon } from './icons'
import './models-page.css'
import { providerMarkId } from './provider-mark-paths'
import { ProviderMark } from './provider-marks'
import { SignInStrip } from './SignInStrip'
import { useSubscriptions } from './useSubscriptions'
import { UpdateNeeded } from '../update/UpdateNeeded'
import { useServerFeature, type ServerFeature } from '../update/useServerFeature'

const RING_RADIUS = 7
const RING_CIRC = 2 * Math.PI * RING_RADIUS
const NEED_SERVER = Symbol('need-server')

export function ModelsProviders({
  onOpenConnection,
  connectOpen: controlledConnectOpen,
  onConnectOpenChange,
}: {
  onOpenConnection?(): void
  connectOpen?: boolean
  onConnectOpenChange?(open: boolean): void
} = {}) {
  const { subscriptions } = useAssistant()
  const { snapshot, available, loading } = useSubscriptions()
  const [localConnectOpen, setLocalConnectOpen] = useState(false)
  const connectOpen = controlledConnectOpen ?? localConnectOpen
  const setConnectOpen = (open: boolean) => {
    if (controlledConnectOpen === undefined) setLocalConnectOpen(open)
    onConnectOpenChange?.(open)
  }
  const [usageKey, setUsageKey] = useState<string | null>(null)
  const antigravityFeature = useServerFeature(ANTIGRAVITY_ACCOUNTS_FEATURE)
  const antigravityAccounts = antigravityFeature.kind === 'ready'
  const t = useT()

  if (!available || !subscriptions) {
    return <p className="models-status">{t('models.providers.needsDesktop')}</p>
  }

  const groups = snapshot.accounts.filter(shownInModels)
  const names = providerRowNames(groups)
  const failed = unlistedChatGptFailures(snapshot)
  return (
    <section className="settings-group" aria-label={t('models.providers.title')}>
      <h4 className="settings-group-title">{t('models.providers.title')}</h4>
      <div className="settings-card models-providers">
        {loading ? <p className="settings-empty">{t('models.providers.loading')}</p> : null}
        {!loading && groups.length === 0 && failed.length === 0 ? (
          <p className="settings-empty">{t('models.providers.empty')}</p>
        ) : null}
        <ul>
          {groups.map((group, index) => {
            const name = names[index]
            if (!name) return null
            return (
              <ProviderRow
                key={group.key}
                group={group}
                title={name.title}
                mark={name.mark}
                kindLine={name.kindLine}
                providerKey={name.providerKey}
                fresh={!loading}
                antigravityAccounts={antigravityAccounts}
                usageOpen={usageKey === group.key}
                api={subscriptions}
                onToggleUsage={() =>
                  setUsageKey((current) => (current === group.key ? null : group.key))
                }
              />
            )
          })}
          {failed.map((notice) => (
            <ChatGptFailureRow
              key={`${notice.serverId}:${notice.accountId}`}
              notice={notice}
              api={subscriptions}
            />
          ))}
          <li className="models-connect-row">
            <button
              type="button"
              className="models-connect-button"
              aria-expanded={connectOpen}
              onClick={() => setConnectOpen(!connectOpen)}
            >
              {t('models.providers.connect')}
            </button>
          </li>
        </ul>
        {connectOpen ? (
          <ConnectPanel
            snapshot={snapshot}
            api={subscriptions}
            antigravityFeature={antigravityFeature}
            onOpenConnection={onOpenConnection}
            onClose={() => setConnectOpen(false)}
          />
        ) : null}
      </div>
    </section>
  )
}

function ProviderRow({
  group,
  title,
  mark,
  kindLine,
  providerKey,
  fresh,
  antigravityAccounts,
  usageOpen,
  api,
  onToggleUsage,
}: {
  group: SubscriptionAccountGroup
  title: string
  mark: string
  kindLine: string
  providerKey: string
  fresh: boolean
  antigravityAccounts: boolean
  usageOpen: boolean
  api: SubscriptionsApi
  onToggleUsage(): void
}) {
  const t = useT()
  const usageFeed = useUsageFeed()
  const [now] = useState(() => Date.now())
  const [renaming, setRenaming] = useState(false)
  const pending = group.devices.find((device) => device.signingIn)
  const meter: RowMeter =
    pending && !waitsOnPerson(pending.signIn?.phase)
      ? { kind: 'status', text: t('models.status.signingIn') }
      : rowMeter(group)
  const windows =
    group.kind === 'chatgpt' && meter.kind === 'ring' && meter.used === null
      ? usageWindowsForGroup(group, usageFeed, now)
      : []
  const live =
    meter.kind === 'ring' && !meter.empty
      ? meter.used
      : windows.length > 0
        ? Math.max(...windows.map((window) => window.usedPercent)) / 100
        : null
  const fraction = live === null ? null : usageRingFor(group.key, live, fresh)
  const shown = fraction !== null && fraction > 0 ? fraction : null
  const label = meterLabel(group.statusLabel, meter, shown)
  const failure = pending
    ? undefined
    : group.devices.find((device) => device.notice?.tone === 'error')?.notice
  return (
    <li className="models-row" data-provider={providerKey} data-meter={meter.kind}>
      <ProviderMark id={providerMarkId(mark)} />
      <div>
        <div className="models-name">{title}</div>
        <div className="models-kind" title={kindLine}>
          {kindLine}
        </div>
      </div>
      <span className="models-meter">{shown !== null ? <UsageRing used={shown} /> : null}</span>
      <span className="models-status" title={label}>
        {label}
      </span>
      <RowMenu
        group={group}
        title={title}
        api={api}
        antigravityAccounts={antigravityAccounts}
        onUsage={onToggleUsage}
        onRename={() => setRenaming(true)}
      />
      {renaming ? (
        <RenameStrip
          group={group}
          title={title}
          api={api}
          antigravityAccounts={antigravityAccounts}
          onClose={() => setRenaming(false)}
        />
      ) : null}
      {usageOpen ? <UsageList group={group} title={title} /> : null}
      {pending ? <SignInStrip device={pending} api={api} /> : null}
      {failure ? (
        <p className="models-notice" role="alert">
          {failure.text}
        </p>
      ) : null}
    </li>
  )
}

function unlistedChatGptFailures(snapshot: SubscriptionsSnapshot): SignInNotice[] {
  return snapshot.notices.filter(
    (notice) =>
      notice.tone === 'error' &&
      notice.reason !== undefined &&
      notice.reason !== 'cancelled' &&
      !snapshot.signingIn.some(
        (entry) => entry.serverId === notice.serverId && entry.accountId === notice.accountId,
      ) &&
      !snapshot.entries.some(
        (entry) => entry.serverId === notice.serverId && entry.account.id === notice.accountId,
      ),
  )
}

function ChatGptFailureRow({ notice, api }: { notice: SignInNotice; api: SubscriptionsApi }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  return (
    <li className="models-row" data-provider="chatgpt" data-meter="failed">
      <ProviderMark id={providerMarkId('chatgpt')} />
      <div>
        <div className="models-name">{t('models.chatgpt.failed.title')}</div>
        <div className="models-kind">{t('models.kind.chatgptSubscription')}</div>
      </div>
      <span className="models-meter" />
      <span className="models-status" />
      <button
        type="button"
        className="text-button"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          void api
            .add({
              serverId: notice.serverId,
              kind: 'chatgpt',
              id: notice.accountId,
              label: derivedAccountLabel('chatgpt'),
            })
            .finally(() => setBusy(false))
        }}
      >
        {t('models.signInAgain')}
      </button>
      <p className="models-notice" role="alert">
        {noticeText(notice)}
      </p>
    </li>
  )
}

function meterLabel(statusLabel: string, meter: RowMeter, shown: number | null): string {
  if (meter.kind === 'status') return meter.text
  if (shown !== null) return `${String(Math.round(shown * 100))}%`
  return statusLabel
}

function UsageRing({ used }: { used: number | null }) {
  const percent = used === null ? null : Math.round(used * 100)
  const offset = used === null ? RING_CIRC : RING_CIRC * (1 - Math.min(1, Math.max(0, used)))
  const t = useT()
  const label =
    percent === null ? t('models.usage.noneReported') : t('models.usage.percentUsed', { percent })
  return (
    <span className="models-ring" role="img" aria-label={label}>
      <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
        <circle className="models-ring-track" cx="10" cy="10" r={RING_RADIUS} />
        <circle
          className="models-ring-value"
          cx="10"
          cy="10"
          r={RING_RADIUS}
          strokeDasharray={RING_CIRC}
          strokeDashoffset={offset}
        />
      </svg>
    </span>
  )
}

function UsageList({ group, title }: { group: SubscriptionAccountGroup; title: string }) {
  const t = useT()
  const [now] = useState(() => Date.now())
  const usageFeed = useUsageFeed()
  const windows = usageWindowsForGroup(group, usageFeed, now)
  return (
    <ul className="models-usage" aria-label={t('models.usage.listFor', { name: title })}>
      {windows.length === 0 ? <li>{t('models.usage.noneYet')}</li> : null}
      {windows.map((window) => (
        <li key={`${window.id}:${String(window.resetsAt ?? 0)}`}>
          {window.label} {formatUsageWindow(window.usedPercent, window.resetsAt, now)}
        </li>
      ))}
    </ul>
  )
}

function renameTargets(group: SubscriptionAccountGroup, antigravityAccounts: boolean) {
  return group.devices.filter(
    (device) =>
      !isAgentStorageEngine(device.engine) ||
      (device.engine === 'antigravity' && antigravityAccounts),
  )
}

function RenameStrip({
  group,
  title,
  api,
  antigravityAccounts,
  onClose,
}: {
  group: SubscriptionAccountGroup
  title: string
  api: SubscriptionsApi
  antigravityAccounts: boolean
  onClose(): void
}) {
  const t = useT()
  const [draft, setDraft] = useState(group.label)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    inputRef.current?.select()
  }, [])
  const save = async () => {
    const label = draft.trim()
    if (label === '') return
    setSaving(true)
    setError(null)
    for (const device of renameTargets(group, antigravityAccounts)) {
      const result = await api.rename({ ...deviceActionInput(device), label })
      if (!result.ok) {
        setSaving(false)
        setError(result.error)
        return
      }
    }
    setSaving(false)
    onClose()
  }
  return (
    <div className="models-signin models-rename">
      <form
        className="models-signin-form"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <input
          ref={inputRef}
          aria-label={t('models.subs.renameNamed', { name: title })}
          autoComplete="off"
          spellCheck={false}
          maxLength={ACCOUNT_LABEL_MAX}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="button" className="text-button" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button
          type="submit"
          className="text-button"
          data-variant="primary"
          disabled={saving || draft.trim() === ''}
        >
          {saving ? t('common.saving') : t('common.save')}
        </button>
      </form>
      {error ? (
        <p className="models-notice" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function RowMenu({
  group,
  title,
  api,
  antigravityAccounts,
  onUsage,
  onRename,
}: {
  group: SubscriptionAccountGroup
  title: string
  api: SubscriptionsApi
  antigravityAccounts: boolean
  onUsage(): void
  onRename(): void
}) {
  const t = useT()
  const container = usePortalContainer()
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className="icon-button"
        data-size="sm"
        aria-label={t('models.providers.actions', { name: title })}
      >
        <Icon name="more" size={16} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={container}>
        <DropdownMenu.Content className="menu" side="bottom" align="end" sideOffset={6}>
          <DropdownMenu.Item
            className="menu-item"
            disabled={!canSignInAgain(group)}
            onSelect={() => {
              const target = signInTarget(group)
              if (target) void api.signIn(deviceActionInput(target))
            }}
          >
            {t('models.signInAgain')}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className="menu-item"
            disabled={!canSignOut(group)}
            onSelect={() => void signOutGroup(api, group)}
          >
            {t('models.signOut')}
          </DropdownMenu.Item>
          <DropdownMenu.Item className="menu-item" onSelect={onUsage}>
            {t('models.usage')}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className="menu-item"
            disabled={renameTargets(group, antigravityAccounts).length === 0}
            onSelect={onRename}
          >
            {t('common.rename')}
          </DropdownMenu.Item>
          <DropdownMenu.Item className="menu-item" onSelect={() => void removeGroup(api, group)}>
            {t('common.remove')}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

export function ConnectPanel({
  snapshot,
  api,
  antigravityFeature: givenAntigravityFeature,
  onOpenConnection,
  onClose,
  testOnSave = false,
}: {
  snapshot: SubscriptionsSnapshot
  api: SubscriptionsApi
  antigravityFeature?: ServerFeature
  onOpenConnection?(): void
  onClose(): void
  testOnSave?: boolean
}) {
  const t = useT()
  const panelRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const firstFieldRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [form, setForm] = useState<ConnectItem | 'custom' | null>(null)
  const [name, setName] = useState('')
  const [savedId, setSavedId] = useState<string | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | typeof NEED_SERVER | null>(null)
  const [missingFeature, setMissingFeature] = useState<FeatureMissing | null>(null)
  const localAntigravityFeature = useServerFeature(ANTIGRAVITY_ACCOUNTS_FEATURE)
  const antigravityFeature = givenAntigravityFeature ?? localAntigravityFeature
  useEffect(() => {
    panelRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  useEffect(() => {
    if (form) firstFieldRef.current?.focus()
    else searchRef.current?.focus()
  }, [form])
  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      if (form) back()
      else onClose()
    }
    panel.addEventListener('keydown', onKeyDown)
    return () => panel.removeEventListener('keydown', onKeyDown)
  })
  const items = filterConnectItems(CONNECT_ITEMS, query)
  const subscriptions = items.filter((item) => item.group === 'subscription')
  const keys = items.filter((item) => item.group === 'api')
  const custom = form === 'custom'
  const needsBaseUrl = custom || (form !== null && form.needsBaseUrl)

  function openForm(next: ConnectItem | 'custom') {
    setForm(next)
    setName('')
    setSavedId(null)
    setApiKey('')
    setBaseUrl('')
    setError(null)
    setMissingFeature(null)
  }

  function back() {
    setForm(null)
    setSavedId(null)
    setApiKey('')
    setError(null)
    setMissingFeature(null)
  }

  function showFailure(result: Extract<SubscriptionActionResult, { ok: false }>) {
    if (result.reason !== undefined && result.reason !== 'cancelled') {
      onClose()
      return
    }
    setError(actionErrorText(result))
  }

  async function pick(item: ConnectItem) {
    setError(null)
    setMissingFeature(null)
    if (item.kind === 'api-key') {
      openForm(item)
      return
    }
    const server = connectedServer(snapshot)
    if (!server) {
      setError(NEED_SERVER)
      return
    }
    const existing = snapshot.accounts.find((group) => sameConnectProvider(group, item))
    const idle = existing?.devices.find(
      (device) =>
        device.status !== 'signed-in' &&
        device.status !== 'ok' &&
        device.status !== 'usage-limit-reached',
    )
    const antigravity = item.kind === 'subscription' && item.engine === 'antigravity'
    if (antigravity && antigravityFeature.kind === 'missing' && existing && !idle) {
      setMissingFeature(antigravityFeature.missing)
      return
    }
    if (!(antigravity && antigravityFeature.kind === 'ready') && idle) {
      const signed = await api.signIn(deviceActionInput(idle))
      if (!signed.ok) showFailure(signed)
      return
    }
    const provider = item.kind === 'chatgpt' ? 'chatgpt' : (item.engine ?? 'account')
    const id = nextAccountId(provider, takenAccountIds(snapshot.entries))
    const label = derivedAccountLabel(provider)
    if (item.kind === 'chatgpt') {
      const added = await api.add({ serverId: server.serverId, kind: 'chatgpt', id, label })
      if (!added.ok) showFailure(added)
      return
    }
    if (!item.engine) return
    const added = await api.add({
      serverId: server.serverId,
      kind: 'subscription',
      id,
      label,
      engine: item.engine,
    })
    if (!added.ok) {
      setError(added.error)
      return
    }
    const signed = await api.signIn({
      serverId: server.serverId,
      accountId: id,
      ...(isAgentStorageEngine(item.engine) ? { engine: item.engine } : {}),
    })
    if (!signed.ok) setError(signed.error)
  }

  async function saveKey() {
    const server = connectedServer(snapshot)
    if (!server) {
      setError(NEED_SERVER)
      return
    }
    const provider = custom ? 'openai-compatible' : form?.provider
    if (!provider) return
    const url = baseUrl.trim()
    if (needsBaseUrl && !url) {
      setError(t('models.connect.enterBaseUrl'))
      return
    }
    const key = apiKey.trim()
    if (!key) {
      setError(t('models.connect.enterApiKey'))
      return
    }
    setSaving(true)
    setError(null)
    const id = savedId ?? nextAccountId(provider, takenAccountIds(snapshot.entries))
    const added = await api.add({
      serverId: server.serverId,
      kind: 'api-key',
      id,
      label: (custom && name.trim()) || derivedAccountLabel(provider),
      provider,
      apiKey: key,
      ...(needsBaseUrl ? { baseUrl: url } : {}),
    })
    if (!added.ok) {
      setSaving(false)
      setApiKey('')
      setError(added.error)
      return
    }
    if (testOnSave) {
      const tested = await api.test({ serverId: server.serverId, accountId: id })
      if (!tested.ok) {
        setSaving(false)
        setSavedId(id)
        setApiKey('')
        setError(tested.error)
        return
      }
    }
    setSaving(false)
    setApiKey('')
    onClose()
  }

  const formProvider = custom ? 'openai-compatible' : (form?.provider ?? form?.id ?? '')
  const title = form
    ? custom
      ? t('models.connect.customTitle')
      : shortProviderName(formProvider)
    : t('models.connect.dialog')

  return (
    <div
      ref={panelRef}
      className="models-connect"
      role="dialog"
      aria-label={t('models.connect.dialog')}
      data-handles-escape=""
    >
      <div className="models-connect-header">
        {form ? <ProviderMark id={providerMarkId(formProvider)} /> : null}
        <h5 className="models-connect-title">{title}</h5>
        <button
          type="button"
          className="icon-button"
          data-size="sm"
          aria-label={t('common.close')}
          onClick={onClose}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      {form ? (
        <form
          className="models-key-form"
          onSubmit={(event) => {
            event.preventDefault()
            void saveKey()
          }}
        >
          {custom ? (
            <label className="models-field">
              <span className="models-field-label">{t('models.connect.name')}</span>
              <input
                ref={firstFieldRef}
                autoComplete="off"
                spellCheck={false}
                maxLength={ACCOUNT_LABEL_MAX}
                placeholder={t('models.connect.namePlaceholder')}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
          ) : null}
          {needsBaseUrl ? (
            <label className="models-field">
              <span className="models-field-label">{t('models.baseUrl')}</span>
              <input
                ref={custom ? undefined : firstFieldRef}
                type="url"
                autoComplete="off"
                spellCheck={false}
                placeholder={t('models.connect.baseUrlPlaceholder')}
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
              />
            </label>
          ) : null}
          <label className="models-field">
            <span className="models-field-label">{t('models.kind.apiKey')}</span>
            <input
              ref={needsBaseUrl ? undefined : firstFieldRef}
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={t('models.connect.apiKeyPlaceholder')}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
            />
          </label>
          {error && error !== NEED_SERVER ? <p className="models-form-error">{error}</p> : null}
          <div className="models-connect-actions">
            <button type="button" className="text-button" onClick={back}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="text-button" data-variant="primary" disabled={saving}>
              {saving ? t('common.saving') : t('common.save')}
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="models-connect-search">
            <Icon name="search" size={14} />
            <input
              ref={searchRef}
              aria-label={t('models.connect.search')}
              placeholder={t('models.connect.search')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <ConnectGroup
            label={t('models.kind.subscription')}
            items={subscriptions}
            onPick={(item) => void pick(item)}
          />
          <ConnectGroup label="API" items={keys} onPick={(item) => void pick(item)} />
          <button type="button" className="models-connect-item" onClick={() => openForm('custom')}>
            <Icon name="plus" size={16} />
            {t('models.connect.custom')}
          </button>
          {missingFeature ? <UpdateNeeded missing={missingFeature} /> : null}
          {error && error !== NEED_SERVER ? <p className="models-form-error">{error}</p> : null}
        </>
      )}
      {error === NEED_SERVER ? (
        <p className="models-form-error">{t('models.connect.needServer')}</p>
      ) : null}
      {error === NEED_SERVER && onOpenConnection ? (
        <button type="button" className="text-button" onClick={onOpenConnection}>
          {t('models.openConnectionSettings')}
        </button>
      ) : null}
    </div>
  )
}

function ConnectGroup({
  label,
  items,
  onPick,
}: {
  label: string
  items: readonly ConnectItem[]
  onPick(item: ConnectItem): void
}) {
  if (items.length === 0) return null
  return (
    <div role="group" aria-label={label}>
      <div className="menu-group-label models-connect-group">{label}</div>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className="models-connect-item"
          onClick={() => onPick(item)}
        >
          <ProviderMark id={providerMarkId(item.provider ?? item.engine ?? item.id)} />
          {shortProviderName(item.provider ?? item.engine ?? item.id)}
        </button>
      ))}
    </div>
  )
}

async function signOutGroup(
  api: SubscriptionsApi,
  group: SubscriptionAccountGroup,
): Promise<SubscriptionActionResult> {
  forgetUsageRing(group.key)
  let last: SubscriptionActionResult = { ok: true }
  for (const device of group.devices) {
    last = await api.signOut(deviceActionInput(device))
    if (!last.ok) break
  }
  reloadUsageFeed()
  return last
}

async function removeGroup(
  api: SubscriptionsApi,
  group: SubscriptionAccountGroup,
): Promise<SubscriptionActionResult> {
  forgetUsageRing(group.key)
  let last: SubscriptionActionResult = { ok: true }
  for (const device of group.devices) {
    last = await api.signOut(deviceActionInput(device, 'remove'))
    if (!last.ok) break
  }
  reloadUsageFeed()
  return last
}
