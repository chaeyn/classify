// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantPush } from '../../shared/assistant'
import type { ConnectionApi } from '../../shared/connection'
import { createServerAssistant } from '../../main/server/assistant'
import { createServerControls } from '../../main/server/controls'
import { FakeClassifyServer } from '../../main/server/fake-server'
import { serverIndex } from '../../main/server/roster'
import { createClassifyServerService } from '../../main/server/service'
import { testDevice } from '../../main/server/test-device'
import { Conversation } from './Conversation'
import { NewBotDialog } from './NewBotDialog'
import { AssistantContext } from './context'
import { resetBotTeamsCache } from './teams'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const cleanups: (() => Promise<void> | void)[] = []

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(async () => {
  cleanup()
  window.localStorage.clear()
  resetBotTeamsCache()
  for (const step of cleanups.splice(0).reverse()) await step()
  vi.restoreAllMocks()
})

async function setupServerEnvironment(seed?: (server: FakeClassifyServer) => void) {
  const server = await FakeClassifyServer.start()
  cleanups.push(() => server.close())
  seed?.(server)
  const keys = testDevice()
  let stored: string | null = null
  const service = createClassifyServerService({
    file: { read: () => stored, write: (next) => (stored = next) },
    identity: { publicKey: keys.publicKey, sign: keys.sign },
    headers: () => undefined,
    fetch: (url, init) => fetch(url, init),
    deviceName: 'Test Mac',
    log: () => undefined,
    client: { delay: () => 50 },
  })
  cleanups.push(() => service.stop())
  const paired = await service.pair({ url: server.url, code: server.issueCode() })
  expect(paired.ok).toBe(true)
  await waitFor(() => expect(service.view().status.kind).toBe('connected'))

  const listeners = new Set<(push: AssistantPush) => void>()
  const emit = (push: AssistantPush) => {
    for (const listener of listeners) listener(push)
  }
  const buildIndex = () => serverIndex(service.roster(), service.view().status, []).index
  cleanups.push(service.onRoster(() => emit({ type: 'index', index: buildIndex() })))
  cleanups.push(service.onView(() => emit({ type: 'index', index: buildIndex() })))
  const chat = createServerAssistant({
    call: (method, params, answered) => service.call(method, params, answered),
    roster: () => service.roster(),
    emit,
  })
  cleanups.push(service.onEvent((frame) => chat.apply(frame)))
  const controls = createServerControls({
    call: (method, params) => service.call(method, params),
    roster: () => service.roster(),
  })

  const api: AssistantApi = {
    snapshot: async () => ({ index: buildIndex(), runs: [], subagents: [] }),
    openSession: (sessionKey) =>
      sessionKey ? chat.openSession(sessionKey) : Promise.resolve({ messages: [], hasMore: false }),
    readSession: (sessionKey) => chat.openSession(sessionKey),
    send: (input) => chat.send(input),
    abort: (sessionKey) => chat.abort(sessionKey),
    controls: (target) => controls.controls(target),
    patchSession: (sessionKey, patch) => controls.patch(sessionKey, patch),
    react: (input) => chat.react(input),
    listReactions: async (sessionKey) => chat.reactions(sessionKey),
    setRoutineEnabled: async () => ({ ok: true as const }),
    updateRoutineSchedule: async () => ({ ok: true as const }),
    runRoutine: async () => ({ ok: true as const }),
    openRoutineSession: async () => ({ ok: false as const, error: 'none' }),
    createAgent: (input) =>
      chat.createBot({
        id: input.id ?? '',
        name: input.name,
        title: input.title ?? null,
        emoji: input.emoji ?? null,
      }),
    deleteAgent: (agentId) => chat.deleteBot(agentId),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const connection: ConnectionApi = {
    classifyServer: {
      get: async () => service.view(),
      pair: (input) => service.pair(input),
      move: async (reach) => service.move(reach),
      remove: async () => service.remove(),
      onChange: (listener) => service.onView(listener),
    },
  }
  const store = createAssistantStore(api)
  store.start()
  await waitFor(() => expect(store.getState().index.server?.kind).toBe('connected'))
  return { server, service, store, connection }
}

describe('Conversation on a paired Classify Server after creating a bot', () => {
  it('enables Send right after creating a bot and disables it when the server disconnects', async () => {
    const { server, service, store, connection } = await setupServerEnvironment()
    const env = {
      store,
      platform: 'darwin',
      versions: null,
      hasApprovals: false,
      connection,
      memory: null,
      workers: null,
      workspaceLayout: null,
    }

    const rendered = render(
      <AssistantContext.Provider value={env}>
        <UiProvider container={document.body}>
          <Conversation onOpenConnection={vi.fn()} />
          <NewBotDialog onClose={() => undefined} />
        </UiProvider>
      </AssistantContext.Provider>,
    )

    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Scout' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    rendered.rerender(
      <AssistantContext.Provider value={env}>
        <UiProvider container={document.body}>
          <Conversation onOpenConnection={vi.fn()} />
        </UiProvider>
      </AssistantContext.Provider>,
    )

    const composer = await screen.findByRole('textbox', { name: 'Message Scout' })
    await waitFor(() => expect(document.body.textContent).not.toContain('Couldn’t load this chat'))
    fireEvent.change(composer, { target: { value: 'First hello' } })
    const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' })
    await waitFor(() => expect(send.disabled).toBe(false))

    fireEvent.click(send)
    await waitFor(() =>
      expect(
        server.requests.some(
          (request) =>
            request.method === 'conversation.send' && request.params.text === 'First hello',
        ),
      ).toBe(true),
    )
    const sentRequest = server.requests.find(
      (request) => request.method === 'conversation.send' && request.params.text === 'First hello',
    )
    if (sentRequest?.method === 'conversation.send') {
      server.reply(`turn-${sentRequest.params.id}`, 'Hi back')
    }
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy())

    await server.close()
    await waitFor(() => expect(service.view().status.kind).toBe('reconnecting'))
    fireEvent.change(screen.getByRole('textbox', { name: 'Message Scout' }), {
      target: { value: 'While offline' },
    })
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true),
    )
  })

  it('keeps an existing server bot working with Send enabled', async () => {
    const { server, store, connection } = await setupServerEnvironment((srv) => {
      srv.createBot('helper', 'Helper')
    })
    await waitFor(() => expect(store.getState().index.agents).toHaveLength(1))

    render(
      <AssistantContext.Provider
        value={{
          store,
          platform: 'darwin',
          versions: null,
          hasApprovals: false,
          connection,
          memory: null,
          workers: null,
          workspaceLayout: null,
        }}
      >
        <UiProvider container={document.body}>
          <Conversation onOpenConnection={vi.fn()} />
        </UiProvider>
      </AssistantContext.Provider>,
    )

    const composer = await screen.findByRole('textbox', { name: 'Message Helper' })
    fireEvent.change(composer, { target: { value: 'Existing bot message' } })
    const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' })
    await waitFor(() => expect(send.disabled).toBe(false))

    fireEvent.click(send)
    await waitFor(() =>
      expect(
        server.requests.some(
          (request) =>
            request.method === 'conversation.send' &&
            request.params.text === 'Existing bot message',
        ),
      ).toBe(true),
    )
  })

  it('offers starter tasks in a bot chat nobody has written in, and a chip sends its text', async () => {
    const { server, store, connection } = await setupServerEnvironment((srv) => {
      srv.createBot('helper', 'Helper')
    })
    await waitFor(() => expect(store.getState().index.agents).toHaveLength(1))

    render(
      <AssistantContext.Provider
        value={{
          store,
          platform: 'darwin',
          versions: null,
          hasApprovals: false,
          connection,
          memory: null,
          workers: null,
          workspaceLayout: null,
        }}
      >
        <UiProvider container={document.body}>
          <Conversation onOpenConnection={vi.fn()} />
        </UiProvider>
      </AssistantContext.Provider>,
    )

    const chips = await screen.findAllByRole<HTMLButtonElement>('button', {
      name: /today\.md|unread emails|Focus time|files\.md/,
    })
    expect(chips).toHaveLength(4)
    const [chip] = chips
    if (!chip) throw new Error('no starter chip')
    const text = chip.textContent ?? ''
    await waitFor(() => expect(chip.disabled).toBe(false))
    fireEvent.click(chip)
    await waitFor(() =>
      expect(
        server.requests.some(
          (request) => request.method === 'conversation.send' && request.params.text === text,
        ),
      ).toBe(true),
    )
  })
})
