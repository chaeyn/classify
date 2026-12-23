import { randomUUID } from 'node:crypto'
import type {
  Connection,
  Connector,
  EventFrame,
  OAuthCredential,
  ToolRule,
} from '@chaeyn/classify-protocol'
import {
  ACCOUNT_LABEL_REQUIRED,
  canLeaveGoogleLabelBlank,
  chooseAccountLabel,
} from '../../shared/account-label'
import {
  connectionAddress,
  CONNECTION_STATE_LABEL,
  isSlug,
  type ServerCatalogResult,
  type ServerConnectInput,
  type ServerConnection,
  type ServerConnectionUpdate,
  type ServerConnector,
  type ServerConnectorResult,
  type ServerConnectorsSnapshot,
  type ServerConnectorUpdate,
  type ServerCustomConnector,
  type ServerThisMac,
} from '../../shared/server-connectors'
import {
  GATEWAY_INVALID,
  GATEWAY_NEEDED,
  gatewayResource,
  parseGatewayUrl,
  placeholderProduct,
} from '../../shared/google-workspace'
import type { ServerSettingsSource } from './settings'
import { findThisMac, type ThisMacPlace } from './this-mac'

type ConnectorSignInInput = {
  serverUrl: string
  clientId?: string
  clientSecret?: string
  scope?: string
  signal: AbortSignal
  result?: Promise<ServerConnectorResult>
}

type ConnectorSignInResult =
  | { ok: true; credential: OAuthCredential }
  | { ok: false; reason: 'needs_client' }
  | { ok: false; reason: 'registration_refused'; status: number }

export type ConnectorSignIn = (input: ConnectorSignInInput) => Promise<ConnectorSignInResult>

export type ServerConnectorsService = {
  snapshot(): ServerConnectorsSnapshot
  catalog(query: string): Promise<ServerCatalogResult>
  install(plugin: string): Promise<ServerConnectorResult>
  add(input: ServerCustomConnector): Promise<ServerConnectorResult>
  update(input: ServerConnectorUpdate): Promise<ServerConnectorResult>
  remove(id: string): Promise<ServerConnectorResult>
  connect(input: ServerConnectInput): Promise<ServerConnectorResult>
  cancel(): void
  updateConnection(input: ServerConnectionUpdate): Promise<ServerConnectorResult>
  signOut(id: string): Promise<ServerConnectorResult>
  test(id: string): Promise<ServerConnectorResult>
  thisMac(): Promise<ServerThisMac | null>
  onChange(listener: (snapshot: ServerConnectorsSnapshot) => void): () => void
  stop(): void
}

type ServerConnectorsServiceDeps = {
  source: ServerSettingsSource
  signIn: ConnectorSignIn
  newId?: () => string
  log?: (message: string) => void
  onSignInFinished?: () => void
  thisMac?: ThisMacPlace
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function failed(error: unknown): ServerConnectorResult {
  return { ok: false, error: errorText(error) }
}

function registrationRefused(connector: Connector): ServerConnectorResult {
  return {
    ok: false,
    registrationRefused: true,
    error: `${connector.title} only allows approved apps to sign in this way.`,
  }
}

function targetText(connector: Connector): string {
  const target = connector.target
  if (target.transport === 'http') return target.url
  return [target.command, ...target.args].join(' ')
}

function signInTarget(
  connector: Connector,
  url: string,
  input: ServerConnectInput,
  existing: Connection | undefined,
): { url: string; reuse: boolean } | { error: string } {
  const product = placeholderProduct(url)
  if (product === null) return { url, reuse: true }
  const typed = input.gateway?.trim() ?? ''
  const remembered =
    existing?.issuer ?? connector.connections.find((item) => item.issuer !== null)?.issuer ?? ''
  const source = typed === '' ? remembered : typed
  if (source === '') return { error: `${connector.title}: ${GATEWAY_NEEDED}` }
  const gateway = parseGatewayUrl(source)
  if (gateway === null) return { error: GATEWAY_INVALID }
  const reuse = existing?.issuer !== undefined && parseGatewayUrl(existing.issuer ?? '') === gateway
  return { url: gatewayResource(gateway, product), reuse }
}

const STORED_ICON = /^data:image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,/

function storedIcon(icon: string | null | undefined): string | null {
  return typeof icon === 'string' && STORED_ICON.test(icon) ? icon : null
}

function toView(connector: Connector): ServerConnector {
  const rules = new Map(connector.toolRules.map((rule) => [rule.name, rule]))
  return {
    id: connector.id,
    title: connector.title,
    plugin: connector.plugin,
    icon: storedIcon(connector.icon),
    transport: connector.target.transport,
    target: targetText(connector),
    auth: connector.auth,
    enabled: connector.enabled,
    keyFields: connector.keyFields.map((field) => ({
      id: field.id,
      label: field.label,
      secret: field.secret,
    })),
    connections: connector.connections.map((connection): ServerConnection => ({
      id: connection.id,
      connector: connection.connector,
      label: connection.label,
      state: connector.enabled ? connection.state : 'disabled',
      detail: connection.detail,
      lastError: connection.lastError,
      scopes: connection.scopes,
      notes: connection.notes,
      tools: connection.tools.map((tool) => {
        const rule = rules.get(tool.name)
        return {
          name: tool.name,
          title: tool.title || tool.name,
          description: tool.description,
          effect: rule?.effect ?? tool.effect,
          chosen: rule !== undefined,
        }
      }),
      toolsFetchedAt: connection.toolsFetchedAt,
      isDefault: connector.defaultConnection === connection.id,
      account: connection.account ?? null,
    })),
  }
}

function stateMessage(connection: Connection): string {
  const address = connectionAddress(connection)
  if (connection.state === 'connected') return `Connected ${address}.`
  const reason = connection.detail ?? connection.lastError
  return `${address}: ${CONNECTION_STATE_LABEL[connection.state]}${reason ? ` · ${reason}` : ''}`
}

export function createServerConnectorsService(
  deps: ServerConnectorsServiceDeps,
): ServerConnectorsService {
  const { source } = deps
  const newKey = deps.newId ?? randomUUID
  const listeners = new Set<(snapshot: ServerConnectorsSnapshot) => void>()
  const rows = new Map<string, Connector>()
  let loaded = false
  let error: string | null = null
  let loading = false
  let generation = 0
  let connected = false
  let signing: AbortController | null = null
  const refusedRegistrations = new Set<string>()

  const view = (): ServerConnector[] =>
    [...rows.values()].sort((a, b) => a.title.localeCompare(b.title)).map(toView)

  const snapshot = (): ServerConnectorsSnapshot => {
    if (source.url() === null) return { state: 'off' }
    if (!source.isConnected()) return { state: 'offline', connectors: loaded ? view() : null }
    if (loaded) return { state: 'ready', connectors: view() }
    if (error !== null && !loading) return { state: 'failed', error }
    return { state: 'loading' }
  }

  let last = JSON.stringify(snapshot())

  const emit = () => {
    const next = snapshot()
    const text = JSON.stringify(next)
    if (text === last) return
    last = text
    for (const listener of listeners) listener(next)
  }

  const putConnector = (connector: Connector) => {
    rows.set(connector.id, connector)
    emit()
  }

  const putConnection = (connection: Connection) => {
    const owner = rows.get(connection.connector)
    if (!owner) return
    const known = owner.connections.some((item) => item.id === connection.id)
    const connections = known
      ? owner.connections.map((item) => (item.id === connection.id ? connection : item))
      : [...owner.connections, connection]
    rows.set(owner.id, { ...owner, connections })
    emit()
  }

  const dropConnection = (id: string) => {
    for (const owner of rows.values()) {
      if (!owner.connections.some((item) => item.id === id)) continue
      rows.set(owner.id, {
        ...owner,
        connections: owner.connections.filter((item) => item.id !== id),
        defaultConnection: owner.defaultConnection === id ? null : owner.defaultConnection,
      })
      emit()
      return
    }
  }

  const findConnection = (id: string): Connection | null => {
    for (const owner of rows.values()) {
      const found = owner.connections.find((item) => item.id === id)
      if (found) return found
    }
    return null
  }

  const hydrate = async () => {
    generation += 1
    const run = generation
    loading = true
    emit()
    try {
      const result = await source.call('connector.list', {})
      if (run !== generation) return
      rows.clear()
      for (const connector of result.connectors) rows.set(connector.id, connector)
      for (const id of [...refusedRegistrations]) {
        if (!rows.has(id)) refusedRegistrations.delete(id)
      }
      loaded = true
      loading = false
      error = null
      emit()
    } catch (failure) {
      if (run !== generation) return
      loading = false
      error = errorText(failure)
      deps.log?.(`connector.list failed: ${error}`)
      emit()
    }
  }

  const handleStatus = () => {
    if (source.url() === null) {
      generation += 1
      rows.clear()
      loaded = false
      loading = false
      error = null
      connected = false
      signing?.abort()
      emit()
      return
    }
    const now = source.isConnected()
    if (now && !connected) void hydrate()
    connected = now
    emit()
  }

  const handleEvent = (frame: EventFrame) => {
    if (frame.event === 'connector') {
      if (frame.data.change === 'upsert') putConnector(frame.data.connector)
      else if (rows.delete(frame.data.id)) emit()
    } else if (frame.event === 'connection') {
      if (frame.data.change === 'upsert') {
        if (rows.has(frame.data.connection.connector)) putConnection(frame.data.connection)
        else void hydrate()
      } else dropConnection(frame.data.id)
    } else if (frame.event === 'reset' && source.isConnected()) void hydrate()
  }

  const offEvent = source.onEvent(handleEvent)
  const offStatus = source.onStatusChange(handleStatus)
  handleStatus()

  const offline = (): ServerConnectorResult | null =>
    source.isConnected() ? null : { ok: false, error: 'Classify Server is not connected.' }

  const attempt = async (
    action: () => Promise<ServerConnectorResult>,
  ): Promise<ServerConnectorResult> => {
    const refused = offline()
    if (refused) return refused
    try {
      return await action()
    } catch (failure) {
      return failed(failure)
    }
  }

  const install = async (plugin: string) => {
    const result = await source.call('plugin.install', { key: newKey(), catalog: plugin })
    const listed = await source.call('connector.list', {})
    for (const connector of listed.connectors) rows.set(connector.id, connector)
    emit()
    return result.plugin
  }

  const signInOAuth = async (
    connector: Connector,
    input: ServerConnectInput,
  ): Promise<ServerConnectorResult> => {
    if (connector.target.transport !== 'http') {
      return { ok: false, error: `${connector.title} has no remote address to sign in to.` }
    }
    const existing =
      connector.connections.find((item) => item.id === input.connection) ??
      connector.connections.find((item) => item.label === input.label)
    const target = signInTarget(connector, connector.target.url, input, existing)
    if ('error' in target) return { ok: false, error: target.error }
    const clientId = input.clientId ?? (target.reuse ? existing?.clientId : undefined) ?? undefined
    const scope = existing && existing.scopes.length > 0 ? existing.scopes.join(' ') : undefined
    if (clientId === undefined && refusedRegistrations.has(connector.id)) {
      return registrationRefused(connector)
    }
    signing?.abort()
    const controller = new AbortController()
    signing = controller
    let settle: (result: ServerConnectorResult) => void = () => undefined
    const result = new Promise<ServerConnectorResult>((resolve) => {
      settle = resolve
    })
    const outcome = await signInOAuthOnce(connector, input, controller, result, {
      url: target.url,
      clientId,
      scope,
    })
    settle(outcome)
    if (!controller.signal.aborted) deps.onSignInFinished?.()
    return outcome
  }

  const signInOAuthOnce = async (
    connector: Connector,
    input: ServerConnectInput,
    controller: AbortController,
    result: Promise<ServerConnectorResult>,
    known: { url: string; clientId: string | undefined; scope: string | undefined },
  ): Promise<ServerConnectorResult> => {
    const { clientId, scope } = known
    try {
      const signed = await deps.signIn({
        serverUrl: known.url,
        signal: controller.signal,
        result,
        ...(clientId === undefined ? {} : { clientId }),
        ...(input.clientSecret === undefined ? {} : { clientSecret: input.clientSecret }),
        ...(scope === undefined ? {} : { scope }),
      })
      if (!signed.ok) {
        if (signed.reason === 'registration_refused' && signed.status === 403) {
          refusedRegistrations.add(connector.id)
          return registrationRefused(connector)
        }
        return {
          ok: false,
          needsClient: true,
          error: `${connector.title} needs your own app. Enter its client id, and its secret if it has one.`,
        }
      }
      const current = rows.get(connector.id) ?? connector
      const account = signed.credential.account ?? null
      const chosen = chooseAccountLabel(current, input, account)
      if ('error' in chosen) return { ok: false, error: chosen.error }
      const added = await source.call('connection.add', {
        id: chosen.id,
        connector: connector.id,
        label: chosen.label,
        oauth: signed.credential,
      })
      putConnection(added)
      return added.state === 'error' || added.state === 'needs_permission'
        ? { ok: false, error: stateMessage(added) }
        : {
            ok: true,
            message: `Signed in to ${connectionAddress(added)}.${added.detail ? ` ${added.detail}` : ''}`,
          }
    } catch (failure) {
      if (controller.signal.aborted) return { ok: false, error: 'Sign-in was cancelled.' }
      return failed(failure)
    } finally {
      if (signing === controller) signing = null
    }
  }

  const test = async (id: string): Promise<ServerConnectorResult> => {
    const result = await source.call('connection.test', { id })
    const current = findConnection(id)
    const address = current ? connectionAddress(current) : id
    if (result.outcome === 'ok') {
      return {
        ok: true,
        message: `${address} works · ${String(result.tools)} ${result.tools === 1 ? 'tool' : 'tools'}.`,
      }
    }
    return { ok: false, error: `${address}: ${result.error}` }
  }

  return {
    snapshot,
    catalog(query) {
      const refused = offline()
      if (refused && !refused.ok) return Promise.resolve(refused)
      return source.call('plugin.catalog', query.trim() ? { query: query.trim() } : {}).then(
        (result): ServerCatalogResult => ({
          ok: true,
          plugins: result.plugins.map((plugin) => ({
            ...plugin,
            parts: plugin.parts ?? [],
            image: null,
          })),
        }),
        (failure: unknown): ServerCatalogResult => ({ ok: false, error: errorText(failure) }),
      )
    },
    install: (plugin) =>
      attempt(async () => {
        const record = await install(plugin)
        return { ok: true, message: `Installed ${record.title}.` }
      }),
    add: (input) =>
      attempt(async () => {
        const added = await source.call('connector.add', {
          id: input.id,
          title: input.title,
          auth: input.auth,
          target:
            input.target.transport === 'http'
              ? { transport: 'http', url: input.target.url }
              : {
                  transport: 'stdio',
                  command: input.target.command,
                  args: [...input.target.args],
                  cwd: null,
                },
          ...(input.keyFields.length > 0
            ? { keyFields: input.keyFields.map((field) => ({ ...field })) }
            : {}),
        })
        putConnector(added)
        return { ok: true, message: `Added ${added.title}.` }
      }),
    update: (input) =>
      attempt(async () => {
        const current = rows.get(input.id)
        if (!current) return { ok: false, error: 'That connector is no longer on Classify Server.' }
        const tool = input.tool
        const toolRules: ToolRule[] | undefined = tool
          ? [
              ...current.toolRules.filter((rule) => rule.name !== tool.name),
              {
                ...current.toolRules.find((rule) => rule.name === tool.name),
                name: tool.name,
                effect: tool.effect,
              },
            ]
          : undefined
        const updated = await source.call('connector.update', {
          id: input.id,
          key: newKey(),
          ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
          ...(toolRules === undefined ? {} : { toolRules }),
        })
        putConnector(updated)
        if (input.enabled !== undefined) {
          return { ok: true, message: `${updated.title} is ${updated.enabled ? 'on' : 'off'}.` }
        }
        return { ok: true, message: 'Saved.' }
      }),
    remove: (id) =>
      attempt(async () => {
        const current = rows.get(id)
        if (!current) return { ok: true, message: 'Removed.' }
        if (current.plugin !== null) {
          await source.call('plugin.remove', { id: current.plugin, key: newKey() })
          for (const connector of [...rows.values()]) {
            if (connector.plugin === current.plugin) {
              rows.delete(connector.id)
              refusedRegistrations.delete(connector.id)
            }
          }
        } else {
          await source.call('connector.remove', { id, key: newKey() })
          rows.delete(id)
          refusedRegistrations.delete(id)
        }
        emit()
        return { ok: true, message: `Removed ${current.title}.` }
      }),
    connect: (input) =>
      attempt(async () => {
        let connector = rows.get(input.connector)
        if (!connector && input.plugin !== undefined) {
          await install(input.plugin)
          connector = rows.get(input.connector)
        }
        if (!connector) return { ok: false, error: `${input.connector} is not on Classify Server.` }
        if (connector.auth === 'local') {
          return {
            ok: false,
            error: `${connector.title} keeps its own sign-in. Sign in from a terminal on the server host.`,
          }
        }
        if (connector.auth === 'oauth') {
          const known =
            (input.connection !== undefined &&
              connector.connections.some((item) => item.id === input.connection)) ||
            isSlug(input.label) ||
            (input.label === '' && canLeaveGoogleLabelBlank(connector))
          if (!known) return { ok: false, error: ACCOUNT_LABEL_REQUIRED }
          return signInOAuth(connector, input)
        }
        if (!isSlug(input.label)) return { ok: false, error: ACCOUNT_LABEL_REQUIRED }
        const byLabel = connector.connections.find((item) => item.label === input.label)
        const id = input.connection ?? byLabel?.id ?? `${connector.id}-${input.label}`
        const fields = input.fields?.filter((field) => field.value !== '') ?? []
        const added = await source.call('connection.add', {
          id,
          connector: connector.id,
          label: input.label,
          ...(fields.length > 0 ? { fields: fields.map((field) => ({ ...field })) } : {}),
        })
        putConnection(added)
        return test(added.id)
      }),
    cancel() {
      signing?.abort()
    },
    updateConnection: (input) =>
      attempt(async () => {
        const updated = await source.call('connection.update', {
          id: input.id,
          key: newKey(),
          ...(input.label === undefined ? {} : { label: input.label }),
          ...(input.notes === undefined ? {} : { notes: input.notes }),
          ...(input.default ? { default: true as const } : {}),
        })
        putConnection(updated)
        if (input.default) {
          const owner = rows.get(updated.connector)
          if (owner) putConnector({ ...owner, defaultConnection: updated.id })
          return { ok: true, message: `${connectionAddress(updated)} is the default.` }
        }
        return { ok: true, message: 'Saved.' }
      }),
    signOut: (id) =>
      attempt(async () => {
        const current = findConnection(id)
        await source.call('connection.remove', { id, key: newKey() })
        dropConnection(id)
        return { ok: true, message: `Signed out ${current ? connectionAddress(current) : id}.` }
      }),
    test: (id) => attempt(() => test(id)),
    async thisMac() {
      if (deps.thisMac === undefined || !source.isConnected()) return null
      try {
        const { devices } = await source.call('device.list', {})
        return await findThisMac(deps.thisMac, devices)
      } catch {
        return null
      }
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    stop() {
      generation += 1
      signing?.abort()
      offEvent()
      offStatus()
      listeners.clear()
    },
  }
}
