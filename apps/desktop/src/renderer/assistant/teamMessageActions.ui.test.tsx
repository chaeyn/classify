// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, AssistantApi, AssistantIndex, Message } from '../../shared/assistant'
import { SERVER_TEAM, teamSessionKey, type ServerTeam } from '../../shared/teams'
import { Conversation } from './Conversation'
import { AssistantContext } from './context'
import { createAssistantStore } from './store'
import { resetBotTeamsCache } from './teams'
import { UiProvider } from './ui'

const TEAM: ServerTeam = {
  id: 'conv-desk',
  name: 'Desk',
  coordinatorId: 'chief',
  memberIds: ['chief', 'research'],
  sessionKey: teamSessionKey('chief', 'conv-desk'),
  createdAt: 1_000,
  updatedAt: 1_000,
  backend: SERVER_TEAM,
}

function agent(id: string, name: string, isDefault = false): Agent {
  return {
    id,
    name,
    emoji: null,
    title: null,
    isDefault,
    status: 'idle',
    unread: 0,
    activity: null,
  }
}

function message(id: string, role: Message['role'], text: string, extra: Partial<Message> = {}) {
  return {
    id,
    role,
    text,
    timestamp: Date.UTC(2026, 11, 13, 9, 0, Number(id.replace(/\D/g, ''))),
    attachments: [],
    error: false,
    tool: null,
    ...extra,
  } satisfies Message
}

const POST = message('p1', 'user', '@Research check the launch numbers')
const TAG = { conversation: TEAM.id, post: POST.id, turn: 'turn-1' }
const NOTE = message('m2', 'assistant', 'Checking the launch numbers now.', {
  team: TAG,
  progressNote: true,
})

function stubApi(): AssistantApi {
  const index: AssistantIndex = {
    server: { kind: 'connected' },
    agents: [agent('chief', 'Chief of Staff', true), agent('research', 'Research')],
    sessions: [
      {
        key: TEAM.sessionKey,
        agentId: 'chief',
        title: TEAM.name,
        preview: '',
        updatedAt: 2,
        unread: false,
        unreadCount: 0,
        readThrough: null,
        running: false,
        briefing: false,
      },
    ],
    routines: [],
    serverTeams: [TEAM],
  }
  const transcripts: Record<string, Message[]> = {
    [TEAM.sessionKey]: [POST],
    'agent:research:main': [message('r1', 'user', POST.text, { team: TAG }), NOTE],
  }
  return {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async (key: string | null) => (key ? (transcripts[key] ?? []) : [])),
    readSession: vi.fn(async (key: string) => ({
      messages: transcripts[key] ?? [],
      hasMore: false,
    })),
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

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  resetBotTeamsCache()
  vi.restoreAllMocks()
})

describe('team chat message actions', () => {
  it('shows the action row on a member post and replies to that member in the team', async () => {
    const store = createAssistantStore(stubApi())
    store.start()
    await vi.waitFor(() => expect(store.getState().view).not.toBeNull())
    store.dispatch({
      type: 'select-group',
      groupId: TEAM.id,
      coordinatorId: TEAM.coordinatorId,
      sessionKey: TEAM.sessionKey,
    })
    render(
      <AssistantContext.Provider
        value={{
          store,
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
          <Conversation onOpenConnection={vi.fn()} />
        </UiProvider>
      </AssistantContext.Provider>,
    )

    const note = (await screen.findByText(NOTE.text)).closest('article')
    if (!note) throw new Error('expected the member post')
    const toolbar = within(note).getByRole('toolbar', { name: 'Message actions' })
    expect(toolbar.closest('.message-actions')?.hasAttribute('hidden')).toBe(false)
    expect(within(toolbar).getByRole('button', { name: 'Add reaction' })).toBeTruthy()
    expect(within(toolbar).getByRole('button', { name: 'Copy (C)' })).toBeTruthy()

    fireEvent.click(within(toolbar).getByRole('button', { name: 'Reply (R)' }))
    expect(store.getState().compose).toEqual({
      kind: 'reply',
      sessionKey: TEAM.sessionKey,
      reply: { id: NOTE.id, text: NOTE.text, sender: 'Research' },
    })
  })

  it('pins the newest team user post below its bubble and keeps the progress note beside it', async () => {
    const store = createAssistantStore(stubApi())
    store.start()
    await vi.waitFor(() => expect(store.getState().view).not.toBeNull())
    store.dispatch({
      type: 'select-group',
      groupId: TEAM.id,
      coordinatorId: TEAM.coordinatorId,
      sessionKey: TEAM.sessionKey,
    })
    render(
      <AssistantContext.Provider
        value={{
          store,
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
          <Conversation onOpenConnection={vi.fn()} />
        </UiProvider>
      </AssistantContext.Provider>,
    )

    const note = (await screen.findByText(NOTE.text)).closest('article')
    if (!note) throw new Error('expected the member post')
    expect(note.getAttribute('data-actions-aside')).toBe('')
    const own = document.querySelector('article[data-role="user"]')
    expect(own).not.toBeNull()
    expect(own?.hasAttribute('data-actions-aside')).toBe(false)
    const ownActions = own?.querySelector(':scope > .message-actions')
    expect(ownActions?.hasAttribute('data-persistent')).toBe(true)
    const ownBubble = own?.querySelector(':scope > .bubble')
    if (!ownBubble || !ownActions) throw new Error('expected the owner post parts')
    expect(
      Boolean(ownBubble.compareDocumentPosition(ownActions) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true)
  })
})
