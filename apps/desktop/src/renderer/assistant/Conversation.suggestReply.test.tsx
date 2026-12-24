// @vitest-environment jsdom
import type { ReplySuggestion } from '@chaeyn/classify-protocol'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi, AssistantIndex, Message, Run } from '../../shared/assistant'
import type { ClassifyServerView } from '../../shared/connection'
import type { ReplySuggestApi } from '../../shared/reply-suggest'
import type { ServerSettingsApi } from '../../shared/server-settings'
import { Conversation } from './Conversation'
import { AssistantContext, type AssistantEnvironment } from './context'
import { createFakeServerSettings } from './fakeServerSettings'
import { setReplySuggestApi } from './replySuggestClient'
import { composerDrafts } from './composerDrafts'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const MAIN = 'agent:chief:main'
const now = Date.now()

const suggestion: ReplySuggestion = {
  id: 'sug-1',
  after: 2,
  text: 'Ship the beta',
  cuts: [13],
  kind: 'instruction',
}

const chief: Agent = {
  id: 'chief',
  name: 'Chief',
  emoji: null,
  title: null,
  isDefault: true,
  status: 'idle',
  unread: 0,
  activity: null,
}

const index: AssistantIndex = {
  server: { kind: 'connected' },
  agents: [chief],
  sessions: [
    {
      key: MAIN,
      agentId: 'chief',
      title: 'Plans',
      preview: '',
      updatedAt: now,
      unread: false,
      unreadCount: 0,
      readThrough: null,
      running: false,
      briefing: false,
    },
  ],
  routines: [],
}

function message(
  id: string,
  role: Message['role'],
  seq: number,
  extra: Partial<Message> = {},
): Message {
  return {
    id,
    role,
    text: role === 'user' ? 'Ship it?' : 'Ready when you are.',
    timestamp: now - (5 - seq) * 60_000,
    attachments: [],
    error: false,
    tool: null,
    seq,
    ...extra,
  }
}

function history(): Message[] {
  return [message('m1', 'user', 1), message('a2', 'assistant', 2)]
}

function runningTurn(): Run {
  return {
    runId: 'run-1',
    sessionKey: MAIN,
    agentId: 'chief',
    state: 'running',
    startedAt: now - 1000,
    endedAt: null,
    progress: null,
    draft: '',
    error: null,
    steps: [],
  }
}

function fakeApi(value: ReplySuggestion | null = suggestion) {
  return {
    get: vi.fn(async (_sessionKey: string, _after: number) => ({ ok: true as const, value })),
    mark: vi.fn(async (_suggestion: string, _event: string, _key: string) => ({
      ok: true as const,
      value: null,
    })),
  } satisfies ReplySuggestApi
}

function stubApi(
  messages: Message[],
  runs: Run[] = [],
  sessions: AssistantIndex['sessions'] = index.sessions,
): AssistantApi {
  return {
    snapshot: vi.fn(async () => ({ index: { ...index, sessions }, runs, subagents: [] })),
    openSession: vi.fn(async () => messages),
    readSession: vi.fn(async () => ({ messages, hasMore: false })),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run-2' })),
    abort: vi.fn(async () => undefined),
    react: vi.fn(async () => ({ ok: true as const, reactions: [] })),
    listReactions: vi.fn(async () => ({})),
    setRoutineEnabled: vi.fn(async () => ({ ok: true as const })),
    updateRoutineSchedule: vi.fn(async () => ({ ok: true as const })),
    runRoutine: vi.fn(async () => ({ ok: true as const })),
    deleteAgent: vi.fn(async () => ({ ok: false as const, error: 'unavailable' })),
    openRoutineSession: vi.fn(async () => ({ ok: false as const, error: 'No session yet' })),
    controls: vi.fn(() => new Promise<never>(() => undefined)),
    patchSession: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    subscribe: vi.fn(() => () => undefined),
  } satisfies AssistantApi
}

function conversationTree(environment: AssistantEnvironment, visible: boolean) {
  return (
    <AssistantContext.Provider value={environment}>
      <UiProvider container={null}>
        <Conversation onOpenConnection={() => undefined} visible={visible} />
      </UiProvider>
    </AssistantContext.Provider>
  )
}

async function renderConversation({
  messages = history(),
  runs = [],
  sessions = index.sessions,
  visible = true,
  serverSettings = null,
}: {
  messages?: Message[]
  runs?: Run[]
  sessions?: AssistantIndex['sessions']
  visible?: boolean
  serverSettings?: ServerSettingsApi | null
} = {}) {
  const api = stubApi(messages, runs, sessions)
  const store = createAssistantStore(api)
  store.start()
  await vi.waitFor(() => expect(store.getState().index.agents).toHaveLength(1))
  store.dispatch({ type: 'select-agent', agentId: 'chief' })
  await vi.waitFor(() => expect(store.getState().view?.session?.key).toBe(MAIN))
  await vi.waitFor(() => expect(store.getState().transcripts[MAIN]?.status).toBe('ready'))
  const environment: AssistantEnvironment = {
    store,
    platform: 'linux',
    versions: null,
    hasApprovals: false,
    connection: null,
    memory: null,
    workers: null,
    workspaceLayout: null,
    serverSettings,
  }
  const view = render(conversationTree(environment, visible))
  await screen.findByRole('textbox', { name: 'Message Chief' })
  return {
    api,
    store,
    view,
    rerender: (nextVisible: boolean) => view.rerender(conversationTree(environment, nextVisible)),
  }
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  composerDrafts.reset()
  setReplySuggestApi(null)
  window.localStorage.clear()
  Reflect.deleteProperty(window, 'classify')
  vi.restoreAllMocks()
})

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
}

function windowClassify(value: Record<string, unknown>) {
  Object.defineProperty(window, 'classify', {
    value: {
      runs: { onChanged: () => () => undefined, list: () => new Promise(() => undefined) },
      ...value,
    },
    configurable: true,
    writable: true,
  })
}

function connectedTo(features: readonly string[]) {
  const view: ClassifyServerView = {
    reach: { kind: 'address', url: 'wss://classify.example.com' },
    status: { kind: 'connected', features },
  }
  windowClassify({
    connection: {
      classifyServer: {
        get: async () => view,
        onChange: () => () => undefined,
      },
    },
  })
}

describe('Conversation reply suggestion', () => {
  it('asks once for the newest answer, shows the ghost text, and marks used on Tab', async () => {
    const api = fakeApi()
    setReplySuggestApi(api)
    const rendered = await renderConversation()

    await waitFor(() => expect(api.get).toHaveBeenCalledExactlyOnceWith(MAIN, 2))
    await waitFor(() =>
      expect(document.querySelector('.composer-ghost-rest')?.textContent).toBe('Ship the beta'),
    )
    await waitFor(() => expect(api.mark).toHaveBeenCalledWith('sug-1', 'shown', expect.any(String)))
    await settle()
    expect(api.get).toHaveBeenCalledTimes(1)

    const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Chief' })
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(input.value).toBe('Ship the beta')
    expect(rendered.api.send).not.toHaveBeenCalled()
    await waitFor(() => expect(api.mark).toHaveBeenCalledWith('sug-1', 'used', expect.any(String)))
    expect(api.mark.mock.calls.filter(([, event]) => event === 'shown')).toHaveLength(1)
  })

  it('marks a dismissed suggestion', async () => {
    const api = fakeApi()
    setReplySuggestApi(api)
    await renderConversation()
    await waitFor(() =>
      expect(document.querySelector('.composer-ghost-rest')?.textContent).toBe('Ship the beta'),
    )
    const input = screen.getByRole('textbox', { name: 'Message Chief' })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(document.querySelector('.composer-ghost-rest')).toBeNull()
    await waitFor(() =>
      expect(api.mark).toHaveBeenCalledWith('sug-1', 'dismissed', expect.any(String)),
    )
  })

  it('does not ask when the account switch is off', async () => {
    const settings = createFakeServerSettings()
    await settings.update({ replySuggest: false })
    const api = fakeApi()
    setReplySuggestApi(api)
    await renderConversation({ serverSettings: settings })
    await settle()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('does not ask when reply suggestions are off in this conversation', async () => {
    const api = fakeApi()
    setReplySuggestApi(api)
    await renderConversation({
      sessions: index.sessions.map((session) => ({ ...session, replySuggest: false as const })),
    })
    await settle()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('does not ask an old server without conversation.suggestReply', async () => {
    connectedTo(['hello'])
    const api = fakeApi()
    setReplySuggestApi(api)
    await renderConversation()
    await settle()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('does not ask while the newest message is not a finished bot answer', async () => {
    const userLast = fakeApi()
    setReplySuggestApi(userLast)
    await renderConversation({
      messages: [message('m1', 'user', 1), message('a2', 'assistant', 2), message('m3', 'user', 3)],
    })
    await settle()
    expect(userLast.get).not.toHaveBeenCalled()
    cleanup()

    const running = fakeApi()
    setReplySuggestApi(running)
    await renderConversation({ runs: [runningTurn()] })
    await settle()
    expect(running.get).not.toHaveBeenCalled()
    cleanup()

    const card = fakeApi()
    setReplySuggestApi(card)
    await renderConversation({
      messages: [
        message('m1', 'user', 1),
        message('a2', 'assistant', 2, {
          choice: { question: 'Which one?', options: [], answer: null },
        }),
      ],
    })
    await settle()
    expect(card.get).not.toHaveBeenCalled()
  })

  it('does not ask while an approval waits in the conversation', async () => {
    windowClassify({
      approvals: {
        snapshot: async () => ({
          state: 'connected',
          pending: [
            {
              id: 'ap-1',
              kind: 'exec',
              agentId: 'chief',
              sessionKey: MAIN,
              action: 'npm test',
              detail: null,
              target: null,
              severity: null,
              createdAtMs: null,
              expiresAtMs: null,
            },
          ],
        }),
        onChange: () => () => undefined,
        resolve: async () => ({ ok: true }),
      },
    })
    const api = fakeApi()
    setReplySuggestApi(api)
    await renderConversation()
    await settle()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('does not ask while the composer is not empty', async () => {
    composerDrafts.set(`chat:${MAIN}`, 'Already typing')
    const api = fakeApi()
    setReplySuggestApi(api)
    await renderConversation()
    await settle()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('asks when the chat pane is visible and waits while it is hidden', async () => {
    const api = fakeApi()
    setReplySuggestApi(api)
    const rendered = await renderConversation({ visible: false })
    await settle()
    expect(api.get).not.toHaveBeenCalled()
    rendered.rerender(true)
    await waitFor(() => expect(api.get).toHaveBeenCalledExactlyOnceWith(MAIN, 2))
  })

  it('shows nothing when the server answers with no suggestion', async () => {
    const api = fakeApi(null)
    setReplySuggestApi(api)
    await renderConversation()
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1))
    await settle()
    expect(document.querySelector('.composer-ghost-rest')).toBeNull()
  })
})
