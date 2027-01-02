// @vitest-environment jsdom
import { generateKeyPairSync, sign } from 'node:crypto'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi } from '../../shared/assistant'
import type { ServerConnectorsApi } from '../../shared/server-connectors'
import { classifyServerAccountSource } from '../../main/server/accounts'
import { desktopConnectorSignIn } from '../../main/server/connector-signin'
import {
  createServerConnectorsService,
  type ConnectorSignIn,
  type ServerConnectorsService,
} from '../../main/server/connectors'
import { FakeOAuthProvider } from '../../main/server/fake-provider'
import {
  FakeClassifyServer,
  testCatalogPlugin,
  testConnection,
  testConnector,
} from '../../main/server/fake-server'
import { createClassifyServerService } from '../../main/server/service'
import { ConnectAppsDialog } from './ConnectApps'
import { AssistantContext } from './context'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  cleanup()
  vi.unstubAllEnvs()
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
  resource: 'https://gmailmcp.googleapis.com/mcp/v1self',
}

const GMAIL_URL = 'https://gmailmcp.googleapis.com/mcp/v1self'
const DRIVE_URL = 'https://drivemcp.googleapis.com/mcp/v1self'
const LEGACY_DRIVE_CONNECTION = testConnection('drive', 'school', {
  account: 'school@example.com',
})

async function startLegacyDriveServer() {
  const server = await startServer()
  server.setCatalog([
    {
      plugin: testCatalogPlugin('google-drive', {
        title: 'Google Drive',
        summary: 'Files.',
        category: 'productivity',
        developer: 'Maru',
        website: 'https://drive.google.com',
        description: 'Find and share files in Google Drive.',
        recommended: true,
        connectors: [
          { id: 'drive', title: 'Google Drive', auth: 'oauth', keyFields: [] },
          { id: 'drive-mcp', title: 'Google Drive (Google MCP)', auth: 'oauth', keyFields: [] },
        ],
      }),
      connectors: [
        testConnector('drive', {
          title: 'Google Drive',
          plugin: 'google-drive',
          target: { transport: 'http', url: 'https://gateway.invalid/mcp/drive' },
          auth: 'oauth',
          connections: [LEGACY_DRIVE_CONNECTION],
          defaultConnection: LEGACY_DRIVE_CONNECTION.id,
        }),
        testConnector('drive-mcp', {
          title: 'Google Drive (Google MCP)',
          plugin: 'google-drive',
          target: { transport: 'http', url: DRIVE_URL },
          auth: 'oauth',
          connections: [],
        }),
      ],
    },
  ])
  return server
}

async function startServer() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.setCatalog([
    {
      plugin: testCatalogPlugin('gmail', {
        title: 'Gmail',
        summary: 'Mail.',
        category: 'communication',
        developer: 'Maru',
        website: 'https://mail.google.com',
        description: 'Read mail and leave replies as drafts.',
        recommended: true,
        skills: [{ name: 'gmail', description: 'Read mail and leave replies as drafts.' }],
        connectors: [
          { id: 'gmail', title: 'Gmail', auth: 'oauth', keyFields: [] },
          { id: 'gmail-mcp', title: 'Gmail (Google MCP)', auth: 'oauth', keyFields: [] },
        ],
      }),
      connectors: [
        testConnector('gmail', {
          title: 'Gmail',
          target: { transport: 'http', url: 'https://gateway.invalid/mcp/gmail' },
          auth: 'oauth',
        }),
        testConnector('gmail-mcp', {
          title: 'Gmail (Google MCP)',
          target: { transport: 'http', url: GMAIL_URL },
          auth: 'oauth',
        }),
      ],
    },
    {
      plugin: testCatalogPlugin('google-calendar', {
        title: 'Google Calendar',
        summary: 'Calendar.',
        category: 'productivity',
        developer: 'Maru',
        website: 'https://calendar.google.com',
        description: 'See the day and add events.',
        recommended: true,
        connectors: [{ id: 'calendar', title: 'Google Calendar', auth: 'oauth', keyFields: [] }],
      }),
      connectors: [
        testConnector('calendar', {
          title: 'Google Calendar',
          target: { transport: 'http', url: 'https://calendarmcp.googleapis.com/mcp/v1self' },
          auth: 'oauth',
        }),
      ],
    },
    ...GOOGLE_MCP_APPS.map((app) => ({
      plugin: testCatalogPlugin(app.plugin, {
        title: app.title,
        summary: app.summary,
        category: 'productivity' as const,
        developer: 'Classify',
        website: app.website,
        description: app.description,
        recommended: true,
        icon: app.icon,
        connectors: [
          {
            id: app.connector,
            title: `${app.title} (Google MCP)`,
            auth: 'oauth' as const,
            keyFields: [],
          },
        ],
      }),
      connectors: [
        testConnector(app.connector, {
          title: `${app.title} (Google MCP)`,
          target: { transport: 'http', url: app.url },
          auth: 'oauth',
        }),
      ],
    })),
  ])
  return server
}

const GOOGLE_MCP_APPS = [
  {
    plugin: 'google-docs',
    title: 'Google Docs',
    summary: 'Documents.',
    description: 'Read and edit Google Docs.',
    website: 'https://docs.google.com',
    icon: 'google-docs',
    connector: 'docs-mcp',
    url: 'https://docsmcp.googleapis.com/mcp/v1self',
  },
  {
    plugin: 'google-sheets',
    title: 'Google Sheets',
    summary: 'Spreadsheets.',
    description: 'Read and edit Google Sheets.',
    website: 'https://sheets.google.com',
    icon: 'google-sheets',
    connector: 'sheets-mcp',
    url: 'https://sheetsmcp.googleapis.com/mcp/v1self',
  },
  {
    plugin: 'google-slides',
    title: 'Google Slides',
    summary: 'Presentations.',
    description: 'Read and edit Google Slides.',
    website: 'https://slides.google.com',
    icon: 'google-slides',
    connector: 'slides-mcp',
    url: 'https://slidesmcp.googleapis.com/mcp/v1self',
  },
] as const

async function openClient(
  server: FakeClassifyServer,
  signIn: ConnectorSignIn,
): Promise<ServerConnectorsService> {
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
  })
  cleanups.push(() => {
    connectors.stop()
    connection.stop()
  })
  const paired = await connection.pair({ url: server.url, code: server.issueCode() })
  expect(paired.ok).toBe(true)
  await vi.waitFor(() => expect(['ready', 'failed']).toContain(connectors.snapshot().state))
  return connectors
}

function apiOf(service: ServerConnectorsService): ServerConnectorsApi {
  return {
    snapshot: async () => service.snapshot(),
    catalog: (query) => service.catalog(query),
    install: (plugin) => service.install(plugin),
    add: (input) => service.add(input),
    update: (input) => service.update(input),
    remove: (id) => service.remove(id),
    connect: (input) => service.connect(input),
    cancel: async () => service.cancel(),
    updateConnection: (input) => service.updateConnection(input),
    signOut: (id) => service.signOut(id),
    test: (id) => service.test(id),
    thisMac: () => service.thisMac(),
    onChange: (listener) => service.onChange(listener),
  }
}

function environment(serverConnectors: ServerConnectorsApi) {
  return {
    store: createAssistantStore({
      snapshot: async () => ({
        index: { connection: { kind: 'idle' }, agents: [], sessions: [], routines: [] },
        runs: [],
        subagents: [],
      }),
      subscribe: () => () => undefined,
    } as unknown as AssistantApi),
    platform: 'linux',
    versions: null,
    hasApprovals: false,
    connection: null,
    memory: null,
    workers: null,
    workspaceLayout: null,
    serverConnectors,
  }
}

function openWindow(children: ReactNode, api: ServerConnectorsApi) {
  const host = document.createElement('div')
  document.body.append(host)
  render(
    <AssistantContext.Provider value={environment(api)}>
      <UiProvider container={host}>{children}</UiProvider>
    </AssistantContext.Provider>,
    { container: host },
  )
  return within(host)
}

async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element)
  })
}

describe('Connect apps dialog', () => {
  it('searches, filters, and connects Gmail', async () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    const urls: string[] = []
    const clients: (string | undefined)[][] = []
    const server = await startServer()
    const api = apiOf(
      await openClient(server, async (input) => {
        urls.push(input.serverUrl)
        clients.push([input.clientId, input.clientSecret])
        if (input.clientId === undefined) return { ok: false, reason: 'needs_client' }
        return { ok: true, credential: { ...CREDENTIAL, resource: input.serverUrl } }
      }),
    )
    const view = openWindow(
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
      api,
    )
    await view.findByRole('heading', { name: 'Connect apps' })
    await view.findByRole('button', { name: 'Gmail' })

    const search = view.getByRole('textbox', { name: 'Search apps and skills' })
    fireEvent.change(search, { target: { value: 'draft' } })
    expect(view.getByRole('button', { name: 'Gmail' })).toBeTruthy()
    expect(view.queryByRole('button', { name: 'Google Calendar' })).toBeNull()

    fireEvent.change(search, { target: { value: '' } })
    await click(view.getByRole('button', { name: 'Communication' }))
    expect(view.getByRole('button', { name: 'Gmail' })).toBeTruthy()
    expect(view.queryByRole('button', { name: 'Google Calendar' })).toBeNull()

    await click(view.getByRole('button', { name: 'Gmail' }))
    expect(await view.findByText(/Choose Advanced, then Go to Classify/)).toBeTruthy()
    expect(view.queryByLabelText('Client ID')).toBeNull()
    await click(await view.findByRole('button', { name: 'Connect Gmail' }))
    expect((await view.findByRole('alert')).textContent).toBe(
      'This build of Classify has no built-in Google client. Use your own Google client below.',
    )
    expect(await view.findByRole('link', { name: 'Open Google Cloud console' })).toBeTruthy()
    expect(urls).toEqual([GMAIL_URL])
    await click(view.getByRole('button', { name: 'Retry Gmail' }))
    expect((await view.findByRole('alert')).textContent).toBe(
      'Enter the client ID and client secret of your Google client.',
    )
    fillGoogleClient(view)
    await click(view.getByRole('button', { name: 'Retry Gmail' }))
    await vi.waitFor(() => {
      expect(server.connectionAdds.at(-1)).toMatchObject({
        connector: 'gmail-mcp',
        label: 'primary',
      })
    })
    expect(urls).toEqual([GMAIL_URL, GMAIL_URL])
    expect(clients).toEqual([
      [undefined, undefined],
      ['test-client.apps.googleusercontent.com', 'test-secret'],
    ])
    expect(await view.findByRole('button', { name: 'Gmail connected' })).toBeTruthy()
    expect(view.getByRole('status').textContent).toContain('Added Gmail')
  })

  it('connects Gmail with one click when the build has a Google client', async () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    const clients: (string | undefined)[][] = []
    const server = await startServer()
    const api = apiOf(
      await openClient(server, async (input) => {
        clients.push([input.clientId, input.clientSecret])
        return {
          ok: true,
          credential: {
            ...CREDENTIAL,
            clientId: 'maru-client.apps.googleusercontent.com',
            resource: input.serverUrl,
          },
        }
      }),
    )
    const view = openWindow(
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
      api,
    )
    await view.findByRole('button', { name: 'Gmail' })
    await click(view.getByRole('button', { name: 'Gmail' }))
    await click(await view.findByRole('button', { name: 'Connect Gmail' }))
    await vi.waitFor(() => {
      expect(server.connectionAdds.at(-1)).toMatchObject({
        connector: 'gmail-mcp',
        label: 'primary',
      })
    })
    expect(clients).toEqual([[undefined, undefined]])
    expect(view.queryByLabelText('Client ID')).toBeNull()
    expect(await view.findByRole('button', { name: 'Gmail connected' })).toBeTruthy()
  })

  for (const app of GOOGLE_MCP_APPS) {
    it(`connects ${app.title} through ${app.connector} with one click`, async () => {
      vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
      const clients: (string | undefined)[][] = []
      const server = await startServer()
      const api = apiOf(
        await openClient(server, async (input) => {
          clients.push([input.clientId, input.clientSecret])
          return {
            ok: true,
            credential: {
              ...CREDENTIAL,
              clientId: 'maru-client.apps.googleusercontent.com',
              resource: input.serverUrl,
            },
          }
        }),
      )
      const view = openWindow(
        <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
        api,
      )
      const card = await view.findByRole('button', { name: app.title })
      expect(card.querySelector('svg.app-mark-logo')).not.toBeNull()
      await click(card)
      expect(await view.findByRole('button', { name: `Connect ${app.title}` })).toBeTruthy()
      expect(view.queryByLabelText('Gateway URL')).toBeNull()
      expect(view.getByText(/Choose Advanced, then Go to Classify/)).toBeTruthy()
      expect(view.getByRole('switch', { name: 'Use my own Google client' })).toBeTruthy()
      expect(view.getByText(app.summary)).toBeTruthy()
      const information = view.getByRole('region', { name: 'Information' })
      await click(within(information).getByRole('button', { name: /^Information/ }))
      expect(within(information).getByText(app.description)).toBeTruthy()
      expect(within(information).getByRole('link', { name: app.website })).toBeTruthy()
      await click(view.getByRole('button', { name: `Connect ${app.title}` }))
      await vi.waitFor(() => {
        expect(server.connectionAdds.at(-1)).toMatchObject({
          connector: app.connector,
          label: 'primary',
        })
      })
      expect(clients).toEqual([[undefined, undefined]])
      expect(await view.findByRole('button', { name: `${app.title} connected` })).toBeTruthy()
    })

    it(`connects ${app.title} with the person's own Google client`, async () => {
      vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
      const clients: (string | undefined)[][] = []
      const server = await startServer()
      const api = apiOf(
        await openClient(server, async (input) => {
          clients.push([input.clientId, input.clientSecret])
          return { ok: true, credential: { ...CREDENTIAL, resource: input.serverUrl } }
        }),
      )
      const view = openWindow(
        <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
        api,
      )
      await click(await view.findByRole('button', { name: app.title }))
      await click(await view.findByRole('switch', { name: 'Use my own Google client' }))
      expect(await view.findByRole('link', { name: 'Open Google Cloud console' })).toBeTruthy()
      fillGoogleClient(view)
      await click(view.getByRole('button', { name: `Connect ${app.title}` }))
      await vi.waitFor(() => {
        expect(server.connectionAdds.at(-1)).toMatchObject({
          connector: app.connector,
          label: 'primary',
        })
      })
      expect(clients).toEqual([['test-client.apps.googleusercontent.com', 'test-secret']])
    })
  }

  it('keeps a typed gateway across Gmail and Calendar but not Docs', async () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    const urls: string[] = []
    const server = await startServer()
    const api = apiOf(
      await openClient(server, async (input) => {
        urls.push(input.serverUrl)
        return { ok: true, credential: { ...CREDENTIAL, resource: input.serverUrl } }
      }),
    )
    const view = openWindow(
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
      api,
    )
    await click(await view.findByRole('button', { name: 'Gmail' }))
    fireEvent.change(view.getByLabelText('Gateway URL'), {
      target: { value: 'https://gateway.example.com' },
    })
    await click(view.getByRole('button', { name: 'Back' }))
    await click(await view.findByRole('button', { name: 'Google Docs' }))
    expect(view.queryByLabelText('Gateway URL')).toBeNull()
    await click(await view.findByRole('button', { name: 'Connect Google Docs' }))
    await vi.waitFor(() => {
      expect(server.connectionAdds.at(-1)).toMatchObject({ connector: 'docs-mcp' })
    })
    expect(urls).toEqual(['https://docsmcp.googleapis.com/mcp/v1self'])
    await click(view.getByRole('button', { name: 'Back' }))
    await click(await view.findByRole('button', { name: 'Google Calendar' }))
    expect((view.getByLabelText('Gateway URL') as HTMLInputElement).value).toBe(
      'https://gateway.example.com',
    )
    await click(view.getByRole('button', { name: 'Back' }))
    await click(await view.findByRole('button', { name: 'Gmail' }))
    expect((view.getByLabelText('Gateway URL') as HTMLInputElement).value).toBe(
      'https://gateway.example.com',
    )
  })

  it('validates a typed gateway with the switch on and signs in through MCP when it is empty', async () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    const urls: string[] = []
    const server = await startServer()
    const api = apiOf(
      await openClient(server, async (input) => {
        urls.push(input.serverUrl)
        return { ok: true, credential: { ...CREDENTIAL, resource: input.serverUrl } }
      }),
    )
    const view = openWindow(
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
      api,
    )
    await view.findByRole('button', { name: 'Gmail' })
    await click(view.getByRole('button', { name: 'Gmail' }))
    expect(await view.findByRole('switch', { name: 'Use my own Google client' })).toBeTruthy()
    fireEvent.change(view.getByLabelText('Gateway URL'), {
      target: { value: 'http://gateway.example.com' },
    })
    await click(view.getByRole('button', { name: 'Connect Gmail' }))
    expect((await view.findByRole('alert')).textContent).toBe(
      "Enter the gateway's https address, such as https://gateway.example.com.",
    )
    expect(urls).toEqual([])
    fireEvent.change(view.getByLabelText('Gateway URL'), { target: { value: '' } })
    await click(view.getByRole('button', { name: 'Retry Gmail' }))
    await vi.waitFor(() => {
      expect(server.connectionAdds.at(-1)).toMatchObject({
        connector: 'gmail-mcp',
        label: 'primary',
      })
    })
    expect(urls).toEqual([GMAIL_URL])
  })

  it('asks for a gateway URL while the Google MCP switch is off and signs in there', async () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '0')
    const urls: string[] = []
    const server = await startServer()
    const api = apiOf(
      await openClient(server, async (input) => {
        urls.push(input.serverUrl)
        return {
          ok: true,
          credential: {
            ...CREDENTIAL,
            issuer: 'https://gateway.example.com',
            resource: input.serverUrl,
          },
        }
      }),
    )
    const view = openWindow(
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
      api,
    )
    await view.findByRole('button', { name: 'Gmail' })
    await click(view.getByRole('button', { name: 'Gmail' }))
    const connect = await view.findByRole('button', { name: 'Connect Gmail' })
    expect(view.queryByText(/Choose Advanced, then Go to Classify/)).toBeNull()
    expect(view.queryByRole('switch', { name: 'Use my own Google client' })).toBeNull()
    await click(connect)
    expect((await view.findByRole('alert')).textContent).toBe(
      'Enter the URL of a Google gateway you host or were invited to.',
    )
    fireEvent.change(view.getByLabelText('Gateway URL'), {
      target: { value: 'http://gateway.example.com' },
    })
    await click(view.getByRole('button', { name: 'Retry Gmail' }))
    expect((await view.findByRole('alert')).textContent).toBe(
      "Enter the gateway's https address, such as https://gateway.example.com.",
    )
    expect(urls).toEqual([])
    fireEvent.change(view.getByLabelText('Gateway URL'), {
      target: { value: 'https://gateway.example.com' },
    })
    await click(view.getByRole('button', { name: 'Retry Gmail' }))
    await vi.waitFor(() => {
      expect(server.connectionAdds.at(-1)).toMatchObject({ connector: 'gmail', label: 'primary' })
    })
    expect(urls).toEqual(['https://gateway.example.com/mcp/gmail'])
    expect(view.queryByRole('link', { name: 'Open Google Cloud console' })).toBeNull()
  })

  it('signs in through a typed gateway even when the Google MCP switch is on', async () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    const urls: string[] = []
    const server = await startServer()
    const api = apiOf(
      await openClient(server, async (input) => {
        urls.push(input.serverUrl)
        return { ok: true, credential: { ...CREDENTIAL, resource: input.serverUrl } }
      }),
    )
    const view = openWindow(
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
      api,
    )
    await view.findByRole('button', { name: 'Gmail' })
    await click(view.getByRole('button', { name: 'Gmail' }))
    expect(await view.findByRole('switch', { name: 'Use my own Google client' })).toBeTruthy()
    fireEvent.change(view.getByLabelText('Gateway URL'), {
      target: { value: 'https://gateway.example.com/mcp/gmail' },
    })
    expect(view.queryByRole('switch', { name: 'Use my own Google client' })).toBeNull()
    await click(view.getByRole('button', { name: 'Connect Gmail' }))
    await vi.waitFor(() => {
      expect(server.connectionAdds.at(-1)).toMatchObject({ connector: 'gmail', label: 'primary' })
    })
    expect(urls).toEqual(['https://gateway.example.com/mcp/gmail'])
  })

  it('adds a first gateway account from the account section with the typed gateway', async () => {
    const urls: string[] = []
    const server = await startServer()
    const api = apiOf(
      await openClient(server, async (input) => {
        urls.push(input.serverUrl)
        return {
          ok: true,
          credential: {
            ...CREDENTIAL,
            issuer: 'https://gateway.example.com',
            resource: input.serverUrl,
          },
        }
      }),
    )
    expect((await api.install('gmail')).ok).toBe(true)
    const view = openWindow(
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
      api,
    )
    await view.findByRole('button', { name: 'Gmail' })
    await click(view.getByRole('button', { name: 'Gmail' }))
    fireEvent.change(await view.findByLabelText('Gateway URL'), {
      target: { value: 'http://gateway.example.com' },
    })
    await click(await view.findByRole('button', { name: 'Add Gmail account' }))
    await click(view.getByRole('button', { name: 'Sign in' }))
    expect(
      await view.findByText(
        "Enter the gateway's https address, such as https://gateway.example.com.",
      ),
    ).toBeTruthy()
    expect(urls).toEqual([])
    fireEvent.change(view.getByLabelText('Gateway URL'), {
      target: { value: 'https://gateway.example.com' },
    })
    fireEvent.change(view.getByLabelText('Add a Gmail account'), { target: { value: 'work' } })
    await click(view.getByRole('button', { name: 'Sign in' }))
    await vi.waitFor(() => {
      expect(server.connectionAdds.at(-1)).toMatchObject({ connector: 'gmail', label: 'work' })
    })
    expect(urls).toEqual(['https://gateway.example.com/mcp/gmail'])
  })

  it('still refuses a first gateway account from the account section with no gateway typed', async () => {
    const urls: string[] = []
    const server = await startServer()
    const api = apiOf(
      await openClient(server, async (input) => {
        urls.push(input.serverUrl)
        return { ok: true, credential: { ...CREDENTIAL, resource: input.serverUrl } }
      }),
    )
    expect((await api.install('gmail')).ok).toBe(true)
    const view = openWindow(
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
      api,
    )
    await view.findByRole('button', { name: 'Gmail' })
    await click(view.getByRole('button', { name: 'Gmail' }))
    await click(await view.findByRole('button', { name: 'Add Gmail account' }))
    await click(view.getByRole('button', { name: 'Sign in' }))
    expect(
      await view.findByText('Gmail: Connect it from Connect apps with a gateway URL first.'),
    ).toBeTruthy()
    expect(urls).toEqual([])
    expect(server.connectionAdds).toEqual([])
  })

  it('opens Gmail with the gateway of an invite link filled', async () => {
    const server = await startServer()
    const api = apiOf(
      await openClient(server, async (input) => ({
        ok: true,
        credential: { ...CREDENTIAL, resource: input.serverUrl },
      })),
    )
    const view = openWindow(
      <ConnectAppsDialog
        api={api}
        open
        invite="https://gateway.example.com"
        onOpenChange={() => undefined}
      />,
      api,
    )
    const field = await view.findByLabelText('Gateway URL')
    expect((field as HTMLInputElement).value).toBe('https://gateway.example.com')
    expect(view.getByRole('button', { name: 'Connect Gmail' })).toBeTruthy()
    expect(server.connectionAdds).toEqual([])
  })

  it('leads a 403 registration refusal to the access-token form with an explanation', async () => {
    const provider = await FakeOAuthProvider.start({ registration: true, registrationStatus: 403 })
    cleanups.push(() => provider.close())
    const server = await startServer()
    const keyFields = [
      {
        id: 'token',
        label: 'Personal access token',
        where: 'env' as const,
        name: 'FIGMA_TOKEN',
        secret: true,
      },
    ]
    server.setCatalog([
      {
        plugin: testCatalogPlugin('figma', {
          title: 'Figma',
          summary: 'Read design files and leave comments. No design edits.',
          category: 'design-media',
          developer: 'Maru',
          website: 'https://www.figma.com',
          description: 'Read design files and leave comments.',
          recommended: true,
          connectors: [
            { id: 'figma', title: 'Figma', auth: 'oauth', keyFields: [] },
            {
              id: 'figma-token',
              title: 'Figma (access token)',
              auth: 'key',
              keyFields: [{ id: 'token', label: 'Personal access token', secret: true }],
            },
          ],
        }),
        connectors: [
          testConnector('figma', {
            title: 'Figma',
            target: { transport: 'http', url: provider.origin },
            auth: 'oauth',
          }),
          testConnector('figma-token', {
            title: 'Figma (access token)',
            target: { transport: 'http', url: 'https://figma.example.com/mcp' },
            auth: 'key',
            keyFields,
          }),
        ],
      },
    ])
    const api = apiOf(
      await openClient(
        server,
        desktopConnectorSignIn({ open: (url) => provider.browser(url), env: {}, timeoutMs: 5000 }),
      ),
    )
    const view = openWindow(
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
      api,
    )
    const card = (await view.findByRole('button', { name: 'Figma' })).closest('article')
    if (!(card instanceof HTMLElement)) throw new Error('no Figma card')
    await click(within(card).getByRole('button', { name: 'Connect' }))
    expect((await view.findByRole('alert')).textContent).toBe(
      'Figma only allows approved apps to sign in this way. Use a personal access token instead.',
    )
    expect(view.queryByText(/Dynamic Client Registration/)).toBeNull()
    expect(view.queryByRole('button', { name: 'Retry Figma' })).toBeNull()
    expect(view.queryByRole('button', { name: 'Connect Figma' })).toBeNull()
    expect(view.getByRole('link', { name: 'Open Figma token settings' }).getAttribute('href')).toBe(
      'https://www.figma.com/settings',
    )
    await click(view.getByRole('button', { name: 'Use Figma (access token)' }))
    fireEvent.change(await view.findByLabelText('Personal access token'), {
      target: { value: 'synthetic-token' },
    })
    await click(view.getByRole('button', { name: 'Connect Figma' }))
    await vi.waitFor(() => {
      expect(server.connectionAdds.at(-1)).toMatchObject({
        connector: 'figma-token',
        label: 'primary',
        fields: [{ field: 'token', value: 'synthetic-token' }],
      })
    })
    expect(provider.counts).toEqual({ authorize: 0, register: 1, token: 0 })
    expect(await view.findByRole('button', { name: 'Figma connected' })).toBeTruthy()
  })

  it('opens Figma from the catalog on the access-token form with the explanation', async () => {
    const server = await startServer()
    server.setCatalog([
      {
        plugin: testCatalogPlugin('figma', {
          title: 'Figma',
          summary: 'Read design files and leave comments. No design edits.',
          category: 'design-media',
          developer: 'Maru',
          website: 'https://www.figma.com',
          description: 'Read design files and leave comments.',
          recommended: true,
          connectors: [
            {
              id: 'figma-token',
              title: 'Figma (access token)',
              auth: 'key',
              keyFields: [{ id: 'token', label: 'Personal access token', secret: true }],
            },
          ],
        }),
        connectors: [
          testConnector('figma-token', {
            title: 'Figma (access token)',
            target: { transport: 'http', url: 'https://figma.example.com/mcp' },
            auth: 'key',
            keyFields: [
              {
                id: 'token',
                label: 'Personal access token',
                where: 'env',
                name: 'FIGMA_TOKEN',
                secret: true,
              },
            ],
          }),
        ],
      },
    ])
    const api = apiOf(
      await openClient(server, async () => {
        throw new Error('no sign-in in this test')
      }),
    )
    const view = openWindow(
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
      api,
    )
    expect(
      await view.findByText('Read design files and leave comments. No design edits.'),
    ).toBeTruthy()
    const card = view.getByRole('button', { name: 'Figma' }).closest('article')
    if (!(card instanceof HTMLElement)) throw new Error('no Figma card')
    await click(within(card).getByRole('button', { name: 'Connect' }))
    expect(await view.findByLabelText('Personal access token')).toBeTruthy()
    expect(
      view.getByText(
        /Figma only allows approved apps to sign in this way\. Use a personal access token instead\./,
      ),
    ).toBeTruthy()
    expect(view.getByRole('link', { name: 'Open Figma token settings' }).getAttribute('href')).toBe(
      'https://www.figma.com/settings',
    )
    expect(server.connectionAdds).toEqual([])
  })

  it('enables Connect on Google Drive when only a legacy gateway connection exists', async () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    const server = await startLegacyDriveServer()
    const api = apiOf(
      await openClient(server, async (input) => ({
        ok: true,
        credential: { ...CREDENTIAL, resource: input.serverUrl },
      })),
    )
    expect((await api.install('google-drive')).ok).toBe(true)
    const view = openWindow(
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
      api,
    )
    const card = (await view.findByRole('button', { name: 'Google Drive' })).closest('article')
    if (!(card instanceof HTMLElement)) throw new Error('no Google Drive card')
    const connect = within(card).getByRole('button', { name: 'Connect' }) as HTMLButtonElement
    expect(connect.disabled).toBe(false)
    expect(within(card).queryByText('✓ Connected')).toBeNull()
    expect(view.getByRole('button', { name: '0 connected ›' })).toBeTruthy()
    await click(connect)
    await vi.waitFor(() => {
      expect(server.connectionAdds.at(-1)).toMatchObject({
        connector: 'drive-mcp',
        label: 'primary',
      })
    })
    expect(server.connectionAdds.every((add) => add.connector === 'drive-mcp')).toBe(true)
  })

  it('connects the official Google Drive connector from the detail page when only a legacy connection exists', async () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    const urls: string[] = []
    const clients: (string | undefined)[][] = []
    const server = await startLegacyDriveServer()
    const api = apiOf(
      await openClient(server, async (input) => {
        urls.push(input.serverUrl)
        clients.push([input.clientId, input.clientSecret])
        return {
          ok: true,
          credential: {
            ...CREDENTIAL,
            clientId: 'maru-client.apps.googleusercontent.com',
            resource: input.serverUrl,
          },
        }
      }),
    )
    expect((await api.install('google-drive')).ok).toBe(true)
    const legacyBefore = server.connector('drive')
    const view = openWindow(
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
      api,
    )
    await click(await view.findByRole('button', { name: 'Google Drive' }))
    const connect = (await view.findByRole('button', {
      name: 'Connect Google Drive',
    })) as HTMLButtonElement
    expect(connect.disabled).toBe(false)
    expect(view.getByRole('switch', { name: 'Use my own Google client' })).toBeTruthy()
    expect(view.getByText(/Choose Advanced, then Go to Classify/)).toBeTruthy()
    expect(
      view.getByText(
        'An older Google gateway connection is still listed below, but the official Google MCP connection is not connected. Connect Google Drive to use the official connection.',
      ),
    ).toBeTruthy()
    const accounts = await view.findByRole('region', { name: 'Accounts' })
    expect(within(accounts).getByText('Google Drive')).toBeTruthy()
    expect(within(accounts).getByText('Google Drive (Google MCP)')).toBeTruthy()
    expect(within(accounts).getByText('school@example.com')).toBeTruthy()

    await click(connect)
    await vi.waitFor(() => {
      expect(server.connectionAdds.at(-1)).toMatchObject({
        connector: 'drive-mcp',
        label: 'primary',
      })
    })
    expect(server.connectionAdds.every((add) => add.connector === 'drive-mcp')).toBe(true)
    expect(urls).toEqual([DRIVE_URL])
    expect(clients).toEqual([[undefined, undefined]])
    expect(server.connector('drive')?.connections).toEqual(legacyBefore?.connections)
    expect(server.connector('drive')?.enabled).toBe(true)
    const mutating = new Set([
      'connection.remove',
      'connection.update',
      'connector.update',
      'connector.remove',
    ])
    expect(server.requests.filter((request) => mutating.has(request.method))).toEqual([])
    expect(await view.findByRole('button', { name: 'Google Drive connected' })).toBeTruthy()
    expect(await view.findByText('school@example.com')).toBeTruthy()
    await vi.waitFor(() =>
      expect(view.queryByText(/An older Google gateway connection/)).toBeNull(),
    )
    expect(view.queryByRole('switch', { name: 'Use my own Google client' })).toBeNull()
  })

  it('keeps a legacy-only Google Drive out of the connected count and marks it in the connected list', async () => {
    vi.stubEnv('CLASSIFY_GOOGLE_MCP', '1')
    const server = await startLegacyDriveServer()
    const api = apiOf(
      await openClient(server, async (input) => ({
        ok: true,
        credential: { ...CREDENTIAL, resource: input.serverUrl },
      })),
    )
    expect((await api.install('google-drive')).ok).toBe(true)
    const view = openWindow(
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
      api,
    )
    await click(await view.findByRole('button', { name: '0 connected ›' }))
    const card = (await view.findByRole('button', { name: 'Google Drive' })).closest('article')
    if (!(card instanceof HTMLElement)) throw new Error('no Google Drive card')
    expect(within(card).getByText('Older connection only')).toBeTruthy()
    expect(within(card).queryByText('✓ Connected')).toBeNull()
    await click(within(card).getByRole('button', { name: 'Google Drive' }))
    const accounts = await view.findByRole('region', { name: 'Accounts' })
    expect(within(accounts).getByText('school@example.com')).toBeTruthy()
  })

  it('keeps a failed sign-in on the page with Retry', async () => {
    const server = await startServer()
    const api = apiOf(
      await openClient(server, async () => {
        throw new Error('The window was closed.')
      }),
    )
    const view = openWindow(
      <ConnectAppsDialog api={api} open onOpenChange={() => undefined} />,
      api,
    )
    await view.findByRole('button', { name: 'Gmail' })
    await click(view.getByRole('button', { name: 'Gmail' }))
    fireEvent.change(await view.findByLabelText('Gateway URL'), {
      target: { value: 'https://gateway.example.com' },
    })
    await click(await view.findByRole('button', { name: 'Connect Gmail' }))
    expect((await view.findByRole('alert')).textContent).toContain('The window was closed.')
    expect(view.getByRole('button', { name: 'Retry Gmail' })).toBeTruthy()
  })
})

function fillGoogleClient(view: { getByLabelText(text: string): HTMLElement }): void {
  fireEvent.change(view.getByLabelText('Client ID'), {
    target: { value: 'test-client.apps.googleusercontent.com' },
  })
  fireEvent.change(view.getByLabelText('Client secret'), { target: { value: 'test-secret' } })
}
