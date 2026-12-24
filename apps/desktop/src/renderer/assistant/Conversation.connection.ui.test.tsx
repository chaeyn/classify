// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi, AssistantIndex, Session } from '../../shared/assistant'
import type {
  ConnectionApi,
  ClassifyServerStatus,
  ClassifyServerView,
} from '../../shared/connection'
import { Conversation } from './Conversation'
import { AssistantContext } from './context'
import { resetBotTeamsCache } from './teams'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

function bot(id: string, name: string): Agent {
  return {
    id,
    name,
    emoji: null,
    title: null,
    isDefault: id === 'chief',
    status: 'idle',
    unread: 0,
    activity: null,
  }
}

function mainSession(agentId: string): Session {
  return {
    key: `agent:${agentId}:main`,
    agentId,
    title: 'Main',
    preview: '',
    updatedAt: 1,
    unread: false,
    unreadCount: 0,
    readThrough: null,
    running: false,
    briefing: false,
  }
}

function makeIndex(
  server: ClassifyServerStatus,
  agents = [bot('chief', 'Chief'), bot('helper', 'Helper')],
): AssistantIndex {
  return {
    agents,
    sessions: agents.map((agent) => mainSession(agent.id)),
    routines: [],
    serverPaired: true,
    server,
  }
}

function stubApi(index: AssistantIndex): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => ({ messages: [], hasMore: false })),
    send: vi.fn(async () => ({ ok: true as const, runId: 'r1' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'none' })),
    deleteAgent: vi.fn(async () => ({ ok: true as const })),
    subscribe: vi.fn(() => () => undefined),
  }
}

function renderConversation(
  store: ReturnType<typeof createAssistantStore>,
  connection: ConnectionApi | null = null,
) {
  const onOpenConnection = vi.fn()
  const onNewBot = vi.fn()
  const onOpenAccount = vi.fn()
  render(
    <AssistantContext.Provider
      value={{
        store,
        platform: 'linux',
        versions: null,
        hasApprovals: false,
        connection,
        memory: null,
        workers: null,
        workspaceLayout: null,
      }}
    >
      <UiProvider container={null}>
        <Conversation
          onOpenConnection={onOpenConnection}
          onNewBot={onNewBot}
          onOpenAccount={onOpenAccount}
        />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return { onOpenConnection, onNewBot, onOpenAccount }
}

async function openChat(agentId: string, index: AssistantIndex) {
  const api = stubApi(index)
  const store = createAssistantStore(api)
  store.start()
  await vi.waitFor(() => expect(store.getState().index.agents).toHaveLength(2))
  store.dispatch({ type: 'select-agent', agentId })
  await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe(`agent:${agentId}:main`))
  renderConversation(store)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hello' } })
  return { api, send: screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }) }
}

async function openEmpty(server: ClassifyServerStatus, agents: Agent[] = []) {
  const store = createAssistantStore(stubApi(makeIndex(server, agents)))
  store.start()
  await vi.waitFor(() => expect(store.getState().index.server).toEqual(server))
  if (agents.length > 0) {
    const emptyState = { ...store.getState(), view: null }
    const wrappedStore = { ...store, getState: () => emptyState }
    return renderConversation(wrappedStore)
  }
  return renderConversation(store)
}

function banner(): string {
  return document.querySelector('.connection-banner')?.textContent ?? ''
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  resetBotTeamsCache()
  vi.restoreAllMocks()
})

describe('Conversation connection gate', () => {
  it('enables the composer while Classify Server is connected', async () => {
    const { api, send } = await openChat('helper', makeIndex({ kind: 'connected' }))
    expect(send.disabled).toBe(false)
    expect(document.querySelector('.connection-banner')).toBeNull()
    fireEvent.click(send)
    await waitFor(() => expect(api.send).toHaveBeenCalled())
    expect(vi.mocked(api.send).mock.calls[0]?.[0]).toMatchObject({
      sessionKey: 'agent:helper:main',
      text: 'Hello',
    })
  })

  it('follows Classify Server for the default bot too', async () => {
    const { send } = await openChat('chief', makeIndex({ kind: 'connected' }))
    expect(send.disabled).toBe(false)
  })

  it('disables the composer when Classify Server is disconnected and names it', async () => {
    const { send } = await openChat(
      'helper',
      makeIndex({ kind: 'reconnecting', retryInMs: 2000, reason: 'socket closed' }),
    )
    expect(send.disabled).toBe(true)
    expect(banner()).toContain('Classify Server is offline. Reconnecting…')
    expect(banner()).toContain('socket closed')
  })

  it('names Classify Server when the server refuses this device', async () => {
    const { send } = await openChat(
      'helper',
      makeIndex({
        kind: 'refused',
        code: 'revoked',
        reason: 'This device was removed on the server.',
      }),
    )
    expect(send.disabled).toBe(true)
    expect(banner()).toContain('Classify Server refused this device.')
    expect(screen.getByRole('button', { name: 'Connection settings' })).toBeTruthy()
  })

  it('shows no scope upgrade banner', async () => {
    await openChat('helper', makeIndex({ kind: 'connected' }))
    expect(document.querySelector('[data-kind="scope-upgrade"]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry approval' })).toBeNull()
  })
})

describe('Conversation empty state', () => {
  it('shows offline status and all setup actions with primary create when no bots exist', async () => {
    const handlers = await openEmpty({ kind: 'off' })
    expect(screen.getByRole('status').textContent).toContain('Classify Server offline')
    expect(
      screen.getByRole('heading', { name: 'Classify Server is not paired on this device.' }),
    ).toBeTruthy()
    expect(document.querySelector('.connection-banner')).toBeNull()

    const createButton = screen.getByRole('button', { name: 'Create your first bot' })
    expect(createButton.getAttribute('data-variant')).toBe('primary')

    fireEvent.click(screen.getByRole('button', { name: 'Open Connection settings' }))
    fireEvent.click(createButton)
    fireEvent.click(screen.getByRole('button', { name: 'Connect account' }))

    expect(handlers.onOpenConnection).toHaveBeenCalledTimes(1)
    expect(handlers.onNewBot).toHaveBeenCalledTimes(1)
    expect(handlers.onOpenAccount).toHaveBeenCalledTimes(1)
  })

  it('shows why Classify Server refused this device', async () => {
    await openEmpty({ kind: 'refused', code: 'revoked', reason: 'This device was removed.' })
    expect(
      screen.getByRole('heading', { name: 'Classify Server refused this device.' }),
    ).toBeTruthy()
    expect(document.body.textContent).toContain('This device was removed.')
    expect(screen.getByRole('button', { name: 'Open Connection settings' })).toBeTruthy()
  })

  it('shows connected status without connection shortcut and primary create when no bots exist', async () => {
    const handlers = await openEmpty({ kind: 'connected' })
    expect(screen.getByRole('status').textContent).toContain('Classify Server connected')
    expect(screen.queryByRole('button', { name: 'Open Connection settings' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'No bots on Classify Server yet' })).toBeTruthy()

    const createButton = screen.getByRole('button', { name: 'Create your first bot' })
    expect(createButton.getAttribute('data-variant')).toBe('primary')

    fireEvent.click(createButton)
    fireEvent.click(screen.getByRole('button', { name: 'Connect account' }))
    expect(handlers.onNewBot).toHaveBeenCalledTimes(1)
    expect(handlers.onOpenAccount).toHaveBeenCalledTimes(1)
  })

  it('shows connecting status and connection settings shortcut while Classify Server connects', async () => {
    const handlers = await openEmpty({ kind: 'connecting' })
    expect(screen.getByRole('status').textContent).toContain('Classify Server connecting…')
    expect(screen.getByRole('heading', { name: 'Connecting to Classify Server…' })).toBeTruthy()
    expect(document.querySelector('.connection-banner')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open Connection settings' }))
    expect(handlers.onOpenConnection).toHaveBeenCalledTimes(1)
  })

  it('keeps create a bot secondary and shows status and account shortcut when bots exist and connected', async () => {
    const handlers = await openEmpty({ kind: 'connected' }, [bot('chief', 'Chief')])
    expect(screen.getByRole('status').textContent).toContain('Classify Server connected')
    expect(screen.queryByRole('button', { name: 'Open Connection settings' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Select a bot or Team' })).toBeTruthy()
    expect(document.body.textContent).not.toContain('Group')

    const createButton = screen.getByRole('button', { name: 'Create a bot' })
    expect(createButton.getAttribute('data-variant')).toBeNull()

    fireEvent.click(createButton)
    fireEvent.click(screen.getByRole('button', { name: 'Connect account' }))
    expect(handlers.onNewBot).toHaveBeenCalledTimes(1)
    expect(handlers.onOpenAccount).toHaveBeenCalledTimes(1)
  })

  it('keeps create a bot secondary and shows connection shortcut when bots exist and offline', async () => {
    const handlers = await openEmpty(
      { kind: 'reconnecting', retryInMs: 2000, reason: 'socket closed' },
      [bot('chief', 'Chief')],
    )
    expect(screen.getByRole('status').textContent).toContain('Classify Server offline')
    expect(
      screen.getByRole('heading', { name: 'Classify Server is offline. Reconnecting…' }),
    ).toBeTruthy()
    expect(document.body.textContent).toContain('socket closed')

    const createButton = screen.getByRole('button', { name: 'Create a bot' })
    expect(createButton.getAttribute('data-variant')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Open Connection settings' }))
    fireEvent.click(createButton)
    fireEvent.click(screen.getByRole('button', { name: 'Connect account' }))

    expect(handlers.onOpenConnection).toHaveBeenCalledTimes(1)
    expect(handlers.onNewBot).toHaveBeenCalledTimes(1)
    expect(handlers.onOpenAccount).toHaveBeenCalledTimes(1)
  })
})

describe('Conversation after creating a bot', () => {
  function connectionStub(initial: ClassifyServerView) {
    let current = initial
    const listeners = new Set<(view: ClassifyServerView) => void>()
    const api: ConnectionApi = {
      classifyServer: {
        get: async () => current,
        pair: async () => ({ ok: true, view: current }),
        move: async () => ({ ok: true, view: current }),
        remove: async () => {
          current = { reach: null, status: { kind: 'off' } }
          for (const listener of listeners) listener(current)
          return current
        },
        onChange: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      },
    }
    const set = (next: ClassifyServerView) => {
      current = next
      for (const listener of listeners) listener(current)
    }
    return { api, set }
  }

  it('enables Send right after creating a bot even before index refreshes and disables when disconnected', async () => {
    const conn = connectionStub({
      reach: { kind: 'address', url: 'ws://127.0.0.1:8787' },
      status: { kind: 'connected' },
    })
    const staleIndex: AssistantIndex = {
      agents: [],
      sessions: [],
      routines: [],
      serverPaired: true,
      server: { kind: 'connecting' },
    }
    const api: AssistantApi = {
      ...stubApi(staleIndex),
      createAgent: vi.fn(async (input) => ({ ok: true as const, agentId: input.id ?? 'scout' })),
    }
    const store = createAssistantStore(api)
    store.start()
    await vi.waitFor(() => expect(store.getState().index.serverPaired).toBe(true))

    renderConversation(store, conn.api)
    const created = await store.createAgent({ name: 'Scout' })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    store.dispatch({ type: 'select-agent', agentId: created.agentId })

    const input = await screen.findByRole('textbox')
    fireEvent.change(input, { target: { value: 'Hello new bot' } })
    const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' })
    await waitFor(() => expect(send.disabled).toBe(false))

    fireEvent.click(send)
    await waitFor(() => expect(api.send).toHaveBeenCalled())
    expect(vi.mocked(api.send).mock.calls[0]?.[0]).toMatchObject({
      sessionKey: `agent:${created.agentId}:main`,
      text: 'Hello new bot',
    })

    conn.set({
      reach: { kind: 'address', url: 'ws://127.0.0.1:8787' },
      status: { kind: 'reconnecting', retryInMs: 2000, reason: 'socket closed' },
    })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Offline text' } })
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true),
    )
    expect(banner()).toContain('Classify Server is offline. Reconnecting…')
  })
})
