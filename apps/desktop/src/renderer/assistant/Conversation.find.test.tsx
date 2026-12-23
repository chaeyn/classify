// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Message,
  Session,
} from '../../shared/assistant'
import { Conversation } from './Conversation'
import { AssistantContext } from './context'
import { createAssistantStore } from './store'
import { UiProvider } from './ui'

const MAIN = 'agent:chief:main'
const RESEARCH = 'agent:research:main'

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

function session(agentId: string): Session {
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

function message(id: string, role: Message['role'], text: string): Message {
  return {
    id,
    role,
    text,
    timestamp: 900,
    attachments: [],
    error: false,
    tool: null,
  }
}

function createHarness() {
  const index: AssistantIndex = {
    agents: [bot('chief', 'Chief'), bot('research', 'Research')],
    sessions: [session('chief'), session('research')],
    routines: [],
    serverPaired: true,
    server: { kind: 'connected' },
  }
  const messages: Record<string, Message[]> = {
    [MAIN]: [message('m1', 'user', 'chief alpha message')],
    [RESEARCH]: [message('m2', 'user', 'research beta message')],
  }
  const listeners = new Set<(event: AssistantPush) => void>()
  const api: AssistantApi = {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async (key: string | null) => messages[key ?? ''] ?? []),
    readSession: vi.fn(async (key: string | null) => ({
      messages: messages[key ?? ''] ?? [],
      hasMore: false,
    })),
    send: vi.fn(async () => ({ ok: true as const, runId: 'run-2' })),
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
    subscribe: vi.fn((listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }),
  }
  const store = createAssistantStore(api)
  store.start()
  return { api, store }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Conversation chat find', () => {
  it('clears the query, highlights, and closes the find bar when switching conversations', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    const registry = new Map<string, { ranges: Range[] }>()
    class FakeHighlight {
      readonly ranges: Range[]
      constructor(...ranges: Range[]) {
        this.ranges = ranges
      }
    }
    vi.stubGlobal('CSS', { highlights: registry, escape: (value: string) => value })
    vi.stubGlobal('Highlight', FakeHighlight)

    const h = createHarness()
    await waitFor(() => expect(h.store.getState().view?.session?.key).toBe(MAIN))
    render(
      <AssistantContext.Provider
        value={{
          store: h.store,
          platform: 'linux',
          versions: null,
          hasApprovals: false,
          connection: null,
          memory: null,
          workers: null,
          workspaceLayout: null,
        }}
      >
        <UiProvider container={null}>
          <Conversation onOpenConnection={() => undefined} />
        </UiProvider>
      </AssistantContext.Provider>,
    )
    await screen.findByText('chief alpha message')
    const composer = screen.getByRole('textbox')
    composer.focus()
    fireEvent.keyDown(composer, { key: 'f', code: 'KeyF', ctrlKey: true })
    const input = await screen.findByRole<HTMLInputElement>('searchbox', { name: 'Find in chat' })
    fireEvent.change(input, { target: { value: 'alpha' } })
    expect(registry.size).toBeGreaterThan(0)

    act(() => {
      h.store.dispatch({ type: 'select-agent', agentId: 'research' })
    })
    await screen.findByText('research beta message')

    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(registry.size).toBe(0)
  })
})
