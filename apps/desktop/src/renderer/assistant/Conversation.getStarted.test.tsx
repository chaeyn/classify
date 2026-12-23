// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantApi, AssistantIndex, Message } from '../../shared/assistant'
import {
  closedGetStarted,
  GET_STARTED_OPEN,
  type GetStartedOutcome,
  type GetStartedPrefs,
} from '../../shared/get-started'
import type { ServerConnectorsApi } from '../../shared/server-connectors'
import type { TypesafeApi } from '../../shared/typesafe'
import type { WebSearchApi } from '../../shared/websearch'
import {
  buildSubscriptionsSnapshot,
  type ServerAccountEntry,
  type SubscriptionsApi,
} from '../../shared/subscriptions'
import { Conversation } from './Conversation'
import { AssistantContext } from './context'
import { createFakeSubscriptions } from './fakeSubscriptions'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const EMPTY: AssistantIndex = { server: { kind: 'off' }, agents: [], sessions: [], routines: [] }

const PAIRED_EMPTY: AssistantIndex = {
  server: { kind: 'connected' },
  serverPaired: true,
  agents: [],
  sessions: [],
  routines: [],
}

const READY: AssistantIndex = {
  server: { kind: 'connected' },
  serverPaired: true,
  agents: [
    {
      id: 'bot-1',
      name: 'Test Bot',
      emoji: null,
      title: null,
      isDefault: true,
      status: 'idle',
      unread: 0,
      activity: null,
    },
  ],
  sessions: [],
  routines: [],
}

const KEY_ACCOUNT: ServerAccountEntry = {
  serverId: 'server-1',
  deviceName: 'test-box',
  account: {
    id: 'acct-key',
    kind: 'api-key',
    provider: 'openai',
    label: 'Test key',
    baseUrl: null,
    status: 'ok',
    error: null,
    skipUntil: null,
  } as ServerAccountEntry['account'],
}

const USER_MESSAGE: Message = {
  id: 'user-1',
  role: 'user',
  text: 'Hello',
  timestamp: 1,
  attachments: [],
  error: false,
  tool: null,
}

const ASSISTANT_MESSAGE: Message = {
  id: 'assistant-1',
  role: 'assistant',
  text: 'Hi, Test Person.',
  timestamp: 2,
  attachments: [],
  error: false,
  tool: null,
}

const SECOND_ASSISTANT_MESSAGE: Message = {
  ...ASSISTANT_MESSAGE,
  id: 'assistant-2',
  text: 'Second bot message.',
  timestamp: 3,
}

function stubApi(index: AssistantIndex): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async () => []),
    readSession: vi.fn(async () => []),
    send: vi.fn(async () => ({ ok: true as const, runId: 'r' })),
    abort: vi.fn(async () => undefined),
    controls: vi.fn(async () => {
      throw new Error('unused')
    }),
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

function stubSetup(initial: GetStartedPrefs) {
  let prefs = initial
  const closeGetStarted = vi.fn(async (outcome: GetStartedOutcome) => {
    prefs = closedGetStarted(outcome, 7)
    return prefs
  })
  const setup = {
    getStarted: vi.fn(async () => prefs),
    closeGetStarted,
    reopenGetStarted: vi.fn(async () => {
      prefs = GET_STARTED_OPEN
      return prefs
    }),
  }
  const runs = {
    list: async () => {
      throw new Error('no runs in this test')
    },
    onChanged: () => () => undefined,
  }
  ;(window as unknown as { classify?: unknown }).classify = { setup, runs }
  return setup
}

function stubSubscriptions(entries: readonly ServerAccountEntry[]): SubscriptionsApi {
  const snapshot = buildSubscriptionsSnapshot([], entries)
  return {
    snapshot: vi.fn(async () => snapshot),
    onChange: vi.fn(() => () => undefined),
  } as unknown as SubscriptionsApi
}

function stubExtras() {
  const websearch = {
    get: vi.fn(async () => ({ ok: true, value: { providers: [] } })),
  } as unknown as WebSearchApi
  const typesafe = {
    get: vi.fn(async () => ({ ok: true, value: { status: 'none' } })),
  } as unknown as TypesafeApi
  const serverConnectors = {
    snapshot: vi.fn(async () => ({ state: 'ready', connectors: [] })),
    onChange: vi.fn(() => () => undefined),
  } as unknown as ServerConnectorsApi
  const classify = (window as unknown as { classify?: Record<string, unknown> }).classify ?? {}
  Object.assign(classify, { websearch, typesafe, serverConnectors })
  ;(window as unknown as { classify?: unknown }).classify = classify
}

function renderConversation(
  index: AssistantIndex,
  subscriptions: SubscriptionsApi,
  api: AssistantApi = stubApi(index),
) {
  const store = createAssistantStore(api)
  store.start()
  render(
    <AssistantContext.Provider
      value={{
        store,
        platform: 'darwin',
        versions: null,
        hasApprovals: false,
        connection: null,
        memory: null,
        workers: null,
        workspaceLayout: null,
        subscriptions,
      }}
    >
      <UiProvider container={document.body}>
        <Conversation onOpenConnection={vi.fn()} />
      </UiProvider>
    </AssistantContext.Provider>,
  )
  return store
}

describe('Conversation with Get started', () => {
  afterEach(() => {
    cleanup()
    delete (window as unknown as { classify?: unknown }).classify
  })

  it('shows the steps on a new install and goes back to the empty state after Skip', async () => {
    const setup = stubSetup(GET_STARTED_OPEN)
    renderConversation(EMPTY, stubSubscriptions([]))

    expect(await screen.findByRole('heading', { name: 'Get started' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Where Classify lives' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Skip setup' }))
    await waitFor(() => expect(setup.closeGetStarted).toHaveBeenCalledWith('dismissed'))
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Get started' })).toBeNull())
    expect(screen.getByText('Classify Server is not paired on this device.')).toBeTruthy()
  })

  it('stays out of the way once it was closed', async () => {
    const setup = stubSetup(closedGetStarted('dismissed', 3))
    renderConversation(EMPTY, stubSubscriptions([]))

    await waitFor(() => expect(setup.getStarted).toHaveBeenCalled())
    expect(await screen.findByText('Classify Server is not paired on this device.')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Get started' })).toBeNull()
  })

  it('stays open after the first bot exists and suggests the first message', async () => {
    const setup = stubSetup(GET_STARTED_OPEN)
    const store = renderConversation(READY, stubSubscriptions([KEY_ACCOUNT]))

    await waitFor(() => expect(store.getState().index.agents).toHaveLength(1))
    const suggested = await waitFor(() => {
      const chip = document.querySelector('.starter-task[data-suggested="true"]')
      expect(chip).not.toBeNull()
      return chip as HTMLElement
    })
    expect(suggested.textContent).toContain('Try this first')
    expect(suggested.textContent).toContain('today.md')
    expect(document.querySelectorAll('.starter-task[data-suggested="true"]')).toHaveLength(1)
    expect(setup.closeGetStarted).not.toHaveBeenCalled()
  })

  it('shows starter tasks in a chat that holds only the bot greeting, inside the thread after it', async () => {
    stubSetup(closedGetStarted('dismissed', 3))
    const api: AssistantApi = {
      ...stubApi(READY),
      openSession: vi.fn(async () => [ASSISTANT_MESSAGE]),
    }
    renderConversation(READY, stubSubscriptions([KEY_ACCOUNT]), api)

    const row = await waitFor(() => {
      const element = document.querySelector('[data-message-id="assistant-1"]')
      expect(element).not.toBeNull()
      return element as HTMLElement
    })
    const thread = document.querySelector('.thread')
    const starter = document.querySelector('.starter-tasks')
    expect(thread).not.toBeNull()
    expect(starter).not.toBeNull()
    expect(document.querySelectorAll('.starter-task')).toHaveLength(4)
    expect(thread?.contains(starter as Node)).toBe(true)
    expect(thread?.lastElementChild).toBe(starter)
    expect(starter?.previousElementSibling).toBe(row)
  })

  it('hides starter tasks in a bot chat with more than its greeting', async () => {
    stubSetup(closedGetStarted('dismissed', 3))
    const api: AssistantApi = {
      ...stubApi(READY),
      openSession: vi.fn(async () => [ASSISTANT_MESSAGE, SECOND_ASSISTANT_MESSAGE]),
    }
    renderConversation(READY, stubSubscriptions([KEY_ACCOUNT]), api)

    await waitFor(() =>
      expect(document.querySelector('[data-message-id="assistant-2"]')).not.toBeNull(),
    )
    expect(document.querySelector('[data-message-id="assistant-1"]')).not.toBeNull()
    expect(document.querySelector('.starter-tasks')).toBeNull()
    expect(screen.queryByRole('button', { name: /today\.md/ })).toBeNull()
  })

  it.each([
    ['a routine result', { ...ASSISTANT_MESSAGE, routineLabel: 'Morning briefing' }],
    [
      'a card',
      {
        ...ASSISTANT_MESSAGE,
        card: { routine: null, name: 'Morning briefing', error: false, steps: [] },
      },
    ],
    [
      'a file',
      {
        ...ASSISTANT_MESSAGE,
        text: 'Report ready.',
        attachments: [{ name: 'report.pdf', mimeType: 'application/pdf', size: 1024 }],
      },
    ],
  ])('hides starter tasks when the chat holds %s', async (_label, message) => {
    stubSetup(closedGetStarted('dismissed', 3))
    const api: AssistantApi = {
      ...stubApi(READY),
      openSession: vi.fn(async () => [message]),
    }
    renderConversation(READY, stubSubscriptions([KEY_ACCOUNT]), api)

    await waitFor(() =>
      expect(document.querySelector(`[data-message-id="${message.id}"]`)).not.toBeNull(),
    )
    expect(document.querySelector('.starter-tasks')).toBeNull()
  })

  it('closes as completed at the first reply when there is nothing optional to offer', async () => {
    const setup = stubSetup(GET_STARTED_OPEN)
    const api: AssistantApi = {
      ...stubApi(READY),
      openSession: vi.fn(async () => [USER_MESSAGE, ASSISTANT_MESSAGE]),
    }
    renderConversation(READY, stubSubscriptions([KEY_ACCOUNT]), api)

    await waitFor(() => expect(setup.closeGetStarted).toHaveBeenCalledWith('completed'))
  })

  it('offers apps and keys after the first reply and closes on Not now', async () => {
    const setup = stubSetup(GET_STARTED_OPEN)
    stubExtras()
    const api: AssistantApi = {
      ...stubApi(READY),
      openSession: vi.fn(async () => [USER_MESSAGE, ASSISTANT_MESSAGE]),
    }
    renderConversation(READY, stubSubscriptions([KEY_ACCOUNT]), api)

    expect(await screen.findByText('Optional: apps and keys')).toBeTruthy()
    expect(setup.closeGetStarted).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    await waitFor(() => expect(setup.closeGetStarted).toHaveBeenCalledWith('completed'))
  })

  it('keeps the flow open while the first message has no reply', async () => {
    const setup = stubSetup(GET_STARTED_OPEN)
    const api: AssistantApi = {
      ...stubApi(READY),
      openSession: vi.fn(async () => [USER_MESSAGE]),
    }
    renderConversation(READY, stubSubscriptions([KEY_ACCOUNT]), api)

    expect(await screen.findByText('Hello')).toBeTruthy()
    expect(setup.closeGetStarted).not.toHaveBeenCalled()
  })

  it('ticks the account step from the inline provider list without Settings', async () => {
    stubSetup(GET_STARTED_OPEN)
    renderConversation(PAIRED_EMPTY, createFakeSubscriptions({ empty: true }))

    expect(await screen.findByRole('heading', { name: 'Get started' })).toBeTruthy()
    const accountStep = () => screen.getAllByRole('listitem')[2] as HTMLElement
    expect(accountStep().getAttribute('data-state')).toBe('current')

    fireEvent.click(screen.getByRole('button', { name: 'Connect an account' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Anthropic' }))
    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: 'sk-test-0000' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(accountStep().getAttribute('data-state')).toBe('done'))
    expect(screen.queryByRole('dialog', { name: 'Connect a provider' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Create your first bot' })).toBeTruthy()
  })
})
