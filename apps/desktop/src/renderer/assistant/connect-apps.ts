import type {
  ServerCatalogPlugin,
  ServerConnection,
  ServerConnector,
  ServerConnectorAuth,
  ServerThisMac,
} from '../../shared/server-connectors'
import {
  GOOGLE_GATEWAY_CONNECTORS,
  GOOGLE_MCP_CONNECTORS,
  googleMcpEnabled,
} from '../../shared/google-workspace'
import { t, type MessageKey } from '../i18n'
import { hasLogo } from './marks/mark-source'

export const CONNECT_APP_CHIPS = [
  { id: 'all', label: 'connectors.apps.chip.all' },
  { id: 'this-mac', label: 'connectors.apps.chip.thisMac' },
  { id: 'productivity', label: 'connectors.apps.chip.productivity' },
  { id: 'communication', label: 'connectors.apps.chip.communication' },
  { id: 'design-media', label: 'connectors.apps.chip.designMedia' },
  { id: 'developer', label: 'connectors.apps.chip.developer' },
  { id: 'more', label: 'connectors.apps.chip.more' },
] as const satisfies readonly { id: string; label: MessageKey }[]

export type ConnectAppChip = (typeof CONNECT_APP_CHIPS)[number]['id']

type AppSection = {
  heading: string
  apps: readonly ServerCatalogPlugin[]
}

export type AppStore = {
  heading: string
  sections: readonly AppSection[]
}

const CATEGORY_LABEL: Record<ServerCatalogPlugin['category'], MessageKey> = {
  productivity: 'connectors.apps.chip.productivity',
  communication: 'connectors.apps.chip.communication',
  'design-media': 'connectors.apps.chip.designMedia',
  developer: 'connectors.apps.chip.developer',
  more: 'connectors.apps.chip.more',
  'this-mac': 'connectors.apps.chip.thisMac',
}

export function categoryLabel(category: string): string {
  if (category in CATEGORY_LABEL)
    return t(CATEGORY_LABEL[category as ServerCatalogPlugin['category']])
  return t('connectors.apps.chip.more')
}

export function capabilityText(auth: ServerConnectorAuth): string {
  if (auth === 'oauth') return t('connectors.apps.capability.oauth')
  if (auth === 'key') return t('connectors.apps.capability.key')
  if (auth === 'local') return t('connectors.apps.capability.local')
  return t('connectors.apps.capability.none')
}

export function pluginMatchesQuery(plugin: ServerCatalogPlugin, query: string): boolean {
  const text = query.trim().toLowerCase()
  if (text.length === 0) return true
  const skills = plugin.skills.flatMap((skill) => [skill.name, skill.description])
  const connectors = plugin.connectors.map((connector) => connector.title)
  return [plugin.title, plugin.summary, plugin.description, ...skills, ...connectors]
    .join('\n')
    .toLowerCase()
    .includes(text)
}

function hasOfficialGoogleConnector(plugin: ServerCatalogPlugin): boolean {
  return (
    googleMcpEnabled() &&
    plugin.connectors.some((connector) => GOOGLE_MCP_CONNECTORS.has(connector.id))
  )
}

export function activeConnectors(
  plugin: ServerCatalogPlugin,
  connectors: readonly ServerConnector[],
): ServerConnector[] {
  const linked = appConnectors(plugin, connectors)
  if (!hasOfficialGoogleConnector(plugin)) return linked
  return linked.filter((connector) => !GOOGLE_GATEWAY_CONNECTORS.has(connector.id))
}

function hasConnection(connector: ServerConnector): boolean {
  return connector.connections.some((item) => item.state !== 'disabled')
}

export function legacyOnlyGoogleConnection(
  plugin: ServerCatalogPlugin,
  connectors: readonly ServerConnector[],
): boolean {
  if (!hasOfficialGoogleConnector(plugin)) return false
  const linked = appConnectors(plugin, connectors)
  const legacy = linked.filter((connector) => GOOGLE_GATEWAY_CONNECTORS.has(connector.id))
  const active = linked.filter((connector) => !GOOGLE_GATEWAY_CONNECTORS.has(connector.id))
  return legacy.some(hasConnection) && !active.some(hasConnection)
}

export function isPluginConnected(
  plugin: ServerCatalogPlugin,
  connectors: readonly ServerConnector[],
): boolean {
  return activeConnectors(plugin, connectors).some((connector) =>
    connector.connections.some((item) => item.state === 'connected'),
  )
}

export function visibleApps(
  plugins: readonly ServerCatalogPlugin[],
  connectors: readonly ServerConnector[],
  chip: ConnectAppChip,
  query: string,
): AppStore {
  if (chip === 'this-mac') {
    const mac = thisMacPlugins(plugins, connectors)
    return single(
      t('connectors.apps.chip.thisMac'),
      mac.filter((plugin) => pluginMatchesQuery(plugin, query)),
    )
  }
  if (query.trim().length > 0) {
    const apps = plugins.filter(
      (plugin) => pluginMatchesQuery(plugin, query) && (chip === 'all' || plugin.category === chip),
    )
    return single(t('connectors.apps.results'), apps)
  }
  if (chip === 'all') {
    const catalog = plugins.filter((plugin) => plugin.category !== 'this-mac')
    return store(t('connectors.apps.allApps'), [
      {
        heading: t('connectors.apps.recommended'),
        apps: catalog.filter((plugin) => plugin.recommended),
      },
      {
        heading: t('connectors.apps.allApps'),
        apps: catalog.filter((plugin) => !plugin.recommended),
      },
      { heading: t('connectors.apps.chip.thisMac'), apps: thisMacPlugins(plugins, connectors) },
    ])
  }
  return single(
    categoryLabel(chip),
    plugins.filter((plugin) => plugin.category === chip),
  )
}

function single(heading: string, apps: readonly ServerCatalogPlugin[]): AppStore {
  return store(heading, [{ heading, apps }])
}

function store(heading: string, sections: readonly AppSection[]): AppStore {
  return {
    heading,
    sections: sections
      .filter((section) => section.apps.length > 0)
      .map((section) => ({ ...section, apps: [...section.apps].sort(byTitle) })),
  }
}

type IncludedItem = {
  readonly key: string
  readonly title: string
  readonly icon: string
  readonly image: string | null
}

export function includedItems(plugin: ServerCatalogPlugin): readonly IncludedItem[] {
  if (plugin.parts.length > 0) {
    return plugin.parts.map((part) => ({
      key: part.id,
      title: part.title,
      icon: part.icon,
      image: null,
    }))
  }
  const seen = new Set<string>()
  const items: IncludedItem[] = []
  const add = (title: string, id: string) => {
    const label = title.trim()
    const key = label.toLowerCase()
    if (key.length === 0 || seen.has(key)) return
    seen.add(key)
    const own = hasLogo(id)
    items.push({
      key,
      title: label,
      icon: own ? id : plugin.icon,
      image: own ? null : plugin.image,
    })
  }
  for (const connector of plugin.connectors) {
    if (connector.id !== MAC_CONNECTOR) add(connector.title, connector.id)
  }
  for (const skill of plugin.skills) add(skillLabel(skill.name), skill.name)
  return items
}

function skillLabel(name: string): string {
  const trimmed = name.trim()
  if (/^[a-z0-9]+$/.test(trimmed)) return trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
  return trimmed
}

type Attention = {
  readonly connector: ServerConnector
  readonly connection: ServerConnection
}

export function needsAttention(connection: ServerConnection): boolean {
  return (
    connection.state === 'error' ||
    connection.state === 'needs_auth' ||
    connection.state === 'needs_permission'
  )
}

export function appConnectors(
  plugin: ServerCatalogPlugin,
  connectors: readonly ServerConnector[],
): ServerConnector[] {
  const ids = new Set(plugin.connectors.map((connector) => connector.id))
  return connectors.filter((connector) => connector.plugin === plugin.id || ids.has(connector.id))
}

export function firstAttention(connectors: readonly ServerConnector[]): Attention | null {
  for (const connector of connectors) {
    if (!connector.enabled) continue
    const connection = connector.connections.find(needsAttention)
    if (connection) return { connector, connection }
  }
  return null
}

export function attentionCount(connectors: readonly ServerConnector[]): number {
  return connectors
    .filter((connector) => connector.enabled)
    .reduce((total, connector) => total + connector.connections.filter(needsAttention).length, 0)
}

export function isCustomApp(
  plugin: ServerCatalogPlugin,
  connectors: readonly ServerConnector[],
): boolean {
  return connectors.some((connector) => connector.plugin === null && connector.id === plugin.id)
}

export function connectedApps(
  plugins: readonly ServerCatalogPlugin[],
  connectors: readonly ServerConnector[],
): ServerCatalogPlugin[] {
  const seen = new Set<string>()
  const found: ServerCatalogPlugin[] = []
  for (const connector of connectors) {
    if (
      connector.plugin !== null &&
      !connector.connections.some((item) => item.state !== 'disabled')
    )
      continue
    const plugin = plugins.find(
      (item) =>
        item.id === connector.plugin || item.connectors.some((entry) => entry.id === connector.id),
    )
    const id = plugin?.id ?? connector.plugin ?? connector.id
    if (seen.has(id)) continue
    seen.add(id)
    found.push(plugin ?? localPlugin(connector))
  }
  const failing = (plugin: ServerCatalogPlugin) =>
    firstAttention(appConnectors(plugin, connectors)) !== null
  return found.sort((left, right) => {
    const order = Number(failing(right)) - Number(failing(left))
    return order !== 0 ? order : byTitle(left, right)
  })
}

function thisMacPlugins(
  plugins: readonly ServerCatalogPlugin[],
  connectors: readonly ServerConnector[],
): ServerCatalogPlugin[] {
  const listed = plugins.filter((plugin) => plugin.category === 'this-mac')
  const known = new Set(
    listed.flatMap((plugin) => [plugin.id, ...plugin.connectors.map((item) => item.id)]),
  )
  const extras: ServerCatalogPlugin[] = []
  for (const connector of connectors) {
    if (connector.auth !== 'local') continue
    if (known.has(connector.id) || (connector.plugin !== null && known.has(connector.plugin)))
      continue
    extras.push(localPlugin(connector))
    known.add(connector.id)
  }
  return [...listed, ...extras]
}

function localPlugin(connector: ServerConnector): ServerCatalogPlugin {
  const id = connector.plugin ?? connector.id
  return {
    id,
    title: connector.title,
    summary: connector.title,
    version: '1.0.0',
    installed: true,
    icon: id,
    image: connector.icon,
    category: 'this-mac',
    developer: '',
    website: '',
    description: connector.title,
    recommended: false,
    parts: [],
    skills: [],
    connectors: [
      {
        id: connector.id,
        title: connector.title,
        auth: 'local',
        keyFields: connector.keyFields.map((field) => ({ ...field })),
      },
    ],
  }
}

function byTitle(left: ServerCatalogPlugin, right: ServerCatalogPlugin): number {
  return left.title < right.title ? -1 : left.title > right.title ? 1 : 0
}

const MAC_CONNECTOR = 'icloud-mac'
export const IPHONE_CONNECTOR = 'iphone'

export const DEVICE_FIELDS: Readonly<Record<string, string>> = {
  [MAC_CONNECTOR]: 'mac',
  [IPHONE_CONNECTOR]: 'host',
}

export type ConnectWay = 'mac' | 'password'

type CatalogConnector = ServerCatalogPlugin['connectors'][number]

function deviceConnector(plugin: ServerCatalogPlugin): CatalogConnector | null {
  return plugin.connectors.find((connector) => connector.id in DEVICE_FIELDS) ?? null
}

export function needsThisMac(plugin: ServerCatalogPlugin): boolean {
  return deviceConnector(plugin) !== null && passwordConnector(plugin) === null
}

export function macConnector(
  plugin: ServerCatalogPlugin,
  thisMac: ServerThisMac | null,
): CatalogConnector | null {
  if (thisMac === null) return null
  return deviceConnector(plugin)
}

export function alternativeConnector(
  plugin: ServerCatalogPlugin,
  current: string,
): CatalogConnector | null {
  return (
    plugin.connectors.find((connector) => connector.id !== current && connector.auth === 'key') ??
    null
  )
}

export function passwordConnector(plugin: ServerCatalogPlugin): CatalogConnector | null {
  return (
    (googleMcpEnabled()
      ? plugin.connectors.find((connector) => GOOGLE_MCP_CONNECTORS.has(connector.id))
      : undefined) ??
    plugin.connectors.find((connector) => !(connector.id in DEVICE_FIELDS)) ??
    null
  )
}

const GOOGLE_GATEWAY_PLUGINS: Readonly<Record<string, string>> = {
  gmail: 'gmail',
  'google-calendar': 'calendar',
  'google-drive': 'drive',
}

export const GATEWAY_INVITE_PLUGIN = 'gmail'

export function gatewayConnector(plugin: ServerCatalogPlugin): CatalogConnector | null {
  const id = GOOGLE_GATEWAY_PLUGINS[plugin.id]
  if (id === undefined || !GOOGLE_GATEWAY_CONNECTORS.has(id)) return null
  return plugin.connectors.find((connector) => connector.id === id) ?? null
}

export function needsGateway(plugin: ServerCatalogPlugin, gateway: string): boolean {
  return gatewayConnector(plugin) !== null && !googleMcpEnabled() && gateway.trim() === ''
}

export function macLabel(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '')
  return slug === '' ? 'this-mac' : slug
}

export function macConnection(
  plugin: ServerCatalogPlugin,
  connectors: readonly ServerConnector[],
  thisMac: ServerThisMac | null,
): ServerConnection | null {
  const id = macConnector(plugin, thisMac)?.id
  if (thisMac === null || id === undefined) return null
  const label = macLabel(thisMac.name)
  const connector = connectors.find((item) => item.id === id)
  return connector?.connections.find((item) => item.label === label) ?? null
}

export function wayConnected(
  plugin: ServerCatalogPlugin,
  connectors: readonly ServerConnector[],
  way: ConnectWay,
  thisMac: ServerThisMac | null,
): boolean {
  if (way === 'mac') return macConnection(plugin, connectors, thisMac)?.state === 'connected'
  const id = passwordConnector(plugin)?.id
  return connectors.some(
    (connector) =>
      connector.id === id && connector.connections.some((item) => item.state === 'connected'),
  )
}
