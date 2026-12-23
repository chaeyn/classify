import { generateKeyPairSync, sign } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SERVER_CONNECTORS_CHANNELS,
  type ServerConnector,
  type ServerConnectorResult,
} from '../../shared/server-connectors'
import { classifyServerAccountSource } from './accounts'
import { connectorPage, desktopConnectorSignIn } from './connector-signin'
import {
  createServerConnectorsService,
  type ConnectorSignIn,
  type ServerConnectorsService,
} from './connectors'
import { registerServerConnectorsIpc } from './connectors-ipc'
import {
  FakeClassifyServer,
  testCatalogPlugin,
  testConnection,
  testConnector,
  testTool,
} from './fake-server'
import { FakeOAuthProvider } from './fake-provider'
import { createClassifyServerService, type ClassifyServerService } from './service'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const step of cleanups.splice(0).reverse()) await step()
})

function identity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: String(publicKey.export({ format: 'jwk' }).x),
    sign: (text: string) => sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64url'),
  }
}

const CREDENTIAL = {
  issuer: 'https://auth.example.com',
  tokenEndpoint: 'https://auth.example.com/token',
  clientId: 'issued-client',
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  expiresAt: '2026-11-20T10:00:00.000Z',
  scopes: ['read'],
  resource: 'https://notes.example.com/mcp',
}

type Client = { connection: ClassifyServerService; connectors: ServerConnectorsService }

function openClient(
  signIn: ConnectorSignIn = async () => ({ ok: true, credential: CREDENTIAL }),
  onSignInFinished?: () => void,
): Client {
  let text: string | null = null
  const connection = createClassifyServerService({
    file: { read: () => text, write: (next) => (text = next) },
    identity: identity(),
    headers: () => undefined,
    fetch: (url, init) => fetch(url, init),
    deviceName: 'Maru (desktop)',
    log: () => undefined,
    client: { delay: () => 5 },
  })
  const connectors = createServerConnectorsService({
    source: classifyServerAccountSource(connection),
    signIn,
    ...(onSignInFinished === undefined ? {} : { onSignInFinished }),
  })
  cleanups.push(() => {
    connectors.stop()
    connection.stop()
  })
  return { connection, connectors }
}

async function startServer() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  return server
}

async function pair(server: FakeClassifyServer, client: Client) {
  const paired = await client.connection.pair({ url: server.url, code: server.issueCode() })
  expect(paired.ok).toBe(true)
  await vi.waitFor(() => expect(client.connectors.snapshot().state).toBe('ready'))
}

function listed(client: Client): readonly ServerConnector[] {
  const snapshot = client.connectors.snapshot()
  return snapshot.state === 'ready' ? snapshot.connectors : []
}

function find(client: Client, id: string): ServerConnector | undefined {
  return listed(client).find((connector) => connector.id === id)
}

describe('server connectors service', () => {
  it('is off until a server is paired and lists connectors with their states', async () => {
    const server = await startServer()
    server.setConnector(
      testConnector('notes', {
        connections: [
          testConnection('notes', 'work'),
          testConnection('notes', 'personal', { state: 'needs_auth', tools: [] }),
        ],
        toolRules: [{ name: 'search', effect: 'write' }],
      }),
    )
    const client = openClient()
    expect(client.connectors.snapshot()).toEqual({ state: 'off' })
    await pair(server, client)
    const notes = find(client, 'notes')
    expect(notes?.connections.map((item) => [item.label, item.state, item.isDefault])).toEqual([
      ['work', 'connected', true],
      ['personal', 'needs_auth', false],
    ])
    expect(
      notes?.connections[0]?.tools.map((tool) => [tool.name, tool.effect, tool.chosen]),
    ).toEqual([
      ['search', 'write', true],
      ['send_message', 'send', false],
    ])
    client.connection.remove()
    expect(client.connectors.snapshot()).toEqual({ state: 'off' })
  })

  it('keeps only a stored data image as a connector icon', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgo='
    const server = await startServer()
    server.setConnector(testConnector('wiki', { icon: png }))
    server.setConnector(testConnector('svg', { icon: 'data:image/svg+xml;base64,PHN2Zy8+' }))
    server.setConnector(testConnector('older'))
    server.setConnector(testConnector('remote', { icon: 'https://example.com/favicon.ico' }))
    server.setConnector(testConnector('html', { icon: 'data:text/html;base64,PHN2Zy8+' }))
    server.setCatalog([
      {
        plugin: Object.assign(testCatalogPlugin('notes'), {
          image: 'https://example.com/logo.png',
        }),
        connectors: [],
      },
    ])
    const client = openClient()
    await pair(server, client)
    expect(listed(client).map((connector) => [connector.id, connector.icon])).toEqual([
      ['html', null],
      ['older', null],
      ['remote', null],
      ['svg', 'data:image/svg+xml;base64,PHN2Zy8+'],
      ['wiki', png],
    ])
    const catalog = await client.connectors.catalog('')
    expect(catalog.ok && catalog.plugins.map((plugin) => plugin.image)).toEqual([null])
  })

  it('follows connector and connection events', async () => {
    const server = await startServer()
    server.setConnector(testConnector('notes'))
    const client = openClient()
    await pair(server, client)
    server.setConnection(
      testConnection('notes', 'work', { state: 'error', lastError: 'timed out' }),
    )
    await vi.waitFor(() => expect(find(client, 'notes')?.connections[0]?.state).toBe('error'))
    expect(find(client, 'notes')?.connections[0]?.lastError).toBe('timed out')
    server.setConnector(testConnector('mail'))
    await vi.waitFor(() => expect(find(client, 'mail')).toBeDefined())
    server.removeConnection('notes-work')
    await vi.waitFor(() => expect(find(client, 'notes')?.connections).toEqual([]))
    server.removeConnector('mail')
    await vi.waitFor(() => expect(find(client, 'mail')).toBeUndefined())
  })

  it('adds, updates, and removes a custom connector', async () => {
    const server = await startServer()
    const client = openClient()
    await pair(server, client)
    const added = await client.connectors.add({
      id: 'wiki',
      title: 'Team wiki',
      auth: 'key',
      target: { transport: 'http', url: 'https://wiki.example.com/mcp' },
      keyFields: [
        { id: 'key', label: 'Key', where: 'header', name: 'Authorization', secret: true },
      ],
    })
    expect(added).toEqual({ ok: true, message: 'Added Team wiki.' })
    expect(find(client, 'wiki')?.target).toBe('https://wiki.example.com/mcp')
    const connected = await client.connectors.connect({
      connector: 'wiki',
      label: 'work',
      fields: [{ field: 'key', value: 'synthetic-key' }],
    })
    expect(connected).toEqual({ ok: true, message: 'wiki/work works · 1 tool.' })
    expect(server.connectionAdds.at(-1)?.fields).toEqual([{ field: 'key', value: 'synthetic-key' }])
    await vi.waitFor(() => expect(find(client, 'wiki')?.connections[0]?.state).toBe('connected'))
    expect(await client.connectors.update({ id: 'wiki', enabled: false })).toEqual({
      ok: true,
      message: 'Team wiki is off.',
    })
    await vi.waitFor(() => expect(find(client, 'wiki')?.connections[0]?.state).toBe('disabled'))
    await client.connectors.update({ id: 'wiki', tool: { name: 'search', effect: 'irreversible' } })
    expect(server.connector('wiki')?.toolRules).toEqual([
      { name: 'search', effect: 'irreversible' },
    ])
    expect(await client.connectors.remove('wiki')).toEqual({
      ok: true,
      message: 'Removed Team wiki.',
    })
    expect(find(client, 'wiki')).toBeUndefined()
    expect(server.connector('wiki')).toBeUndefined()
  })

  it('renames, sets the default, tests, and signs out a connection', async () => {
    const server = await startServer()
    server.setConnector(
      testConnector('notes', {
        connections: [testConnection('notes', 'work'), testConnection('notes', 'personal')],
      }),
    )
    server.testOutcomes.set('notes-personal', { outcome: 'failed', error: 'unreachable' })
    const client = openClient()
    await pair(server, client)
    expect(
      await client.connectors.updateConnection({ id: 'notes-personal', default: true }),
    ).toEqual({
      ok: true,
      message: 'notes/personal is the default.',
    })
    await vi.waitFor(() =>
      expect(find(client, 'notes')?.connections.find((item) => item.isDefault)?.label).toBe(
        'personal',
      ),
    )
    await client.connectors.updateConnection({ id: 'notes-work', notes: 'The company workspace.' })
    expect(server.connector('notes')?.connections[0]?.notes).toBe('The company workspace.')
    expect(await client.connectors.test('notes-personal')).toEqual({
      ok: false,
      error: 'notes/personal: unreachable',
    })
    await vi.waitFor(() =>
      expect(
        find(client, 'notes')?.connections.find((item) => item.id === 'notes-personal')?.state,
      ).toBe('error'),
    )
    expect(await client.connectors.signOut('notes-personal')).toEqual({
      ok: true,
      message: 'Signed out notes/personal.',
    })
    expect(find(client, 'notes')?.connections.map((item) => item.label)).toEqual(['work'])
  })

  it('installs a catalog plugin, signs in, and removes the whole plugin', async () => {
    const server = await startServer()
    const workspace = testCatalogPlugin('workspace', {
      title: 'Workspace',
      summary: 'Mail and files.',
    })
    server.setCatalog([
      { plugin: workspace, connectors: [testConnector('mail'), testConnector('files')] },
    ])
    const client = openClient()
    await pair(server, client)
    const catalog = await client.connectors.catalog('mail')
    expect(catalog).toEqual({ ok: true, plugins: [{ ...workspace, parts: [], image: null }] })
    const connected = await client.connectors.connect({
      connector: 'mail',
      label: 'school',
      plugin: 'workspace',
    })
    expect(connected).toEqual({ ok: true, message: 'Signed in to mail/school.' })
    expect(find(client, 'files')?.plugin).toBe('workspace')
    expect(find(client, 'mail')?.connections[0]).toMatchObject({
      label: 'school',
      state: 'connected',
      isDefault: true,
    })
    expect(server.connectionAdds.at(-1)?.oauth?.clientId).toBe('issued-client')
    expect(await client.connectors.remove('mail')).toEqual({ ok: true, message: 'Removed Mail.' })
    expect(listed(client)).toEqual([])
    expect(server.connectors()).toEqual([])
  })

  it('asks for a client id when the provider needs one and passes it on the next try', async () => {
    const server = await startServer()
    server.setConnector(testConnector('chat'))
    const calls: { clientId?: string; clientSecret?: string }[] = []
    const client = openClient(async (input) => {
      calls.push({
        ...(input.clientId === undefined ? {} : { clientId: input.clientId }),
        ...(input.clientSecret === undefined ? {} : { clientSecret: input.clientSecret }),
      })
      return input.clientId
        ? { ok: true, credential: { ...CREDENTIAL, clientId: input.clientId } }
        : { ok: false, reason: 'needs_client' }
    })
    await pair(server, client)
    const first = await client.connectors.connect({ connector: 'chat', label: 'work' })
    expect(first).toMatchObject({ ok: false, needsClient: true })
    const second = await client.connectors.connect({
      connector: 'chat',
      label: 'work',
      clientId: 'my-app',
      clientSecret: 'my-secret',
    })
    expect(second).toEqual({ ok: true, message: 'Signed in to chat/work.' })
    expect(calls).toEqual([{}, { clientId: 'my-app', clientSecret: 'my-secret' }])
  })

  it('records a 403 registration refusal per connector and still allows a typed client', async () => {
    const server = await startServer()
    server.setConnector(testConnector('figma'))
    server.setConnector(testConnector('flow'))
    const seen: { url: string; clientId?: string }[] = []
    const client = openClient(async (input) => {
      seen.push({
        url: input.serverUrl,
        ...(input.clientId === undefined ? {} : { clientId: input.clientId }),
      })
      if (input.serverUrl.includes('figma') && input.clientId === undefined) {
        return { ok: false, reason: 'registration_refused', status: 403 }
      }
      return { ok: true, credential: { ...CREDENTIAL, resource: input.serverUrl } }
    })
    await pair(server, client)
    const refused = {
      ok: false,
      registrationRefused: true,
      error: 'Figma only allows approved apps to sign in this way.',
    }
    expect(await client.connectors.connect({ connector: 'figma', label: 'work' })).toEqual(refused)
    expect(await client.connectors.connect({ connector: 'figma', label: 'work' })).toEqual(refused)
    expect(seen.filter((item) => item.url.includes('figma'))).toHaveLength(1)
    expect(
      await client.connectors.connect({ connector: 'figma', label: 'work', clientId: 'my-app' }),
    ).toEqual({ ok: true, message: 'Signed in to figma/work.' })
    expect(seen.filter((item) => item.url.includes('figma'))).toHaveLength(2)
    expect(await client.connectors.connect({ connector: 'flow', label: 'work' })).toEqual({
      ok: true,
      message: 'Signed in to flow/work.',
    })
  })

  it('signs in again with the stored client id and scopes, and cancels a waiting sign-in', async () => {
    const server = await startServer()
    server.setConnector(
      testConnector('notes', {
        connections: [
          testConnection('notes', 'work', {
            state: 'needs_permission',
            clientId: 'issued-client',
            scopes: ['read', 'comments'],
          }),
        ],
      }),
    )
    let seen: { clientId?: string; scope?: string } = {}
    const client = openClient(
      (input) =>
        new Promise((resolve, reject) => {
          seen = {
            ...(input.clientId === undefined ? {} : { clientId: input.clientId }),
            ...(input.scope === undefined ? {} : { scope: input.scope }),
          }
          input.signal.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    )
    await pair(server, client)
    const waiting = client.connectors.connect({
      connector: 'notes',
      label: 'work',
      connection: 'notes-work',
    })
    await vi.waitFor(() =>
      expect(seen).toEqual({ clientId: 'issued-client', scope: 'read comments' }),
    )
    client.connectors.cancel()
    expect(await waiting).toEqual({ ok: false, error: 'Sign-in was cancelled.' })
    expect(server.connectionAdds).toEqual([])
  })

  it('refuses changes while offline and keeps the last list', async () => {
    const server = await startServer()
    server.setConnector(testConnector('notes', { connections: [testConnection('notes', 'work')] }))
    const client = openClient()
    await pair(server, client)
    await server.close()
    await vi.waitFor(() => expect(client.connectors.snapshot().state).toBe('offline'))
    const snapshot = client.connectors.snapshot()
    expect(snapshot.state === 'offline' && snapshot.connectors?.[0]?.id).toBe('notes')
    expect(await client.connectors.test('notes-work')).toEqual({
      ok: false,
      error: 'Classify Server is not connected.',
    })
  })
})

describe('desktop connector sign-in', () => {
  it('says which tools the server left out after a sign-in', async () => {
    const provider = await FakeOAuthProvider.start({ registration: true })
    cleanups.push(() => provider.close())
    const server = await startServer()
    server.setConnector(
      testConnector('notes', { target: { transport: 'http', url: provider.origin } }),
    )
    server.connectionAddDetail =
      'Left out 1 tool the server sent: bad name: name must be letters, digits, _ and -'
    const client = openClient(
      desktopConnectorSignIn({ open: (url) => provider.browser(url), env: {}, timeoutMs: 5000 }),
    )
    await pair(server, client)
    expect(await client.connectors.connect({ connector: 'notes', label: 'work' })).toEqual({
      ok: true,
      message:
        'Signed in to notes/work. Left out 1 tool the server sent: bad name: name must be letters, digits, _ and -',
    })
  })

  it('runs the OAuth flow against a fake provider and hands the credential to the server', async () => {
    const provider = await FakeOAuthProvider.start({ registration: true })
    cleanups.push(() => provider.close())
    const server = await startServer()
    server.setConnector(
      testConnector('notes', { target: { transport: 'http', url: provider.origin } }),
    )
    const client = openClient(
      desktopConnectorSignIn({ open: (url) => provider.browser(url), env: {}, timeoutMs: 5000 }),
    )
    await pair(server, client)
    const result = await client.connectors.connect({ connector: 'notes', label: 'work' })
    expect(result).toEqual({ ok: true, message: 'Signed in to notes/work.' })
    expect(provider.counts).toEqual({ authorize: 1, register: 1, token: 1 })
    const sent = server.connectionAdds.at(-1)
    expect(sent).toMatchObject({ id: 'notes-work', connector: 'notes', label: 'work' })
    expect(sent?.oauth).toMatchObject({
      issuer: provider.origin,
      tokenEndpoint: `${provider.origin}/token`,
      clientId: 'issued-client',
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      scopes: ['read', 'write'],
    })
    expect(find(client, 'notes')?.connections[0]).toMatchObject({
      state: 'connected',
      isDefault: true,
    })
    expect(find(client, 'notes')?.connections[0]?.tools.map((tool) => tool.name)).toEqual([
      testTool('search').name,
      'send_message',
    ])
  })

  it('reports a 403 registration refusal from the authorization server', async () => {
    const provider = await FakeOAuthProvider.start({ registration: true, registrationStatus: 403 })
    cleanups.push(() => provider.close())
    const server = await startServer()
    server.setConnector(
      testConnector('figma', {
        title: 'Figma',
        target: { transport: 'http', url: provider.origin },
      }),
    )
    const client = openClient(
      desktopConnectorSignIn({ open: (url) => provider.browser(url), env: {}, timeoutMs: 5000 }),
    )
    await pair(server, client)
    expect(await client.connectors.connect({ connector: 'figma', label: 'work' })).toEqual({
      ok: false,
      registrationRefused: true,
      error: 'Figma only allows approved apps to sign in this way.',
    })
    expect(provider.counts).toEqual({ authorize: 0, register: 1, token: 0 })
    expect(server.connectionAdds).toEqual([])
  })

  it('shows the connector result on the browser page and brings Maru back', async () => {
    const provider = await FakeOAuthProvider.start({ registration: true })
    cleanups.push(() => provider.close())
    const server = await startServer()
    server.setConnector(
      testConnector('notes', { target: { transport: 'http', url: provider.origin } }),
    )
    const pages: Promise<string>[] = []
    let finished = 0
    const client = openClient(
      desktopConnectorSignIn({
        open: async (url) => {
          const authorize = new URL(url)
          provider.counts.authorize += 1
          const callback = new URL(authorize.searchParams.get('redirect_uri') ?? '')
          callback.searchParams.set('code', 'browser-code')
          callback.searchParams.set('state', authorize.searchParams.get('state') ?? '')
          callback.searchParams.set('iss', provider.origin)
          pages.push(fetch(callback).then((response) => response.text()))
          return true
        },
        env: {},
        timeoutMs: 5000,
        returnUrl: 'maru://sign-in?to=connectors',
        language: () => 'en',
      }),
      () => {
        finished += 1
      },
    )
    await pair(server, client)
    const result = await client.connectors.connect({ connector: 'notes', label: 'work' })
    expect(result).toEqual({ ok: true, message: 'Signed in to notes/work.' })
    const page = await pages[0]
    expect(page).toContain('data-state="ok"')
    expect(page).toContain('Signed in to notes/work.')
    expect(page).toContain('href="maru://sign-in?to=connectors"')
    expect(finished).toBe(1)
    expect(connectorPage({ ok: false, error: 'Notes refused the sign-in.' })).toEqual({
      ok: false,
      message: 'Notes refused the sign-in.',
    })
  })

  it('uses a typed client id and secret without registering', async () => {
    const provider = await FakeOAuthProvider.start({ registration: true })
    cleanups.push(() => provider.close())
    const server = await startServer()
    server.setConnector(
      testConnector('chat', { target: { transport: 'http', url: provider.origin } }),
    )
    const client = openClient(
      desktopConnectorSignIn({ open: (url) => provider.browser(url), env: {}, timeoutMs: 5000 }),
    )
    await pair(server, client)
    const result = await client.connectors.connect({
      connector: 'chat',
      label: 'work',
      clientId: 'my-app',
      clientSecret: 'my-secret',
    })
    expect(result).toEqual({ ok: true, message: 'Signed in to chat/work.' })
    expect(provider.counts.register).toBe(0)
    expect(provider.clients).toEqual(['my-app'])
    expect(server.connectionAdds.at(-1)?.oauth).toMatchObject({
      clientId: 'my-app',
      clientSecret: 'my-secret',
    })
  })

  it('says a client id is needed when the provider offers no way to register', async () => {
    const provider = await FakeOAuthProvider.start()
    cleanups.push(() => provider.close())
    const server = await startServer()
    server.setConnector(
      testConnector('chat', {
        title: 'Team chat',
        target: { transport: 'http', url: provider.origin },
      }),
    )
    const client = openClient(
      desktopConnectorSignIn({ open: (url) => provider.browser(url), env: {}, timeoutMs: 5000 }),
    )
    await pair(server, client)
    expect(await client.connectors.connect({ connector: 'chat', label: 'work' })).toEqual({
      ok: false,
      needsClient: true,
      error: 'Team chat needs your own app. Enter its client id, and its secret if it has one.',
    })
    expect(provider.counts.authorize).toBe(0)
  })

  it('stores the mailbox the token response reports', async () => {
    const provider = await FakeOAuthProvider.start({
      registration: true,
      email: 'school@example.com',
    })
    cleanups.push(() => provider.close())
    const server = await startServer()
    server.setConnector(
      testConnector('notes', { target: { transport: 'http', url: provider.origin } }),
    )
    const client = openClient(
      desktopConnectorSignIn({ open: (url) => provider.browser(url), env: {}, timeoutMs: 5000 }),
    )
    await pair(server, client)
    expect(await client.connectors.connect({ connector: 'notes', label: 'work' })).toEqual({
      ok: true,
      message: 'Signed in to notes/work.',
    })
    expect(server.connectionAdds.at(-1)?.oauth).toMatchObject({ account: 'school@example.com' })
    expect(find(client, 'notes')?.connections[0]?.account).toBe('school@example.com')
  })

  it('signs a gateway connector in to the typed or remembered gateway and never to the placeholder', async () => {
    const server = await startServer()
    server.setConnector(
      testConnector('gmail', {
        title: 'Gmail',
        target: { transport: 'http', url: 'https://gateway.invalid/mcp/gmail' },
      }),
    )
    const asked: { url: string; clientId: string | undefined }[] = []
    const client = openClient(async (input) => {
      asked.push({ url: input.serverUrl, clientId: input.clientId })
      return {
        ok: true,
        credential: {
          ...CREDENTIAL,
          issuer: 'https://gateway.example.com',
          resource: 'https://gateway.example.com/mcp/gmail',
          account: 'ada@example.com',
        },
      }
    })
    await pair(server, client)
    expect(await client.connectors.connect({ connector: 'gmail', label: 'home' })).toEqual({
      ok: false,
      error: 'Gmail: Connect it from Connect apps with a gateway URL first.',
    })
    expect(
      await client.connectors.connect({
        connector: 'gmail',
        label: 'home',
        gateway: 'http://gateway.example.com',
      }),
    ).toEqual({
      ok: false,
      error: "Enter the gateway's https address, such as https://gateway.example.com.",
    })
    expect(asked).toEqual([])
    expect(
      await client.connectors.connect({
        connector: 'gmail',
        label: 'home',
        gateway: 'https://gateway.example.com/',
      }),
    ).toMatchObject({ ok: true })
    expect(asked.at(-1)?.url).toBe('https://gateway.example.com/mcp/gmail')
    expect(await client.connectors.connect({ connector: 'gmail', label: 'school' })).toMatchObject({
      ok: true,
    })
    expect(asked.at(-1)?.url).toBe('https://gateway.example.com/mcp/gmail')
    expect(
      await client.connectors.connect({
        connector: 'gmail',
        label: 'home',
        gateway: 'https://other.example.com',
      }),
    ).toMatchObject({ ok: true })
    expect(asked.at(-1)).toEqual({
      url: 'https://other.example.com/mcp/gmail',
      clientId: undefined,
    })
    expect(asked.every((item) => !item.url.includes('gateway.invalid'))).toBe(true)
  })

  it('signs in to the gateway the window sends over IPC', async () => {
    const server = await startServer()
    server.setConnector(
      testConnector('gmail', {
        title: 'Gmail',
        target: { transport: 'http', url: 'https://gateway.invalid/mcp/gmail' },
      }),
    )
    const asked: string[] = []
    const client = openClient(async (input) => {
      asked.push(input.serverUrl)
      return {
        ok: true,
        credential: {
          ...CREDENTIAL,
          issuer: 'https://gateway.example.com',
          resource: 'https://gateway.example.com/mcp/gmail',
          account: 'ada@example.com',
        },
      }
    })
    await pair(server, client)
    type Handler = (event: { sender: unknown }, raw: unknown) => Promise<ServerConnectorResult>
    const handlers = new Map<string, Handler>()
    const sender = { isDestroyed: () => false, send: () => undefined }
    const stop = registerServerConnectorsIpc({
      ipc: {
        handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
        removeHandler: (channel: string) => handlers.delete(channel),
      } as unknown as Parameters<typeof registerServerConnectorsIpc>[0]['ipc'],
      service: client.connectors,
      getWindow: () =>
        ({ isDestroyed: () => false, webContents: sender }) as unknown as ReturnType<
          Parameters<typeof registerServerConnectorsIpc>[0]['getWindow']
        >,
    })
    cleanups.push(stop)
    const connect = handlers.get(SERVER_CONNECTORS_CHANNELS.connect)
    expect(
      await connect?.(
        { sender },
        { connector: 'gmail', label: 'home', gateway: 'https://gateway.example.com' },
      ),
    ).toMatchObject({ ok: true })
    expect(asked).toEqual(['https://gateway.example.com/mcp/gmail'])
  })

  it('names a blank Google label from the mailbox and keeps the first account', async () => {
    const gateway = 'https://google.maru.chaeyn.com/mcp/gmail'
    const server = await startServer()
    server.setConnector(
      testConnector('gmail', { title: 'Gmail', target: { transport: 'http', url: gateway } }),
    )
    server.setConnector(testConnector('notes'))
    let account = 'school@example.com'
    const client = openClient(async () => ({
      ok: true,
      credential: { ...CREDENTIAL, resource: gateway, account },
    }))
    await pair(server, client)
    expect(await client.connectors.connect({ connector: 'notes', label: '' })).toEqual({
      ok: false,
      error: 'Type a label for this account. Use lowercase letters, digits, and hyphens.',
    })
    expect(await client.connectors.connect({ connector: 'gmail', label: '' })).toEqual({
      ok: true,
      message: 'Signed in to gmail/school.',
    })
    expect(server.connectionAdds.at(-1)).toMatchObject({
      id: 'gmail-school',
      label: 'school',
      oauth: { account: 'school@example.com' },
    })
    account = 'home@example.com'
    expect(await client.connectors.connect({ connector: 'gmail', label: '' })).toEqual({
      ok: true,
      message: 'Signed in to gmail/home.',
    })
    account = 'school@example.com'
    expect(await client.connectors.connect({ connector: 'gmail', label: '' })).toEqual({
      ok: true,
      message: 'Signed in to gmail/school-2.',
    })
    expect(server.connectionAdds.map((item) => item.id)).toEqual([
      'gmail-school',
      'gmail-home',
      'gmail-school-2',
    ])
    expect(await client.connectors.connect({ connector: 'gmail', label: 'work' })).toEqual({
      ok: true,
      message: 'Signed in to gmail/work.',
    })
    expect(find(client, 'gmail')?.connections.map((item) => item.label)).toEqual([
      'school',
      'home',
      'school-2',
      'work',
    ])
  })
})
