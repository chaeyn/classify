// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  Agent,
  AssistantApi,
  AssistantIndex,
  AssistantPush,
  Message,
} from '../../shared/assistant'
import { setCurrentLanguage } from '../../shared/i18n'
import { SERVER_TEAM, teamSessionKey, type ServerTeam } from '../../shared/teams'
import { Conversation } from './Conversation'
import { AssistantContext } from './context'
import { createAssistantStore, type AssistantStore } from './store'
import { resetBotTeamsCache } from './teams'
import { resetToasts } from './toasts'
import { UiProvider } from './ui'
import { reportCallPresence } from '../voice/callPresence'

const TEAM_ID = 'conv-launch-desk'
const TEAM_KEY = teamSessionKey('chief', TEAM_ID)
const TEAM: ServerTeam = {
  id: TEAM_ID,
  name: 'Launch desk',
  coordinatorId: 'chief',
  memberIds: ['chief', 'trends'],
  sessionKey: TEAM_KEY,
  createdAt: 1_000,
  updatedAt: 1_000,
  backend: SERVER_TEAM,
}

function bot(id: string, name: string, isDefault = false): Agent {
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

function userMessage(id: string, text: string, timestamp = 900): Message {
  return {
    id,
    role: 'user',
    text,
    timestamp,
    attachments: [],
    error: false,
    tool: null,
  }
}

function sessionSeed(key: string, agentId: string, title: string) {
  return {
    key,
    agentId,
    title,
    preview: '',
    updatedAt: 1,
    unread: false,
    unreadCount: 0,
    readThrough: null,
    running: false,
    briefing: false,
  }
}

async function openTeamView(histories: Record<string, Message[]>) {
  const index: AssistantIndex = {
    agents: [bot('chief', 'Chief of Staff', true), bot('trends', 'Trends')],
    sessions: [
      sessionSeed(TEAM_KEY, 'chief', TEAM.name),
      sessionSeed('agent:chief:main', 'chief', 'Chief of Staff'),
      sessionSeed('agent:trends:main', 'trends', 'Trends'),
    ],
    routines: [],
    serverPaired: true,
    server: { kind: 'connected' },
    serverTeams: [TEAM],
  }
  const listeners = new Set<(event: AssistantPush) => void>()
  const api: AssistantApi = {
    snapshot: vi.fn(async () => ({ index, runs: [], subagents: [] })),
    openSession: vi.fn(async (key: string | null) => (key ? (histories[key] ?? []) : [])),
    readSession: vi.fn(async (key: string) => ({ messages: histories[key] ?? [], hasMore: false })),
    send: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
    abort: vi.fn(async () => undefined),
    queue: vi.fn(async () => ({ ok: true as const })),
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
  const stop = store.start()
  await waitFor(() => expect(store.getState().synced).toBe(true))
  store.dispatch({
    type: 'select-group',
    groupId: TEAM.id,
    coordinatorId: TEAM.coordinatorId,
    sessionKey: TEAM_KEY,
  })
  await waitFor(() => expect(store.getState().transcripts[TEAM_KEY]?.status).toBe('ready'))
  return { store, stop }
}

function renderConversation(store: AssistantStore) {
  return render(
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
}

afterEach(() => {
  cleanup()
  reportCallPresence({ active: false, failed: false, sessionKey: null })
  resetBotTeamsCache()
  resetToasts()
  setCurrentLanguage('en')
  window.history.replaceState({}, '', '/')
  vi.restoreAllMocks()
  window.localStorage.clear()
  Reflect.deleteProperty(window, 'classify')
})

describe('active team call in Conversation', () => {
  it('shows the leader and team context, keeps the call across chats, and returns to the team chat', async () => {
    window.history.replaceState({}, '', '/?fake=1&fakeCall=team-listening')
    const h = await openTeamView({
      [TEAM_KEY]: [userMessage('u-1', 'Kickoff is Friday.')],
      'agent:trends:main': [userMessage('u-2', 'Trend chart')],
      'agent:chief:main': [userMessage('u-3', 'Direct note')],
    })
    try {
      renderConversation(h.store)
      const card = await waitFor(() => {
        const element = document.querySelector('.call-card') as HTMLElement | null
        if (!element) throw new Error('call card not rendered')
        return element
      })
      expect(card.getAttribute('aria-label')).toBe('Voice call in Launch desk')
      expect(within(card).getByText('Call with Chief of Staff in Launch desk')).toBeTruthy()
      expect(card.querySelector('.call-card-bot .avatar')).toBeTruthy()
      const bar = document.querySelector('.call-bar') as HTMLElement
      expect(within(bar).getByText('Team Launch desk')).toBeTruthy()

      act(() => {
        h.store.dispatch({ type: 'select-agent', agentId: 'trends' })
      })
      await waitFor(() =>
        expect(h.store.getState().view?.session?.key).toBe('agent:trends:main'),
      )
      const back = await waitFor(() => {
        const button = document.querySelector('.call-card-return') as HTMLButtonElement | null
        if (!button) throw new Error('return control not rendered')
        return button
      })
      expect(back.textContent).toBe('Return to Chief of Staff')
      fireEvent.click(back)
      await waitFor(() =>
        expect(h.store.getState().view).toMatchObject({ kind: 'group', groupId: TEAM_ID }),
      )
      expect(await screen.findByText('Kickoff is Friday.')).toBeTruthy()
      expect(document.querySelector('.call-card')).toBeTruthy()

      const { sharedCall } = await import('../voice/callClient')
      await act(async () => {
        await sharedCall()?.end()
      })
      await waitFor(() => expect(document.querySelector('.call-card')).toBeNull())
    } finally {
      h.stop()
    }
  })
})
