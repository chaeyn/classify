import * as Dialog from '@radix-ui/react-dialog'
import * as Collapsible from '@radix-ui/react-collapsible'
import * as Switch from '@radix-ui/react-switch'
import { Fragment, useEffect, useRef, useState } from 'react'
import {
  GOOGLE_MCP_CONNECTORS,
  googleMcpEnabled,
  parseGatewayUrl,
} from '../../shared/google-workspace'
import type {
  ServerCatalogPlugin,
  ServerConnector,
  ServerConnectorsApi,
  ServerThisMac,
} from '../../shared/server-connectors'
import { AppMark } from './app-marks'
import { ConnectAppCard } from './connect-app-card'
import { ConnectAppManage } from './ConnectAppManage'
import { Fold } from './connect-fold'
import type { ConnectAppsTarget } from './connectAppsNav'
import { CustomConnector } from './CustomConnectorForm'
import { attentionLine } from './connectorView'
import {
  activeConnectors,
  alternativeConnector,
  appConnectors,
  CONNECT_APP_CHIPS,
  capabilityText,
  categoryLabel,
  connectedApps,
  firstAttention,
  includedItems,
  isCustomApp,
  isPluginConnected,
  legacyOnlyGoogleConnection,
  DEVICE_FIELDS,
  GATEWAY_INVITE_PLUGIN,
  gatewayConnector,
  IPHONE_CONNECTOR,
  macConnection,
  macConnector,
  needsGateway,
  needsThisMac,
  macLabel,
  passwordConnector,
  visibleApps,
  wayConnected,
  type ConnectAppChip,
  type ConnectWay,
} from './connect-apps'
import { connectStoreEmpty } from './connect-apps-empty'
import { GoogleClientGuide } from './GoogleClientGuide'
import { t as translate, useT, type MessageKey } from '../i18n'
import './connect-apps.css'
import { usePortalContainer } from './context'
import { Icon } from './icons'
import { IconButton } from './ui'
import { useServerConnectors } from './useServerConnectors'

type Phase = 'idle' | 'connecting' | 'connected' | 'error'

type Refusal = { connector: string; alternative: string | null }

type ConnectorHelp = { href: string; link: MessageKey; note?: MessageKey }

const CONNECTOR_HELP: Readonly<Record<string, ConnectorHelp>> = {
  'figma-token': {
    href: 'https://www.figma.com/settings',
    link: 'connectors.apps.figmaTokenSettings',
    note: 'connectors.apps.figmaTokenNote',
  },
}

function lowerFirst(value: string): string {
  return value.length === 0 ? value : `${value.charAt(0).toLowerCase()}${value.slice(1)}`
}

const GOOGLE_CLIENT_ID = 'google-client-id'
const GOOGLE_CLIENT_SECRET = 'google-client-secret'

function googleClient(connector: { readonly id: string; readonly auth: string } | null): boolean {
  return (
    googleMcpEnabled() &&
    connector !== null &&
    connector.auth === 'oauth' &&
    GOOGLE_MCP_CONNECTORS.has(connector.id)
  )
}

type CatalogState =
  | { kind: 'loading' }
  | { kind: 'error'; error: string }
  | { kind: 'ready'; plugins: readonly ServerCatalogPlugin[] }

export function ConnectAppsDialog({
  api,
  open,
  onOpenChange,
  invite = null,
  target = null,
}: {
  api: ServerConnectorsApi | null
  open: boolean
  onOpenChange(open: boolean): void
  invite?: string | null
  target?: ConnectAppsTarget | null
}) {
  const container = usePortalContainer()
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="scrim" data-align="center">
          <Dialog.Content className="connect-apps" aria-describedby={undefined}>
            {open ? (
              <ConnectAppsBody
                key={`${invite ?? ''}|${target ? JSON.stringify(target) : ''}`}
                api={api}
                invite={invite}
                target={target}
                onClose={() => onOpenChange(false)}
              />
            ) : null}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function ConnectAppsBody({
  api,
  invite,
  target,
  onClose,
}: {
  api: ServerConnectorsApi | null
  invite: string | null
  target: ConnectAppsTarget | null
  onClose(): void
}) {
  const t = useT()
  const snapshot = useServerConnectors(api)
  const connectors: readonly ServerConnector[] =
    snapshot.state === 'ready' || snapshot.state === 'offline' ? (snapshot.connectors ?? []) : []
  const [catalog, setCatalog] = useState<CatalogState>({ kind: 'loading' })
  const [query, setQuery] = useState('')
  const [chip, setChip] = useState<ConnectAppChip>('all')
  const [view, setView] = useState<'store' | 'detail' | 'connected' | 'custom'>(
    invite !== null ? 'detail' : target !== null && 'view' in target ? 'connected' : 'store',
  )
  const [picked, setPicked] = useState<ServerCatalogPlugin | null>(null)
  const [focus, setFocus] = useState<string | null>(null)
  const focusTarget = useRef(target !== null && 'connection' in target ? target.connection : null)
  const [pluginId, setPluginId] = useState<string | null>(
    invite === null ? null : GATEWAY_INVITE_PLUGIN,
  )
  const [state, setPhase] = useState<
    Exclude<Phase, 'connected'> | { connectedAt: typeof snapshot }
  >('idle')
  const phase =
    typeof state === 'string' ? state : state.connectedAt === snapshot ? 'connected' : 'idle'
  const [error, setError] = useState<string | null>(null)
  const [preferred, setPreferred] = useState<string | null>(null)
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})
  const [ownClient, setOwnClient] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [thisMac, setThisMac] = useState<ServerThisMac | null>(null)
  const [way, setWay] = useState<ConnectWay>('mac')
  const [gateway, setGateway] = useState(invite ?? '')
  const ticket = useRef(0)

  useEffect(() => {
    if (!api) return
    let live = true
    void api.thisMac().then(
      (found) => {
        if (live) setThisMac(found)
      },
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [api])

  useEffect(() => {
    if (!api) return
    let live = true
    void api.catalog('').then((result) => {
      if (!live) return
      if (!result.ok) setCatalog({ kind: 'error', error: result.error })
      else setCatalog({ kind: 'ready', plugins: result.plugins })
    })
    return () => {
      live = false
    }
  }, [api])

  useEffect(() => {
    if (toast === null) return
    const timer = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(timer)
  }, [toast])

  const plugins = catalog.kind === 'ready' ? catalog.plugins : []

  const selected = plugins.find((plugin) => plugin.id === pluginId) ?? picked
  const linked = connectedApps(plugins, connectors)
  useEffect(() => {
    const wanted = focusTarget.current
    if (wanted === null || catalog.kind !== 'ready' || snapshot.state === 'loading') return
    focusTarget.current = null
    const known =
      snapshot.state === 'ready' || snapshot.state === 'offline' ? (snapshot.connectors ?? []) : []
    const owner = known.find((connector) =>
      connector.connections.some((connection) => connection.id === wanted),
    )
    if (!owner) {
      setView('connected')
      return
    }
    const app = connectedApps(catalog.plugins, known).find((plugin) =>
      appConnectors(plugin, known).some((connector) => connector.id === owner.id),
    )
    if (!app) {
      setView('connected')
      return
    }
    setPicked(app)
    setPluginId(app.id)
    setFocus(wanted)
    setView('detail')
  }, [catalog, snapshot])

  const start = async (
    plugin: ServerCatalogPlugin,
    values: Record<string, string>,
    chosen: ConnectWay = 'password',
    preferredId?: string,
  ) => {
    if (!api) return
    const mac = chosen === 'mac' ? macConnector(plugin, thisMac) : null
    if (mac !== null && thisMac !== null) {
      await run(plugin, {
        connector: mac.id,
        label: macLabel(thisMac.name),
        plugin: plugin.id,
        fields: [{ field: DEVICE_FIELDS[mac.id] ?? 'mac', value: thisMac.device }],
      })
      return
    }
    const viaGateway = gatewayConnector(plugin)
    const typed = gateway.trim()
    if (viaGateway !== null && typed !== '') {
      if (parseGatewayUrl(typed) === null) {
        setPhase('error')
        setError(t('connectors.google.gatewayInvalid'))
        return
      }
      await run(plugin, {
        connector: viaGateway.id,
        label: 'primary',
        plugin: plugin.id,
        gateway: typed,
      })
      return
    }
    if (needsGateway(plugin, typed)) {
      setPhase('error')
      setError(t('connectors.google.gatewayNeeded'))
      return
    }
    let connector = passwordConnector(plugin)
    if (preferredId !== undefined) {
      const chosenConnector = plugin.connectors.find((item) => item.id === preferredId)
      if (chosenConnector !== undefined) connector = chosenConnector
    }
    if (connector === null) {
      setPhase('error')
      setError(t('connectors.apps.noConnector'))
      return
    }
    if (connector.auth === 'key' && missingKey(connector, values)) {
      setPhase('error')
      setError(t('connectors.apps.enterEveryField'))
      return
    }
    const google = googleClient(connector)
    const clientId = values[GOOGLE_CLIENT_ID]?.trim() ?? ''
    const clientSecret = values[GOOGLE_CLIENT_SECRET]?.trim() ?? ''
    const own = google && ownClient
    if (own && (clientId === '' || clientSecret === '')) {
      setPhase('error')
      setError(t('connectors.google.missing'))
      return
    }
    await run(plugin, {
      connector: connector.id,
      label: 'primary',
      plugin: plugin.id,
      ...(connector.auth === 'key' ? { fields: keyValues(connector, values) } : {}),
      ...(own ? { clientId, clientSecret } : {}),
    })
  }

  const run = async (
    plugin: ServerCatalogPlugin,
    input: Parameters<ServerConnectorsApi['connect']>[0],
  ) => {
    if (!api) return
    const current = ticket.current + 1
    ticket.current = current
    setPhase('connecting')
    setError(null)
    const result = await api.connect(input)
    if (ticket.current !== current) return
    if (!result.ok) {
      if (result.registrationRefused === true) {
        const alternative = alternativeConnector(plugin, input.connector)
        setRefusal({ connector: input.connector, alternative: alternative?.id ?? null })
        setPhase('idle')
        setError(null)
        return
      }
      const google =
        result.needsClient === true &&
        googleMcpEnabled() &&
        GOOGLE_MCP_CONNECTORS.has(input.connector)
      if (google) setOwnClient(true)
      setPhase('error')
      setError(google ? t('connectors.google.noDefault') : result.error)
      return
    }
    setRefusal(null)
    setPhase({ connectedAt: snapshot })
    setToast(t('connectors.apps.added', { name: plugin.title }))
  }

  const openDetail = (
    plugin: ServerCatalogPlugin,
    connectNow: boolean,
    focusConnection: string | null = null,
  ) => {
    setView('detail')
    setPluginId(plugin.id)
    setPicked(plugin)
    setFocus(focusConnection)
    setPhase('idle')
    setError(null)
    setPreferred(null)
    setRefusal(null)
    setFields({})
    setOwnClient(false)
    setWay('mac')
    if (connectNow) void start(plugin, {})
  }

  let body
  if (!api) body = <p className="connect-apps-description">{t('connectors.serverOff')}</p>
  else if (catalog.kind === 'loading')
    body = <p className="connect-apps-description">{t('connectors.apps.loading')}</p>
  else if (catalog.kind === 'error') body = <p className="connect-apps-error">{catalog.error}</p>
  else if (view === 'connected')
    body = (
      <ConnectedList
        plugins={linked}
        connectors={connectors}
        onOpen={(plugin, connection) => openDetail(plugin, false, connection)}
      />
    )
  else if (view === 'custom')
    body = (
      <CustomConnector
        api={api}
        disabled={snapshot.state !== 'ready'}
        onAdded={() => setView('connected')}
      />
    )
  else if (view === 'detail' && selected)
    body = (
      <AppDetail
        plugin={selected}
        connectors={connectors}
        phase={phase}
        error={error}
        preferred={preferred}
        refusal={refusal}
        onPreferred={(id) => {
          setPreferred(id)
          setPhase('idle')
          setError(null)
        }}
        fields={fields}
        gateway={gateway}
        onGateway={setGateway}
        ownClient={ownClient}
        onOwnClient={setOwnClient}
        thisMac={thisMac}
        way={way}
        onWay={(next) => {
          setWay(next)
          setPhase('idle')
          setError(null)
        }}
        onField={(id, value) => setFields((current) => ({ ...current, [id]: value }))}
        onConnect={() => void start(selected, fields, way, preferred ?? undefined)}
        api={api}
        focus={focus}
        offline={snapshot.state !== 'ready'}
      />
    )
  else {
    const store = visibleApps(plugins, connectors, chip, query)
    body = (
      <Store
        store={store}
        connectors={connectors}
        query={query}
        chip={chip}
        linked={linked}
        onQuery={setQuery}
        onChip={setChip}
        onOpen={(plugin) => openDetail(plugin, false)}
        onConnect={(plugin) =>
          openDetail(
            plugin,
            macConnector(plugin, thisMac) === null &&
              !needsThisMac(plugin) &&
              !needsGateway(plugin, gateway) &&
              passwordConnector(plugin)?.auth !== 'key',
          )
        }
        onConnected={() => setView('connected')}
        onCustom={() => setView('custom')}
        onFix={(plugin, connection) => openDetail(plugin, false, connection)}
      />
    )
  }

  const title =
    view === 'detail' && selected
      ? selected.title
      : view === 'connected'
        ? t('connectors.state.connected')
        : view === 'custom'
          ? t('connectors.custom.entry')
          : t('connectors.connectApps')

  return (
    <>
      <div data-view={view}>
        <div className="connect-apps-header">
          {view === 'store' ? null : (
            <IconButton
              label={t('common.back')}
              icon="chevronLeft"
              onClick={() => setView('store')}
            />
          )}
          <Dialog.Title className="connect-apps-title">{title}</Dialog.Title>
          <IconButton label={t('common.close')} icon="close" onClick={onClose} />
        </div>
        <div className="connect-apps-body">{body}</div>
      </div>
      {toast && (phase === 'connected' || (selected && isPluginConnected(selected, connectors))) ? (
        <p className="connect-apps-toast" role="status">
          {toast}
        </p>
      ) : null}
    </>
  )
}

function Store({
  store,
  connectors,
  query,
  chip,
  linked,
  onQuery,
  onChip,
  onOpen,
  onConnect,
  onConnected,
  onCustom,
  onFix,
}: {
  store: ReturnType<typeof visibleApps>
  connectors: readonly ServerConnector[]
  query: string
  chip: ConnectAppChip
  linked: readonly ServerCatalogPlugin[]
  onQuery(value: string): void
  onChip(chip: ConnectAppChip): void
  onOpen(plugin: ServerCatalogPlugin): void
  onConnect(plugin: ServerCatalogPlugin): void
  onConnected(): void
  onCustom(): void
  onFix(plugin: ServerCatalogPlugin, connection: string): void
}) {
  const t = useT()
  const failing = linked.flatMap((plugin) => {
    const found = firstAttention(appConnectors(plugin, connectors))
    return found ? [{ plugin, connection: found.connection }] : []
  })
  const first = failing[0] ?? null
  const working = linked.filter((plugin) => isPluginConnected(plugin, connectors))
  const showCustom = query.trim() === '' && (chip === 'all' || chip === 'more')
  return (
    <>
      {first && (
        <button
          type="button"
          className="connect-apps-attention"
          onClick={() => onFix(first.plugin, first.connection.id)}
        >
          <span className="connect-app-dot" aria-hidden="true" />
          <span className="connect-apps-attention-text">
            <span className="connect-apps-attention-title">
              {failing.length > 1
                ? t('connectors.apps.attentionMany', {
                    name: first.plugin.title,
                    count: failing.length - 1,
                  })
                : t('connectors.apps.attention', { name: first.plugin.title })}
            </span>
            <span className="connect-apps-attention-reason">{attentionLine(first.connection)}</span>
          </span>
        </button>
      )}
      <div className="connect-apps-connected">
        <div className="connect-apps-stack">
          {working.slice(0, 5).map((plugin) => (
            <AppMark key={plugin.id} id={plugin.icon} image={plugin.image} />
          ))}
        </div>
        <button type="button" className="text-button" onClick={onConnected}>
          {t('connectors.apps.connectedCount', { count: working.length })}
        </button>
      </div>
      <label className="connect-apps-search">
        <Icon name="search" />
        <input
          aria-label={t('connectors.apps.search')}
          value={query}
          placeholder={t('connectors.apps.search')}
          onChange={(event) => onQuery(event.target.value)}
        />
      </label>
      <div className="connect-apps-chips" role="group" aria-label={t('connectors.apps.categories')}>
        {CONNECT_APP_CHIPS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="connect-apps-chip"
            aria-pressed={chip === item.id}
            onClick={() => onChip(item.id)}
          >
            {t(item.label)}
          </button>
        ))}
      </div>
      {connectStoreEmpty(store) ? (
        <section className="connect-apps-section" aria-label={store.heading}>
          <h3 className="connect-apps-heading">{store.heading}</h3>
          <p className="connect-apps-empty">{t('connectors.apps.empty')}</p>
        </section>
      ) : (
        store.sections.map((section) => (
          <section
            key={section.heading}
            className="connect-apps-section"
            aria-label={section.heading}
          >
            <h3 className="connect-apps-heading">{section.heading}</h3>
            <AppGrid
              plugins={section.apps}
              connectors={connectors}
              onOpen={onOpen}
              onConnect={onConnect}
            />
          </section>
        ))
      )}
      {showCustom && (
        <section className="connect-apps-section" aria-label={t('connectors.custom.entry')}>
          <h3 className="connect-apps-heading">{t('connectors.custom.entry')}</h3>
          <article className="connect-app-card">
            <button
              type="button"
              className="connect-app-open"
              aria-label={t('connectors.custom.title')}
              onClick={onCustom}
            >
              <AppMark id="custom" />
              <span className="connect-app-copy">
                <span className="connect-app-name">{t('connectors.custom.title')}</span>
                <span className="connect-app-line">{t('connectors.custom.line')}</span>
              </span>
            </button>
          </article>
        </section>
      )}
    </>
  )
}

function AppGrid({
  plugins,
  connectors,
  onOpen,
  onConnect,
}: {
  plugins: readonly ServerCatalogPlugin[]
  connectors: readonly ServerConnector[]
  onOpen(plugin: ServerCatalogPlugin): void
  onConnect(plugin: ServerCatalogPlugin): void
}) {
  return (
    <div className="connect-apps-grid">
      {plugins.map((plugin) => {
        const connected = isPluginConnected(plugin, connectors)
        return (
          <ConnectAppCard
            key={plugin.id}
            plugin={plugin}
            connected={connected}
            onOpen={() => onOpen(plugin)}
            onConnect={() => onConnect(plugin)}
          />
        )
      })}
    </div>
  )
}

function AppDetail({
  plugin,
  connectors,
  phase,
  error,
  preferred,
  refusal,
  onPreferred,
  fields,
  gateway,
  onGateway,
  ownClient,
  onOwnClient,
  thisMac,
  way,
  onWay,
  onField,
  onConnect,
  api,
  focus,
  offline,
}: {
  plugin: ServerCatalogPlugin
  connectors: readonly ServerConnector[]
  phase: Phase
  error: string | null
  preferred: string | null
  refusal: Refusal | null
  onPreferred(id: string): void
  fields: Record<string, string>
  gateway: string
  onGateway(value: string): void
  ownClient: boolean
  onOwnClient(on: boolean): void
  thisMac: ServerThisMac | null
  way: ConnectWay
  onWay(way: ConnectWay): void
  onField(id: string, value: string): void
  onConnect(): void
  api: ServerConnectorsApi
  focus: string | null
  offline: boolean
}) {
  const t = useT()
  const linkedConnectors = appConnectors(plugin, connectors)
  const pathConnectors = activeConnectors(plugin, connectors)
  const legacyOnly = legacyOnlyGoogleConnection(plugin, connectors)
  const custom = isCustomApp(plugin, connectors)
  const device = macConnector(plugin, thisMac)
  const mac = device === null ? null : thisMac
  const iphone = device?.id === IPHONE_CONNECTOR
  const onMac = mac !== null && way === 'mac'
  const unreachable = mac === null && needsThisMac(plugin)
  const connected =
    phase === 'connected' ||
    (mac === null
      ? isPluginConnected(plugin, connectors)
      : wayConnected(plugin, connectors, way, thisMac))
  const repair =
    !connected &&
    !onMac &&
    pathConnectors.some(
      (item) =>
        item.auth !== 'local' && item.connections.some((entry) => entry.state !== 'disabled'),
    )
  const hideConnect =
    repair || custom || (pathConnectors.length > 0 && pathConnectors.every((item) => !item.enabled))
  const viaGateway = onMac || hideConnect ? null : gatewayConnector(plugin)
  const gatewayShown = viaGateway !== null && !connected
  const gatewayTyped = viaGateway !== null && gateway.trim() !== ''
  const preferredConnector =
    preferred === null ? null : (plugin.connectors.find((item) => item.id === preferred) ?? null)
  const connector =
    onMac || hideConnect
      ? null
      : gatewayTyped
        ? viaGateway
        : (preferredConnector ?? passwordConnector(plugin))
  const refusedAlternative =
    refusal?.alternative === null || refusal?.alternative === undefined
      ? null
      : (plugin.connectors.find((item) => item.id === refusal.alternative) ?? null)
  const refusedLabel = refusedAlternative?.keyFields[0]?.label ?? refusedAlternative?.title ?? null
  const refusedText =
    refusal === null
      ? null
      : refusedAlternative !== null && refusedLabel !== null
        ? t('connectors.apps.registrationRefused', {
            name: plugin.title,
            alternative: lowerFirst(refusedLabel),
          })
        : t('connectors.apps.registrationRefusedNoAlternative', { name: plugin.title })
  const refusalShown = !connected && refusedText !== null
  const refusedHere = refusal !== null && !connected && refusal.connector === connector?.id
  const refusedHelp =
    refusedAlternative === null ? null : (CONNECTOR_HELP[refusedAlternative.id] ?? null)
  const tokenHelp = connector === null ? null : (CONNECTOR_HELP[connector.id] ?? null)
  const tokenNote = tokenHelp?.note !== undefined && !refusalShown && !connected ? tokenHelp : null
  const fresh = onMac && phase === 'idle' && !connected
  const label = fresh && !iphone ? t('connectors.apps.allowOnMac') : actionLabel(phase, connected)
  const name = fresh
    ? iphone
      ? t('connectors.apps.connectIphoneOn', { name: mac.name })
      : t('connectors.apps.allowIcloudOn', { name: mac.name })
    : actionName(plugin.title, phase, connected)
  const access = onMac ? (macConnection(plugin, connectors, thisMac)?.detail ?? null) : null
  const choice = mac !== null && !iphone
  const includes = includedItems(plugin)
  return (
    <div className="connect-apps-hero">
      <AppMark id={plugin.icon} image={plugin.image} />
      <h3 className="connect-apps-name">{plugin.title}</h3>
      <p className="connect-apps-description">{plugin.summary}</p>
      {legacyOnly ? (
        <p className="connect-apps-description connect-apps-way-note">
          {t('connectors.apps.legacyNote', { name: plugin.title })}
        </p>
      ) : null}
      {connected ? null : onMac ? (
        <p className="connect-apps-description connect-apps-way-note">
          {iphone
            ? t('connectors.apps.iphoneNote', { name: mac.name })
            : t('connectors.apps.macNote', { name: mac.name })}
        </p>
      ) : unreachable ? (
        <p className="connect-apps-description connect-apps-way-note">
          {t('connectors.apps.iphoneNeedsMac')}
        </p>
      ) : mac !== null ? (
        <p className="connect-apps-description connect-apps-way-note">
          {t('connectors.apps.passwordNote')}
        </p>
      ) : null}
      {tokenNote?.note ? (
        <p className="connect-apps-description connect-apps-way-note">
          {t(tokenNote.note)}{' '}
          <a className="connect-apps-link" href={tokenNote.href}>
            {t(tokenNote.link)}
          </a>
        </p>
      ) : null}
      {connector?.auth === 'key' ? (
        <div className="connect-apps-fields">
          {connector.keyFields.map((field) => {
            const help = FIELD_HELP[`${connector.id}/${field.id}`]
            return (
              <Fragment key={field.id}>
                <label>
                  {field.label}
                  <input
                    aria-label={field.label}
                    type={field.secret ? 'password' : 'text'}
                    value={fields[field.id] ?? ''}
                    onChange={(event) => onField(field.id, event.target.value)}
                  />
                </label>
                {help ? <FieldHelp help={help} /> : null}
              </Fragment>
            )
          })}
        </div>
      ) : null}
      {gatewayShown ? (
        <div className="connect-apps-fields connect-apps-gateway">
          <label>
            {t('connectors.google.gatewayUrl')}
            <input
              aria-label={t('connectors.google.gatewayUrl')}
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://gateway.example.com"
              disabled={phase === 'connecting'}
              value={gateway}
              onChange={(event) => onGateway(event.target.value)}
            />
          </label>
          <p className="connect-apps-description connect-apps-way-note">
            {googleMcpEnabled()
              ? t('connectors.google.gatewayHintOwn')
              : t('connectors.google.gatewayHint')}
          </p>
        </div>
      ) : null}
      {connector !== null && !connected && googleClient(connector) ? (
        <label className="connect-apps-own-client">
          <Switch.Root
            className="switch"
            checked={ownClient}
            onCheckedChange={onOwnClient}
            disabled={phase === 'connecting'}
            aria-label={t('connectors.google.ownClient')}
          >
            <Switch.Thumb className="switch-thumb" />
          </Switch.Root>
          <span>{t('connectors.google.ownClient')}</span>
        </label>
      ) : null}
      {connector !== null && !connected && googleClient(connector) && !ownClient ? (
        <p className="connect-apps-description connect-apps-way-note">
          {t('connectors.google.unverified')}
        </p>
      ) : null}
      {connector !== null && !connected && googleClient(connector) && ownClient ? (
        <>
          <GoogleClientGuide />
          <div className="connect-apps-fields">
            <label>
              {t('connectors.clientId')}
              <input
                aria-label={t('connectors.clientId')}
                autoComplete="off"
                spellCheck={false}
                value={fields[GOOGLE_CLIENT_ID] ?? ''}
                onChange={(event) => onField(GOOGLE_CLIENT_ID, event.target.value)}
              />
            </label>
            <label>
              {t('connectors.clientSecret')}
              <input
                aria-label={t('connectors.clientSecret')}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={fields[GOOGLE_CLIENT_SECRET] ?? ''}
                onChange={(event) => onField(GOOGLE_CLIENT_SECRET, event.target.value)}
              />
            </label>
          </div>
        </>
      ) : null}
      {hideConnect && !choice ? null : (
        <div className="connect-apps-act">
          {hideConnect ? null : refusedHere ? (
            refusedAlternative === null ? null : (
              <button
                type="button"
                className="text-button connect-apps-action"
                data-variant="primary"
                aria-label={t('connectors.apps.useAlternative', {
                  name: refusedAlternative.title,
                })}
                onClick={() => onPreferred(refusedAlternative.id)}
              >
                {t('connectors.apps.useAlternative', { name: refusedAlternative.title })}
              </button>
            )
          ) : (
            <>
              <button
                type="button"
                className="text-button connect-apps-action"
                data-variant="primary"
                data-connect={phase === 'idle' && connected ? 'connected' : phase}
                aria-label={name}
                disabled={unreachable || phase === 'connecting' || (connected && phase !== 'error')}
                onClick={onConnect}
              >
                {label}
              </button>
              {error && !refusalShown ? (
                <p className="connect-apps-error" role="alert">
                  {error}
                </p>
              ) : null}
              {access && !error && !refusalShown ? (
                <p className="connect-apps-description connect-apps-access" role="status">
                  {access}
                </p>
              ) : null}
            </>
          )}
          {refusalShown ? (
            <>
              <p className="connect-apps-error" role="alert">
                {refusedText}
              </p>
              {refusedHelp ? (
                <a className="connect-apps-link" href={refusedHelp.href}>
                  {t(refusedHelp.link)}
                </a>
              ) : null}
            </>
          ) : null}
          {choice ? (
            <button
              type="button"
              className="link-button"
              disabled={phase === 'connecting'}
              onClick={() => onWay(way === 'mac' ? 'password' : 'mac')}
            >
              {way === 'mac' ? t('connectors.apps.usePassword') : t('connectors.apps.useMac')}
            </button>
          ) : null}
        </div>
      )}
      <ConnectAppManage
        key={linkedConnectors.map((item) => item.id).join(',')}
        api={api}
        connectors={linkedConnectors}
        parts={plugin.parts}
        focus={focus}
        gateway={gatewayShown ? gateway : ''}
        disabled={offline}
      />
      <Fold
        section
        title={t('connectors.apps.includes')}
        summary={
          includes.length === 0
            ? t('connectors.apps.nothingElse')
            : includes.map((item) => item.title).join(', ')
        }
      >
        {includes.length === 0 ? null : (
          <ul className="connect-apps-includes">
            {includes.map((item) => (
              <li key={item.key}>
                <AppMark id={item.icon} image={item.image} />
                <span>{item.title}</span>
              </li>
            ))}
          </ul>
        )}
      </Fold>
      <Fold
        section
        title={t('connectors.apps.information')}
        summary={[plugin.developer, categoryLabel(plugin.category)].filter(Boolean).join(' · ')}
      >
        <p className="connect-apps-description">{plugin.description}</p>
        <dl className="connect-apps-facts">
          <Fact label={t('connectors.apps.capabilities')} value={capabilityLine(plugin)} />
          <Fact label={t('connectors.apps.developer')} value={plugin.developer || '—'} />
          <Fact label={t('connectors.apps.category')} value={categoryLabel(plugin.category)} />
          <Fact
            label={t('connectors.apps.website')}
            value={plugin.website || '—'}
            href={plugin.website}
          />
          <Fact label={t('connectors.apps.availability')} value={availability(plugin)} />
        </dl>
      </Fold>
    </div>
  )
}

const FIELD_HELP: Readonly<Record<string, { text: MessageKey; href: string; link: string }>> = {
  'icloud/app-password': {
    text: 'connectors.apps.help.icloudPassword',
    href: 'https://appleid.apple.com',
    link: 'appleid.apple.com',
  },
}

function FieldHelp({ help }: { help: { text: MessageKey; href: string; link: string } }) {
  const t = useT()
  return (
    <Collapsible.Root className="connect-apps-help">
      <Collapsible.Trigger className="link-button">
        {t('connectors.apps.howToGet')}
      </Collapsible.Trigger>
      <Collapsible.Content className="connect-apps-help-body">
        <p className="connect-apps-description">{t(help.text)}</p>
        <a className="connect-apps-link" href={help.href}>
          {help.link}
        </a>
      </Collapsible.Content>
    </Collapsible.Root>
  )
}

function ConnectedList({
  plugins,
  connectors,
  onOpen,
}: {
  plugins: readonly ServerCatalogPlugin[]
  connectors: readonly ServerConnector[]
  onOpen(plugin: ServerCatalogPlugin, connection: string | null): void
}) {
  const t = useT()
  if (plugins.length === 0)
    return <p className="connect-apps-description">{t('connectors.apps.noneConnected')}</p>
  return (
    <div className="connect-apps-grid">
      {plugins.map((plugin) => {
        const found = firstAttention(appConnectors(plugin, connectors))
        return (
          <ConnectAppCard
            key={plugin.id}
            plugin={plugin}
            connected={isPluginConnected(plugin, connectors)}
            legacy={legacyOnlyGoogleConnection(plugin, connectors)}
            attention={found ? attentionLine(found.connection) : null}
            onOpen={() => onOpen(plugin, found?.connection.id ?? null)}
          />
        )
      })}
    </div>
  )
}

function Fact({ label, value, href }: { label: string; value: string; href?: string }) {
  const link = href?.startsWith('https://') || href?.startsWith('http://') ? href : null
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {link ? (
          <a className="connect-apps-link" href={link}>
            {value}
          </a>
        ) : (
          value
        )}
      </dd>
    </div>
  )
}

function actionLabel(phase: Phase, connected: boolean): string {
  if (phase === 'connecting') return translate('connectors.connecting')
  if (phase === 'error') return translate('common.retry')
  if (connected) return translate('connectors.apps.checkConnected')
  return translate('common.connect')
}

function actionName(title: string, phase: Phase, connected: boolean): string {
  if (phase === 'connecting') return translate('connectors.apps.connectingName', { name: title })
  if (phase === 'error') return translate('connectors.apps.retryName', { name: title })
  if (connected) return translate('connectors.card.connectedName', { name: title })
  return translate('connectors.card.connectName', { name: title })
}

function capabilityLine(plugin: ServerCatalogPlugin): string {
  const auths = [...new Set(plugin.connectors.map((connector) => connector.auth))]
  if (auths.length === 0) return translate('connectors.apps.capability.none')
  return auths.map((auth) => capabilityText(auth)).join(', ')
}

function availability(plugin: ServerCatalogPlugin): string {
  const local =
    plugin.category === 'this-mac' ||
    plugin.connectors.some((connector) => connector.auth === 'local')
  return local
    ? translate('connectors.apps.onThisComputer')
    : translate('connectors.apps.includedWithClassify')
}

function missingKey(
  connector: ServerCatalogPlugin['connectors'][number],
  values: Record<string, string>,
): boolean {
  return connector.keyFields.some((field) => (values[field.id] ?? '').trim() === '')
}

function keyValues(
  connector: ServerCatalogPlugin['connectors'][number],
  values: Record<string, string>,
): { field: string; value: string }[] {
  return connector.keyFields.map((field) => ({ field: field.id, value: values[field.id] ?? '' }))
}
