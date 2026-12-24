// @vitest-environment jsdom
import { testDevice } from '../../main/server/test-device'
import type { EventFrame } from '@chaeyn/classify-protocol'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex, AssistantPush } from '../../shared/assistant'
import type { ServerConnectorsApi } from '../../shared/server-connectors'
import { createServerAssistant } from '../../main/server/assistant'
import { connectClassifyServer } from '../../main/server/client'
import { createServerControls } from '../../main/server/controls'
import { desktopConnectorSignIn } from '../../main/server/connector-signin'
import { createServerConnectorsService, type ConnectorSignIn } from '../../main/server/connectors'
import { FakeOAuthProvider } from '../../main/server/fake-provider'
import {
  FakeClassifyServer,
  SONNET,
  testApiAccount,
  testCatalogPlugin,
  testConnection,
  testConnector,
} from '../../main/server/fake-server'
import { AssistantApp } from './AssistantPanel'

const KEY = 'agent:scout:main'
const CONVERSATION = 'scout-main'

const cleanups: (() => Promise<void> | void)[] = []
beforeEach(async () => {
  const { resetToasts } = await import('./toasts')
  resetToasts()
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(async () => {
  cleanup()
  for (const step of cleanups.splice(0).reverse()) await step()
})

const index: AssistantIndex = {
  agents: [
    {
      id: 'scout',
      name: 'Scout',
      emoji: null,
      title: null,
      isDefault: true,
      status: 'idle',
      unread: 0,
      activity: null,
    },
  ],
  sessions: [
    {
      key: KEY,
      agentId: 'scout',
      title: 'Scout',
      preview: '',
      updatedAt: Date.now(),
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
  routines: [],
  serverPaired: true,
  server: { kind: 'connected' },
}

const NO_SIGN_IN: ConnectorSignIn = async () => {
  throw new Error('no sign-in in this test')
}

async function startServer() {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  server.createBot('scout', 'Scout')
  server.setAccount(testApiAccount('work', 'Work key'))
  server.setModelList({
    state: 'fresh',
    account: 'work',
    models: [SONNET],
    builtIn: false,
    fetchedAt: '2026-01-02T03:04:05.000Z',
  })
  return server
}

async function startProvider() {
  const provider = await FakeOAuthProvider.start({ registration: true })
  cleanups.push(() => provider.close())
  return provider
}

function browserSignIn(provider: FakeOAuthProvider): ConnectorSignIn {
  return desktopConnectorSignIn({ open: (url) => provider.browser(url), env: {}, timeoutMs: 5000 })
}

async function openPanel(server: FakeClassifyServer, signIn: ConnectorSignIn = NO_SIGN_IN) {
  const keys = testDevice()
  const device = server.addDevice(keys.publicKey)
  const pushes = new Set<(push: AssistantPush) => void>()
  const frames = new Set<(frame: EventFrame) => void>()
  const statuses = new Set<() => void>()
  let chat: ReturnType<typeof createServerAssistant> | null = null
  const client = connectClassifyServer({
    url: server.url,
    device,
    sign: keys.sign,
    headers: () => undefined,
    onStatus: () => {
      for (const listener of statuses) listener()
    },
    onRoster: () => undefined,
    onEvent: (frame) => {
      chat?.apply(frame)
      for (const listener of frames) listener(frame)
    },
    delay: () => 5,
  })
  cleanups.push(() => client.stop())
  chat = createServerAssistant({
    call: (method, params, answered) => client.call(method, params, answered),
    roster: () => client.roster(),
    emit: (push) => {
      for (const listener of pushes) listener(push)
    },
  })
  const service = createServerConnectorsService({
    source: {
      url: () => server.url,
      isConnected: () => client.status().kind === 'connected',
      call: (method, params, answered) => client.call(method, params, answered),
      onEvent: (listener) => {
        frames.add(listener)
        return () => frames.delete(listener)
      },
      onStatusChange: (listener) => {
        statuses.add(listener)
        return () => statuses.delete(listener)
      },
    },
    signIn,
  })
  cleanups.push(() => service.stop())
  await vi.waitFor(() => expect(client.roster().bots).toHaveLength(1))
  await vi.waitFor(() => expect(service.snapshot().state).toBe('ready'))
  const serverChat = chat
  const controls = createServerControls({
    call: (method, params) => client.call(method, params),
    roster: () => client.roster(),
  })
  const connectors: ServerConnectorsApi = {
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
  const api = {
    snapshot: async () => ({ index, runs: [], subagents: [] }),
    openSession: (sessionKey: string | null) =>
      sessionKey ? serverChat.openSession(sessionKey) : Promise.resolve([]),
    readSession: (sessionKey: string) => serverChat.openSession(sessionKey),
    send: (input) => serverChat.send(input),
    abort: (sessionKey: string) => serverChat.abort(sessionKey),
    react: (input) => serverChat.react(input),
    listReactions: async (sessionKey: string) => serverChat.reactions(sessionKey),
    controls: (target) => controls.controls(target),
    patchSession: (sessionKey, patch) => controls.patch(sessionKey, patch),
    subscribe: (listener: (push: AssistantPush) => void) => {
      pushes.add(listener)
      return () => pushes.delete(listener)
    },
  } satisfies Partial<AssistantApi> as unknown as AssistantApi
  render(
    <AssistantApp
      api={api}
      platform="linux"
      versions={null}
      hasApprovals={false}
      connection={null}
      serverConnectors={connectors}
    />,
  )
  return screen.findByRole('log', { name: 'Conversation' })
}

async function findCard(log: HTMLElement, name: string) {
  return within(await within(log).findByRole('article', { name }))
}

async function press(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element)
  })
}

describe('connect cards in a Classify Server conversation', () => {
  it('signs in on this computer for a sign-in card and then shows Connected', async () => {
    const provider = await startProvider()
    const server = await startServer()
    server.setConnector(
      testConnector('notes', {
        title: 'Notes',
        target: { transport: 'http', url: provider.origin },
        connections: [testConnection('notes', 'work', { state: 'needs_auth', tools: [] })],
      }),
    )
    server.userMessage(CONVERSATION, 'q-1', 'Find the launch notes')
    server.connectCard(CONVERSATION, {
      id: 'card-1',
      plugin: null,
      connector: 'notes',
      label: 'work',
      reason: 'sign-in',
      text: 'Sign in to Notes (work)',
    })
    const log = await openPanel(server, browserSignIn(provider))

    const card = await findCard(log, 'Sign in to Notes (work)')
    expect(card.getByText('Sign in')).toBeTruthy()
    expect(card.getByText('notes/work')).toBeTruthy()
    await press(card.getByRole('button', { name: 'Connect' }))

    const done = await findCard(log, 'Notes connected')
    expect(done.getByText('Connected')).toBeTruthy()
    expect(done.queryByRole('button', { name: 'Connect' })).toBeNull()
    expect(provider.counts).toEqual({ authorize: 1, register: 1, token: 1 })
    expect(server.connectionAdds).toHaveLength(1)
    expect(server.connectionAdds[0]).toMatchObject({
      id: 'notes-work',
      connector: 'notes',
      label: 'work',
      oauth: { issuer: provider.origin, clientId: 'issued-client', accessToken: 'access-1' },
    })
    expect(server.messages(CONVERSATION).find((row) => row.id === 'card-1')).toMatchObject({
      kind: 'connect',
      state: 'connected',
      text: 'Connected',
    })
  })

  it('names the missing permission and signs the same connection in again', async () => {
    const provider = await startProvider()
    const server = await startServer()
    server.setConnector(
      testConnector('mail', {
        title: 'Mail',
        target: { transport: 'http', url: provider.origin },
        connections: [
          testConnection('mail', 'school', {
            state: 'needs_permission',
            detail: 'mail.send',
            scopes: ['mail.read'],
            clientId: 'issued-client',
          }),
        ],
      }),
    )
    server.connectCard(CONVERSATION, {
      id: 'card-2',
      plugin: null,
      connector: 'mail',
      label: 'school',
      reason: 'permission',
      text: 'Allow Mail (school)',
    })
    const log = await openPanel(server, browserSignIn(provider))

    const card = await findCard(log, 'Allow Mail (school)')
    expect(card.getByText('Permission')).toBeTruthy()
    expect(card.getByText(/the service refused: mail\.send/)).toBeTruthy()
    await press(card.getByRole('button', { name: 'Connect' }))

    expect((await findCard(log, 'Mail connected')).getByText('mail/school')).toBeTruthy()
    expect(provider.counts.register).toBe(0)
    expect(provider.clients).toEqual(['issued-client'])
    expect(server.connectionAdds.at(-1)).toMatchObject({ id: 'mail-school', label: 'school' })
  })

  it('installs the plugin for an install card, signs in, and shows Connected', async () => {
    const provider = await startProvider()
    const server = await startServer()
    server.setCatalog([
      {
        plugin: testCatalogPlugin('notes', {
          title: 'Notes',
          summary: 'Search and write pages.',
        }),
        connectors: [
          testConnector('notes', {
            title: 'Notes',
            target: { transport: 'http', url: provider.origin },
          }),
        ],
      },
    ])
    server.connectCard(CONVERSATION, {
      id: 'card-3',
      plugin: 'notes',
      connector: null,
      label: null,
      reason: 'install',
      text: 'Connect Notes',
    })
    const log = await openPanel(server, browserSignIn(provider))

    const card = await findCard(log, 'Connect Notes')
    expect(card.getByText('Install')).toBeTruthy()
    expect(card.getByText(/not installed/)).toBeTruthy()
    await press(card.getByRole('button', { name: 'Connect' }))

    expect((await findCard(log, 'Notes connected')).getByText('Connected')).toBeTruthy()
    expect(server.requests.filter((request) => request.method === 'plugin.install')).toHaveLength(1)
    expect(server.connector('notes')?.plugin).toBe('notes')
    expect(server.connectionAdds.at(-1)).toMatchObject({
      connector: 'notes',
      label: 'default',
      oauth: { issuer: provider.origin },
    })
  })

  it('asks for the key in the card for a key connector', async () => {
    const server = await startServer()
    server.setConnector(
      testConnector('design', {
        title: 'Design',
        auth: 'key',
        keyFields: [
          {
            id: 'token',
            label: 'Access token',
            where: 'header',
            name: 'Authorization',
            secret: true,
          },
        ],
      }),
    )
    server.connectCard(CONVERSATION, {
      id: 'card-4',
      plugin: null,
      connector: 'design',
      label: 'studio',
      reason: 'sign-in',
      text: 'Sign in to Design (studio)',
    })
    const log = await openPanel(server)

    const card = await findCard(log, 'Sign in to Design (studio)')
    await press(card.getByRole('button', { name: 'Connect' }))
    const label = card.getByLabelText('Add a Design account') as HTMLInputElement
    expect(label.value).toBe('studio')
    expect(label.disabled).toBe(true)
    fireEvent.change(card.getByLabelText('Access token'), { target: { value: 'tok-1' } })
    await press(card.getByRole('button', { name: 'Save' }))

    expect((await findCard(log, 'Design connected')).getByText('design/studio')).toBeTruthy()
    expect(server.connectionAdds.at(-1)).toMatchObject({
      id: 'design-studio',
      label: 'studio',
      fields: [{ field: 'token', value: 'tok-1' }],
    })
  })

  it('draws a resolved card as Connected with no button', async () => {
    const server = await startServer()
    server.setConnector(
      testConnector('notes', {
        title: 'Notes',
        connections: [testConnection('notes', 'work')],
      }),
    )
    server.connectCard(CONVERSATION, {
      id: 'card-5',
      plugin: null,
      connector: 'notes',
      label: 'work',
      reason: 'sign-in',
      text: 'Sign in to Notes (work)',
    })
    server.updateRow('card-5', { text: 'Connected', state: 'connected' })
    const log = await openPanel(server)

    const card = await findCard(log, 'Notes connected')
    expect(card.getByText('Connected')).toBeTruthy()
    expect(card.getByText('notes/work')).toBeTruthy()
    expect(card.queryByRole('button')).toBeNull()
  })
})
