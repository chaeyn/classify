import type { MessageKey } from './i18n'

export const SERVER_CONNECTION_STATES = [
  'loading',
  'connected',
  'needs_auth',
  'needs_permission',
  'error',
  'disabled',
] as const

export type ServerConnectionState = (typeof SERVER_CONNECTION_STATES)[number]

export const SERVER_TOOL_EFFECTS = ['read', 'write', 'send', 'irreversible'] as const

export type ServerToolEffect = (typeof SERVER_TOOL_EFFECTS)[number]

export const SERVER_CONNECTOR_AUTHS = ['oauth', 'key', 'none', 'local'] as const

export type ServerConnectorAuth = (typeof SERVER_CONNECTOR_AUTHS)[number]

export type ServerConnectorTool = {
  name: string
  title: string
  description: string
  effect: ServerToolEffect
  chosen: boolean
}

export type ServerConnection = {
  id: string
  connector: string
  label: string
  state: ServerConnectionState
  detail: string | null
  lastError: string | null
  scopes: readonly string[]
  notes: string
  tools: readonly ServerConnectorTool[]
  toolsFetchedAt: string | null
  isDefault: boolean
  account: string | null
}

export type ServerKeyField = { id: string; label: string; secret: boolean }

export type ServerConnector = {
  id: string
  title: string
  plugin: string | null
  transport: 'http' | 'stdio'
  target: string
  auth: ServerConnectorAuth
  enabled: boolean
  keyFields: readonly ServerKeyField[]
  connections: readonly ServerConnection[]
  icon: string | null
}

export type ServerCatalogPart = { id: string; title: string; icon: string }

export type ServerCatalogPlugin = {
  id: string
  title: string
  summary: string
  version: string
  installed: boolean
  icon: string
  image: string | null
  category: 'productivity' | 'communication' | 'design-media' | 'developer' | 'more' | 'this-mac'
  developer: string
  website: string
  description: string
  recommended: boolean
  parts: readonly ServerCatalogPart[]
  skills: readonly { name: string; description: string }[]
  connectors: readonly {
    id: string
    title: string
    auth: ServerConnectorAuth
    keyFields: readonly ServerKeyField[]
  }[]
}

export type ServerConnectorsSnapshot =
  | { state: 'off' }
  | { state: 'loading' }
  | { state: 'offline'; connectors: readonly ServerConnector[] | null }
  | { state: 'ready'; connectors: readonly ServerConnector[] }
  | { state: 'failed'; error: string }

export type ServerConnectorResult =
  | { ok: true; message: string }
  | { ok: false; error: string; needsClient?: boolean; registrationRefused?: boolean }

export type ServerCatalogResult =
  { ok: true; plugins: readonly ServerCatalogPlugin[] } | { ok: false; error: string }

export type ServerFieldValue = { field: string; value: string }

export type ServerThisMac = { device: string; name: string }

export type ServerConnectInput = {
  connector: string
  label: string
  plugin?: string
  connection?: string
  fields?: readonly ServerFieldValue[]
  clientId?: string
  clientSecret?: string
  gateway?: string
}

export type ServerCustomKeyField = {
  id: string
  label: string
  where: 'header' | 'env'
  name: string
  secret: boolean
}

export type ServerCustomConnector = {
  id: string
  title: string
  auth: ServerConnectorAuth
  target:
    | { transport: 'http'; url: string }
    | { transport: 'stdio'; command: string; args: readonly string[] }
  keyFields: readonly ServerCustomKeyField[]
}

export type ServerConnectorUpdate = {
  id: string
  enabled?: boolean
  tool?: { name: string; effect: ServerToolEffect }
}

export type ServerConnectionUpdate = {
  id: string
  label?: string
  notes?: string
  default?: true
}

export const SERVER_CONNECTORS_CHANNELS = {
  snapshot: 'server-connectors:snapshot',
  catalog: 'server-connectors:catalog',
  install: 'server-connectors:install',
  add: 'server-connectors:add',
  update: 'server-connectors:update',
  remove: 'server-connectors:remove',
  connect: 'server-connectors:connect',
  cancel: 'server-connectors:cancel',
  updateConnection: 'server-connectors:update-connection',
  signOut: 'server-connectors:sign-out',
  test: 'server-connectors:test',
  thisMac: 'server-connectors:this-mac',
  changed: 'server-connectors:changed',
} as const

export type ServerConnectorsApi = {
  snapshot(): Promise<ServerConnectorsSnapshot>
  catalog(query: string): Promise<ServerCatalogResult>
  install(plugin: string): Promise<ServerConnectorResult>
  add(input: ServerCustomConnector): Promise<ServerConnectorResult>
  update(input: ServerConnectorUpdate): Promise<ServerConnectorResult>
  remove(id: string): Promise<ServerConnectorResult>
  connect(input: ServerConnectInput): Promise<ServerConnectorResult>
  cancel(): Promise<void>
  updateConnection(input: ServerConnectionUpdate): Promise<ServerConnectorResult>
  signOut(id: string): Promise<ServerConnectorResult>
  test(id: string): Promise<ServerConnectorResult>
  thisMac(): Promise<ServerThisMac | null>
  onChange(listener: (snapshot: ServerConnectorsSnapshot) => void): () => void
}

const CONNECTOR_SLUG = /^[a-z0-9-]{1,32}$/

export const CONNECTION_STATE_LABEL: Record<ServerConnectionState, string> = {
  loading: 'Connecting',
  connected: 'Connected',
  needs_auth: 'Needs sign-in',
  needs_permission: 'Needs permission',
  error: 'Error',
  disabled: 'Turned off',
}

export const CONNECTION_STATE_KEY: Record<ServerConnectionState, MessageKey> = {
  loading: 'connectors.state.loading',
  connected: 'connectors.state.connected',
  needs_auth: 'connectors.state.needsAuth',
  needs_permission: 'connectors.state.needsPermission',
  error: 'connectors.state.error',
  disabled: 'connectors.state.disabled',
}

export const TOOL_EFFECT_LABEL: Record<ServerToolEffect, MessageKey> = {
  read: 'connectors.effect.read',
  write: 'connectors.effect.write',
  send: 'connectors.effect.send',
  irreversible: 'connectors.effect.irreversible',
}

export function isSlug(value: unknown): value is string {
  return typeof value === 'string' && CONNECTOR_SLUG.test(value)
}

export function connectionAddress(connection: Pick<ServerConnection, 'connector' | 'label'>) {
  return `${connection.connector}/${connection.label}`
}

function record(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null
}

function text(raw: unknown, max: number): string | null {
  return typeof raw === 'string' && raw.length <= max ? raw : null
}

function filled(raw: unknown, max: number): string | null {
  const value = text(raw, max)?.trim()
  return value ? value : null
}

function oneOf<T extends string>(values: readonly T[], raw: unknown): T | null {
  return values.find((value) => value === raw) ?? null
}

export function parseConnectionId(raw: unknown): string | null {
  return typeof raw === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(raw) ? raw : null
}

function parseFields(raw: unknown): ServerFieldValue[] | null {
  if (!Array.isArray(raw) || raw.length > 32) return null
  const fields: ServerFieldValue[] = []
  for (const item of raw) {
    const value = record(item)
    if (!value || !isSlug(value.field)) return null
    const entry = text(value.value, 4096)
    if (entry === null) return null
    fields.push({ field: value.field, value: entry })
  }
  return fields
}

export function parseConnectInput(raw: unknown): ServerConnectInput | null {
  const value = record(raw)
  if (!value || !isSlug(value.connector) || typeof value.label !== 'string') return null
  if (value.label !== '' && !isSlug(value.label)) return null
  const input: ServerConnectInput = { connector: value.connector, label: value.label }
  if (value.plugin !== undefined) {
    if (!isSlug(value.plugin)) return null
    input.plugin = value.plugin
  }
  if (value.connection !== undefined) {
    const id = parseConnectionId(value.connection)
    if (!id) return null
    input.connection = id
  }
  if (value.fields !== undefined) {
    const fields = parseFields(value.fields)
    if (!fields) return null
    input.fields = fields
  }
  if (value.clientId !== undefined) {
    const clientId = filled(value.clientId, 512)
    if (!clientId) return null
    input.clientId = clientId
  }
  if (value.clientSecret !== undefined) {
    const secret = filled(value.clientSecret, 16_384)
    if (!secret) return null
    input.clientSecret = secret
  }
  if (value.gateway !== undefined) {
    const gateway = text(value.gateway, 2048)
    if (gateway === null) return null
    if (gateway.trim() !== '') input.gateway = gateway.trim()
  }
  return input
}

function parseKeyField(raw: unknown): ServerCustomKeyField | null {
  const value = record(raw)
  if (!value || !isSlug(value.id)) return null
  const label = filled(value.label, 200)
  const where = oneOf(['header', 'env'] as const, value.where)
  const name = filled(value.name, 128)
  if (!label || !where || !name || typeof value.secret !== 'boolean') return null
  return { id: value.id, label, where, name, secret: value.secret }
}

export function parseCustomConnector(raw: unknown): ServerCustomConnector | null {
  const value = record(raw)
  const target = record(value?.target)
  if (!value || !target || !isSlug(value.id)) return null
  const title = filled(value.title, 200)
  const auth = oneOf(SERVER_CONNECTOR_AUTHS, value.auth)
  if (!title || !auth || !Array.isArray(value.keyFields) || value.keyFields.length > 16) return null
  const keyFields = value.keyFields.map(parseKeyField)
  if (keyFields.some((field) => field === null)) return null
  const fields = keyFields as ServerCustomKeyField[]
  if (target.transport === 'http') {
    const url = filled(target.url, 2048)
    return url
      ? { id: value.id, title, auth, target: { transport: 'http', url }, keyFields: fields }
      : null
  }
  if (target.transport === 'stdio') {
    const command = filled(target.command, 1024)
    if (!command || !Array.isArray(target.args) || target.args.length > 64) return null
    const args = target.args.map((arg) => text(arg, 1024))
    if (args.some((arg) => arg === null)) return null
    return {
      id: value.id,
      title,
      auth,
      target: { transport: 'stdio', command, args: args as string[] },
      keyFields: fields,
    }
  }
  return null
}

export function parseConnectorUpdate(raw: unknown): ServerConnectorUpdate | null {
  const value = record(raw)
  if (!value || !isSlug(value.id)) return null
  const update: ServerConnectorUpdate = { id: value.id }
  if (value.enabled !== undefined) {
    if (typeof value.enabled !== 'boolean') return null
    update.enabled = value.enabled
  }
  if (value.tool !== undefined) {
    const tool = record(value.tool)
    const name = typeof tool?.name === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(tool.name)
    const effect = oneOf(SERVER_TOOL_EFFECTS, tool?.effect)
    if (!tool || !name || !effect) return null
    update.tool = { name: tool.name as string, effect }
  }
  return update.enabled === undefined && update.tool === undefined ? null : update
}

export function parseConnectionUpdate(raw: unknown): ServerConnectionUpdate | null {
  const value = record(raw)
  const id = parseConnectionId(value?.id)
  if (!value || !id) return null
  const update: ServerConnectionUpdate = { id }
  if (value.label !== undefined) {
    if (!isSlug(value.label)) return null
    update.label = value.label
  }
  if (value.notes !== undefined) {
    const notes = text(value.notes, 8000)
    if (notes === null) return null
    update.notes = notes
  }
  if (value.default !== undefined) {
    if (value.default !== true) return null
    update.default = true
  }
  return Object.keys(update).length > 1 ? update : null
}

export function parseSlug(raw: unknown): string | null {
  return isSlug(raw) ? raw : null
}

export function parseQuery(raw: unknown): string | null {
  return text(raw, 200)
}
